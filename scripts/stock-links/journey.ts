/**
 * What two linked machines do for each other: a person links them, an agent reads, launches and
 * sends over the link, a thread moves with its files, and the link is revoked and made again.
 */
import { AuthSessionId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { pairingCode, STEP_LIMIT, StockCheckError, within } from "../stock-client/servers.ts";
import { git, lentTools, until, type Machine } from "./machine.ts";

/** A link below full access, with what `t3 environment link` gives by default, and one with it. */
export const LINK_LEVELS = ["approval-required", "full-access"] as const;
export type LinkLevel = (typeof LINK_LEVELS)[number];

/** For one step, whose own waits each have `STEP_LIMIT`. It ends what waits without one, such as a client's call. */
const WHOLE_STEP_LIMIT = Duration.minutes(5);

export interface Address {
  /** Part of the names of threads and branches, so letters, digits and hyphens. */
  readonly name: string;
  readonly url: string;
}

const ThreadRow = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  runtimeMode: Schema.String,
});
const ThreadRows = Schema.Struct({ threads: Schema.Array(ThreadRow) });
const Moved = Schema.optional(Schema.Struct({ environmentId: Schema.String, threadId: ThreadId }));
const ThreadPage = Schema.Struct({
  moved: Moved,
  thread: Schema.Struct({
    status: Schema.optional(Schema.String),
    branch: Schema.optional(Schema.NullOr(Schema.String)),
    worktreePath: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  items: Schema.Array(
    Schema.Struct({
      itemId: TurnItemId,
      type: Schema.String,
      text: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
const Launched = Schema.Struct({ threadId: ThreadId, runId: Schema.String });
const Sent = Schema.Struct({ messageId: Schema.String, runId: Schema.String });
const Waited = Schema.Struct({ status: Schema.String, timedOut: Schema.Boolean });
const Proposed = Schema.Struct({ state: Schema.Literals(["proposed", "accepted"]) });

const same = Effect.fn("same")(function* (what: string, found: unknown, expected: unknown) {
  if (found !== expected) {
    return yield* new StockCheckError({
      message: `${what}: expected ${String(expected)}, found ${String(found)}.`,
    });
  }
});

/** The texts of one kind that the machine itself has in one of its threads. */
const textsOf = (machine: Machine, threadId: string, type: string) =>
  machine.tools
    .call("t3_thread_read", { threadId, view: "messages", limit: 100, runLimit: 50 }, ThreadPage)
    .pipe(
      Effect.map(({ items }) =>
        items.filter((item) => item.type === type).map(({ text }) => (text ?? "").trim()),
      ),
    );

const threadsNamed = (machine: Machine, title: string) =>
  machine.tools
    .call("t3_thread_list", { allProjects: true, titleContains: title, limit: 100 }, ThreadRows)
    .pipe(Effect.map(({ threads }) => threads.filter((thread) => thread.title === title)));

const Sessions = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      sessionId: AuthSessionId,
      client: Schema.Struct({ label: Schema.optional(Schema.String) }),
    }),
  ),
);

/** The sessions that links from `from` have on `to`. */
const linkSessions = (from: Machine, to: Machine) =>
  to.server.cli(["auth", "session", "list", "--json"]).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Sessions)),
    Effect.map((sessions) =>
      sessions.filter(({ client }) => client.label === `T3 Code · ${from.server.name}`),
    ),
  );

const link = Effect.fn("link")(function* (
  from: Machine,
  to: Machine,
  address: Address,
  access: LinkLevel,
) {
  const made = yield* from.person.rpc["peerLinks.link"]({
    url: address.url,
    pairingCode: yield* pairingCode(to.server),
    access,
  });
  yield* same("The linked machine", made.environmentId, to.environmentId);
  yield* same("The access of the link", made.access, access);
  const { links } = yield* from.person.rpc["peerLinks.list"]({});
  const listed = links.find(({ environmentId }) => environmentId === to.environmentId);
  yield* same("The status of the link", listed?.status, "reachable");
  // One that a new link replaces has to be gone, or it could go on being used.
  yield* same("Sessions of the link", (yield* linkSessions(from, to)).length, 1);
});

/** An agent's read and a person's: they reach the other machine by different routes. */
const read = Effect.fn("read")(function* (from: Machine, to: Machine) {
  const { items } = yield* from.tools.call(
    "t3_thread_read",
    { environmentId: to.environmentId, threadId: to.homeThreadId },
    ThreadPage,
  );
  const found = items.some(({ text }) => text?.includes("check:lend home"));
  yield* same("The agent reads the first message of a thread there", found, true);
  const first = yield* from.person.rpc["peerLinks.subscribeThread"]({
    environmentId: to.environmentId,
    threadId: ThreadId.make(to.homeThreadId),
  }).pipe(
    Stream.filter((item) => item.kind === "snapshot"),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
  );
  yield* same("The thread a person reads there", first.projection.thread.id, to.homeThreadId);
});

