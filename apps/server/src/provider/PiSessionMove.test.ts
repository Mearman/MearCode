import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { makePiSessionMove } from "@t3tools/provider-pi/server/sessionMove";
import { piUsageReader } from "@t3tools/provider-pi/server/usage";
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
import { sessionSecrets } from "./sessionSecrets.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
type Entry = Readonly<Record<string, unknown>> & { readonly id: string };

const timestamp = "2026-10-01T00:00:00.000Z";
const header = {
  type: "session",
  version: 3,
  id: "01a2beb9-3078-73ea-8d18-48f77e561f71",
  timestamp,
  cwd: HOSTILE.folder,
  parentSession: `${HOSTILE.folder}/earlier.jsonl`,
};
const usage = { input: 11, output: 12, cacheRead: 13, cacheWrite: 14, cost: { total: 1 } };
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
const assistant = (content: ReadonlyArray<unknown>, stopReason = "stop") => ({
  role: "assistant",
  api: "openai-responses",
  provider: "openai",
  model: "gpt-5",
  content,
  usage,
  stopReason,
  timestamp: 1,
});
const result = (toolCallId: string, text: string) => ({
  role: "toolResult",
  toolCallId,
  toolName: "bash",
  content: [{ type: "text", text }],
  details: { originalFile: HOSTILE.projectFile },
  timestamp: 1,
});
const call = (id: string, name: string, input: unknown) => ({
  type: "toolCall",
  id,
  name,
  arguments: input,
  thoughtSignature: HOSTILE.encrypted,
});

/** Each entry after the last one, unless it names its parent. */
const chain = (entries: ReadonlyArray<Entry>) =>
  entries.map((entry, index) => ({
    parentId: index === 0 ? null : entries[index - 1]!.id,
    timestamp,
    ...entry,
  }));
const message = (id: string, value: unknown, more = {}): Entry => ({
  id,
  type: "message",
  message: value,
  ...more,
});
const file = (entries: ReadonlyArray<Entry>) =>
  [header, ...chain(entries)].map((entry) => `${encode(entry)}\n`).join("");

const hostile = file([
  { id: "m0", type: "model_change", provider: "openai", modelId: "gpt-5" },
  message("s0", { role: "system", content: `${HOSTILE.mode} ${HOSTILE.toolServer}` }),
  message("u1", user(SAID.question)),
  message("left", user(HOSTILE.rewound)),
  message(
    "a1",
    assistant(
      [
        { type: "thinking", thinking: HOSTILE.thought, thinkingSignature: HOSTILE.encrypted },
        { type: "text", text: SAID.reply, textSignature: HOSTILE.encrypted },
        call("call-1|fc_1", "bash", { command: SAID.command }),
        call("call-2", "bash", { command: HOSTILE.unfinished }),
        call("call-3", "mcp__t3-code__schedule_task", SCHEDULE_INPUT),
        call("call-4", "exec", CODE_INPUT),
      ],
      "toolUse",
    ),
    { parentId: "u1" },
  ),
  message("r1", result("call-1|fc_1", `${SAID.output} ${HOSTILE.webhook}`)),
  message("r3", result("call-3", SAID.answer)),
  message("r4", result("call-4", HOSTILE.codeAnswer)),
  { id: "x1", type: "custom", customType: "servers", data: HOSTILE.toolServer },
  message("a2", assistant([{ type: "text", text: "Done." }])),
  { id: "t1", type: "thinking_level_change", thinkingLevel: "high" },
]);

const homes = ({ from, to }: { readonly from: string; readonly to: string }) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const at = (sessionsDir: string) =>
      makePiSessionMove({
        sessionsDir: Effect.succeed(sessionsDir),
        secrets: sessionSecrets,
        fileSystem,
        path,
      });
    const nativeThreadId = path.join(from, "session.jsonl");
    return { fileSystem, path, nativeThreadId, source: at(from), target: at(to) };
  });

const counted = (saved: string) => {
  if (piUsageReader.kind !== "transcripts") throw new Error("Pi keeps transcripts");
  const { parseLine, state } = piUsageReader.format;
  const scan = state?.initial();
  return saved.split("\n").flatMap((line) => parseLine(line, scan));
};

