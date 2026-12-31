import type { ProviderAdapterSessionMove } from "@t3tools/provider-core/server/ProviderAdapter";
import {
  forEachLine,
  importedSessionId,
  incompleteSession,
  makeSessionFiles,
  missingSession,
  sessionMoveFailed,
  untilSaved,
} from "@t3tools/provider-core/server/sessionFileMove";
import { makeToolCalls } from "@t3tools/provider-core/server/sessionTranscript";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { collectToolCalls, portableClaudeLine } from "./claudeSessionTranscript.ts";
import { sessionSecrets } from "./sessionSecrets.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROJECT_SCAN_CONCURRENCY = 16;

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
  const files = makeSessionFiles({ fileSystem, path });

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
    const calls = makeToolCalls(sessionSecrets);
    const lines = files.lines(input.source, input.size);
    yield* forEachLine(lines, (line) => collectToolCalls(line, calls));
    let hasHead = input.headId === undefined;
    let hasLast = input.lastId === undefined;
    let conversation = false;
    const written = yield* files.rewrite({
      lines,
      target: input.target,
      maxBytes: input.maxBytes,
      portable: (line) => {
        const portable = portableClaudeLine(line, calls, input.as);
        if (portable === undefined) return undefined;
        conversation ||= portable.conversation;
        hasHead ||= portable.conversation && portable.uuid === input.headId;
        hasLast ||= [portable.uuid, portable.copyOf].includes(input.lastId);
        return portable;
      },
    });
    if (!conversation || !hasHead || !hasLast) return yield* incompleteSession();
    return written;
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
      const { source } = yield* untilSaved(
        Effect.gen(function* () {
          const found = yield* locate(nativeThreadId);
          if (found === undefined) return yield* missingSession();
          const saved = yield* Stream.runFold(
            files.lines(found.file, found.size),
            () => awaited === undefined,
            (seen, line) => seen || (awaited !== undefined && line.includes(awaited)),
          );
          return { saved, source: found };
        }),
      );
      const target = path.join(directory, "session.jsonl");
      const written = yield* rewrite({
        source: source.file,
        size: source.size,
        target,
        headId,
        lastId,
        maxBytes,
      });
      return { path: target, ...written };
    },
    Effect.catchTags({ PlatformError: sessionMoveFailed("Its session file could not be read.") }),
  );

  const importSession: ProviderAdapterSessionMove["importSession"] = Effect.fn(
    "ClaudeSessionMove.importSession",
  )(
    function* ({ threadId, path: source, sha256, headId, cwd, maxBytes }) {
      const size = yield* files.verify(source, sha256);
      const nativeThreadId = importedSessionId("claude-session", threadId);
      const folder = yield* fileSystem.realPath(cwd);
      // Claude looks a session up by its id in every folder, so a cut name is found too.
      const directory = path.join(projectsDir, folder.replace(/[^a-zA-Z0-9]/g, "-").slice(0, 200));
      const { undo } = yield* files.place(
        path.join(directory, `${nativeThreadId}.jsonl`),
        (partial) =>
          rewrite({
            source,
            size,
            target: partial,
            as: { sessionId: nativeThreadId, cwd: folder },
            headId,
            maxBytes,
          }),
      );
      return { nativeThreadId, undo };
    },
    Effect.catchTags({
      PlatformError: sessionMoveFailed("Its session could not be saved on this machine."),
    }),
  );

  return {
    format: "claude-code-transcript",
    version: 1,
    exportSession,
    importSession,
  };
};