/**
 * Starts a thread there and sends to it, each of them twice with one `clientRequestId` and once with
 * another, and counts on the machine itself what came of it.
 */
const launchAndSend = Effect.fn("launchAndSend")(function* (
  from: Machine,
  to: Machine,
  access: LinkLevel,
  name: string,
) {
  const there = { environmentId: to.environmentId };
  /** Makes one call twice under one key and once under another. */
  const repeated = Effect.fn("repeated")(function* <S extends Schema.Decoder<unknown>>(
    tool: string,
    args: Record<string, unknown>,
    schema: S,
  ) {
    const call = (key: string) =>
      from.tools.call(tool, { ...there, ...args, clientRequestId: `${name}-${key}` }, schema);
    return {
      first: yield* call("one-key"),
      second: yield* call("one-key"),
      other: yield* call("another-key"),
    };
  });
  const finished = Effect.fn("finished")(function* (threadId: string, runId: string) {
    const { status, timedOut } = yield* from.tools.call(
      "t3_thread_wait",
      { ...there, threadId, runId, timeoutMs: 45_000 },
      Waited,
    );
    yield* same("The run there ended in time", timedOut, false);
    yield* same("The run there", status, "completed");
  });

  const launched = yield* repeated(
    "t3_thread_launch",
    { projectId: to.projectId, title: name, message: "check:say launched" },
    Launched,
  );
  const { threadId } = launched.first;
  yield* same("The thread of a repeated launch", launched.second.threadId, threadId);
  yield* finished(threadId, launched.first.runId);
  yield* finished(launched.other.threadId, launched.other.runId);
  const threads = yield* threadsNamed(to, name);
  yield* same("Threads from two launches, one of them repeated", threads.length, 2);
  for (const thread of threads) yield* same("The mode of a launch", thread.runtimeMode, access);

  const message = "check:say sent";
  const sent = yield* repeated("t3_thread_send", { threadId, message }, Sent);
  yield* same("The message of a repeated send", sent.second.messageId, sent.first.messageId);
  yield* finished(threadId, sent.first.runId);
  yield* finished(threadId, sent.other.runId);
  const messages = yield* textsOf(to, threadId, "user_message");
  const replies = yield* textsOf(to, threadId, "assistant_message");
  yield* same(
    "Messages from two sends, one of them repeated",
    messages.filter((text) => text.includes(message)).length,
    2,
  );
  yield* same("Their replies", replies.filter((text) => text === "said sent").length, 2);
});

/** Moves a thread with a commit nobody pushed, an edit and a new file, as its agent asks and a person accepts. */
const move = Effect.fn("move")(function* (
  from: Machine,
  to: Machine,
  access: LinkLevel,
  name: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const thread = yield* from.tools.call(
    "t3_thread_launch",
    {
      projectId: from.projectId,
      title: name,
      message: `check:lend ${name}`,
      workspaceStrategy: { type: "worktree", baseRef: "main", branch: name },
    },
    Launched,
  );
  const own = yield* lentTools(from.agent, name);
  yield* fs.writeFileString(path.join(own.folder, "unpushed.txt"), "committed\n");
  yield* git(own.folder, "add", "unpushed.txt");
  yield* git(own.folder, "commit", `--message=${name}`);
  yield* fs.writeFileString(path.join(own.folder, "edited.txt"), "changed\n");
  yield* fs.writeFileString(path.join(own.folder, "added.txt"), "untracked\n");

  const { state } = yield* own.call(
    "t3_thread_handoff",
    { environmentId: to.environmentId, continuationPrompt: "check:read unpushed-edited-added" },
    Proposed,
  );
  yield* own.giveBack;
  const arrived = yield* state === "accepted"
    ? // This machine moves threads without asking.
      until(
        from.tools
          .call("t3_thread_read", { threadId: thread.threadId }, ThreadPage)
          .pipe(Effect.map(({ moved }) => moved?.threadId)),
      ).pipe(within(STEP_LIMIT, "waiting for the thread to move"))
    : Effect.gen(function* () {
        const idle = yield* from.tools.call(
          "t3_thread_wait",
          { threadId: thread.threadId, runId: thread.runId, timeoutMs: 45_000 },
          Waited,
        );
        yield* same("The turn that asked to move", idle.status, "completed");
        const { items } = yield* from.tools.call(
          "t3_thread_read",
          { threadId: thread.threadId, view: "activity" },
          ThreadPage,
        );
        const request = items.find(({ type }) => type === "handoff_request");
        const moved = yield* from.person.rpc["threadHandoff.start"]({
          threadId: thread.threadId,
          environmentId: to.environmentId,
          projectId: to.projectId,
          turnItemId: request?.itemId,
        });
        if (moved.state !== "departed") {
          return yield* new StockCheckError({ message: `The move is ${moved.state}.` });
        }
        return moved.threadId;
      });

  // Nobody writes to the thread there, so a reply means that it went on by itself.
  const reply = yield* until(
    textsOf(to, arrived, "assistant_message").pipe(
      Effect.map((texts) => texts.find((text) => text.startsWith("read "))),
    ),
  ).pipe(within(STEP_LIMIT, "waiting for the moved thread to go on"));
  yield* same("The files its agent finds there", reply, "read committed, changed, untracked");
  const [row, ...others] = yield* threadsNamed(to, name);
  yield* same("Other threads that arrived", others.length, 0);
  yield* same("The thread that arrived", row?.threadId, arrived);
  yield* same("The mode of the moved thread", row?.runtimeMode, access);
  const page = yield* to.tools.call("t3_thread_read", { threadId: arrived }, ThreadPage);
  yield* same("Its branch", page.thread.branch, name);
  const folder = page.thread.worktreePath ?? "";
  // Both servers are on one computer, so a path of the other one would work here too.
  yield* same(
    `It works in a folder of its own machine (${folder})`,
    path.isAbsolute(folder) &&
      (yield* fs.realPath(folder)).startsWith(`${to.server.baseDir}${path.sep}`),
    true,
  );
  yield* same("Its last commit", yield* git(folder, "log", "-1", "--format=%s"), name);
  yield* same(
    "What is not committed there",
    (yield* git(folder, "status", "--porcelain")).replaceAll(/\s+/g, " "),
    "M edited.txt ?? added.txt",
  );
});

