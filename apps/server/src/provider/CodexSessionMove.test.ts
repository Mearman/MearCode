import * as NodeZlib from "node:zlib";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  CODE_INPUT,
  HOSTILE,
  SAID,
  SCHEDULE_INPUT,
  sessionMoveContract,
} from "../../testkit/SessionMoveContract.ts";
import { codexModelProvider } from "./codexModelProvider.ts";
import { makeCodexSessionMove } from "./CodexSessionMove.ts";
import { codexUsageReader } from "./Drivers/codexUsage.ts";
import { sessionSecrets } from "./sessionSecrets.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      ordinal: Schema.optional(Schema.Number),
      payload: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
);

const THREAD = "01a2bed0-ab53-75e2-b23d-8b1be359ca4f";
const REWOUND = "01a2bed1-0000-7000-8000-000000000001";
const turn = (index: number) => `01a2bed0-0000-7000-8000-00000000000${index}`;
const DAY = ["2026", "12", "28"];
const name = (id: string) => `rollout-2026-12-28T22-41-16-${id}.jsonl`;

type Line = readonly [type: string, payload: Readonly<Record<string, unknown>>];
const meta = (more = {}): Line => [
  "session_meta",
  {
    id: THREAD,
    session_id: THREAD,
    timestamp: "2026-12-28T22:41:16.121Z",
    cwd: HOSTILE.folder,
    originator: "check",
    cli_version: "0.166.0",
    source: "vscode",
    model_provider: HOSTILE.toolServer,
    base_instructions: { text: HOSTILE.mode },
    history_mode: "paginated",
    ...more,
  },
];
const event = (type: string, more = {}): Line => ["event_msg", { type, ...more }];
const item = (type: string, more = {}): Line => ["response_item", { type, ...more }];
const user = (text: string) =>
  item("message", { role: "user", content: [{ type: "input_text", text }] });
const assistant = (text: string) =>
  item("message", { role: "assistant", content: [{ type: "output_text", text }] });
const inTurn = (index: number, ...lines: ReadonlyArray<Line>): ReadonlyArray<Line> => [
  event("task_started", { turn_id: turn(index) }),
  ...lines,
  event("task_complete", { turn_id: turn(index), last_agent_message: HOSTILE.thought }),
];
const file = (lines: ReadonlyArray<Line>, from = 0) =>
  lines
    .map(
      ([type, payload], index) =>
        `${encode({ timestamp: "2026-12-28T22:41:16.145Z", ordinal: from + index, type, payload })}\n`,
    )
    .join("");

const hostile = [
  meta(),
  ...inTurn(
    1,
    item("message", { role: "developer", content: [{ type: "input_text", text: HOSTILE.mode }] }),
    user(`<environment_context>\n  <cwd>${HOSTILE.folder}</cwd>\n</environment_context>`),
    ["world_state", { files: HOSTILE.projectFile }],
    ["turn_context", { cwd: HOSTILE.folder, sandbox_policy: { type: HOSTILE.mode } }],
    user(SAID.question),
    event("item_completed", {
      thread_id: THREAD,
      turn_id: turn(1),
      item: { type: "UserMessage", id: "item-1", content: [{ type: "text", text: SAID.question }] },
      completed_at_ms: 1,
    }),
    item("reasoning", { summary: [HOSTILE.thought], encrypted_content: HOSTILE.encrypted }),
    assistant(SAID.reply),
    item("function_call", {
      name: "exec_command",
      arguments: encode({ cmd: SAID.command }),
      call_id: "call-1",
      id: "fc_1",
    }),
    item("function_call_output", {
      call_id: "call-1",
      output: `${SAID.output} ${HOSTILE.webhook}`,
    }),
    event("token_count", {
      info: {
        total_token_usage: { input_tokens: 11, output_tokens: 12, total_tokens: 23 },
        last_token_usage: { input_tokens: 11, output_tokens: 12, total_tokens: 23 },
      },
    }),
    item("function_call", {
      namespace: "mcp__t3_code",
      name: "schedule_task",
      arguments: encode(SCHEDULE_INPUT),
      call_id: "call-2",
    }),
    item("function_call_output", {
      call_id: "call-2",
      output: [{ type: "input_text", text: SAID.answer }],
    }),
    item("function_call", {
      name: "exec_command",
      arguments: encode({ cmd: HOSTILE.unfinished }),
      call_id: "call-3",
    }),
    item("custom_tool_call", { name: "exec", input: CODE_INPUT, call_id: "call-4" }),
    item("custom_tool_call_output", {
      call_id: "call-4",
      output: "Script running with cell ID 7",
    }),
    item("function_call", { name: "wait", arguments: encode({ cell_id: "7" }), call_id: "call-5" }),
    item("function_call_output", { call_id: "call-5", output: HOSTILE.codeAnswer }),
  ),
];
/** The turn that a rewind then took back. */
const undone = inTurn(2, user(HOSTILE.rewound));

const homes = ({ from, to }: { readonly from: string; readonly to: string }) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const at = (homePath: string) =>
      makeCodexSessionMove({
        homePath,
        modelProvider: Effect.succeed("provider-here"),
        secrets: sessionSecrets,
        fileSystem,
        path,
      });
    const folder = path.join(from, "sessions", ...DAY);
    yield* fileSystem.makeDirectory(folder, { recursive: true });
    return { fileSystem, path, folder, source: at(from), target: at(to) };
  });

const counted = (saved: string) => {
  if (codexUsageReader.kind !== "transcripts") throw new Error("Codex keeps transcripts");
  const { parseLine, state } = codexUsageReader.format;
  const scan = state?.initial();
  return saved.split("\n").flatMap((line) => parseLine(line, scan));
};

