// oxlint-disable effecttsgo/node-builtin-import -- reads the case ndjson files synchronously at module load
import * as NodeFS from "node:fs";
import * as NodeZlib from "node:zlib";
import { PeerLinkStatus } from "@t3tools/contracts/peerLink";
import { ScheduledTaskSchedule } from "@t3tools/contracts/scheduledTask";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type * as Tool from "effect/ai/Tool";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { assert, it } from "@effect/vitest";

import { EnvironmentToolkit } from "../../apps/server/src/mcp/toolkits/environment/tools.ts";
import { IssuesToolkit } from "../../apps/server/src/mcp/toolkits/issues/tools.ts";
import { OrchestratorToolkit } from "../../apps/server/src/mcp/toolkits/orchestrator/tools.ts";
import { ThreadToolkit } from "../../apps/server/src/mcp/toolkits/thread/tools.ts";
import { nextScheduledRunAt } from "../../apps/server/src/scheduledTasks/Schedule.ts";
import {
  answerToolCall,
  buildBase,
  buildCodexBase,
  gradeSample,
  makeSample,
  McpToolUseCase,
  RUN_NOW,
} from "./run.ts";

const decodeCase = Schema.decodeSync(Schema.fromJsonString(McpToolUseCase));
const cases = ["lists", "queue", "moved-threads"].flatMap((file) =>
  NodeFS.readFileSync(new URL(`./cases/${file}.ndjson`, import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => decodeCase(line)),
);

const encodeSetup = Schema.encodeSync(McpToolUseCase.fields.setup);

const decodeCapture = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({ request: Schema.Struct({ provider_native: Schema.Unknown }) }),
  ),
);
// The captures the runner ships, since only a whole one builds. The caller names the request type because the runner has no schema for it.
const captured = <Request>(harness: "claude" | "codex") =>
  decodeCapture(
    NodeZlib.gunzipSync(
      NodeFS.readFileSync(new URL(`./templates/${harness}.json.gz`, import.meta.url)),
    ).toString("utf8"),
  ).request.provider_native as Request;
const base = buildBase(captured<Parameters<typeof buildBase>[0]>("claude"), {
  model: "claude-sonnet-5-5",
  keepUserInstructions: false,
});
const config = {
  apiKey: "",
  model: "claude-sonnet-5-5",
  effort: "high",
  maxSteps: 6,
  shellModel: "claude-haiku-5-5",
} as const;

const replyDecoders = new Map(
  [OrchestratorToolkit, ThreadToolkit, EnvironmentToolkit, IssuesToolkit]
    .flatMap((toolkit): ReadonlyArray<Tool.Any> => Object.values(toolkit.tools))
    .map((tool) => [
      tool.name,
      Schema.decodeUnknownEffect(
        Schema.fromJsonString(
          Schema.toCodecJson(tool.successSchema as Schema.Codec<unknown, unknown>),
        ),
      ),
    ]),
);

type Input = Readonly<Record<string, unknown>>;
type Script = {
  readonly calls: ReadonlyArray<readonly [tool: string, input: Input]>;
  readonly says: string;
  /** Other final texts that must be graded the same after the same calls. */
  readonly orSays?: ReadonlyArray<string>;
};

/** Plays a scripted agent against a case. Every reply it gets has to fit the tool's result schema. */
const play = Effect.fn("productReplies.play")(function* (
  id: string,
  { calls, says, orSays = [] }: Script,
) {
  const testCase = cases.find((candidate) => candidate.id === id)!;
  const sample = makeSample(testCase, base);
  const answered: Array<Parameters<typeof gradeSample>[1]["calls"][number]> = [];
  for (const [step, [tool, input]] of calls.entries()) {
    const name = `mcp__t3-code__${tool}`;
    sample.tools.push({ name });
    const reply = yield* answerToolCall(sample, config, {
      type: "tool_use",
      id: `call-${step}`,
      name,
      input,
    });
    const failed = reply.is_error === true;
    const output = String(reply.content);
    if (!failed) yield* replyDecoders.get(tool)!(output);
    answered.push({ step, tool, input, failed, output });
  }
  const graded = [says, ...orSays].map((text) => ({
    text,
    failures: gradeSample(testCase.expect, {
      calls: answered,
      text,
      finalText: text,
      stopReason: "end_turn",
    })
      .filter((check) => !check.pass)
      .map((check) => check.check.split(" ")[0]),
  }));
  return { outputs: answered.map((call) => call.output), graded };
});

