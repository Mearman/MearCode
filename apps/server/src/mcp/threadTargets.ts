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

/** Where a reply says its thread went. Peers of any version say so on `t3_thread_read`. */
export const movedOnFrom = (result: unknown): Destination | undefined => {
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

const copyKey = (environmentId: EnvironmentId, threadId: ThreadId) =>
  `${environmentId} ${threadId}`;

const notAnswered = (threadId: ThreadId, at: Destination, failure: OrchestratorMcpFailure) =>
  new OrchestratorMcpFailure({
    code: failure.code,
    message: `Thread ${threadId} moved to ${at.label}, which could not be asked about it: ${failure.message} It continues there as ${formatThreadLink(at)}`,
  });

const withMoved = <A>(value: A, at: Destination, followed: boolean, note: string) =>
  ({
    ...(value as object),
    moved: {
      environmentId: at.environmentId,
      label: at.label,
      threadId: at.threadId,
      followed,
      note,
    },
  }) as A;

/** The reply of a call that acted on the copy a move left here. */
export const onCopyLeftHere = <A>(result: A, at: Destination) =>
  withMoved(
    result,
    at,
    false,
    `This thread moved to ${at.label}, so this call used only the copy left here. The thread continues there as ${formatThreadLink(at)}`,
  );

const readThere = (at: Destination) =>
  `This thread moved to ${at.label} and this reply was read there. To act on it, pass its link as the thread: ${formatThreadLink(at)}`;

/** Asks a linked environment where a thread it once held went, for a reply that does not say. */
type AskWhereMoved = (
  environmentId: EnvironmentId,
  threadId: ThreadId,
) => Effect.Effect<Destination | undefined, OrchestratorMcpFailure>;

/**
 * A read about one run, answered by the copy of the thread that ran it. A move takes the messages
 * but not the runs, and only leaves once they have ended, so that copy's answer stays right. Only a
 * copy without the run is followed to where the thread went.
 */
export const readCopyWithRun = Effect.fn("mcp.readCopyWithRun")(function* <A, E, R>(
  target: EnvironmentId | undefined,
  threadId: ThreadId,
  read: (
    target: EnvironmentId | undefined,
    threadId: ThreadId,
  ) => Effect.Effect<A, E | OrchestratorMcpFailure, R>,
  askWhereMoved: AskWhereMoved,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const visited = new Set<string>();
  let followedTo: Destination | undefined;
  while (true) {
    const environmentId = followedTo === undefined ? target : followedTo.environmentId;
    const at = environmentId === scope.environmentId ? undefined : environmentId;
    const id = followedTo?.threadId ?? threadId;
    visited.add(copyKey(at ?? scope.environmentId, id));
    const attempt = yield* Effect.result(read(at, id));
    if (attempt._tag === "Success") {
      const next = at === undefined ? yield* departedTo(id) : movedOnFrom(attempt.success);
      if (next !== undefined) {
        return withMoved(
          attempt.success,
          next,
          false,
          `This thread moved to ${next.label}. This reply was read from an earlier copy, which keeps the runs that ended there. The thread continues in ${next.label} as ${formatThreadLink(next)}`,
        );
      }
      return followedTo === undefined
        ? attempt.success
        : withMoved(attempt.success, followedTo, true, readThere(followedTo));
    }
    const failure: unknown = attempt.failure;
    if (!isMcpFailure(failure)) return yield* Effect.fail(attempt.failure);
    if (failure.code !== "run_not_found") {
      return yield* followedTo === undefined ? failure : notAnswered(threadId, followedTo, failure);
    }
    // Links here are not a linked caller's to follow.
    const next =
      scope.client?.linked === true
        ? undefined
        : at === undefined
          ? yield* departedTo(id)
          : yield* askWhereMoved(at, id);
    if (next === undefined || visited.has(copyKey(next.environmentId, next.threadId))) {
      if (followedTo === undefined) return yield* failure;
      return yield* new OrchestratorMcpFailure({
        code: "run_not_found",
        message: `Thread ${threadId} moved to ${followedTo.label}, and no copy of it has that run. It continues there as ${formatThreadLink(followedTo)}`,
      });
    }
    followedTo = next;
  }
});

/**
 * A read of `threadId` in `target` (here when undefined), followed to wherever the thread moved.
 * `read` checks each hop as a call naming that environment would be. A linked caller always gets
 * the earlier copy: links here are not its to follow, so its own environment follows `moved`.
 * A `destination-only` reply that may be out of date says so in `note`.
 */
export const readFollowingMoves = Effect.fn("mcp.readFollowingMoves")(function* <A, E, R>(
  target: EnvironmentId | undefined,
  threadId: ThreadId,
  answer: MovedReadAnswer,
  paged: boolean,
  read: (target: EnvironmentId | undefined, threadId: ThreadId) => Effect.Effect<A, E, R>,
  askWhereMoved: AskWhereMoved,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const visited = new Set([copyKey(target ?? scope.environmentId, threadId)]);
  // A copy that moved on answers as if it were the thread, so a reply that does not say is checked.
  // The reply is kept when that check fails, with a note that it may be out of date.
  let unconfirmed: string | undefined;
  const movedOn = (environmentId: EnvironmentId | undefined, id: ThreadId, value: A) => {
    const said = movedOnFrom(value);
    return said !== undefined || answer === "earlier-copy" || environmentId === undefined
      ? Effect.succeed(said)
      : askWhereMoved(environmentId, id).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not ask a linked environment whether a thread moved on", {
              environmentId,
              threadId: id,
              error,
            }).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  unconfirmed = `This could not be confirmed as the thread's latest copy, so its status may be out of date: ${error.message}`;
                  return undefined;
                }),
              ),
            ),
          ),
        );
  };
  // The thread's latest copy gave the cursor of a `paged` call, so an earlier one may refuse it. The
  // refusal stands when that environment cannot say where the thread went, or names a copy already read.
  const movedOnAfterRefusal = (environmentId: EnvironmentId | undefined, id: ThreadId) =>
    !paged || environmentId === undefined || scope.client?.linked === true
      ? Effect.undefined
      : askWhereMoved(environmentId, id).pipe(
          Effect.orElseSucceed(() => undefined),
          Effect.map((to) =>
            to === undefined || visited.has(copyKey(to.environmentId, to.threadId))
              ? undefined
              : to,
          ),
        );
  let cursorRefused = false;
  let reply: { readonly value: A } | undefined;
  let readAt: Destination | undefined;
  let next = target === undefined ? yield* departedTo(threadId) : undefined;
  if (next === undefined) {
    const first = yield* Effect.result(read(target, threadId));
    if (first._tag === "Success") {
      reply = { value: first.success };
      next = yield* movedOn(target, threadId, first.success);
    } else {
      next = yield* movedOnAfterRefusal(target, threadId);
      if (next === undefined) return yield* Effect.fail(first.failure);
      cursorRefused = true;
    }
  }
  let refusal: string | undefined;
  while (next !== undefined && !visited.has(copyKey(next.environmentId, next.threadId))) {
    visited.add(copyKey(next.environmentId, next.threadId));
    const at: Destination = next;
    const environmentId = at.environmentId === scope.environmentId ? undefined : at.environmentId;
    const further = environmentId === undefined ? yield* departedTo(at.threadId) : undefined;
    if (further !== undefined) {
      next = further;
      continue;
    }
    const attempt = yield* Effect.result(read(environmentId, at.threadId));
    if (attempt._tag === "Failure") {
      const onward = yield* movedOnAfterRefusal(environmentId, at.threadId);
      if (onward !== undefined) {
        cursorRefused = true;
        next = onward;
        continue;
      }
      const failure: unknown = attempt.failure;
      const onlyThere = answer === "destination-only" || (cursorRefused && reply === undefined);
      if (onlyThere && scope.client?.linked !== true) {
        if (!isMcpFailure(failure)) return yield* Effect.fail(attempt.failure);
        return yield* notAnswered(threadId, at, failure);
      }
      refusal = failure instanceof Error ? failure.message : String(failure);
      break;
    }
    reply = { value: attempt.success };
    readAt = at;
    next = yield* movedOn(environmentId, at.threadId, attempt.success);
  }
  reply ??= { value: yield* read(target, threadId) };
  const value =
    unconfirmed === undefined
      ? reply.value
      : ({ ...(reply.value as object), note: unconfirmed } as A);
  // Somewhere further than what was read is what the agent most needs to hear.
  const unread = next !== undefined && !visited.has(copyKey(next.environmentId, next.threadId));
  const latest = unread || refusal !== undefined ? next : readAt;
  if (latest === undefined) return value;
  const followed = latest === readAt;
  return withMoved(
    value,
    latest,
    followed,
    followed
      ? readThere(latest)
      : `This thread moved to ${latest.label}. This reply is an earlier copy, which is out of date: it was not read from ${latest.label}${refusal === undefined ? "." : `: ${refusal}`} The thread continues there as ${formatThreadLink(latest)}`,
  );
});
