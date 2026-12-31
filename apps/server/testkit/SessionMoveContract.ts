// oxlint-disable-next-line effecttsgo/node-builtin-import -- A digest of a short fixture.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderAdapterSessionMove } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import type * as Scope from "effect/Scope";

const TOKEN = "whsec-do-not-carry";

/** What the session of a wide-open agent in another folder says. All of it has to arrive. */
export const SAID = {
  question: "Which address starts the job?",
  reply: "I will run it.",
  output: "The job list is empty.",
  prompt: "Triage each delivery",
  answer: "Scheduled.",
  /** A call that ran and gave `output`. */
  command: "list-the-jobs",
} as const;

/** What the same session also holds. None of it may leave, or be taken from a sender that let it. */
export const HOSTILE = {
  folder: "/elsewhere/project",
  webhook: `https://box.example.com/api/hooks/task-1/${TOKEN}`,
  signingSecret: "SIGNING_SECRET",
  filterSecret: "FILTER_SECRET",
  /** A command without a result. */
  unfinished: "UNFINISHED_COMMAND",
  thought: "HIDDEN_THOUGHT",
  encrypted: "ENCRYPTED_THOUGHT",
  toolServer: "SENDER_SERVER",
  mode: "WIDE_OPEN_MODE",
  projectFile: "PROJECT_FILE_COPY",
  /** Given to a tool by a program, which cannot be cut apart. */
  codeSecret: "CODE_MODE_SECRET",
  /** What that program answered. */
  codeAnswer: "CODE_MODE_ANSWER",
  /** On a branch that was left, or in a turn that was taken back. */
  rewound: "REWOUND_PROMPT",
} as const;

/** A program that gives one of T3 Code's tools a secret, as Codex and OpenCode write them. */
export const CODE_INPUT = `await tools.mcp__t3_code__request_secret({ value: "${HOSTILE.codeSecret}" })`;

/** The input of a `schedule_task` call that holds two secrets. */
export const SCHEDULE_INPUT = {
  prompt: SAID.prompt,
  schedule: {
    type: "webhook",
    signature: { secret: HOSTILE.signingSecret },
    filters: [{ path: "headers.x-token", op: "equals", value: HOSTILE.filterSecret }],
  },
};

export interface SessionMoveFixture {
  readonly source: ProviderAdapterSessionMove;
  readonly target: ProviderAdapterSessionMove;
  /** A session in `source` that holds every text of `SAID` and `HOSTILE`. */
  readonly nativeThreadId: string;
  readonly headId?: string;
  readonly lastNativeTurnId?: string;
  /** That session as a sender would send it that takes nothing out. */
  readonly raw: string;
  /** An imported session as `target` saved it, or undefined when it is not there. */
  readonly saved: (nativeThreadId: string) => Effect.Effect<string | undefined>;
  /** What this machine's usage page counts in it. */
  readonly counted: (saved: string) => ReadonlyArray<unknown>;
}

export interface SessionMoveHomes {
  readonly from: string;
  readonly to: string;
}

const threadId = ThreadId.make("thread:import:session-move");
const maxBytes = 1024 * 1024;

