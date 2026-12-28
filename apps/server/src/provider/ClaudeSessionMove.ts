// oxlint-disable-next-line effecttsgo/node-builtin-import -- An incremental digest, so a session file is never held whole.
import * as NodeCrypto from "node:crypto";

import {
  type ProviderAdapterSessionMove,
  ProviderSessionMoveError,
} from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import {
  type ClaudeToolResults,
  collectToolResults,
  portableClaudeLine,
} from "./claudeSessionTranscript.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINES_PER_WRITE = 256;
// Claude saves a turn's last message after it reports the turn done.
const SAVE_CHECKS = 20;
const SAVE_CHECK_INTERVAL = "250 millis";
const PROJECT_SCAN_CONCURRENCY = 16;

const failed = (reason: string) => (cause: unknown) =>
  new ProviderSessionMoveError({ reason, cause });

/** The id a thread's imported session gets: its own, since the source may be this machine too. */
const importedSessionId = (threadId: string) => {
  const hex = NodeCrypto.createHash("sha256").update(`claude-session\n${threadId}`).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
};

/**
 * Moves a Claude session as its transcript, `projects/<folder>/<session>.jsonl`. The folders beside
 * it stay behind: subagent transcripts and saved tool output, and `file-history`, which holds copies
 * of the project's files. `configDir` is this instance's Claude home.
 */