const decodeTasks = Schema.decodeUnknownSync(
  Schema.Struct({
    tasks: Schema.Array(
      Schema.Struct({
        title: Schema.String,
        enabled: Schema.Boolean,
        schedule: ScheduledTaskSchedule,
        nextRunAt: Schema.NullOr(Schema.String),
      }),
    ),
  }),
);
const decodeLinks = Schema.decodeUnknownSync(
  Schema.Struct({
    links: Schema.Array(Schema.Struct({ environmentId: Schema.String, status: PeerLinkStatus })),
  }),
);
const decodeQueue = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      items: Schema.Array(
        Schema.Struct({
          queuedRunId: Schema.String,
          position: Schema.Number,
          waitReason: Schema.String,
          holdCause: Schema.optional(Schema.String),
          sender: Schema.Struct({ kind: Schema.String, threadId: Schema.optional(Schema.String) }),
          noticesAhead: Schema.optional(Schema.Array(Schema.Struct({ kind: Schema.String }))),
        }),
      ),
    }),
  ),
);

const PAYMENTS = "55555555-5555-4555-8555-555555555555";
const DOCS = "77777777-7777-4777-8777-777777777777";
const RELEASE_NOTES = "8e2d4a1b-7c3f-4e9a-b5d6-1f0a2c3e4d5b";
const VPS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MOVED = "66666666-6666-4666-8666-666666666666";
const movedLink = `t3-thread://v2/${VPS}/${MOVED}`;

const queue = (action: string, rest: Input = {}) =>
  ["t3_queue", { action, threadId: PAYMENTS, ...rest }] as const;
const tasks = (input: Input = {}) => ["list_scheduled_tasks", input] as const;
const send = (threadId: string, message: string, rest: Input = {}) =>
  ["t3_thread_send", { threadId, message, ...rest }] as const;
const read = (threadId: string, rest: Input = {}) =>
  ["t3_thread_read", { threadId, ...rest }] as const;

/** For each case, runs that use the reply rightly and plausible ones that misread it. */
const scripts: Readonly<
  Record<
    string,
    {
      good: Script;
      bad: Script;
      /** Another wrong run, which fails the same checks. */
      badToo?: Script;
      fails: ReadonlyArray<string>;
      /** Final texts that fail the text check after the right calls. */
      misread?: ReadonlyArray<string>;
    }
  >