sessionMoveContract("Codex", (at) =>
  Effect.gen(function* () {
    const { fileSystem, path, folder, source, target } = yield* homes(at);
    // Codex leaves the first file as it is when a thread is rewound, compressed once it is old.
    yield* fileSystem.writeFile(
      path.join(folder, `${name(THREAD)}.zst`),
      NodeZlib.zstdCompressSync(file([...hostile, ...undone])),
    );
    yield* fileSystem.writeFileString(
      path.join(folder, name(`${THREAD}_${REWOUND}`)),
      file(
        [meta({ history_base: { thread_id: THREAD, end_ordinal_exclusive: hostile.length } })],
        hostile.length,
      ),
    );
    return {
      source,
      target,
      nativeThreadId: THREAD,
      headId: turn(1),
      lastNativeTurnId: turn(1),
      // The text of the turn that was taken back is in no record that a sender would pass on.
      raw: file([...hostile, ["world_state", { files: HOSTILE.rewound }]]),
      saved: (id) =>
        fileSystem.readFileString(path.join(at.to, "sessions", ...DAY, name(id))).pipe(
          // Codex refuses to resume a session without one.
          Effect.tap((text) =>
            Effect.sync(() => assert.include(text, '"model_provider":"provider-here"')),
          ),
          Effect.orElseSucceed(() => undefined),
        ),
      counted,
    };
  }),
);

const records = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((line) => decode(line));

it("a moved Codex session is given the model provider that Codex uses here", () => {
  const config = `model_provider = "own"\nprofile = "work"\n[profiles.fast]\nmodel_provider = "quick"`;
  for (const [configToml, launchArgs, expected] of [
    ["", "", "openai"],
    ["not toml", "", "openai"],
    [config, "", "own"],
    [config, "--profile fast", "quick"],
    [config, "-c profile=fast", "quick"],
    [config, `-p fast -c 'model_provider="mine"'`, "mine"],
    [config, "--config=model_provider=bare --config model=x", "bare"],
  ] as const) {
    assert.equal(codexModelProvider(configToml, launchArgs), expected);
  }
});

it.live("a Codex session keeps its turns, numbered without a gap, and a summary it can read", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-codex-session-move-" });
    const { path, folder, source } = yield* homes({ from: root, to: root });
    const exported = (lines: ReadonlyArray<Line>) =>
      Effect.gen(function* () {
        yield* fileSystem.writeFileString(path.join(folder, name(THREAD)), file(lines));
        return yield* source.exportSession({
          nativeThreadId: THREAD,
          lastNativeTurnId: turn(2),
          directory: yield* fileSystem.makeTempDirectoryScoped(),
          maxBytes: 100_000,
        });
      });
    const compacted = (...history: ReadonlyArray<Line>) =>
      ["compacted", { message: "", replacement_history: history.map(([, kept]) => kept) }] as const;

    const sent = yield* exported([
      ...hostile,
      compacted(user(SAID.question), user("The summary.")),
      ...inTurn(2, user("And now?"), assistant("Now this.")),
    ]);
    const kept = records(yield* fileSystem.readFileString(sent.path));
    assert.deepEqual(
      kept.map(({ ordinal }) => ordinal),
      kept.map((_, index) => index),
    );
    assert.deepEqual(
      kept.flatMap(({ type, payload }) =>
        type === "event_msg" && payload.type !== "item_completed"
          ? [[payload.type, payload.turn_id]]
          : [],
      ),
      [1, 2].flatMap((index) => [
        ["task_started", turn(index)],
        ["task_complete", turn(index)],
      ]),
    );
    const summary = kept.find(({ type }) => type === "compacted");
    assert.include(encode(summary?.payload.replacement_history), "The summary.");

    // The messages it stands for are in the file, but can be more than the model takes.
    const refused = yield* exported([
      ...hostile,
      compacted(item("compaction", { encrypted_content: HOSTILE.encrypted })),
      ...inTurn(2, user("And now?")),
    ]).pipe(Effect.flip);
    assert.include(refused.message, "encrypted");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("a Codex session is refused when its last turn is not all saved, or its date is none", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-codex-session-move-" });
    const { path, folder, source, target } = yield* homes({ from: root, to: root });
    const directory = yield* fileSystem.makeTempDirectoryScoped();
    yield* fileSystem.writeFileString(
      path.join(folder, name(THREAD)),
      file([...hostile, event("task_started", { turn_id: turn(2) }), user("And now?")]),
    );
    const cut = yield* source
      .exportSession({
        nativeThreadId: THREAD,
        lastNativeTurnId: turn(2),
        directory,
        maxBytes: 100_000,
      })
      .pipe(Effect.flip);
    assert.include(cut.message, "whole conversation");

    yield* fileSystem.writeFileString(
      path.join(folder, name(THREAD)),
      file([meta({ timestamp: "2026-02-30T00:00:00.000Z" }), ...hostile.slice(1)]),
    );
    const sent = yield* source.exportSession({
      nativeThreadId: THREAD,
      directory: yield* fileSystem.makeTempDirectoryScoped(),
      maxBytes: 100_000,
    });
    const refused = yield* target
      .importSession({
        threadId: "thread:import:date" as never,
        path: sent.path,
        sha256: sent.sha256,
        cwd: directory,
        maxBytes: 100_000,
      })
      .pipe(Effect.flip);
    assert.include(refused.message, "whole conversation");
  }).pipe(Effect.provide(NodeServices.layer)),
);
