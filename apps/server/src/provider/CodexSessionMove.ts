import * as NodeZlib from "node:zlib";

import * as NodeStream from "@effect/platform-node/NodeStream";
import {
  type ProviderAdapterSessionMove,
  ProviderSessionMoveError,
} from "@t3tools/provider-core/server/ProviderAdapter";
import {
  forEachLine,
  importedSessionId,
  incompleteSession,
  makeSessionFiles,
  missingSession,
  sessionMoveFailed,
  untilSaved,
} from "@t3tools/provider-core/server/sessionFileMove";
import {
  isObject,
  parseObject,
  type SessionSecrets,
} from "@t3tools/provider-core/server/sessionTranscript";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import {
  type CodexSessionMeta,
  endedCodexTurnId,
  makeCodexTranscript,
  parseCodexSessionMeta,
} from "./codexSessionTranscript.ts";

const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID = new RegExp(`^${UUID_PATTERN}$`, "i");
/** A rewound thread goes on in a file of its own, named `<thread id>_<rollout id>`. */
const ROLLOUT = new RegExp(
  `^rollout-.*-(${UUID_PATTERN})(?:_(${UUID_PATTERN}))?\\.jsonl(\\.zst)?$`,
  "i",
);
const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/;

interface Rollout {
  readonly file: string;
  readonly name: string;
  readonly threadId: string;
  readonly rolloutId: string;
}

/** A rollout and where the one that goes on from it left it. */
interface Segment {
  readonly file: string;
  readonly size: number;
  readonly endOrdinal: number | undefined;
}

/**
 * Moves a Codex session as one rollout, `sessions/<year>/<month>/<day>/rollout-<time>-<id>.jsonl`,
 * from which Codex builds its own databases again. `homePath` is the Codex home that holds the
 * sessions of this instance.
 */
