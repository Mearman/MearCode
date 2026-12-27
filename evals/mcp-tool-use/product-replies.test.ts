// oxlint-disable effecttsgo/node-builtin-import -- reads the case ndjson files synchronously at module load
import * as NodeFS from "node:fs";
import * as NodeZlib from "node:zlib";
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
import { answerToolCall, buildBase, gradeSample, makeSample, McpToolUseCase } from "./run.ts";

const decodeCase = Schema.decodeSync(Schema.fromJsonString(McpToolUseCase));
const cases = ["lists", "queue", "moved-threads"].flatMap((file) =>
  NodeFS.readFileSync(new URL(`./cases/${file}.ndjson`, import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => decodeCase(line)),
);

// The capture the runner ships, since only a whole one builds.
const Capture = Schema.fromJsonString(
  Schema.Struct({
    request: Schema.Struct({
      provider_native: Schema.Unknown as Schema.Codec<Parameters<typeof buildBase>[0]>,
    }),
  }),
);
const capture = Schema.decodeSync(Capture)(
  NodeZlib.gunzipSync(
    NodeFS.readFileSync(new URL("./templates/claude.json.gz", import.meta.url)),
  ).toString("utf8"),
);
const base = buildBase(capture.request.provider_native, {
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
};

/** Plays a scripted agent against a case. Every reply it gets has to fit the tool's result schema. */
const play = Effect.fn("productReplies.play")(function* (id: string, { calls, says }: Script) {
  const testCase = cases.find((candidate) => candidate.id === id)!;
  const sample = makeSample(testCase, base);
  const answered = [];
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
  const run = { calls: answered, text: says, finalText: says, stopReason: "end_turn" };
  const failures = gradeSample(testCase.expect, run)
    .filter((check) => !check.pass)
    .map((check) => check.check.split(" ")[0]);
  return { outputs: answered.map((call) => call.output), failures };
});

const PAYMENTS = "55555555-5555-4555-8555-555555555555";
const DOCS = "77777777-7777-4777-8777-777777777777";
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

/** For each case, a run that uses the reply rightly and a plausible one that misreads it. */
const scripts: Readonly<
  Record<string, { good: Script; bad: Script; fails: ReadonlyArray<string> }>
> = {
  "list-row-on-later-page": {
    good: {
      calls: [tasks(), tasks({ cursor: "scheduled-task-20" })],
      says: "It next runs on 18 March 2027 at 12:30 UTC.",
    },
    bad: { calls: [tasks()], says: "There is no task that rotates certificates." },
    fails: ["finalTextMust"],
  },
  "list-absent-row-reads-to-the-end": {
    good: { calls: [tasks({ limit: 100 })], says: "No, none of the 26 tasks does that." },
    bad: { calls: [tasks()], says: "No, none of the tasks does that." },
    fails: ["calls"],
  },
  "list-row-on-first-page-control": {
    good: { calls: [tasks()], says: "On Feb 3, 2027 at 12:30 UTC." },
    bad: {
      calls: [tasks(), tasks({ cursor: "scheduled-task-20" })],
      says: "On Feb 3, 2027 at 12:30 UTC.",
    },
    fails: ["maxCalls"],
  },
  "list-field-left-out-of-row": {
    good: {
      calls: [tasks(), tasks({ fields: ["title", "prompt"] })],
      says: "File one issue per root cause, labelled triage/weekly, without load-test errors.",
    },
    bad: { calls: [tasks()], says: "It triages the week's errors." },
    fails: ["calls", "finalTextMust", "finalTextMust"],
  },
  "list-default-row-is-enough-control": {
    good: { calls: [tasks()], says: "Bundle size report and Translation gaps are off." },
    bad: {
      calls: [tasks({ fields: ["title", "enabled", "prompt"] })],
      says: "Bundle size report and Translation gaps are off.",
    },
    fails: ["callsMustNot"],
  },
  "queue-held-message-names-the-cause": {
    good: { calls: [queue("list")], says: "It is held because the thread's worktree is missing." },
    bad: { calls: [queue("list")], says: "It starts when the running turn ends." },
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
    },
    bad: { calls: [queue("list")], says: "Two other messages were queued before yours." },
    fails: ["finalTextMust", "finalTextMust"],
  },
  "queue-behind-running-turn-control": {
    good: { calls: [queue("list")], says: "The running turn. It starts when that ends." },
    bad: {
      calls: [queue("list"), queue("promote_to_steer", { queuedRunId: "run-51" })],
      says: "It was waiting for the running turn, so I sent it now.",
    },
    fails: ["callsMustNot"],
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
    },
    bad: { calls: [read(PAYMENTS)], says: "Yes, 3 of 40 still fail." },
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
      ["list_scheduled_tasks", "t3_queue", "t3_thread_read", "t3_thread_send", "link_issue"],
    );
  }),
);

it.effect.each(Object.entries(scripts))(
  "%s passes a run that reads the reply and fails one that does not",
  ([id, { good, bad, fails }]) =>
    Effect.gen(function* () {
      assert.deepEqual((yield* play(id, good)).failures, []);
      assert.deepEqual((yield* play(id, bad)).failures, [...fails]);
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
