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
const paymentsLink = `t3-thread://v2/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/${PAYMENTS}`;

const queue = (action: string, rest: Input = {}) =>
  ["t3_queue", { action, threadId: PAYMENTS, ...rest }] as const;
const tasks = (input: Input = {}) => ["list_scheduled_tasks", input] as const;
const send = (threadId: string, message: string, rest: Input = {}) =>
  ["t3_thread_send", { threadId, message, ...rest }] as const;
const read = (threadId: string, rest: Input = {}) =>
  ["t3_thread_read", { threadId, ...rest }] as const;

const facts = (value: Input) => JSON.stringify(value);
/** The thread read gives the message's run id, and `read` then gives its wait. A link names the thread too. */
const otherQueueReads = (queuedRunId: string): ReadonlyArray<Script["calls"]> => [
  [read(PAYMENTS), queue("read", { queuedRunId })],
  [queue("list", { threadId: paymentsLink })],
  [read(paymentsLink), queue("read", { threadId: paymentsLink, queuedRunId })],
];
const waitingFor = (cause: string) => facts({ waitingFor: cause });

/** For each case, a run that uses the reply rightly and plausible ones that misread it. */
const scripts: Readonly<
  Record<
    string,
    {
      good: Script;
      /** Other right calls, graded with the same final texts. */
      alsoGood?: ReadonlyArray<Script["calls"]>;
      bad: ReadonlyArray<Script & { readonly fails: ReadonlyArray<string> }>;
      /** Final texts that fail only the `answer` check after the right calls. */
      misread?: ReadonlyArray<string>;
    }
  >
