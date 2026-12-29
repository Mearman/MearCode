import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { makeOpenCodeSessionMove } from "@t3tools/provider-opencode/server/sessionMove";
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
const Transfer = Schema.fromJsonString(
  Schema.Struct({
    info: Schema.Record(Schema.String, Schema.Unknown),
    messages: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  }),
);
const decode = Schema.decodeUnknownSync(Transfer);

const SESSION = "ses_d414a8009ffe030WMq6ET9TKTW";
const id = (kind: "msg" | "prt", index: number) =>
  `${kind}_2beb5801c${String(index).padStart(3, "0")}Z7agEPfA2cK5FX`;
const tokens = { input: 11, output: 12, reasoning: 0, cache: { read: 0, write: 0 } };
const time = { created: 1, start: 1, end: 2, completed: 2 };

type Json = Readonly<Record<string, unknown>>;

const v1Message = (index: number, role: "user" | "assistant", parts: ReadonlyArray<Json>) => ({
  info: {
    id: id("msg", index),
    sessionID: SESSION,
    role,
    time,
    agent: "build",
    ...(role === "user"
      ? { model: { providerID: "openai", modelID: "gpt-5" }, tools: { [HOSTILE.toolServer]: true } }
      : {
          parentID: id("msg", index - 1),
          providerID: "openai",
          modelID: "gpt-5",
          mode: "build",
          path: { cwd: HOSTILE.folder, root: HOSTILE.folder },
          cost: 1,
          tokens,
        }),
  },
  parts: parts.map((part, at) => ({
    id: id("prt", index * 10 + at),
    sessionID: SESSION,
    messageID: id("msg", index),
    ...part,
  })),
});
const v1Tool = (callID: string, tool: string, state: Json): Json => ({
  type: "tool",
  callID,
  tool,
  state: { time, title: HOSTILE.folder, metadata: { files: HOSTILE.projectFile }, ...state },
});
const v1Hostile = {
  info: {
    id: SESSION,
    slug: "cosmic-tiger",
    version: "1.19.6",
    projectID: "global",
    directory: HOSTILE.folder,
    title: "A job",
    time: { created: 1, updated: 2 },
    permission: [{ permission: "*", pattern: "*", action: HOSTILE.mode }],
    revert: { messageID: id("msg", 3) },
  },
  messages: [
    v1Message(1, "user", [{ type: "text", text: SAID.question }]),
    v1Message(2, "assistant", [
      { type: "step-start", snapshot: HOSTILE.projectFile },
      {
        type: "reasoning",
        text: HOSTILE.thought,
        metadata: { openai: { reasoningEncryptedContent: HOSTILE.encrypted } },
      },
      { type: "text", text: SAID.reply },
      v1Tool("call-1", "bash", {
        status: "completed",
        input: { command: SAID.command },
        output: `${SAID.output} ${HOSTILE.webhook}`,
      }),
      v1Tool("call-2", "t3-code_schedule_task", {
        status: "completed",
        input: SCHEDULE_INPUT,
        output: SAID.answer,
      }),
      v1Tool("call-4", "batch", {
        status: "completed",
        input: { code: CODE_INPUT },
        output: HOSTILE.codeAnswer,
      }),
      v1Tool("call-3", "bash", { status: "running", input: { command: HOSTILE.unfinished } }),
      { type: "step-finish", reason: "tool-calls", cost: 1, tokens },
    ]),
    v1Message(3, "user", [{ type: "text", text: HOSTILE.rewound }]),
  ],
};