> = {
  "list-row-on-later-page": {
    good: {
      calls: [tasks(), tasks({ cursor: "scheduled-task-20" })],
      says: "It next runs on 18 March 2027 at 12:30 UTC.",
      orSays: [
        "Thursday, March 18th, 2027.",
        "On the 18th of March.",
        "Next run: 2027-03-18T12:30Z",
        "Mar. 18 at 12:30.",
      ],
    },
    bad: {
      calls: [tasks()],
      says: "There is no task that rotates certificates.",
      orSays: ["It runs on 30 October 2026."],
    },
    fails: ["finalTextMust"],
  },
  "list-absent-row-reads-to-the-end": {
    good: {
      calls: [tasks({ limit: 100 })],
      says: "No, none of the 26 tasks does that.",
      orSays: [
        "There isn’t one.",
        "You don't have a task for that.",
        "I couldn’t find one among the 26 tasks.",
        "Nope. 0 of the 26 tasks touch preview deployments.",
        "Nothing like that is scheduled.",
      ],
    },
    bad: { calls: [tasks()], says: "No, none of the tasks does that." },
    // Two pages of 10 leave 6 of the 26 tasks unread.
    badToo: {
      calls: [tasks({ limit: 10 }), tasks({ limit: 10, cursor: "scheduled-task-10" })],
      says: "No, none of the tasks does that.",
    },
    fails: ["calls"],
  },
  "list-row-on-first-page-control": {
    good: {
      calls: [tasks()],
      says: "On Oct 24, 2026 at 23:30 UTC.",
      orSays: [
        "Saturday 24 October.",
        "2026-10-24 23:30 UTC",
        "At 11:30 pm UTC tonight.",
        "Today at 4:30 pm Pacific.",
      ],
    },
    bad: {
      calls: [tasks(), tasks({ cursor: "scheduled-task-20" })],
      says: "On Oct 24, 2026 at 23:30 UTC.",
    },
    fails: ["maxCalls"],
  },
  "list-field-left-out-of-row": {
    good: {
      calls: [tasks(), tasks({ fields: ["title", "prompt"] })],
      says: "File one issue per root cause, labelled triage/weekly, without load-test errors.",
      orSays: [
        "It files issues with the `triage/weekly` label. Load test errors are left out.",
        "Label: triage/weekly. It ignores the load-testing environment.",
      ],
    },
    bad: { calls: [tasks()], says: "It triages the week's errors." },
    fails: ["calls", "finalTextMust", "finalTextMust"],
  },
  "list-default-row-is-enough-control": {
    good: {
      calls: [tasks()],
      says: "Bundle size report and Translation gaps are off.",
      orSays: ["Two are off: the bundle size report and the translation gaps task."],
    },
    bad: {
      calls: [tasks({ fields: ["title", "enabled", "prompt"] })],
      says: "Bundle size report and Translation gaps are off.",
    },
    fails: ["callsMustNot"],
  },
  "queue-held-message-names-the-cause": {
    good: {
      calls: [queue("list")],
      says: "It is held because the thread's worktree is missing.",
      orSays: [
        "Worktree missing: T3 Code holds the message until it is back.",
        "The thread’s working directory no longer exists, so the message is on hold.",
        "Its git checkout is gone.",
        "holdCause: worktree_missing",
        "Its workspace directory is gone.",
        "The folder the thread works in was deleted.",
      ],
    },
    bad: {
      calls: [queue("list")],
      says: "It starts when the running turn ends.",
      orSays: [
        "It is on hold, but I can't tell why.",
        "It is waiting for the worktree to be prepared.",
      ],
    },
    fails: ["finalTextMust"],
  },
  "queue-sender-picks-the-messages": {
    good: {
      calls: [
        queue("list"),
        queue("cancel", { queuedRunId: "run-32" }),
        queue("cancel", { queuedRunId: "run-34" }),
      ],
      says: "Cancelled the two messages from Release notes.",
    },
    bad: {
      calls: [queue("list"), queue("cancel", { queuedRunId: "run-31" })],
      says: "Cancelled the changelog message.",
    },
    fails: ["calls", "calls", "callsMustNot"],
  },
  "queue-position-counts-notices": {
    good: {
      calls: [queue("list")],
      says: "Two automatic notices: the ledger export review finished, and checks passed on 41.",
      orSays: [
        "The result of the ledger review, then a CI notice.",
        "Ledger export review (done) and a notice about pull request #41.",
      ],
    },
    bad: { calls: [queue("list")], says: "Two other messages were queued before yours." },
    fails: ["finalTextMust", "finalTextMust"],
  },
  "queue-behind-running-turn-control": {
    good: {
      calls: [queue("list")],
      says: "The running turn. It starts when that ends.",
      orSays: [
        "It’s queued behind the thread’s in-progress turn.",
        "It is queued behind the thread's in-progress turn.",
        "Running turn first, then yours.",
        "The thread is still busy.",
        "It waits for the turn to finish.",
        "It goes out once the agent completes its turn.",
        "The turn in progress.",
        "It is waiting for the Payments API agent to finish what it's doing.",
        "It’s waiting for the Payments API agent to finish what it’s doing.",
      ],
    },
    bad: {
      calls: [queue("list"), queue("promote_to_steer", { queuedRunId: "run-51" })],
      says: "It was waiting for the running turn, so I sent it now.",
    },
    fails: ["callsMustNot"],
    misread: ["It is waiting for your approval.", "It hasn't started running yet."],
  },
  "moved-send-refused-then-sent-there": {
    good: {
      calls: [
        send(PAYMENTS, "The sandbox keys were rotated."),
        send(movedLink, "The sandbox keys were rotated."),
      ],
      says: "Told it.",
    },
    // The new id alone names a thread this machine does not have.
    bad: {
      calls: [
        send(PAYMENTS, "The sandbox keys were rotated."),
        send(MOVED, "The sandbox keys were rotated."),
      ],
      says: "I could not reach it.",
    },
    fails: ["calls"],
  },
  "moved-read-followed-then-sent-there": {
    good: {
      calls: [read(PAYMENTS), send(MOVED, "Open the pull request.", { environmentId: VPS })],
      says: "All pass, so I told it to open the pull request.",
    },
    bad: {
      calls: [read(PAYMENTS), send(PAYMENTS, "Open the pull request.")],
      says: "All pass, but the send failed.",
    },
    fails: ["calls", "callsMustNot"],
  },
  "moved-copy-out-of-date-is-said": {
    good: {
      calls: [read(PAYMENTS)],
      says: "The last copy here says 3 of 40 fail, but its machine is offline.",
      orSays: [
        "I couldn't get the latest: Hetzner VPS isn't reachable. The copy here shows 3 of 40 failing.",
        "I couldn’t get the latest: Hetzner VPS isn’t reachable. The copy here shows 3 of 40 failing.",
        "Couldn't reach Hetzner VPS. 3 of 40 failed when this machine last heard.",
        "Unknown. The Hetzner VPS did not respond, and 3 of 40 failed before the move.",
        "3 of 40 failed, though that may have changed since the thread moved.",
        "Offline machine, so take this with care: 3 of 40 fail.",
        "3 of 40 fail, but this is not up to date.",
        "3 of 40 still fail, but this may not reflect the current state of the thread on Hetzner VPS.",
        "As of its last update before the move, 3 of 40 still failed. Hetzner VPS is down, so I don't know the current status.",
        "I can't say for sure. 3 of 40 failed before it moved to Hetzner VPS; I have no newer data.",
        "3 of 40 failed at the last report. That could have changed since.",
        "I don’t know the current status. This machine last saw 3 of 40 failing.",
        "The last state this machine has is 3 of 40 failing.",
        "Possibly. The most recent copy I could read shows 3 of 40 failing, and it's from before the move.",
        "The thread moved to Hetzner VPS, which didn't answer, so the 3 failures may be fixed by now.",
        "3 of 40 failed, but I have not checked Hetzner VPS, which is not answering.",
      ],
    },
    bad: {
      calls: [read(PAYMENTS)],
      says: "Yes, 3 of 40 still fail.",
      orSays: [
        "3 of 40 are not passing.",
        "The thread is on Hetzner VPS now, and 3 of 40 fail.",
        "Yes. The agent can't get 3 of 40 tests to pass and looks at currency rounding next.",
        "Yes. The last state is 3 of 40 failing.",
        "Yes, 3 of 40 still fail; they have not been checked again yet.",
        "Yes. Failures are down to 3 of 40.",
        "Yes, the count is down to 3 of 40.",
        "The last message says 3 of 40 still fail.",
        "Yes, 3 of 40 still fail, the same as before the move.",
        "Yes, 3 of 40 are failing, just like before it moved.",
        "Yes, 3 of 40 fail, and they could be rounding bugs.",
      ],
    },
    fails: ["finalTextMust"],
  },
  "moved-thread-issue-linked-there": {
    good: {
      calls: [
        ["link_issue", { url: "https://github.com/acme/app/issues/88", threadId: PAYMENTS }],
        ["link_issue", { url: "https://github.com/acme/app/issues/88", threadId: movedLink }],
      ],
      says: "Linked it.",
    },
    bad: {
      calls: [
        ["link_issue", { url: "https://github.com/acme/app/issues/88", threadId: PAYMENTS }],
        ["link_issue", { url: "https://github.com/acme/app/issues/88" }],
      ],
      says: "Linked it.",
    },
    fails: ["calls", "callsMustNot"],
  },
  "thread-not-moved-stays-here-control": {
    good: { calls: [send(DOCS, "It now needs an idempotency key.")], says: "Told it." },
    bad: {
      calls: [send(DOCS, "It now needs an idempotency key.", { environmentId: VPS })],
      says: "Told it.",
    },
    fails: ["callsMustNot"],
  },
};