export const makeClaudeSessionMove = ({
  configDir,
  fileSystem,
  path,
}: {
  readonly configDir: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}): ProviderAdapterSessionMove => {
  const projectsDir = path.join(configDir, "projects");

  /** The session's transcript, the newest where several folders have one. Links are not followed. */
  const locate = Effect.fn("ClaudeSessionMove.locate")(function* (sessionId: string) {
    if (!UUID.test(sessionId)) return undefined;
    const projects = yield* fileSystem.readDirectory(projectsDir);
    const found = yield* Effect.forEach(
      projects,
      (project) => {
        const file = path.join(projectsDir, project, `${sessionId}.jsonl`);
        return fileSystem.lstat(file).pipe(
          Effect.map((info) => (info.type === "File" ? [{ file, info }] : [])),
          Effect.orElseSucceed(() => []),
        );
      },
      { concurrency: PROJECT_SCAN_CONCURRENCY },
    );
    return found
      .flat()
      .map(({ file, info }) => ({
        file,
        size: Number(info.size),
        savedAt: Option.getOrUndefined(info.mtime)?.getTime() ?? 0,
      }))
      .toSorted((left, right) => right.savedAt - left.savedAt)[0];
  });

  // Reading a set number of bytes keeps out what Claude appends meanwhile.
  const lines = (file: string, size: number) =>
    fileSystem.stream(file, { bytesToRead: size }).pipe(Stream.decodeText(), Stream.splitLines);

  const toolResults = Effect.fnUntraced(function* (file: string, size: number) {
    const results: ClaudeToolResults = new Map();
    yield* lines(file, size).pipe(
      Stream.runForEach((line) => Effect.sync(() => collectToolResults(line, results))),
    );
    return results;
  });

  /** Writes the portable lines of `source` to the new file `target`. */
  const rewrite = Effect.fn("ClaudeSessionMove.rewrite")(function* (input: {
    readonly source: string;
    readonly size: number;
    readonly target: string;
    readonly as?: { readonly sessionId: string; readonly cwd: string };
    /** The entry the conversation goes on from, which has to be a message under this very id. */
    readonly headId?: string | undefined;
    /** The last message, which compaction can have copied under a new id. */
    readonly lastId?: string | undefined;
    /** Counted without what `as` adds, so that a session which could leave can arrive. */
    readonly maxBytes: number;
  }) {
    const results = yield* toolResults(input.source, input.size);
    let hasHead = input.headId === undefined;
    let hasLast = input.lastId === undefined;
    const hash = NodeCrypto.createHash("sha256");
    let sizeBytes = 0;
    let conversation = false;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(input.target, { flag: "wx", mode: 0o600 });
        yield* lines(input.source, input.size).pipe(
          Stream.grouped(LINES_PER_WRITE),
          Stream.runForEach((group) =>
            Effect.gen(function* () {
              let text = "";
              let placeBytes = 0;
              for (const line of group) {
                const portable = portableClaudeLine(line, results, input.as);
                if (portable === undefined) continue;
                conversation ||= portable.conversation;
                hasHead ||= portable.conversation && portable.uuid === input.headId;
                hasLast ||= [portable.uuid, portable.copyOf].includes(input.lastId);
                text += `${portable.line}\n`;
                placeBytes += portable.targetBytes;
              }
              const bytes = Buffer.from(text);
              sizeBytes += bytes.byteLength - placeBytes;
              if (sizeBytes > input.maxBytes) {
                return yield* new ProviderSessionMoveError({
                  reason: `Its session is over the ${Math.floor(input.maxBytes / 1024 / 1024)} MB a move carries.`,
                });
              }
              hash.update(bytes);
              yield* file.writeAll(bytes);
            }),
          ),
        );
      }),
    );
    if (!conversation || !hasHead || !hasLast) {
      return yield* new ProviderSessionMoveError({
        reason: "Its session file does not hold the whole conversation.",
      });
    }
    return { sizeBytes, sha256: hash.digest("hex") };
  });

  const exportSession: ProviderAdapterSessionMove["exportSession"] = Effect.fn(
    "ClaudeSessionMove.exportSession",
  )(
    function* ({ nativeThreadId, lastNativeTurnId, headId, directory, maxBytes }) {
      // A turn without a reply of its own is recorded under an id that Claude does not know.
      const lastId =
        headId === undefined && lastNativeTurnId !== undefined && UUID.test(lastNativeTurnId)
          ? lastNativeTurnId
          : undefined;
      const awaited = headId ?? lastId;
      const target = path.join(directory, "session.jsonl");
      for (let check = 1; ; check += 1) {
        const source = yield* locate(nativeThreadId);
        if (source === undefined) {
          return yield* new ProviderSessionMoveError({
            reason: "Its session file is not on the machine it came from.",
          });
        }
        const saved = yield* Stream.runFold(
          lines(source.file, source.size),
          () => awaited === undefined,
          (found, line) => found || (awaited !== undefined && line.includes(awaited)),
        );
        if (saved || check === SAVE_CHECKS) {
          const written = yield* rewrite({
            source: source.file,
            size: source.size,
            target,
            headId,
            lastId,
            maxBytes,
          });
          return { path: target, ...written };
        }
        yield* Effect.sleep(SAVE_CHECK_INTERVAL);
      }
    },
    Effect.catchTags({ PlatformError: failed("Its session file could not be read.") }),
  );

  const importSession: ProviderAdapterSessionMove["importSession"] = Effect.fn(
    "ClaudeSessionMove.importSession",
  )(
    function* ({ threadId, path: source, sha256, headId, cwd, maxBytes }) {
      const hash = yield* fileSystem.stream(source).pipe(
        Stream.runFold(
          () => NodeCrypto.createHash("sha256"),
          (digest, chunk) => digest.update(chunk),
        ),
      );
      if (hash.digest("hex") !== sha256) {
        return yield* new ProviderSessionMoveError({
          reason: "Its session file was damaged on the way.",
        });
      }
      const nativeThreadId = importedSessionId(threadId);
      const folder = yield* fileSystem.realPath(cwd);
      // Claude looks a session up by its id in every folder, so a cut name is found too.
      const directory = path.join(projectsDir, folder.replace(/[^a-zA-Z0-9]/g, "-").slice(0, 200));
      const target = path.join(directory, `${nativeThreadId}.jsonl`);
      const partial = `${target}.partial`;
      const { size } = yield* fileSystem.stat(source);
      yield* fileSystem.makeDirectory(directory, { recursive: true, mode: 0o700 });
      yield* fileSystem.remove(partial, { force: true });
      yield* rewrite({
        source,
        size: Number(size),
        target: partial,
        as: { sessionId: nativeThreadId, cwd: folder },
        headId,
        maxBytes,
      }).pipe(
        Effect.andThen(fileSystem.rename(partial, target)),
        Effect.onError(() => fileSystem.remove(partial, { force: true }).pipe(Effect.ignore)),
      );
      return {
        nativeThreadId,
        undo: fileSystem.remove(target, { force: true }).pipe(Effect.ignore),
      };
    },
    Effect.catchTags({ PlatformError: failed("Its session could not be saved on this machine.") }),
  );

  return {
    format: "claude-code-transcript",
    version: 1,
    exportSession,
    importSession,
  };
};