/** Ends the link where its access was given, as a person does in Sharing & access. */
const revoke = Effect.fn("revoke")(function* (from: Machine, to: Machine, address: Address) {
  for (const { sessionId } of yield* linkSessions(from, to)) {
    yield* to.person.api.auth.revokeClient({
      headers: to.person.headers,
      payload: { sessionId },
    });
  }
  /** Only MearCode checks a link when it lists it. */
  const checksLinks = from.server.name === "mearcode";
  const checked = from.person.rpc["peerLinks.list"]({}).pipe(
    Effect.map(
      ({ links }) => links.find(({ environmentId }) => environmentId === to.environmentId)?.check,
    ),
  );
  if (checksLinks) {
    yield* same(
      "What the list says before the link is used again",
      yield* checked,
      address.url.startsWith("https:") ? "refused" : "unverified",
    );
  }
  const refusal = yield* from.tools.refusal("t3_thread_read", {
    environmentId: to.environmentId,
    threadId: to.homeThreadId,
  });
  yield* same(
    `The refusal says that the link is over (${refusal})`,
    refusal.includes("no longer accepts this link"),
    true,
  );
  if (checksLinks) yield* same("What the list says after it", yield* checked, "refused");
});

const unlink = Effect.fn("unlink")(function* (from: Machine, to: Machine) {
  const { removed, endedThere } = yield* from.person.rpc["peerLinks.unlink"]({
    environmentId: to.environmentId,
  });
  yield* same("The link was forgotten", removed, true);
  yield* same("The other machine ended it too", endedThere, true);
  yield* same("Sessions of the link", (yield* linkSessions(from, to)).length, 0);
});

/** Everything that machines linked from `from` to `to` at `address` do, over a link of each level. */
export const useLinks = Effect.fn("useLinks")(function* (
  from: Machine,
  to: Machine,
  address: Address,
) {
  const step = <A, E extends { readonly message: string }, R>(
    name: string,
    effect: Effect.Effect<A, E, R>,
  ) =>
    effect.pipe(
      within(WHOLE_STEP_LIMIT, name),
      Effect.mapError(
        (error) =>
          new StockCheckError({
            message: `The link from ${from.server.name} to ${to.server.name} at the ${address.name} address failed at "${name}": ${error.message}`,
          }),
      ),
    );
  for (const access of LINK_LEVELS) {
    const name = [from.server.name, address.name, access].join("-");
    yield* step(`link with ${access}`, link(from, to, address, access));
    yield* step(`read with ${access}`, read(from, to));
    yield* step(
      `launch and send with ${access}`,
      launchAndSend(from, to, access, `${name}-launched`),
    );
    yield* step(`move with ${access}`, move(from, to, access, `${name}-moved`));
    yield* step(`revoke with ${access}`, revoke(from, to, address));
  }
  yield* step("link again", link(from, to, address, "approval-required"));
  yield* step("read again", read(from, to));
  // An address that is not the link's own is refused for a machine that is linked already.
  yield* step("unlink", unlink(from, to));
});
