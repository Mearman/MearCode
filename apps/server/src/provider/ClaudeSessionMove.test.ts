import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { makeClaudeSessionMove } from "./ClaudeSessionMove.ts";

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
    said("assistant", [
      { type: "text", text: "I will run it." },
      { type: "tool_use", id: "call-2", name: "Bash", input: { command: "UNFINISHED" } },
    ]),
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
  return { fileSystem, path, to, cwd, directory, project, file, source: at(from), target: at(to) };
});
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
    });
    // Its own id, so that a thread can come back to a machine that still has the first copy.
    assert.notEqual(received.nativeThreadId, SESSION);
    const [folder] = yield* fileSystem.readDirectory(path.join(to, "projects"));
    const saved = path.join(to, "projects", folder!, `${received.nativeThreadId}.jsonl`);
    const imported = yield* fileSystem.readFileString(saved);
    for (const text of [exported, imported]) {
      for (const kept of ["Which address starts the job?", "I will run it.", "Hurry, please."]) {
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
    const { fileSystem, directory, file, source } = yield* makeHomes;
    const [question, answer] = transcript([said("user", "Ready?"), said("assistant", "Ready.")]);
    yield* fileSystem.writeFileString(file, `${question}\n`);
    const exporting = yield* source
      .exportSession({
        nativeThreadId: SESSION,
        lastNativeTurnId: entryId(1),
        directory,
        maxBytes,
      })
      .pipe(Effect.forkScoped);
    yield* fileSystem.writeFileString(file, `${question}\n${answer}\n`);
    const sent = yield* Fiber.join(exporting);
    assert.include(yield* fileSystem.readFileString(sent.path), "Ready.");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "a session is refused when it is too large, a link, damaged or without a conversation",
  () =>
    Effect.gen(function* () {
      const { fileSystem, path, to, cwd, directory, project, file, source, target } =
        yield* makeHomes;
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

      const empty = path.join(directory, "empty.jsonl");
      yield* fileSystem.writeFileString(empty, "");
      for (const sha256 of [
        "0".repeat(64),
        // The digest of no bytes at all.
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      ]) {
        yield* target.importSession({ threadId, path: empty, sha256, cwd }).pipe(Effect.flip);
      }
      const projects = path.join(to, "projects");
      const folders = (yield* fileSystem.exists(projects))
        ? yield* fileSystem.readDirectory(projects)
        : [];
      for (const folder of folders) {
        assert.deepEqual(yield* fileSystem.readDirectory(path.join(projects, folder)), []);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);