sessionMoveContract("Pi", (at) =>
  Effect.gen(function* () {
    const { fileSystem, ...moves } = yield* homes(at);
    yield* fileSystem.writeFileString(moves.nativeThreadId, hostile);
    return {
      ...moves,
      // Pi leaves a thread at an entry that stays behind.
      headId: "t1",
      raw: hostile,
      saved: (id) => fileSystem.readFileString(id).pipe(Effect.orElseSucceed(() => undefined)),
      counted,
    };
  }),
);

it.live("a compacted Pi session keeps its summary, and where the kept messages start", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-pi-session-move-" });
    const { nativeThreadId, source } = yield* homes({ from: root, to: root });
    yield* fileSystem.writeFileString(
      nativeThreadId,
      file([
        message("u1", user("Old.")),
        message("a1", assistant([{ type: "text", text: "Older reply." }])),
        { id: "m1", type: "model_change", provider: "openai", modelId: "gpt-5" },
        message("u2", user("Kept.")),
        message("a2", assistant([{ type: "text", text: "OMITTED" }])),
        {
          id: "c1",
          type: "compaction",
          summary: `They asked for ${HOSTILE.webhook}`,
          firstKeptEntryId: "m1",
          tokensBefore: 100,
          details: HOSTILE.projectFile,
          systemMessage: { role: "system", content: HOSTILE.mode },
          usage,
        },
        { id: "e1", type: "context_edit", targetId: "a2", replacement: null },
        message("u3", user("After.")),
      ]),
    );
    const sent = yield* source.exportSession({
      nativeThreadId,
      headId: "u3",
      directory: yield* fileSystem.makeTempDirectoryScoped(),
      maxBytes: 10_000,
    });
    const entries = (yield* fileSystem.readFileString(sent.path))
      .trim()
      .split("\n")
      .slice(1)
      .map((line) => decode(line));
    assert.deepEqual(
      entries.map(({ id, parentId }) => [id, parentId]),
      [
        ["u1", null],
        ["a1", "u1"],
        ["u2", "a1"],
        ["a2", "u2"],
        ["c1", "a2"],
        ["e1", "c1"],
        ["u3", "e1"],
      ],
    );
    assert.deepInclude(entries[4], {
      firstKeptEntryId: "u2",
      summary: "They asked for https://box.example.com/api/hooks/task-1/[withheld]",
    });
    // Pi leaves the edited message out of what it sends, so it has to stay left out.
    assert.deepInclude(entries[5], { targetId: "a2", replacement: null });
    assert.isUndefined(entries[4]?.systemMessage);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("a Pi session holds a turn that was stopped, and not what a thread went back from", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-pi-session-head-" });
    const { nativeThreadId, source } = yield* homes({ from: root, to: root });
    yield* fileSystem.writeFileString(
      nativeThreadId,
      file([
        message("aaaaaaa1", user("First.")),
        message("aaaaaaa2", assistant([{ type: "text", text: "Reply." }])),
        message("aaaaaaa3", user("Second.")),
      ]),
    );
    const exported = (headId: string, lastNativeTurnId: string) =>
      Effect.gen(function* () {
        return yield* source.exportSession({
          nativeThreadId,
          headId,
          lastNativeTurnId,
          directory: yield* fileSystem.makeTempDirectoryScoped(),
          maxBytes: 10_000,
        });
      });
    assert.equal((yield* exported("aaaaaaa2", "aaaaaaa3")).headId, "aaaaaaa3");
    assert.equal((yield* exported("aaaaaaa2", "aaaaaaa1")).headId, "aaaaaaa2");
    // T3 Code's own name for a turn whose prompt it could not look up.
    assert.equal((yield* exported("aaaaaaa3", "attempt:2")).headId, "aaaaaaa3");
    for (const [headId, lastNativeTurnId] of [
      ["aaaaaaa2", "attempt:2"],
      ["aaaaaaa2", "bbbbbbb9"],
    ] as const) {
      const refused = yield* exported(headId, lastNativeTurnId).pipe(Effect.flip);
      assert.include(refused.message, "whole conversation");
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
