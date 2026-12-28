/**
 * T3's own answers about threads that moved to a linked environment, over replies a case mocks.
 * Every write on the copy left here is refused. T3 lets a few through, such as a stop of background
 * work the move left running, which no case covers.
 */
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as McpInvocationContext from "../../apps/server/src/mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../../apps/server/src/mcp/McpToolAccess.testkit.ts";
import { refuseDepartedThreads, threadNotFound } from "../../apps/server/src/mcp/threadAccess.ts";
import {
  readCopyWithRun,
  readFollowingMoves,
  resolveThreadTargets,
} from "../../apps/server/src/mcp/threadTargets.ts";
import * as ThreadManagementService from "../../apps/server/src/orchestration-v2/ThreadManagementService.ts";

type Input = Readonly<Record<string, unknown>>;

/** Where a thread went, by the id of the copy it left here. */
export const MovedThreads = Schema.Record(
  Schema.String,
  Schema.Struct({ environmentId: EnvironmentId, label: Schema.String, threadId: ThreadId }),
);
export type MovedThreads = typeof MovedThreads.Type;

/** Tools with an `action` read a thread only with one of these. */
const READ_ACTIONS: ReadonlyArray<unknown> = ["list", "read"];

/**
 * Answers a call of the tool `name`, or gives undefined when it names no thread. `ask` is one
 * copy's reply to a call whose thread is an id, with `environmentId` for a copy elsewhere.
 */
export const answerForMovedThreads = Effect.fn("evaluateMcpToolUse.answerForMovedThreads")(
  function* (
    moved: MovedThreads,
    environmentId: EnvironmentId,
    { name, readonly, input }: { name: string; readonly: boolean; input: Input },
    ask: (input: Input) => Effect.Effect<unknown, OrchestratorMcpFailure>,
  ) {
    if (typeof input.threadId !== "string") return undefined;
    const arrivals = new Set<string>(Object.values(moved).map(({ threadId }) => threadId));
    const threads = {
      // Only the copies this case describes: a thread's new id is unknown here.
      getThreadShell: (id: ThreadId) => {
        const destination = moved[id];
        return Effect.succeed(
          arrivals.has(id)
            ? null
            : {
                ...liveThreadShell(id),
                ...(destination === undefined
                  ? {}
                  : {
                      handoff: { state: "departed" as const, handoffId: "handoff", ...destination },
                    }),
              },
        );
      },
    };
    const scope: McpInvocationContext.McpThreadInvocationScope = {
      environmentId,
      requestNamespace: "mcp-tool-use-eval",
      thread: {
        threadId: ThreadId.make("mcp-tool-use-eval"),
        providerSessionId: "mcp-tool-use-eval",
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      },
      client: undefined,
      capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
      issuedAt: 0,
    };
    return yield* Effect.gen(function* () {
      const resolved = yield* resolveThreadTargets(input, true);
      const threadId = ThreadId.make(String(resolved.threadId));
      const target =
        typeof resolved.environmentId === "string" && resolved.environmentId !== environmentId
          ? EnvironmentId.make(resolved.environmentId)
          : undefined;
      if (target === undefined && arrivals.has(threadId)) {
        return yield* threadNotFound(threads, scope, threadId, `Thread ${threadId} was not found.`);
      }
      const { environmentId: _here, ...params } = resolved;
      const read = (at: EnvironmentId | undefined, copy: ThreadId) =>
        ask({ ...params, threadId: copy, ...(at === undefined ? {} : { environmentId: at }) });
      const reads = readonly || name === "t3_thread_read" || READ_ACTIONS.includes(resolved.action);
      if (!reads) {
        if (target === undefined) yield* refuseDepartedThreads(threads, params);
        return yield* read(target, threadId);
      }
      // No case moves a thread twice, so no copy elsewhere has moved on.
      const askWhereMoved = () => Effect.undefined;
      return yield* resolved.runId === undefined
        ? readFollowingMoves(
            target,
            threadId,
            name === "t3_thread_wait" ? "destination-only" : "earlier-copy",
            resolved.cursor !== undefined && resolved.cursor !== "",
            read,
            askWhereMoved,
          )
        : readCopyWithRun(target, threadId, read, askWhereMoved);
    }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provide(Layer.mock(ThreadManagementService.ThreadManagementService)(threads)),
    );
  },
);