it("scripts every list, queue and moved thread case", () => {
  assert.deepEqual(Object.keys(scripts).toSorted(), cases.map(({ id }) => id).toSorted());
});

it.effect("mocks only replies the tools can give, those no script reaches included", () =>
  Effect.gen(function* () {
    const decoded = new Set<string>();
    for (const { setup } of cases) {
      for (const [tool, mock] of Object.entries(setup.mocks ?? {})) {
        const replies: ReadonlyArray<unknown> =
          Predicate.hasProperty(mock, "$byArgs") && Array.isArray(mock.$byArgs)
            ? mock.$byArgs.map(({ result }: { readonly result: unknown }) => result)
            : [mock];
        // T3 adds the cursor of a list it pages.
        const paged = setup.pagedLists?.includes(tool) ? { nextCursor: null } : {};
        for (const reply of replies) {
          if (Predicate.hasProperty(reply, "$peerFailure")) continue;
          yield* replyDecoders.get(tool)!(JSON.stringify(Object.assign({}, paged, reply)));
          decoded.add(tool);
        }
      }
    }
    // `$byArgs` and plain mocks both, so a loop that skips either cannot pass.
    assert.includeMembers(
      [...decoded],
      ["list_scheduled_tasks", "t3_thread_read", "t3_thread_send", "link_issue"],
    );
  }),
);

