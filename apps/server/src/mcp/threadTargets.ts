import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  formatThreadLink,
  hasThreadLinks,
  parseThreadLinkHref,
  replaceThreadLinks,
  type ThreadLink,
  threadLinkCandidates,
} from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";

/** Tool parameters that name a thread. `advertisedJsonSchema.test.ts` fails on one that is not listed. */
export const THREAD_ID_PARAMETERS = ["threadId", "targetThreadId"] as const;

/** The one thread link `value` is, or nothing when it is a plain id or names several threads. */
const linkIn = (value: string): ThreadLink | null => {
  const trimmed = value.trim();
  const whole = /\s/.test(trimmed) ? null : parseThreadLinkHref(trimmed);
  if (whole !== null) return whole;
  if (!hasThreadLinks(value)) return null;
  const found = new Map<string, ThreadLink>();
  replaceThreadLinks(value, (link) => {
    found.set(`${link.environmentId} ${link.threadId}`, link);
    return undefined;
  });
  const [only, ...others] = found.values();
  return only !== undefined && others.length === 0 ? only : null;
};

const localThread = (threadId: ThreadId) =>
  Effect.serviceOption(ThreadManagement.ThreadManagementService).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(null),
        onSome: (threads) =>
          threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null)),
      }),
    ),
    Effect.map((shell) => (shell === null || shell.deletedAt !== null ? null : shell)),
  );

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/**
 * Turns thread links in `params` into ids, and a link to another environment into its
 * `environmentId`. It runs before any access check, so checks see the thread the call acts on.
 * A link carries no access: another environment is reached as `environmentId` reaches it.
 */
export const resolveThreadTargets = Effect.fn("mcp.resolveThreadTargets")(function* (
  params: Readonly<Record<string, unknown>>,
  takesLinkedEnvironment: boolean,
) {
  const links = THREAD_ID_PARAMETERS.flatMap((name) => {
    const value = params[name];
    const link = typeof value === "string" ? linkIn(value) : null;
    return link === null ? [] : [{ name, link }];
  });
  if (links.length === 0) return params;
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const explicit = takesLinkedEnvironment
    ? (params.environmentId as EnvironmentId | undefined)
    : undefined;
  const named = new Set(
    links.flatMap(({ link }) => (link.environmentId === null ? [] : [link.environmentId])),
  );
  if (explicit !== undefined) named.add(explicit);
  const [environmentId = scope.environmentId, ...others] = named;
  if (others.length > 0) {
    return yield* invalid(
      "The thread links and environmentId name different environments, so nothing was done. Pass links to one environment, without another environmentId.",
    );
  }
  const here = environmentId === scope.environmentId;
  if (!here && !takesLinkedEnvironment) {
    return yield* invalid(
      "That link names a thread on another environment, and this tool only acts on this one.",
    );
  }
  const resolved: Record<string, unknown> = { ...params };
  for (const { name, link } of links) {
    let threadId = link.threadId;
    // A custom-scheme link may percent-encode an id that is stored decoded.
    if (here && (yield* localThread(threadId)) === null) {
      for (const candidate of threadLinkCandidates(link, environmentId)) {
        if ((yield* localThread(candidate.threadId)) === null) continue;
        threadId = candidate.threadId;
        break;
      }
    }
    resolved[name] = threadId;
  }
  if (!here) resolved.environmentId = environmentId;
  return resolved;
});

export interface Destination {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly threadId: ThreadId;
}

const destination = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  threadId: ThreadId,
});
// Older peers say where a thread went only in `thread.movedTo`, on a list or read.
const movedResult = Schema.Struct({
  moved: Schema.optional(destination),
  thread: Schema.optional(Schema.Struct({ movedTo: Schema.optional(destination) })),
});
const decodeMovedResult = Schema.decodeUnknownOption(movedResult);

