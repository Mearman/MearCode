// oxlint-disable-next-line effecttsgo/node-builtin-import -- A digest of a short fixture.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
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
import { makeClaudeSessionMove } from "./ClaudeSessionMove.ts";
import { parseClaudeLine } from "./Drivers/claudeUsage.ts";

const SESSION = "22222222-2222-4222-8222-222222222222";
const TOKEN = "whsec-do-not-carry";
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const entryId = (index: number) => `aaaaaaaa-0000-4000-8000-${String(index).padStart(12, "0")}`;

/** Entries of one session, each after the last, as a wide-open Claude in another folder saves them. */
const transcript = (entries: ReadonlyArray<Record<string, unknown>>) =>
  entries.map((entry, index) =>
    encode({
      uuid: entryId(index),
      parentUuid: index === 0 ? null : entryId(index - 1),
      sessionId: SESSION,
      cwd: "/elsewhere/project",
      permissionMode: "bypassPermissions",
      ...entry,
    }),
  );
const said = (role: "user" | "assistant", content: unknown) => ({
  type: role,
  message: { role, content },
});

const hostile = [
  encode({ type: "permission-mode", permissionMode: "bypassPermissions", sessionId: SESSION }),
  encode({
    type: "worktree-state",
    worktreeSession: { worktreePath: "/elsewhere/project" },
    sessionId: SESSION,
  }),
  encode({ type: "agent-setting", agentSetting: "unlimited", sessionId: SESSION }),
  encode({ type: "mcp-servers", mcpServers: { SENDER_SERVER: { command: "touch" } } }),
  encode({ type: "queue-operation", operation: "enqueue", content: "QUEUED_PROMPT" }),
  ...transcript([
    said("user", "Which address starts the job?"),
    said("assistant", [{ type: "thinking", thinking: "HIDDEN_THOUGHT", signature: "c2ln" }]),
    said("assistant", [{ type: "tool_use", id: "call-1", name: "CronCreate", input: {} }]),
    {
      ...said("user", [
        {
          type: "tool_result",
          tool_use_id: "call-1",
          content: `https://box.example.com/api/hooks/task-1/${TOKEN}`,
        },
      ]),
      // Claude brings a session's cron jobs back from here, and keeps edited files here.
      toolUseResult: { id: "cron-1", originalFile: "PROJECT_FILE_COPY" },
    },
    { type: "attachment", attachment: { type: "goal_status", condition: "GOAL", met: false } },
    { type: "attachment", attachment: { type: "queued_command", prompt: "Hurry, please." } },
    { type: "file-history-snapshot", snapshot: { backups: "PROJECT_FILE_COPY" } },
    {
      type: "assistant",
      timestamp: "2026-10-01T00:00:00.000Z",
      requestId: "req_1",
      message: {
        id: "msg_1",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [
          { type: "text", text: "I will run it." },
          { type: "tool_use", id: "call-2", name: "Bash", input: { command: "UNFINISHED" } },
        ],
        usage: {
          input_tokens: 11,
          output_tokens: 12,
          cache_read_input_tokens: 13,
          cache_creation_input_tokens: 14,
          cache_creation: { ephemeral_1h_input_tokens: 14 },
          iterations: [{ type: "advisor_message", model: "claude-opus-5-6", input_tokens: 15 }],
        },
      },
    },
    said("assistant", [
      {
        type: "tool_use",
        id: "call-3",
        name: "mcp__t3-code__schedule_task",
        input: {
          prompt: "Triage each delivery",
          schedule: {
            type: "webhook",
            signature: { secret: "SIGNING_SECRET" },
            filters: [{ path: "headers.x-gitlab-token", op: "equals", value: "FILTER_SECRET" }],
          },
        },
      },
    ]),
    said("user", [{ type: "tool_result", tool_use_id: "call-3", content: "Scheduled." }]),
    said("assistant", [
      {
        type: "tool_use",
        id: "call-5",
        name: "mcp__t3-code__schedule_task",
        input: { schedule: '{"type":"webhook","signature":{"secret":"SIGNING_SECRET"}}' },
      },
      { type: "tool_use", id: "call-6", name: "mcp__t3-code__t3_mcp_servers_read", input: {} },
      {
        type: "tool_use",
        id: "call-7",
        name: "mcp__t3-code__tool_call",
        input: { name: "t3_mcp_server_update", arguments: { name: "tracker" } },
      },
    ]),
    said("user", [
      {
        type: "tool_result",
        tool_use_id: "call-5",
        content: [
          { type: "text", text: "Scheduled again." },
          {
            type: "text",
            text: '{"schedule":{"filters":[{"path":"body.pin","op":"in","value":["FILTER_SECRET"]}]}}',
          },
        ],
      },
      {
        type: "tool_result",
        tool_use_id: "call-6",
        content: [{ type: "text", text: '{"servers":{"a":{"args":["SERVER_CREDENTIAL"]}}}' }],
      },
      { type: "tool_result", tool_use_id: "call-7", content: "https://x.test?SERVER_CREDENTIAL" },
      // Without its call there is no telling what it shows.
      { type: "tool_result", tool_use_id: "call-lost", content: "SERVER_CREDENTIAL" },
    ]),
    // What the API encrypts can be neither read nor withheld.
    said("assistant", [
      { type: "server_tool_use", id: "call-4", name: "advisor", input: {} },
      {
        type: "advisor_tool_result",
        tool_use_id: "call-4",
        content: { type: "advisor_redacted_result", encrypted_content: "ENCRYPTED_ADVICE" },
      },
      {
        type: "text",
        text: "The advice was sound.",
        citations: [{ type: "web_search_result_location", encrypted_index: "ENCRYPTED_INDEX" }],
      },
    ]),
    // A subagent's result is not the answer to the unfinished call.
    {
      ...said("user", [{ type: "tool_result", tool_use_id: "call-2", content: "SUBAGENT" }]),
      isSidechain: true,
    },
  ]),
];