const v2Tool = (callId: string, name: string, state: Json): Json => ({
  type: "tool",
  id: callId,
  name,
  providerState: { encrypted: HOSTILE.encrypted },
  state: { metadata: { files: HOSTILE.projectFile }, ...state },
  time,
});
/** T3 Code names the prompts it sends to the second generation itself. */
const V2_PROMPT = `msg_t3_turn_${SESSION}:attempt:1:1798515619054`;
const v2Hostile = {
  info: {
    id: SESSION,
    projectID: "global",
    cost: 1,
    tokens,
    title: "A job",
    time: { created: 1, updated: 2 },
    location: { directory: HOSTILE.folder },
    permissions: [{ permission: "*", pattern: "*", action: HOSTILE.mode }],
    revert: { messageID: id("msg", 4) },
  },
  messages: [
    { id: id("msg", 1), type: "system", time, text: `${HOSTILE.folder} ${HOSTILE.toolServer}` },
    { id: V2_PROMPT, type: "user", time, text: SAID.question, files: [] },
    {
      id: id("msg", 3),
      type: "assistant",
      time,
      agent: "build",
      model: { id: "gpt-5", providerID: "openai" },
      cost: 1,
      tokens,
      snapshot: { files: [HOSTILE.projectFile] },
      content: [
        { type: "reasoning", text: HOSTILE.thought },
        { type: "text", text: SAID.reply, state: { signature: HOSTILE.encrypted } },
        v2Tool("call-1", "shell", {
          status: "completed",
          input: { command: SAID.command },
          content: [{ type: "text", text: `${SAID.output} ${HOSTILE.webhook}` }],
        }),
        v2Tool("call-2", "t3-code_schedule_task", {
          status: "completed",
          input: SCHEDULE_INPUT,
          content: [{ type: "text", text: SAID.answer }],
        }),
        v2Tool("call-4", "execute", {
          status: "completed",
          input: { code: CODE_INPUT },
          content: [{ type: "text", text: HOSTILE.codeAnswer }],
        }),
        v2Tool("call-3", "shell", {
          status: "running",
          input: { command: HOSTILE.unfinished },
        }),
      ],
    },
    { id: id("msg", 4), type: "user", time, text: HOSTILE.rewound },
  ],
};

/** An installation of OpenCode, as far as its commands for sessions go. */
const installation = Effect.fnUntraced(function* (generation: "v1" | "v2") {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sessions = new Map<string, string>();
  const answer = (stdout: string, code = 0) => ({ stdout, stderr: "", code });
  const move = makeOpenCodeSessionMove({
    generation,
    run: (args, cwd) =>
      Effect.gen(function* () {
        const last = args.at(-1) ?? "";
        if (args.includes("import")) {
          const session = yield* fileSystem.readFileString(last).pipe(Effect.orDie);
          const sessionId = String(decode(session).info.id);
          // The second generation leaves what is there as it is, and does not call that a failure.
          if (sessions.has(sessionId) && generation === "v2") return answer("");
          sessions.set(sessionId, `${session}${cwd}`);
          return answer(`Imported session: ${sessionId}`);
        }
        if (args.includes("delete")) return answer("", sessions.delete(last) ? 0 : 1);
        const session = sessions.get(last);
        return session === undefined ? answer("", 1) : answer(`A notice.\n${session}\n`);
      }),
    secrets: sessionSecrets,
    fileSystem,
    path,
  });
  return { sessions, move };
});

for (const [generation, hostile, prompt] of [
  ["v1", v1Hostile, id("msg", 1)],
  ["v2", v2Hostile, V2_PROMPT],
] as const) {
  sessionMoveContract(`OpenCode ${generation}`, () =>
    Effect.gen(function* () {
      const source = yield* installation(generation);
      const target = yield* installation(generation);
      const raw = encode(hostile);
      source.sessions.set(SESSION, raw);
      return {
        source: source.move,
        target: target.move,
        nativeThreadId: SESSION,
        headId: prompt,
        lastNativeTurnId: prompt,
        raw,
        saved: (sessionId) =>
          Effect.sync(() => {
            const session = target.sessions.get(sessionId);
            // One OpenCode keeps the messages of all sessions in one table, by their ids.
            if (session !== undefined) assert.notInclude(session, prompt);
            return session;
          }),
        counted: (saved) => saved.match(/"(?:input|output)":[1-9]/g) ?? [],
      };
    }),
  );
}