export const makeCodexSessionMove = ({
  homePath,
  modelProvider,
  secrets,
  fileSystem,
  path,
}: {
  readonly homePath: string;
  /** The one this instance uses. Codex resumes no session without one, or with one it does not know. */
  readonly modelProvider: Effect.Effect<string>;
  readonly secrets: SessionSecrets;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}): ProviderAdapterSessionMove => {
  const files = makeSessionFiles({ fileSystem, path });

  const listRollouts = Effect.forEach(["sessions", "archived_sessions"], (folder) => {
    const root = path.join(homePath, folder);
    return fileSystem.readDirectory(root, { recursive: true }).pipe(
      Effect.catchTags({ PlatformError: () => Effect.succeed([]) }),
      Effect.map((names) =>
        names.flatMap((relative): ReadonlyArray<Rollout> => {
          const name = path.basename(relative);
          const [, threadId, rolloutId = threadId] = ROLLOUT.exec(name) ?? [];
          return threadId === undefined || rolloutId === undefined
            ? []
            : [{ file: path.join(root, relative), name, threadId, rolloutId }];
        }),
      ),
    );
  }).pipe(Effect.map((found) => found.flat()));

  const read = (file: string, size: number) =>
    file.endsWith(".zst")
      ? fileSystem.stream(file).pipe(
          NodeStream.pipeThroughSimple(() => NodeZlib.createZstdDecompress()),
          Stream.decodeText(),
          Stream.splitLines,
        )
      : files.lines(file, size);

  /**
   * The rollouts that hold a thread, oldest first. A rewind or a fork starts a new one, which names
   * the part of an earlier one that it goes on from.
   */
  const locate = Effect.fn("CodexSessionMove.locate")(function* (
    threadId: string,
    rollouts: ReadonlyArray<Rollout>,
  ) {
    // Names start with the time. Where a file is there compressed too, the plain one is newer.
    const newest = (found: ReadonlyArray<Rollout>) =>
      found
        .toSorted((left, right) =>
          left.name.replace(/\.zst$/, "") === right.name.replace(/\.zst$/, "")
            ? right.name.length - left.name.length
            : left.name < right.name
              ? -1
              : 1,
        )
        .at(-1);
    const segments: Array<Segment> = [];
    const seen = new Set<string>();
    let meta: CodexSessionMeta | undefined;
    let next = newest(rollouts.filter((rollout) => rollout.threadId === threadId));
    let endOrdinal: number | undefined;
    while (next !== undefined && !seen.has(next.rolloutId)) {
      seen.add(next.rolloutId);
      const { file } = next;
      const info = yield* fileSystem.lstat(file);
      if (info.type !== "File") return yield* missingSession();
      const size = Number(info.size);
      const head = yield* read(file, size).pipe(Stream.runHead);
      const found = parseCodexSessionMeta(Option.getOrElse(head, () => ""));
      if (found === undefined) return yield* incompleteSession();
      meta ??= found;
      segments.unshift({ file, size, endOrdinal });
      const base = found.payload.history_base;
      if (!isObject(base)) return { meta, segments };
      if (typeof base.thread_id !== "string" || typeof base.end_ordinal_exclusive !== "number") {
        return yield* incompleteSession();
      }
      const { thread_id: baseId } = base;
      endOrdinal = base.end_ordinal_exclusive;
      next = newest(rollouts.filter((rollout) => rollout.rolloutId === baseId));
    }
    return yield* segments.length === 0 ? missingSession() : incompleteSession();
  });

  /** The lines of a thread after the first one of each file. */
  const threadLines = (segments: ReadonlyArray<Segment>) =>
    Stream.fromIterable(segments).pipe(
      Stream.flatMap(({ file, size, endOrdinal }) => {
        const lines = read(file, size).pipe(Stream.drop(1));
        return endOrdinal === undefined
          ? lines
          : lines.pipe(
              Stream.takeWhile((line) => {
                const ordinal = parseObject(line)?.ordinal;
                return typeof ordinal === "number" && ordinal < endOrdinal;
              }),
            );
      }),
    );

  const rewrite = Effect.fn("CodexSessionMove.rewrite")(function* <E>(input: {
    readonly meta: CodexSessionMeta;
    readonly lines: Stream.Stream<string, E>;
    readonly target: string;
    readonly as?: { readonly id: string; readonly cwd: string; readonly modelProvider: string };
    /** The turns the session has to hold. */
    readonly turnIds: ReadonlyArray<string>;
    readonly maxBytes: number;
  }) {
    const { meta, as } = input;
    const transcript = makeCodexTranscript(secrets);
    yield* forEachLine(input.lines, transcript.collect);
    const reason = transcript.unreadable();
    if (reason !== undefined) return yield* new ProviderSessionMoveError({ reason });

    const place =
      as === undefined
        ? undefined
        : { id: as.id, session_id: as.id, cwd: as.cwd, model_provider: as.modelProvider };
    const header = transcript.header(meta);
    const placed = transcript.header(meta, place);
    // Codex refuses a paginated session whose records are not numbered without a gap.
    let ordinal = 0;
    let conversation = false;
    const written = yield* files.rewrite({
      lines: Stream.concat(Stream.make(header), input.lines),
      target: input.target,
      maxBytes: input.maxBytes,
      portable: (line) => {
        if (ordinal === 0) {
          ordinal = 1;
          return {
            line: placed,
            targetBytes: Buffer.byteLength(placed) - Buffer.byteLength(header),
          };
        }
        const numbered = meta.historyMode === "paginated" ? ordinal : undefined;
        const portable = transcript.portable(line, numbered, as?.id);
        if (portable === undefined) return undefined;
        ordinal += 1;
        conversation ||= portable.conversation;
        return {
          line: portable.line,
          targetBytes: portable.targetBytes,
        };
      },
    });
    if (!conversation || !input.turnIds.every(transcript.hasTurn)) {
      return yield* incompleteSession();
    }
    return written;
  });

  const exportSession: ProviderAdapterSessionMove["exportSession"] = Effect.fn(
    "CodexSessionMove.exportSession",
  )(
    function* ({ nativeThreadId, lastNativeTurnId, headId, directory, maxBytes }) {
      // A turn that Codex never started is recorded under an id of this app's own.
      const turnIds = [lastNativeTurnId, headId].filter(
        (id): id is string => id !== undefined && UUID.test(id),
      );
      const awaited = turnIds[0];
      if (!UUID.test(nativeThreadId)) return yield* missingSession();
      // The thread is idle, so what is waited for is added to a file that is there already.
      const rollouts = yield* listRollouts;
      const { saved, meta, lines } = yield* untilSaved(
        Effect.gen(function* () {
          const { meta, segments } = yield* locate(nativeThreadId, rollouts);
          const lines = threadLines(segments);
          const saved =
            awaited === undefined ||
            (yield* Stream.runFold(
              lines,
              () => false,
              (seen, line) =>
                seen || (line.includes(awaited) && endedCodexTurnId(line) === awaited),
            ));
          return { saved, meta, lines };
        }),
      );
      // Its last reply would be missing without a word.
      if (!saved) return yield* incompleteSession();
      const target = path.join(directory, "session.jsonl");
      const written = yield* rewrite({ meta, lines, target, turnIds, maxBytes });
      return { path: target, ...written };
    },
    Effect.catchTags({
      PlatformError: sessionMoveFailed("Its session file could not be read."),
      UnknownError: sessionMoveFailed("Its session file could not be read."),
    }),
  );

  const importSession: ProviderAdapterSessionMove["importSession"] = Effect.fn(
    "CodexSessionMove.importSession",
  )(
    function* ({ threadId, path: source, sha256, headId, cwd, maxBytes }) {
      const size = yield* files.verify(source, sha256);
      const received = files.lines(source, size);
      const head = yield* received.pipe(Stream.runHead);
      const meta = parseCodexSessionMeta(Option.getOrElse(head, () => ""));
      const [start = "", year, month, day, hour, minute, second] =
        TIMESTAMP.exec(meta?.timestamp ?? "") ?? [];
      // The date names folders and the file, so it has to be one: `2026-02-30` is read as March.
      const isDate = Option.exists(DateTime.make(meta?.timestamp ?? ""), (date) =>
        DateTime.formatIso(date).startsWith(start),
      );
      if (meta === undefined || year === undefined || !isDate) {
        return yield* incompleteSession();
      }
      const id = importedSessionId("codex-session", threadId);
      const name = `rollout-${year}-${month}-${day}T${hour}-${minute}-${second}-${id}.jsonl`;
      const target = path.join(homePath, "sessions", year, month, day, name);
      const as = {
        id,
        cwd: yield* fileSystem.realPath(cwd),
        modelProvider: yield* modelProvider,
      };
      const { undo } = yield* files.place(target, (partial) =>
        rewrite({
          meta,
          lines: received.pipe(Stream.drop(1)),
          target: partial,
          as,
          turnIds: headId === undefined ? [] : [headId],
          maxBytes,
        }),
      );
      return { nativeThreadId: id, undo };
    },
    Effect.catchTags({
      PlatformError: sessionMoveFailed("Its session could not be saved on this machine."),
    }),
  );

  return { format: "codex-rollout", version: 1, exportSession, importSession };
};