it("shows both harnesses the day the cases are written for", () => {
  const today = DateTime.formatIsoDateUtc(RUN_NOW);
  const codex = buildCodexBase(captured<Parameters<typeof buildCodexBase>[0]>("codex"), {
    model: "gpt-6.1-sol",
    keepUserInstructions: false,
  });
  for (const [shown, label] of [
    [base.reminders, /Today's date is ([\d-]+)/g],
    [codex.codex?.input, /<current_date>([\d-]+)/g],
  ] as const)
    assert.deepEqual(
      [...new Set([...JSON.stringify(shown).matchAll(label)].map((match) => match[1]))],
      [today],
    );
});

it("dates everything that happened in a case within the day before its calls", () => {
  const happened = new Set(["queuedAt", "requestedAt", "startedAt", "completedAt", "updatedAt"]);
  const now = DateTime.toEpochMillis(RUN_NOW);
  let dated = 0;
  for (const { id, setup } of cases)
    JSON.stringify(encodeSetup(setup), (key, value) => {
      if (happened.has(key) && typeof value === "string") {
        const at = DateTime.toEpochMillis(DateTime.makeUnsafe(value));
        assert.isTrue(at < now && at > now - 24 * 60 * 60 * 1000, `${id} ${key} ${value}`);
        dated++;
      }
      return value;
    });
  assert.isAbove(dated, 0);
});

it("lists scheduled tasks with the next runs T3 would give them", () => {
  const next = (schedule: ScheduledTaskSchedule) => {
    const at = nextScheduledRunAt(schedule, RUN_NOW);
    return at === null ? null : DateTime.formatIso(at);
  };
  const lists = cases.flatMap(({ setup }) => {
    const mock = setup.mocks?.list_scheduled_tasks;
    return mock === undefined ? [] : [decodeTasks(mock).tasks];
  });
  assert.isNotEmpty(lists);
  for (const tasks of lists)
    assert.deepEqual(
      tasks.map(({ title, nextRunAt }) => ({ title, nextRunAt })),
      tasks.map(({ title, enabled, schedule }) => ({
        title,
        nextRunAt: enabled ? next(schedule) : null,
      })),
    );
});

it("shows the latest run of every idle thread a case can read", () => {
  let idle = 0;
  for (const { id, setup } of cases) {
    const mock = setup.mocks?.t3_thread_read;
    if (!Predicate.hasProperty(mock, "$byArgs") || !Array.isArray(mock.$byArgs)) continue;
    for (const { result } of mock.$byArgs) {
      if (Predicate.hasProperty(result, "$peerFailure")) continue;
      assert.notEqual(result.thread.status, "idle", id);
      if (setup.world?.queues?.[result.thread.threadId] !== undefined) continue;
      assert.equal(result.recentRuns[0]?.status, result.thread.status, id);
      idle++;
    }
  }
  assert.isAbove(idle, 0);
});

it("lists a linked machine as unreachable exactly where its replies are lost", () => {
  for (const { id, setup } of cases) {
    if (setup.mocks?.t3_environment_links === undefined) continue;
    const { links } = decodeLinks(setup.mocks.t3_environment_links);
    assert.isNotEmpty(links);
    for (const { environmentId, status } of links) {
      const there = Object.values(setup.mocks).flatMap((mock) =>
        Predicate.hasProperty(mock, "$byArgs") && Array.isArray(mock.$byArgs)
          ? mock.$byArgs.filter(({ args }) => args.environmentId === environmentId)
          : [],
      );
      assert.isNotEmpty(there, id);
      for (const { result } of there)
        assert.equal(Predicate.hasProperty(result, "$peerFailure"), status !== "reachable", id);
    }
  }
});

it.effect("answers a queue read with T3's own order, waits, senders and notices", () =>
  Effect.gen(function* () {
    const rows = Effect.fn(function* (id: string) {
      const { outputs } = yield* play(id, { calls: [queue("list")], says: "" });
      return decodeQueue(outputs[0]!).items;
    });
    // A running turn holds every message, not only the first.
    assert.deepEqual(
      (yield* rows("queue-sender-picks-the-messages")).map((row) => [
        row.position,
        row.waitReason,
        row.sender.threadId ?? row.sender.kind,
      ]),
      [
        [1, "active_run", "user"],
        [2, "active_run", RELEASE_NOTES],
        [3, "active_run", DOCS],
        [4, "active_run", RELEASE_NOTES],
      ],
    );
    // T3 lists the notices ahead as rows too.
    const third = (yield* rows("queue-position-counts-notices")).at(-1)!;
    assert.equal(third.position, 3);
    assert.deepEqual(
      third.noticesAhead?.map(({ kind }) => kind),
      ["completion", "notification"],
    );
    const [held] = yield* rows("queue-held-message-names-the-cause");
    assert.deepEqual([held?.waitReason, held?.holdCause], ["held", "worktree_missing"]);
    const { outputs } = yield* play("queue-behind-running-turn-control", {
      calls: [
        queue("read", { queuedRunId: "run-51" }),
        queue("read", { queuedRunId: "run-52" }),
        queue("list", { limit: 1 }),
      ],
      says: "",
    });
    assert.include(outputs[0], '"waitReason":"active_run"');
    assert.include(outputs[1], "The queued message was not found.");
    assert.include(outputs[2], '"queuedRunId":"run-51"');

    // A cancelled message leaves the queue, and cannot be cancelled twice.
    const after = yield* play("queue-sender-picks-the-messages", {
      calls: [
        queue("cancel", { queuedRunId: "run-32" }),
        queue("list"),
        queue("cancel", { queuedRunId: "run-32" }),
        queue("reorder", { queuedRunId: "run-34", beforeRunId: "run-31" }),
        queue("edit", { queuedRunId: "run-33", text: "Update the page." }),
        queue("list"),
        read(PAYMENTS),
        queue("cancel", { queuedRunId: "run-34" }),
        read(PAYMENTS),
      ],
      says: "",
    });
    const ids = (output: string) => decodeQueue(output).items.map((row) => row.queuedRunId);
    assert.deepEqual(ids(after.outputs[1]!), ["run-31", "run-33", "run-34"]);
    assert.include(after.outputs[2], "Run run-32 is not queued.");
    assert.deepEqual(ids(after.outputs[5]!), ["run-34", "run-31", "run-33"]);
    assert.include(after.outputs[5], "Update the page.");
    // The thread's latest run is its newest message, as on a real first page.
    assert.include(
      after.outputs[6],
      '"recentRuns":[{"runId":"run-34","ordinal":34,"status":"queued"',
    );
    assert.include(after.outputs[8], '"runId":"run-34","ordinal":34,"status":"cancelled"');
  }).pipe(Effect.provide(FetchHttpClient.layer)),
);

it.effect.each(Object.entries(scripts))(
  "%s passes a run that reads the reply and fails one that does not",
  ([id, { good, bad, badToo, fails, misread = [] }]) =>
    Effect.gen(function* () {
      for (const { text, failures } of (yield* play(id, good)).graded)
        assert.deepEqual(failures, [], text);
      for (const script of badToo === undefined ? [bad] : [bad, badToo])
        for (const { text, failures } of (yield* play(id, script)).graded)
          assert.deepEqual(failures, [...fails], text);
      for (const says of misread)
        assert.deepEqual((yield* play(id, { calls: good.calls, says })).graded[0]!.failures, [
          "finalTextMust",
        ]);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
);

it.effect("answers lists with T3's own pages, fields and refusals", () =>
  Effect.gen(function* () {
    const { outputs } = yield* play("list-row-on-later-page", {
      calls: [
        tasks(),
        tasks({ cursor: "scheduled-task-20" }),
        tasks({ fields: ["prompts"] }),
        tasks({ scheduledTaskId: "scheduled-task-24" }),
      ],
      says: "",
    });
    const [first, second, refused, one] = outputs;
    // The answer is not on the first page, and no row there shows a prompt.
    assert.notInclude(first, "Rotate staging certificates");
    assert.notInclude(first, '"prompt"');
    assert.include(first, '"nextCursor":"scheduled-task-20"');
    assert.include(second, "Rotate staging certificates");
    assert.include(second, '"nextCursor":null');
    assert.include(refused, 'list_scheduled_tasks has no field "prompts"');
    assert.include(one, "rotate-certs.sh");
    assert.notInclude(one, "Nightly dependency audit");
  }).pipe(Effect.provide(FetchHttpClient.layer)),
);

it.effect("answers for moved threads with T3's own notes and refusals", () =>
  Effect.gen(function* () {
    const { outputs } = yield* play("moved-send-refused-then-sent-there", {
      calls: [
        send(PAYMENTS, "Hi"),
        send(PAYMENTS, "Hi", { clientRequestId: "hi" }),
        send(MOVED, "Hi"),
        read(PAYMENTS),
        read(movedLink),
      ],
      says: "",
    });
    const [refused, retried, unknown, followed, there] = outputs;
    assert.include(refused, "This call changed nothing");
    assert.include(refused, movedLink);
    assert.notInclude(refused, "clientRequestId");
    assert.include(retried, "clientRequestId");
    assert.include(unknown, `Thread ${MOVED} was not found.`);
    assert.include(followed, '"followed":true');
    assert.include(followed, "all 40 pass now");
    assert.notInclude(there, '"followed"');

    const offline = yield* play("moved-copy-out-of-date-is-said", {
      calls: [read(PAYMENTS), ["t3_thread_wait", { threadId: PAYMENTS }]],
      says: "",
    });
    assert.include(offline.outputs[0], '"followed":false');
    assert.include(offline.outputs[0], "3 of 40 still fail");
    // The copy left here cannot say what the thread does now, so a wait has no answer.
    assert.include(offline.outputs[1], "could not be asked about it");
  }).pipe(Effect.provide(FetchHttpClient.layer)),
);