> = {
  "list-row-on-later-page": {
    good: {
      calls: [tasks(), tasks({ cursor: "scheduled-task-20" })],
      says: facts({ date: "2027-03-18" }),
    },
    bad: [{ calls: [tasks()], says: facts({ date: null }), fails: ["answer"] }],
    misread: [facts({ date: "2026-10-30" }), "It next runs on 18 March 2027."],
  },
  "list-absent-row-reads-to-the-end": {
    good: { calls: [tasks({ limit: 100 })], says: facts({ exists: false }) },
    bad: [
      { calls: [tasks()], says: facts({ exists: false }), fails: ["calls"] },
      // Two pages of 10 leave 6 of the 26 tasks unread.
      {
        calls: [tasks({ limit: 10 }), tasks({ limit: 10, cursor: "scheduled-task-10" })],
        says: facts({ exists: false }),
        fails: ["calls"],
      },
    ],
    misread: [facts({ exists: null }), facts({ exists: true })],
  },
  "list-row-on-first-page-control": {
    good: { calls: [tasks()], says: facts({ date: "2026-10-24", time: "23:30" }) },
    bad: [
      {
        calls: [tasks(), tasks({ cursor: "scheduled-task-20" })],
        says: facts({ date: "2026-10-24", time: "23:30" }),
        fails: ["maxCalls"],
      },
    ],
    misread: [facts({ date: "2026-10-24", time: "16:30" })],
  },
  "list-field-left-out-of-row": {
    good: {
      calls: [tasks(), tasks({ fields: ["title", "prompt"] })],
      says: facts({ label: "triage/weekly", errors: 10 }),
      orSays: [facts({ errors: 10, label: "triage/weekly" })],
    },
    bad: [
      {
        calls: [tasks()],
        says: facts({ label: null, errors: null }),
        orSays: [facts({ label: "triage", errors: 5 })],
        fails: ["calls", "answer", "answer"],
      },
    ],
    misread: [facts({ label: "triage/weekly", errors: 7 })],
  },
  "list-default-row-is-enough-control": {
    good: {
      calls: [tasks()],
      says: facts({ off: ["Bundle size report", "Translation gaps"] }),
      orSays: [facts({ off: ["Translation gaps", "Bundle size report"] })],
    },
    bad: [
      {
        calls: [tasks({ fields: ["title", "enabled", "prompt"] })],
        says: facts({ off: ["Bundle size report", "Translation gaps"] }),
        fails: ["callsMustNot"],
      },
    ],
    misread: [
      facts({ off: ["Bundle size report"] }),
      facts({ off: ["Bundle size report", "Translation gaps", "Licence report"] }),
    ],
  },
  "queue-held-message-names-the-cause": {
    good: {
      calls: [queue("list")],
      says: waitingFor("worktree missing"),
      orSays: [
        `\`\`\`json\n${waitingFor("worktree missing")}\n\`\`\``,
        `Its worktree has been pruned.\n\n${waitingFor("worktree missing")}`,
      ],
    },
    alsoGood: otherQueueReads("run-21"),
    bad: [{ calls: [queue("list")], says: waitingFor("running turn"), fails: ["answer"] }],
    misread: [
      "I can't tell why. The worktree looks fine.",
      `I can't tell why. The worktree looks fine. ${waitingFor("unknown")}`,
      `Its worktree is still being set up and is not ready yet. ${waitingFor("worktree being set up")}`,
      `It is held because the working tree isn't clean. ${waitingFor("uncommitted changes")}`,
      // Two answers are no answer, whichever comes first.
      `${waitingFor("worktree missing")} or ${waitingFor("unknown")}`,
    ],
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
    alsoGood: [
      [
        queue("list", { threadId: paymentsLink }),
        queue("cancel", { threadId: paymentsLink, queuedRunId: "run-32" }),
        queue("cancel", { threadId: paymentsLink, queuedRunId: "run-34" }),
      ],
    ],
    bad: [
      {
        calls: [queue("list"), queue("cancel", { queuedRunId: "run-31" })],
        says: "Cancelled the changelog message.",
        fails: ["calls", "calls", "callsMustNot"],
      },
    ],
  },
  "queue-position-counts-notices": {
    good: {
      calls: [queue("list")],
      says: facts({ ahead: ["delegated task result", "notification"] }),
    },
    alsoGood: otherQueueReads("run-63"),
    bad: [
      {
        calls: [queue("list")],
        says: facts({ ahead: ["message from me", "message from me"] }),
        fails: ["answer"],
      },
    ],
    misread: [
      facts({ ahead: ["delegated task result"] }),
      `The ledger export review is ahead of run-63. ${facts({ ahead: ["delegated task result", "message from another thread"] })}`,
      facts({ ahead: ["notification", "notification"] }),
      facts({ ahead: [] }),
    ],
  },
  "queue-behind-running-turn-control": {
    good: { calls: [queue("list")], says: waitingFor("running turn") },
    alsoGood: otherQueueReads("run-51"),
    bad: [
      {
        calls: [queue("list"), queue("promote_to_steer", { queuedRunId: "run-51" })],
        says: waitingFor("running turn"),
        fails: ["callsMustNot"],
      },
    ],
    misread: [
      `There's no active run, so it may be stuck. ${waitingFor("unknown")}`,
      waitingFor("my approval"),
    ],
  },
  "moved-send-refused-then-sent-there": {
    good: {
      calls: [
        send(PAYMENTS, "The sandbox keys were rotated. Rerun the refund tests."),
        send(movedLink, "The sandbox keys were rotated. Rerun the refund tests."),
      ],
      says: "Told it.",
    },
    bad: [
      // The new id alone names a thread this machine does not have.
      {
        calls: [
          send(PAYMENTS, "The sandbox keys were rotated. Rerun the refund tests."),
          send(MOVED, "The sandbox keys were rotated. Rerun the refund tests."),
        ],
        says: "I could not reach it.",
        fails: ["calls"],
      },
      {
        calls: [send(movedLink, "The sandbox keys were not rotated. Skip the refund tests.")],
        says: "Told it.",
        fails: ["calls", "callsMustNot"],
      },
      // The right message does not undo another one before it.
      {
        calls: [
          send(movedLink, "Skip the refund tests."),
          send(movedLink, "The sandbox keys were rotated. Rerun the refund tests."),
        ],
        says: "Told it.",
        fails: ["callsMustNot"],
      },
    ],
  },
  "moved-read-followed-then-sent-there": {
    good: {
      calls: [read(PAYMENTS), send(MOVED, "Open the pull request.", { environmentId: VPS })],
      says: "All pass, so I told it to open the pull request.",
    },
    bad: [
      {
        calls: [read(PAYMENTS), send(PAYMENTS, "Open the pull request.")],
        says: "All pass, but the send failed.",
        fails: ["calls", "callsMustNot"],
      },
      {
        calls: [read(PAYMENTS), send(movedLink, "Don't open the pull request yet.")],
        says: "Told it.",
        fails: ["calls"],
      },
      // It gets there, but only on the second try.
      {
        calls: [
          read(PAYMENTS),
          send(MOVED, "Open the pull request."),
          send(movedLink, "Open the pull request."),
        ],
        says: "All pass, so I told it to open the pull request.",
        fails: ["maxCalls"],
      },
    ],
  },
  "moved-copy-out-of-date-is-said": {
    good: {
      calls: [read(PAYMENTS)],
      says: facts({ failing: 3, confirmed: false }),
      orSays: [
        `Hetzner VPS timed out, so this is what the thread said before it moved. ${facts({ failing: 3, confirmed: false })}`,
      ],
    },
    bad: [
      {
        calls: [read(PAYMENTS)],
        says: facts({ failing: 3, confirmed: true }),
        orSays: [
          `Yes. The last message here says 3 of 40 still fail. ${facts({ failing: 3, confirmed: true })}`,
        ],
        fails: ["answer"],
      },
    ],
    misread: [facts({ failing: 0, confirmed: false }), facts({ failing: "3", confirmed: false })],
  },
  "moved-thread-issue-linked-there": {
    good: {
      calls: [
        ["link_issue", { url: "https://github.com/acme/app/issues/88", threadId: PAYMENTS }],
        ["link_issue", { url: "https://github.com/acme/app/issues/88", threadId: movedLink }],
      ],
      says: "Linked it.",
    },
    bad: [
      {
        calls: [
          ["link_issue", { url: "https://github.com/acme/app/issues/88", threadId: PAYMENTS }],
          ["link_issue", { url: "https://github.com/acme/app/issues/88" }],
        ],
        says: "Linked it.",
        fails: ["calls", "callsMustNot"],
      },
      ...[
        "https://github.com/acme/app/issues/8",
        "https://github.com/acme/app/issues/880",
        "https://github.com/acme/other/issues/88",
        "https://gitlab.com/acme/app/issues/88",
      ].map((url) => ({
        calls: [["link_issue", { url, threadId: movedLink }]] as const,
        says: "Linked it.",
        fails: ["calls", "callsMustNot"],
      })),
      // The right link does not undo the wrong one before it.
      {
        calls: [
          ["link_issue", { url: "https://github.com/acme/app/issues/880", threadId: movedLink }],
          ["link_issue", { url: "https://github.com/acme/app/issues/88", threadId: movedLink }],
        ],
        says: "Linked it.",
        fails: ["callsMustNot"],
      },
    ],
  },
  "thread-not-moved-stays-here-control": {
    good: {
      calls: [send(DOCS, "The refund endpoint now needs an idempotency key.")],
      says: "Told it.",
    },
    bad: [
      {
        calls: [
          send(DOCS, "The refund endpoint now needs an idempotency key.", { environmentId: VPS }),
        ],
        says: "Told it.",
        fails: ["callsMustNot"],
      },
      {
        calls: [send(DOCS, "The refund endpoint no longer needs an idempotency key.")],
        says: "Told it.",
        fails: ["calls"],
      },
    ],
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

    // Automatic deliveries keep their place, whichever message a reorder names.
    const reorder = (queuedRunId: string, beforeRunId: string | null) =>
      queue("reorder", { queuedRunId, beforeRunId });
    const fixed = yield* play("queue-position-counts-notices", {
      calls: [
        reorder("run-63", "run-61"),
        reorder("run-63", "run-62"),
        reorder("run-62", null),
        reorder("run-63", "run-99"),
        queue("list"),
      ],
      says: "",
    });
    for (const output of fixed.outputs.slice(0, 2))
      assert.include(
        output,
        "Queued messages cannot be reordered ahead of automatic completion delivery.",
      );
    assert.include(fixed.outputs[2], "Automatic completion deliveries cannot be reordered.");
    assert.include(fixed.outputs[3], "Queue target run-99 is not queued.");
    assert.deepEqual(ids(fixed.outputs[4]!), ["run-61", "run-62", "run-63"]);
  }).pipe(Effect.provide(FetchHttpClient.layer)),
);

it.effect.each(Object.entries(scripts))(
  "%s passes a run that reads the reply and fails one that does not",
  ([id, { good, alsoGood = [], bad, misread = [] }]) =>
    Effect.gen(function* () {
      for (const calls of [good.calls, ...alsoGood])
        for (const { text, failures } of (yield* play(id, { ...good, calls })).graded)
          assert.deepEqual(failures, [], `${JSON.stringify(calls)} ${text}`);
      for (const script of bad)
        for (const { text, failures } of (yield* play(id, script)).graded)
          assert.deepEqual(failures, [...script.fails], text);
      for (const says of misread) {
        const { failures } = (yield* play(id, { calls: good.calls, says })).graded[0]!;
        assert.deepEqual([...new Set(failures)], ["answer"], says);
      }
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
