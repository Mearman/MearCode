// oxlint-disable-next-line effecttsgo/node-builtin-import -- An incremental digest, so a session file is never held whole.
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { ProviderSessionMoveError } from "./ProviderAdapter.ts";

const LINES_PER_WRITE = 256;
const SAVE_CHECKS = 20;
const SAVE_CHECK_INTERVAL = "250 millis";

export const sessionMoveFailed = (reason: string) => (cause: unknown) =>
  new ProviderSessionMoveError({ reason, cause });

export const incompleteSession = () =>
  new ProviderSessionMoveError({
    reason: "Its session file does not hold the whole conversation.",
  });

export const missingSession = () =>
  new ProviderSessionMoveError({ reason: "Its session file is not on the machine it came from." });

/** The id a thread's imported session gets: its own, since the source may be this machine too. */
export const importedSessionId = (kind: string, threadId: string) => {
  const hex = NodeCrypto.createHash("sha256").update(`${kind}\n${threadId}`).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
};

/**
 * Looks until the last turn is saved, since a provider can save its end after it reports the turn
 * done. What it finds after a while stands, and is refused if it is not whole.
 */
export const untilSaved = Effect.fn("SessionFileMove.untilSaved")(function* <
  A extends { readonly saved: boolean },
  E,
  R,
>(look: Effect.Effect<A, E, R>) {
  for (let check = 1; ; check += 1) {
    const found = yield* look;
    if (found.saved || check === SAVE_CHECKS) return found;
    yield* Effect.sleep(SAVE_CHECK_INTERVAL);
  }
});

export const forEachLine = <E, R>(
  lines: Stream.Stream<string, E, R>,
  use: (line: string) => void,
) => lines.pipe(Stream.runForEach((line) => Effect.sync(() => use(line))));

export interface PortableLine {
  readonly line: string;
  /** How much of the line, in bytes, only says where the session is now. */
  readonly targetBytes?: number | undefined;
}

/** The parts of a session move that do not depend on whose session it is. */
export const makeSessionFiles = ({
  fileSystem,
  path,
}: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}) => {
  /** Reading a set number of bytes keeps out what the provider appends meanwhile. */
  const lines = (file: string, size: number) =>
    fileSystem.stream(file, { bytesToRead: size }).pipe(Stream.decodeText(), Stream.splitLines);

  /**
   * Writes what `portable` makes of each of `lines` to the new file `target`. The limit
   * leaves out `targetBytes`, so that a session which could leave can arrive.
   */
  const rewrite = Effect.fn("SessionFileMove.rewrite")(function* <E>(input: {
    readonly lines: Stream.Stream<string, E>;
    readonly target: string;
    readonly maxBytes: number;
    readonly portable: (line: string) => PortableLine | undefined;
  }) {
    const hash = NodeCrypto.createHash("sha256");
    let sizeBytes = 0;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(input.target, { flag: "wx", mode: 0o600 });
        yield* input.lines.pipe(
          Stream.grouped(LINES_PER_WRITE),
          Stream.runForEach((group) =>
            Effect.gen(function* () {
              let text = "";
              let targetBytes = 0;
              for (const line of group) {
                const portable = input.portable(line);
                if (portable === undefined) continue;
                text += `${portable.line}\n`;
                targetBytes += portable.targetBytes ?? 0;
              }
              const bytes = Buffer.from(text);
              sizeBytes += bytes.byteLength - targetBytes;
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
    return { sizeBytes, sha256: hash.digest("hex") };
  });

  /** Refuses a received file that is not the one that was sent. */
  const verify = Effect.fn("SessionFileMove.verify")(function* (file: string, sha256: string) {
    const hash = yield* fileSystem.stream(file).pipe(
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
    return Number((yield* fileSystem.stat(file)).size);
  });

  /** Puts what `write` makes at `target` in one step, so that a provider never sees half of it. */
  const place = Effect.fn("SessionFileMove.place")(function* <A, E>(
    target: string,
    write: (partial: string) => Effect.Effect<A, E>,
  ) {
    const partial = `${target}.partial`;
    // The folders that are not there yet, the innermost first.
    const missing: Array<string> = [];
    for (let folder = path.dirname(target); !(yield* fileSystem.exists(folder)); ) {
      missing.push(folder);
      folder = path.dirname(folder);
    }
    yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true, mode: 0o700 });
    yield* fileSystem.remove(partial, { force: true });
    // Only an empty one goes, as another import can have put a session there meanwhile.
    const removeMade = Effect.forEach(missing, (folder) =>
      fileSystem.readDirectory(folder).pipe(
        Effect.flatMap((entries) =>
          entries.length === 0 ? fileSystem.remove(folder, { recursive: true }) : Effect.void,
        ),
        Effect.ignore,
      ),
    );
    const written = yield* write(partial).pipe(
      Effect.tap(() => fileSystem.rename(partial, target)),
      Effect.onError(() =>
        fileSystem
          .remove(partial, { force: true })
          .pipe(Effect.ignore, Effect.andThen(removeMade)),
      ),
    );
    return { written, undo: fileSystem.remove(target, { force: true }).pipe(Effect.ignore) };
  });

  return { lines, rewrite, verify, place };
};
