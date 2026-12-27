import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
  CommandId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";

import { makeLink } from "../../../../apps/server/testkit/topology/Link.ts";
import type { TopologyEnvironment } from "../../../../apps/server/testkit/topology/Topology.ts";
import { MOBILE_NITRO } from "./firstScreens.ts";
import { startMeasuredClient } from "./measuredClient.ts";

export interface SeededThread {
  readonly id: string;
  /** A recording of the server's replay agent, played once for each turn. */
  readonly recording: string;
  readonly turns: number;
}

const REPLAY = ProviderInstanceId.make("devReplay");
const Descriptor = Schema.Struct({ environmentId: EnvironmentId });

/**
 * Gives `environment` one project with `threads`, made by sending messages as an app does, and
 * returns once each thread has finished or waits for an answer.
 */
export const seed = Effect.fn("DirectConnection.seed")(function* (
  environment: TopologyEnvironment,
  threads: ReadonlyArray<SeededThread>,
) {
  const { environmentId } = yield* HttpClient.get(
    `${environment.origin}/.well-known/t3/environment`,
  ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Descriptor)));
  const { api, headers } = yield* environment.client({});
  const token = headers.authorization.replace("Bearer ", "");
  const projectId = ProjectId.make(`project-${environment.name}`);
  yield* api.projects.mutate({
    headers,
    payload: {
      type: "project.create",
      commandId: CommandId.make(`create-${projectId}`),
      projectId,
      title: environment.name,
      workspaceRoot: environment.workspace,
    },
  });

  yield* Effect.gen(function* () {
    const link = yield* makeLink(Effect.succeed(Number(new URL(environment.origin).port)));
    const { atoms, registry, whenShown } = yield* startMeasuredClient({
      screen: MOBILE_NITRO,
      environments: [{ name: environment.name, environmentId, link, token }],
    });
    // Until its first probe finishes, the replay agent offers only a placeholder model.
    yield* whenShown(
      atoms.server.configValueAtom(environmentId),
      (config) =>
        config?.providers.some(
          ({ instanceId, models }) =>
            instanceId === REPLAY &&
            threads.every(({ recording }) => models.some(({ slug }) => slug === recording)),
        ) === true,
    );
    yield* Effect.forEach(
      threads,
      Effect.fnUntraced(function* ({ id, recording, turns }) {
        const threadId = ThreadId.make(id);
        const modelSelection = { instanceId: REPLAY, model: recording };
        const settings = {
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
        } as const;
        const shellAtom = atoms.threadShells.threadShellAtom({ environmentId, threadId });
        for (let turn = 1; turn <= turns; turn += 1) {
          const lastRunId = registry.get(shellAtom)?.latestRun?.runId;
          yield* atoms.threadCommands.startTurn.run(registry, {
            environmentId,
            input: {
              threadId,
              commandId: CommandId.make(`${id}-turn-${turn}`),
              message: {
                messageId: MessageId.make(`${id}-message-${turn}`),
                role: "user",
                text: `Turn ${turn} of ${id}`,
                attachments: [],
              },
              ...settings,
              ...(turn > 1
                ? {}
                : {
                    bootstrap: {
                      createThread: {
                        projectId,
                        title: id,
                        ...settings,
                        branch: null,
                        worktreePath: null,
                        createdAt: "2026-01-01T00:00:00.000Z",
                      },
                    },
                  }),
            },
          });
          yield* whenShown(
            shellAtom,
            (shell) =>
              shell !== null &&
              shell.latestRun !== null &&
              shell.latestRun.runId !== lastRunId &&
              (shell.waitingRequestKey !== undefined || shell.latestRun.completedAt !== null),
          );
        }
      }),
      { concurrency: "unbounded", discard: true },
    );
  }).pipe(Effect.scoped);
  return { name: environment.name, environment, environmentId, token };
});