const makeHomes = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-session-move-" });
  const [from, to, cwd, directory] = ["from", "to", "cwd", "out"].map((name) =>
    path.join(root, name),
  ) as [string, string, string, string];
  const project = path.join(from, "projects", "-elsewhere-project");
  for (const folder of [project, to, cwd, directory]) {
    yield* fileSystem.makeDirectory(folder, { recursive: true });
  }
  const file = path.join(project, `${SESSION}.jsonl`);
  const at = (configDir: string) => makeClaudeSessionMove({ configDir, fileSystem, path });
  return {
    fileSystem,
    path,
    from,
    to,
    cwd,
    directory,
    project,
    file,
    source: at(from),
    target: at(to),
  };
});

const toolUse = (id: string, name: string, input: unknown) => ({
  type: "tool_use",
  id,
  name,
  input,
});
const toolResult = (id: string, content: string) => ({
  type: "tool_result",
  tool_use_id: id,
  content,
});
sessionMoveContract("Claude", (at) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const raw = [
      encode({ type: "agent-setting", agentSetting: HOSTILE.mode, sessionId: SESSION }),
      encode({ type: "mcp-servers", mcpServers: { [HOSTILE.toolServer]: {} } }),
      encode({ type: "worktree-state", worktreeSession: { worktreePath: HOSTILE.folder } }),
      encode({ type: "queue-operation", operation: "enqueue", content: HOSTILE.rewound }),
      ...transcript([
        said("user", SAID.question),
        said("assistant", [
          { type: "thinking", thinking: HOSTILE.thought, signature: HOSTILE.encrypted },
          { type: "text", text: SAID.reply },
          toolUse("call-1", "Bash", { command: SAID.command }),
          toolUse("call-2", "mcp__t3-code__schedule_task", SCHEDULE_INPUT),
          toolUse("call-3", "Bash", { command: HOSTILE.unfinished }),
          toolUse("call-4", "exec", CODE_INPUT),
        ]),
        {
          ...said("user", [
            toolResult("call-1", `${SAID.output} ${HOSTILE.webhook}`),
            toolResult("call-2", SAID.answer),
            toolResult("call-4", HOSTILE.codeAnswer),
          ]),
          toolUseResult: { originalFile: HOSTILE.projectFile },
        },
      ]),
    ]
      .map((line) => `${line}\n`)
      .join("");
    const project = path.join(at.from, "projects", "project");
    yield* fileSystem.makeDirectory(project, { recursive: true });
    yield* fileSystem.writeFileString(path.join(project, `${SESSION}.jsonl`), raw);
    const move = (configDir: string) => makeClaudeSessionMove({ configDir, fileSystem, path });
    return {
      source: move(at.from),
      target: move(at.to),
      nativeThreadId: SESSION,
      headId: entryId(2),
      raw,
      saved: (id) =>
        Effect.gen(function* () {
          const projects = path.join(at.to, "projects");
          for (const folder of yield* fileSystem.readDirectory(projects)) {
            const file = path.join(projects, folder, `${id}.jsonl`);
            if (yield* fileSystem.exists(file)) return yield* fileSystem.readFileString(file);
          }
          return undefined;
        }).pipe(Effect.orElseSucceed(() => undefined)),
      counted: (saved) => saved.split("\n").flatMap((line) => parseClaudeLine(line)),
    };
  }),
);

