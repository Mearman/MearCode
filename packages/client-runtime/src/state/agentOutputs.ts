import {
  AGENT_OUTPUT_COMMAND,
  AGENT_OUTPUT_SERVER,
  AgentOutputState,
  type StoredAgentOutput,
} from "@t3tools/contracts/agentOutput";
import { MessageId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { PRODUCT_IDENTITY } from "@t3tools/shared/productIdentity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { agentOutputContents } from "@t3tools/shared/agentOutputContents";
import { scopedThreadKey } from "../environment/index.ts";
import { requestThreadMessageJump } from "../threadMessageJump.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { ServerConfig } from "@t3tools/contracts/server";
import { createEnvironmentRpcCommand } from "./runtime.ts";

export const agentOutputsMcpSettings = {
  mcpServers: {
    [AGENT_OUTPUT_SERVER]: {
      enabled: true,
      transport: {
        type: "stdio",
        command: PRODUCT_IDENTITY.command,
        args: [AGENT_OUTPUT_COMMAND],
        env: [],
      },
    },
  },
} as const;

type OutputState = AgentOutputState;
const AgentOutput = Schema.Struct({
  key: Schema.String,
  ref: ScopedThreadRef,
  itemId: MessageId,
  title: Schema.String,
  summary: Schema.String,
  links: Schema.optionalKey(Schema.Array(Schema.String)),
  createdAt: Schema.Number,
});
export type AgentOutput = typeof AgentOutput.Type;

const StoredOutputs = Schema.fromJsonString(
  Schema.Struct({
    outputs: Schema.Array(AgentOutput),
    states: Schema.Record(Schema.String, AgentOutputState),
  }),
);
const decodeStored = Schema.decodeUnknownOption(StoredOutputs);
const encodeStored = Schema.encodeSync(StoredOutputs);

function readAgentOutput(
  ref: ScopedThreadRef,
  item: OrchestrationV2TurnItem,
): AgentOutput | undefined {
  const contents = agentOutputContents(item);
  if (contents === undefined) return;
  return {
    ...contents,
    key: JSON.stringify([ref.environmentId, ref.threadId, item.id]),
    ref,
    itemId: MessageId.make(item.id),
    createdAt: DateTime.toEpochMillis(item.updatedAt),
  };
}

export function agentOutputWebLink(link: string): string | undefined {
  try {
    const url = new URL(link);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function jumpToAgentOutput(output: AgentOutput): void {
  requestThreadMessageJump(scopedThreadKey(output.ref), output.itemId);
}

export function createAgentOutputs<R, E>(options: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly runtime: Parameters<
    typeof createEnvironmentRpcCommand<R, E, typeof ORCHESTRATION_V2_WS_METHODS.getThreadProjection>
  >[0];
  readonly threads: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly config: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  readonly loadStates: () => Promise<string | null | undefined>;
  readonly saveStates: (states: string) => Promise<void>;
}) {
  const { registry } = options;
  const outputsAtom = Atom.make<ReadonlyArray<AgentOutput>>([]).pipe(Atom.keepAlive);
  const statesAtom = Atom.make<Readonly<Record<string, OutputState>>>({}).pipe(Atom.keepAlive);
  const readThread = createEnvironmentRpcCommand(options.runtime, {
    label: "agent-outputs:read-thread",
    tag: ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
  });

  let writes = Promise.resolve();
  const persist = () => {
    const encoded = encodeStored({
      outputs: registry.get(outputsAtom),
      states: registry.get(statesAtom),
    });
    const write = writes.then(() => options.saveStates(encoded));
    writes = write.catch(() => undefined);
    return write;
  };

  const nativeList = createEnvironmentRpcCommand(options.runtime, {
    label: "agent-outputs:list",
    tag: WS_METHODS.agentOutputsList,
  });
  const nativeSetState = createEnvironmentRpcCommand(options.runtime, {
    label: "agent-outputs:set-state",
    tag: WS_METHODS.agentOutputsSetState,
  });
  const supportsNative = (environmentId: EnvironmentId) =>
    registry.get(options.config(environmentId))?.environment.capabilities.agentOutputs === true;

  async function setState(output: AgentOutput, state: OutputState) {
    const { environmentId, threadId } = output.ref;
    if (supportsNative(environmentId)) {
      await Effect.runPromise(
        nativeSetState.run(registry, {
          environmentId,
          input: { threadId, itemId: output.itemId, state },
        }),
      );
    }
    const states = { ...registry.get(statesAtom), [output.key]: state };
    registry.set(statesAtom, states);
    await persist();
  }

  function start(onOutput: (output: AgentOutput) => void): () => void {
    let stopped = false;
    let scanning = false;
    let rescan = false;
    const scanned = new Map<string, string>();
    const found = new Map(registry.get(outputsAtom).map((output) => [output.key, output]));
    let unmount: (() => void) | undefined;
    let unsubscribe: (() => void) | undefined;
    const eligibleThreads = Atom.make((get) =>
      get(options.threads).filter((thread) => {
        const config = get(options.config(thread.environmentId));
        return (
          config?.environment.capabilities.agentOutputs === true ||
          config?.settings.mcpServers[AGENT_OUTPUT_SERVER]?.enabled === true
        );
      }),
    );
    const scan = async () => {
      if (scanning) {
        rescan = true;
        return;
      }
      scanning = true;
      do {
        rescan = false;
        for (const thread of registry.get(eligibleThreads)) {
          if (stopped) break;
          if (thread.latestRun === null) continue;
          const ref = { environmentId: thread.environmentId, threadId: thread.id };
          const key = scopedThreadKey(ref);
          const run = thread.latestRun;
          const revision = JSON.stringify([run.runId, run.status, thread.visibleItemCount]);
          if (scanned.get(key) === revision) continue;
          const previous = scanned.has(key);
          const native = supportsNative(ref.environmentId);
          const target = { environmentId: ref.environmentId, input: { threadId: ref.threadId } };
          const read = native
            ? Effect.runPromise(
                nativeList.run(registry, target).pipe(
                  Effect.map((records) =>
                    records.map(({ state, ...record }: StoredAgentOutput) => ({
                      output: {
                        ...record,
                        ref,
                        key: JSON.stringify([ref.environmentId, ref.threadId, record.itemId]),
                      },
                      state,
                    })),
                  ),
                ),
              )
            : Effect.runPromise(
                readThread
                  .run(registry, {
                    ...target,
                    input: {
                      ...target.input,
                      fields: ["turnItems"],
                      acceptPrunedOffWindowMessages: true,
                      omitCheckpointFiles: true,
                    },
                  })
                  .pipe(
                    Effect.map(({ turnItems }) =>
                      turnItems.map((item) => ({
                        output: readAgentOutput(ref, item),
                        state: undefined,
                      })),
                    ),
                  ),
              );
          const declarations = await read.catch(() => undefined);
          if (stopped) break;
          if (declarations === undefined) continue;
          scanned.set(key, revision);
          const states = { ...registry.get(statesAtom) };
          let stateChanged = false;
          let added = false;
          for (const { output, state } of declarations) {
            if (output !== undefined && state !== undefined && states[output.key] !== state) {
              states[output.key] = state;
              stateChanged = true;
            }
            if (output === undefined || found.has(output.key)) continue;
            found.set(output.key, output);
            added = true;
            if (previous && (states[output.key] ?? "unread") === "unread") onOutput(output);
          }
          if (stateChanged) registry.set(statesAtom, states);
          if (added) {
            registry.set(
              outputsAtom,
              [...found.values()].sort(
                (a, b) => b.createdAt - a.createdAt || a.key.localeCompare(b.key),
              ),
            );
          }
          if (added || stateChanged) {
            void persist().catch((error: unknown) =>
              Effect.runFork(Effect.logWarning("Could not save agent outputs", error)),
            );
          }
        }
      } while (rescan && !stopped);
      scanning = false;
    };
    void options
      .loadStates()
      .then((raw) => {
        if (stopped) return;
        const stored = decodeStored(raw);
        if (stored._tag === "Some") {
          registry.set(statesAtom, stored.value.states);
          registry.set(outputsAtom, stored.value.outputs);
          for (const output of stored.value.outputs) found.set(output.key, output);
        }
      })
      .catch((error: unknown) =>
        Effect.runFork(Effect.logWarning("Could not load agent outputs", error)),
      )
      .finally(() => {
        if (stopped) return;
        unmount = registry.mount(eligibleThreads);
        unsubscribe = registry.subscribe(eligibleThreads, () => void scan(), { immediate: true });
      });
    return () => {
      stopped = true;
      unsubscribe?.();
      unmount?.();
    };
  }

  const unreadThreadsAtom = Atom.make((get) => {
    const states = get(statesAtom);
    return new Set(
      get(outputsAtom)
        .filter((output) => (states[output.key] ?? "unread") === "unread")
        .map((output) => scopedThreadKey(output.ref)),
    );
  });

  const writableEnvironmentsAtom = Atom.make((get) => {
    const ids = new Set(get(outputsAtom).map((output) => output.ref.environmentId));
    return new Set(
      [...ids].filter(
        (environmentId) =>
          get(options.config(environmentId))?.environment.capabilities.agentOutputs !== true ||
          get(nativeSetState.permissionAtom(environmentId)),
      ),
    );
  });

  return { start, outputsAtom, statesAtom, unreadThreadsAtom, writableEnvironmentsAtom, setState };
}