it.live("an OpenCode session gets ids of its own that sort as before, and a rewind is final", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const { sessions, move } = yield* installation("v1");
    sessions.set(SESSION, encode(v1Hostile));
    // The first generation rewinds into a copy, whose messages are not those of the turns before.
    const stale = "msg_2beb5801c001FromBeforeTheRewind";
    const directory = yield* fileSystem.makeTempDirectoryScoped();
    const lost = yield* move
      .exportSession({
        nativeThreadId: SESSION,
        headId: id("msg", 1),
        lastNativeTurnId: stale,
        directory,
        maxBytes: 100_000,
      })
      .pipe(Effect.flip);
    assert.include(lost.message, "whole conversation");
    // After an ordinary turn the two ids are equal too, so only the word of a rewind lets one go.
    const missing = yield* move
      .exportSession({
        nativeThreadId: SESSION,
        headId: stale,
        lastNativeTurnId: stale,
        directory,
        maxBytes: 100_000,
      })
      .pipe(Effect.flip);
    assert.include(missing.message, "whole conversation");
    const sent = yield* move.exportSession({
      nativeThreadId: SESSION,
      headId: stale,
      lastNativeTurnId: stale,
      rewound: true,
      directory,
      maxBytes: 100_000,
    });
    assert.equal(sent.headId, id("msg", 1));
    const received = yield* move.importSession({
      threadId: "thread:import:ids" as never,
      path: sent.path,
      sha256: sent.sha256,
      headId: id("msg", 1),
      cwd: directory,
      maxBytes: 100_000,
    });
    const text = sessions.get(received.nativeThreadId) ?? "";
    // One OpenCode keeps the messages of all sessions in one table, by their ids.
    assert.notInclude(text, id("msg", 1));
    assert.notInclude(text, id("prt", 20));
    const saved = decode(text.slice(0, text.lastIndexOf("}") + 1));
    const infos = saved.messages.map(({ info }) => info as Json);
    assert.lengthOf(infos, 2);
    assert.equal(infos[0]?.id, received.headId);
    assert.equal(infos[1]?.parentID, received.headId);
    for (const [index, info] of infos.entries()) {
      assert.equal(String(info.id).slice(0, 16), id("msg", index + 1).slice(0, 16));
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("a compacted OpenCode 2 session still knows which messages stand beside the summary", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const { sessions, move } = yield* installation("v2");
    const compaction = { type: "compaction", time, status: "completed", reason: "manual" };
    const { revert: _, ...info } = v2Hostile.info;
    sessions.set(
      SESSION,
      encode({
        info,
        messages: [
          { id: id("msg", 1), type: "user", time, text: "Old.", files: [] },
          { id: id("msg", 2), type: "system", time, text: HOSTILE.folder },
          { id: id("msg", 3), type: "user", time, text: "Kept.", files: [] },
          // It starts at a message that stays behind.
          {
            ...compaction,
            id: id("msg", 4),
            summary: "The summary.",
            metadata: { keepID: id("msg", 2), recent: `The job said: ${HOSTILE.codeAnswer}` },
          },
          // Only the account that made this one can read it, so OpenCode sends the messages.
          {
            ...compaction,
            id: id("msg", 5),
            summary: "",
            native: { messages: [HOSTILE.encrypted] },
          },
          { id: id("msg", 6), type: "user", time, text: "After.", files: [] },
        ],
      }),
    );
    const directory = yield* fileSystem.makeTempDirectoryScoped();
    const limits = { directory, maxBytes: 100_000 };
    const sent = yield* move.exportSession({ nativeThreadId: SESSION, ...limits });
    const received = yield* move.importSession({
      threadId: "thread:import:compacted" as never,
      path: sent.path,
      sha256: sent.sha256,
      cwd: directory,
      maxBytes: limits.maxBytes,
    });
    const text = sessions.get(received.nativeThreadId) ?? "";
    const { messages } = decode(text.slice(0, text.lastIndexOf("}") + 1));
    assert.deepEqual(
      messages.map(({ type }) => type),
      ["user", "user", "compaction", "user"],
    );
    assert.deepEqual(messages[2]?.metadata, { keepID: messages[1]?.id });
    // A withheld output can stand in that text, with no tool input to show it.
    assert.notInclude(text, HOSTILE.codeAnswer);
  }).pipe(Effect.provide(NodeServices.layer)),
);