const movedOnFrom = (result: unknown): Destination | undefined => {
  const decoded = Option.getOrUndefined(decodeMovedResult(result));
  return decoded?.moved ?? decoded?.thread?.movedTo;
};

const departedTo = (threadId: ThreadId) =>
  localThread(threadId).pipe(
    Effect.map((shell): Destination | undefined =>
      shell?.handoff?.state === "departed"
        ? {
            environmentId: shell.handoff.environmentId,
            label: shell.handoff.label,
            threadId: shell.handoff.threadId,
          }
        : undefined,
    ),
  );

/**
 * What answers a read of a thread that moved when its destination cannot be read: the copy left
 * behind, or nothing, for a read whose answer that copy would get wrong.
 */
export type MovedReadAnswer = "earlier-copy" | "destination-only";

const isMcpFailure = Schema.is(OrchestratorMcpFailure);

/**
 * A read of `threadId` in `target` (here when undefined), followed to wherever the thread moved.
 * `read` checks each hop as a call naming that environment would be. A linked caller always gets
 * the earlier copy: links here are not its to follow, so its own environment follows `moved`.
 */
export const readFollowingMoves = Effect.fn("mcp.readFollowingMoves")(function* <A, E, R>(
  target: EnvironmentId | undefined,
  threadId: ThreadId,
  answer: MovedReadAnswer,
  read: (target: EnvironmentId | undefined, threadId: ThreadId) => Effect.Effect<A, E, R>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const key = (environmentId: EnvironmentId, id: ThreadId) => `${environmentId} ${id}`;
  const visited = new Set([key(target ?? scope.environmentId, threadId)]);
  let reply: { readonly value: A } | undefined;
  let readAt: Destination | undefined;
  let next = target === undefined ? yield* departedTo(threadId) : undefined;
  if (next === undefined) {
    reply = { value: yield* read(target, threadId) };
    next = movedOnFrom(reply.value);
  }
  let refusal: string | undefined;
  while (next !== undefined && !visited.has(key(next.environmentId, next.threadId))) {
    visited.add(key(next.environmentId, next.threadId));
    const at: Destination = next;
    const environmentId = at.environmentId === scope.environmentId ? undefined : at.environmentId;
    const further = environmentId === undefined ? yield* departedTo(at.threadId) : undefined;
    if (further !== undefined) {
      next = further;
      continue;
    }
    const attempt = yield* Effect.result(read(environmentId, at.threadId));
    if (attempt._tag === "Failure") {
      const failure: unknown = attempt.failure;
      if (answer === "destination-only" && scope.client?.linked !== true) {
        if (!isMcpFailure(failure)) return yield* Effect.fail(attempt.failure);
        return yield* new OrchestratorMcpFailure({
          code: failure.code,
          message: `Thread ${threadId} moved to ${at.label}, which could not be asked about it: ${failure.message} It continues there as ${formatThreadLink(at)}`,
        });
      }
      refusal = failure instanceof Error ? failure.message : String(failure);
      break;
    }
    reply = { value: attempt.success };
    readAt = at;
    next = movedOnFrom(attempt.success);
  }
  reply ??= { value: yield* read(target, threadId) };
  // Somewhere further than what was read is what the agent most needs to hear.
  const unread = next !== undefined && !visited.has(key(next.environmentId, next.threadId));
  const latest = unread || refusal !== undefined ? next : readAt;
  if (latest === undefined) return reply.value;
  const followed = latest === readAt;
  const moved = {
    environmentId: latest.environmentId,
    label: latest.label,
    threadId: latest.threadId,
    followed,
    note: followed
      ? `This thread moved to ${latest.label} and this reply was read there. To act on it, pass its link as the thread: ${formatThreadLink(latest)}`
      : `This thread moved to ${latest.label}. This reply is an earlier copy, which is out of date: it was not read from ${latest.label}${refusal === undefined ? "." : `: ${refusal}`} The thread continues there as ${formatThreadLink(latest)}`,
  };
  return { ...(reply.value as object), moved } as A;
});