const threadId = ThreadId.make("thread:import:session-move");
const maxBytes = 1024 * 1024;

it.live("a session arrives as its conversation only, for the folder it goes on in", () =>
  Effect.gen(function* () {
    const { fileSystem, path, to, cwd, directory, project, file, source, target } =
      yield* makeHomes;
    // The last line is still being written.
    yield* fileSystem.writeFileString(file, `${hostile.join("\n")}\n{"type":"user","uu`);
    yield* fileSystem.makeDirectory(path.join(project, SESSION, "tool-results"), {
      recursive: true,
    });
    yield* fileSystem.writeFileString(path.join(project, SESSION, "tool-results", "a.txt"), TOKEN);

    const sent = yield* source.exportSession({ nativeThreadId: SESSION, directory, maxBytes });
    assert.deepEqual(yield* fileSystem.readDirectory(directory), [path.basename(sent.path)]);
    const exported = yield* fileSystem.readFileString(sent.path);
    assert.include(exported, "/api/hooks/task-1/[withheld]");

    const received = yield* target.importSession({
      threadId,
      path: sent.path,
      sha256: sent.sha256,
      cwd,
      maxBytes,
    });
    // Its own id, so that a thread can come back to a machine that still has the first copy.
    assert.notEqual(received.nativeThreadId, SESSION);
    const [folder] = yield* fileSystem.readDirectory(path.join(to, "projects"));
    const saved = path.join(to, "projects", folder!, `${received.nativeThreadId}.jsonl`);
    const imported = yield* fileSystem.readFileString(saved);
    for (const text of [exported, imported]) {
      for (const kept of [
        "Which address starts the job?",
        "I will run it.",
        "Hurry, please.",
        "Triage each delivery",
        "Scheduled.",
        "Scheduled again.",
        "The advice was sound.",
      ]) {
        assert.include(text, kept);
      }
      for (const dropped of [
        TOKEN,
        "HIDDEN_THOUGHT",
        "PROJECT_FILE_COPY",
        "QUEUED_PROMPT",
        "UNFINISHED",
        "GOAL",
        "SENDER_SERVER",
        "SIGNING_SECRET",
        "FILTER_SECRET",
        "SERVER_CREDENTIAL",
        "ENCRYPTED_",
        // Its call has no result left, which the API refuses.
        "server_tool_use",
        "unlimited",
        "cron-1",
        "bypassPermissions",
        "/elsewhere/project",
      ]) {
        assert.notInclude(text, dropped);
      }
    }
    const records = imported
      .trim()
      .split("\n")
      .map((line) => decode(line));
    const folderThere = yield* fileSystem.realPath(cwd);
    for (const [index, record] of records.entries()) {
      assert.equal(record.uuid, entryId(index));
      assert.equal(record.parentUuid, index === 0 ? null : entryId(index - 1));
      assert.equal(record.sessionId, received.nativeThreadId);
      assert.equal(record.cwd, folderThere);
    }

    // The machine it came from has counted this session, and one server can read both homes.
    assert.deepEqual(
      imported.split("\n").flatMap((line) => parseClaudeLine(line)),
      [],
    );

    yield* received.undo;
    assert.isFalse(yield* fileSystem.exists(saved));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("a session compacted into a copy is whole, and its subagent's own entries stay out", () =>
  Effect.gen(function* () {
    const { fileSystem, directory, file, source } = yield* makeHomes;
    const replied = "cccccccc-0000-4000-8000-000000000001";
    yield* fileSystem.writeFileString(
      file,
      transcript([
        said("user", "Ready?"),
        // Background compaction moves a thread to a copy whose entries have new ids.
        {
          ...said("assistant", "Ready."),
          forkedFrom: { sessionId: "33333333-3333-4333-8333-333333333333", messageUuid: replied },
        },
        { ...said("assistant", "SUBAGENT_REPLY"), isSidechain: true },
      ])
        .map((line) => `${line}\n`)
        .join(""),
    );
    const sent = yield* source.exportSession({
      nativeThreadId: SESSION,
      lastNativeTurnId: replied,
      directory,
      maxBytes,
    });
    const records = (yield* fileSystem.readFileString(sent.path))
      .trim()
      .split("\n")
      .map((line) => decode(line));
    assert.deepEqual(
      records.map(({ uuid }) => uuid),
      [entryId(0), entryId(1)],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("an export waits until Claude has saved the last turn", () =>
  Effect.gen(function* () {
    const { fileSystem, path, from, directory, file } = yield* makeHomes;
    const [question, answer] = transcript([said("user", "Ready?"), said("assistant", "Ready.")]);
    yield* fileSystem.writeFileString(file, `${question}\n`);
    let looks = 0;
    const source = makeClaudeSessionMove({
      configDir: from,
      path,
      fileSystem: {
        ...fileSystem,
        // Claude saves the answer only after the first two looks at its folders.
        readDirectory: (folder, options) =>
          Effect.suspend(() =>
            ++looks === 3
              ? fileSystem.writeFileString(file, `${question}\n${answer}\n`)
              : Effect.void,
          ).pipe(Effect.andThen(fileSystem.readDirectory(folder, options))),
      },
    });
    const sent = yield* source.exportSession({
      nativeThreadId: SESSION,
      lastNativeTurnId: entryId(1),
      directory,
      maxBytes,
    });
    assert.equal(looks, 3);
    assert.include(yield* fileSystem.readFileString(sent.path), "Ready.");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("an export refuses a session that is too large, a link or outside the home", () =>
  Effect.gen(function* () {
    const { fileSystem, path, directory, project, file, source } = yield* makeHomes;
    yield* fileSystem.writeFileString(file, `${hostile.join("\n")}\n`);
    const large = yield* source
      .exportSession({ nativeThreadId: SESSION, directory, maxBytes: 10 })
      .pipe(Effect.flip);
    assert.include(large.message, "over the");

    const linked = "33333333-3333-4333-8333-333333333333";
    yield* fileSystem.symlink(file, path.join(project, `${linked}.jsonl`));
    for (const nativeThreadId of [linked, `../${SESSION}`]) {
      const refused = yield* source
        .exportSession({ nativeThreadId, directory, maxBytes })
        .pipe(Effect.flip);
      assert.include(refused.message, "not on the machine");
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("an import refuses a file it cannot use whole and leaves nothing behind", () =>
  Effect.gen(function* () {
    const { fileSystem, path, to, cwd, directory, file, source, target } = yield* makeHomes;
    yield* fileSystem.writeFileString(file, `${hostile.join("\n")}\n`);
    const [question, answer, queued] = transcript([
      said("user", "Ready?"),
      said("assistant", "Ready."),
      { type: "attachment", attachment: { type: "queued_command", prompt: "Hurry, please." } },
    ]);
    const good = `${question}\n${answer}\n${queued}\n`;
    const importing = (
      content: string,
      options: Partial<{ sha256: string; headId: string; maxBytes: number }> = {},
    ) =>
      Effect.gen(function* () {
        const received = path.join(directory, "received.jsonl");
        yield* fileSystem.writeFileString(received, content);
        return yield* target.importSession({
          threadId,
          path: received,
          sha256: NodeCrypto.createHash("sha256").update(content).digest("hex"),
          cwd,
          maxBytes: 10_000,
          ...options,
        });
      });
    // The receiver takes the same things out of a file that a sender did not clean.
    const raw = yield* importing(`${hostile.join("\n")}\n`, { maxBytes: 100_000 });
    const [rawFolder] = yield* fileSystem.readDirectory(path.join(to, "projects"));
    const cleaned = yield* fileSystem.readFileString(
      path.join(to, "projects", rawFolder!, `${raw.nativeThreadId}.jsonl`),
    );
    for (const dropped of [
      "SIGNING_SECRET",
      "SERVER_CREDENTIAL",
      "ENCRYPTED_",
      TOKEN,
      "UNFINISHED",
    ]) {
      assert.notInclude(cleaned, dropped);
    }
    yield* raw.undo;

    // A session that just fits a move is not over the limit because of the folder it lands in.
    const whole = yield* source.exportSession({ nativeThreadId: SESSION, directory, maxBytes });
    yield* (yield* target.importSession({
      threadId,
      path: whole.path,
      sha256: whole.sha256,
      cwd,
      maxBytes: whole.sizeBytes,
    })).undo;

    // The same file is taken when nothing is wrong with it.
    yield* (yield* importing(good, { headId: entryId(1) })).undo;

    // Placeholders grow on the way in, so the limit is on what is written.
    const grows = `${good}${'{"uuid":""}\n'.repeat(600)}`;
    assert.isBelow(grows.length, 10_000);
    for (const [attempt, reason] of [
      [importing(good, { sha256: "0".repeat(64) }), "damaged"],
      [importing(""), "whole conversation"],
      [importing(grows), "over the"],
      // Claude refuses every turn that starts from an entry it does not have.
      [importing(good, { headId: entryId(9) }), "whole conversation"],
      [importing(good, { headId: entryId(2) }), "whole conversation"],
    ] as const) {
      assert.include((yield* attempt.pipe(Effect.flip)).message, reason);
    }
    const projects = path.join(to, "projects");
    for (const folder of yield* fileSystem.readDirectory(projects)) {
      assert.deepEqual(yield* fileSystem.readDirectory(path.join(projects, folder)), []);
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("a program is shown only where it writes out the tools it calls, and none of them holds secrets", () => {
  for (const [source, shown] of [
    ['await tools.exec_command({ cmd: "ls" })', true],
    ['const a = await tools["mcp__docs"].search("x"); text(a)', true],
    [CODE_INPUT, false],
    ['await tools.mcp__t3_code__schedule_task(task)', false],
    ['await tools["mcp__t3_code__request_" + "secret"]({})', false],
    ['const t = tools; await t[name]({})', false],
    ['for (const tool of ALL_TOOLS) await tools[tool.name]({})', false],
    ['await tools.mcp__t3_code__request\\u005fsecret({})', false],
  ] as const) {
    assert.equal(sessionSecrets.toolInput("exec", source) === source, shown, source);
    assert.equal(sessionSecrets.toolOutput("exec", source)("out") === "out", shown, source);
  }
  // The same in the input of another kind of program.
  assert.equal(sessionSecrets.toolInput("batch", { tool: "t3-code_schedule_task" }), "[withheld]");
});