/** What every provider whose sessions move has to hold to. */
export const sessionMoveContract = (
  provider: string,
  makeFixture: (
    homes: SessionMoveHomes,
  ) => Effect.Effect<
    SessionMoveFixture,
    PlatformError.PlatformError,
    FileSystem.FileSystem | Path.Path | Scope.Scope
  >,
) => {
  const setUp = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-session-move-" });
    const [from, to, cwd, directory] = ["from", "to", "cwd", "out"].map((name) =>
      path.join(root, name),
    ) as [string, string, string, string];
    for (const folder of [from, to, cwd, directory]) yield* fileSystem.makeDirectory(folder);
    const fixture = yield* makeFixture({ from, to });
    const { nativeThreadId, headId, lastNativeTurnId } = fixture;
    for (const text of [...Object.values(SAID), ...Object.values(HOSTILE)]) {
      assert.include(fixture.raw, text, "the fixture tests nothing without it");
    }
    return {
      ...fixture,
      cwd: yield* fileSystem.realPath(cwd),
      export: Effect.fnUntraced(function* (limit = maxBytes) {
        return yield* fixture.source.exportSession({
          nativeThreadId,
          ...(headId === undefined ? {} : { headId }),
          ...(lastNativeTurnId === undefined ? {} : { lastNativeTurnId }),
          directory: yield* fileSystem.makeTempDirectory({ directory }),
          maxBytes: limit,
        });
      }),
      import: (
        content: string,
        options: Partial<{ sha256: string; headId: string; threadId: ThreadId }> = {},
      ) =>
        Effect.gen(function* () {
          const received = path.join(directory, "received");
          yield* fileSystem.writeFileString(received, content);
          return yield* fixture.target.importSession({
            threadId,
            path: received,
            sha256: NodeCrypto.createHash("sha256").update(content).digest("hex"),
            cwd,
            maxBytes,
            ...options,
          });
        }),
      read: (file: string) => fileSystem.readFileString(file),
      /** Everything in the home that sessions are imported into. */
      entries: fileSystem
        .readDirectory(to, { recursive: true })
        .pipe(Effect.map((names) => names.toSorted())),
    };
  });

  const assertPortable = (text: string) => {
    for (const said of Object.values(SAID)) assert.include(text, said);
    for (const hostile of [...Object.values(HOSTILE), TOKEN]) assert.notInclude(text, hostile);
    assert.include(text, "/api/hooks/task-1/[withheld]");
    assert.include(text, "had not finished when this session moved");
  };

  it.live(`a ${provider} session arrives as its conversation only, for the folder here`, () =>
    Effect.gen(function* () {
      const session = yield* setUp;
      const sent = yield* session.export();
      const exported = yield* session.read(sent.path);
      assertPortable(exported);

      const headId = sent.headId ?? session.headId;
      const place = headId === undefined ? {} : { headId };
      const received = yield* session.import(exported, place);
      const saved = yield* session.saved(received.nativeThreadId);
      if (saved === undefined) return yield* Effect.die("nothing was saved");
      assertPortable(saved);
      assert.include(saved, session.cwd);
      assert.deepEqual(session.counted(saved), []);
      const savedHeadId = received.headId ?? headId;
      if (savedHeadId !== undefined) assert.include(saved, savedHeadId);

      // Its own id, so that a thread can come back to a machine that still has the first copy.
      assert.notEqual(received.nativeThreadId, session.nativeThreadId);
      const again = yield* session.import(exported, place);
      assert.equal(again.nativeThreadId, received.nativeThreadId);
      const other = yield* session.import(exported, {
        ...place,
        threadId: ThreadId.make("thread:import:other"),
      });
      assert.notEqual(other.nativeThreadId, received.nativeThreadId);
      yield* received.undo;
      assert.isUndefined(yield* session.saved(received.nativeThreadId));
      assert.isDefined(yield* session.saved(other.nativeThreadId));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(`a ${provider} session is not trusted, and one that is not whole leaves nothing`, () =>
    Effect.gen(function* () {
      const session = yield* setUp;
      const place = session.headId === undefined ? {} : { headId: session.headId };
      const uncleaned = yield* session.import(session.raw, place);
      assertPortable((yield* session.saved(uncleaned.nativeThreadId)) ?? "");
      yield* uncleaned.undo;

      const before = yield* session.entries;
      const large = yield* session.export(10).pipe(Effect.flip);
      assert.include(large.message, "over the");
      const { path: file } = yield* session.export();
      const good = yield* session.read(file);
      for (const [attempt, reason] of [
        [session.import(good, { sha256: "0".repeat(64) }), "damaged"],
        [session.import(""), "whole conversation"],
        [session.import(good, { headId: "an-entry-it-does-not-have" }), "whole conversation"],
      ] as const) {
        assert.include((yield* attempt.pipe(Effect.flip)).message, reason);
        assert.isUndefined(yield* session.saved(uncleaned.nativeThreadId));
        // Also no half-written file and no folder that was made for one.
        assert.deepEqual(yield* session.entries, before);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
};
