import {
  type ProviderAdapterSessionMove,
  ProviderSessionMoveError,
} from "@t3tools/provider-core/server/ProviderAdapter";
import {
  incompleteSession,
  makeSessionFiles,
  missingSession,
  sessionMoveFailed,
} from "@t3tools/provider-core/server/sessionFileMove";
import type { SessionSecrets } from "@t3tools/provider-core/server/sessionTranscript";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import type { OpenCodeCommandResult, OpenCodeRuntimeError } from "./OpenCodeRuntime.ts";
import {
  makeOpenCodeTarget,
  type OpenCodeGeneration,
  type OpenCodeTarget,
  portableOpenCodeSession,
} from "./sessionTranscript.ts";

const SESSION_ID = /^ses_[0-9A-Za-z]+$/;
const COMMAND_TIMEOUT = "2 minutes";
/** An export holds what stays behind too, so it may be this many times what a move carries. */
const EXPORT_BYTES_PER_MOVED_BYTE = 4;

/** `--standalone` keeps the second generation from starting a server that stays. */
const COMMANDS = {
  v1: { export: ["export"], import: ["import"], remove: ["session", "delete"] },
  v2: {
    export: ["session", "export", "--standalone"],
    import: ["session", "import", "--standalone"],
    remove: ["session", "delete", "--standalone"],
  },
} satisfies Record<OpenCodeGeneration, unknown>;

/**
 * Moves an OpenCode session with OpenCode's own export and import, which only reach the sessions of
 * the installation here. The two generations write different files, so a move between them is
 * refused by their formats.
 */
export const makeOpenCodeSessionMove = ({
  generation,
  run: runCommand,
  secrets,
  fileSystem,
  path,
}: {
  readonly generation: OpenCodeGeneration;
  /** Runs this instance's OpenCode with its environment. */
  readonly run: (
    args: ReadonlyArray<string>,
    cwd: string,
    maxStdoutBytes?: number,
  ) => Effect.Effect<OpenCodeCommandResult, OpenCodeRuntimeError>;
  readonly secrets: SessionSecrets;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}): ProviderAdapterSessionMove => {
  const files = makeSessionFiles({ fileSystem, path });
  const commands = COMMANDS[generation];
  const run = (args: ReadonlyArray<string>, cwd: string, maxStdoutBytes?: number) =>
    runCommand(args, cwd, maxStdoutBytes).pipe(
      Effect.timeoutOrElse({
        duration: COMMAND_TIMEOUT,
        orElse: () =>
          Effect.fail(new ProviderSessionMoveError({ reason: "OpenCode did not answer." })),
      }),
    );
  const tooLarge = (maxBytes: number) =>
    new ProviderSessionMoveError({
      reason: `Its session is over the ${Math.floor(maxBytes / 1024 / 1024)} MB a move carries.`,
    });

  /** Writes the portable session as one line. */
  const rewrite = Effect.fn("OpenCodeSessionMove.rewrite")(function* (input: {
    readonly exported: string;
    readonly headId?: string | undefined;
    readonly lastPromptId?: string | undefined;
    readonly rewound?: boolean | undefined;
    readonly target: string;
    readonly as?: OpenCodeTarget;
    readonly maxBytes: number;
  }) {
    const { exported, headId, lastPromptId, rewound, as } = input;
    const portable = (target?: OpenCodeTarget) =>
      portableOpenCodeSession({
        generation,
        exported,
        headId,
        lastPromptId,
        rewound,
        secrets,
        target,
      });
    const session = portable(as);
    if (session === undefined) return yield* incompleteSession();
    const { line } = session;
    const targetBytes =
      as === undefined ? 0 : Buffer.byteLength(line) - Buffer.byteLength(portable()?.line ?? "");
    const written = yield* files.rewrite({
      lines: Stream.make(line),
      target: input.target,
      maxBytes: input.maxBytes,
      portable: () => ({ line, targetBytes }),
    });
    return { ...written, ...(session.headId === undefined ? {} : { headId: session.headId }) };
  });

  const exportSession: ProviderAdapterSessionMove["exportSession"] = Effect.fn(
    "OpenCodeSessionMove.exportSession",
  )(
    function* ({ nativeThreadId, lastNativeTurnId, headId, rewound, directory, maxBytes }) {
      if (!SESSION_ID.test(nativeThreadId)) return yield* missingSession();
      const exportLimit = maxBytes * EXPORT_BYTES_PER_MOVED_BYTE;
      const { stdout, code } = yield* run(
        [...commands.export, nativeThreadId],
        directory,
        exportLimit + 1,
      );
      if (code !== 0) {
        return yield* new ProviderSessionMoveError({
          reason: "OpenCode could not export its session.",
        });
      }
      if (Buffer.byteLength(stdout) > exportLimit) return yield* tooLarge(maxBytes);
      const target = path.join(directory, "session.jsonl");
      const written = yield* rewrite({
        exported: stdout.slice(stdout.indexOf("{")),
        headId,
        // A turn without a prompt of its own is recorded under an id that OpenCode does not know.
        lastPromptId: lastNativeTurnId?.startsWith("msg_") ? lastNativeTurnId : undefined,
        rewound,
        target,
        maxBytes,
      });
      return { path: target, ...written };
    },
    Effect.catchTags({
      PlatformError: sessionMoveFailed("Its session file could not be read."),
      OpenCodeRuntimeError: sessionMoveFailed("OpenCode could not export its session."),
    }),
  );

  const importSession: ProviderAdapterSessionMove["importSession"] = Effect.fn(
    "OpenCodeSessionMove.importSession",
  )(
    function* ({ threadId, path: source, sha256, headId, cwd, maxBytes }) {
      if ((yield* files.verify(source, sha256)) > maxBytes) return yield* tooLarge(maxBytes);
      const folder = yield* fileSystem.realPath(cwd);
      const as = makeOpenCodeTarget(threadId, folder);
      const remove = run([...commands.remove, as.sessionId], folder).pipe(Effect.ignore);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-opencode-session-",
          });
          const target = path.join(directory, "session.json");
          yield* rewrite({
            exported: yield* fileSystem.readFileString(source),
            headId,
            target,
            as,
            maxBytes,
          });
          // OpenCode reports success also where it leaves a session with this id as it was.
          const imported = run([...commands.import, target], folder).pipe(
            Effect.map(({ code, stdout }) => code === 0 && stdout.includes(as.sessionId)),
            Effect.onError(() => remove),
          );
          if (yield* imported) return;
          // What an earlier attempt for this thread left behind.
          yield* remove;
          if (yield* imported) return;
          yield* remove;
          return yield* new ProviderSessionMoveError({
            reason: "OpenCode on this machine did not take its session.",
          });
        }),
      );
      return {
        nativeThreadId: as.sessionId,
        ...(headId === undefined ? {} : { headId: as.newId(headId) }),
        undo: remove,
      };
    },
    Effect.catchTags({
      PlatformError: sessionMoveFailed("Its session could not be saved on this machine."),
      OpenCodeRuntimeError: sessionMoveFailed("OpenCode could not import its session."),
    }),
  );

  return {
    format: generation === "v1" ? "opencode-export" : "opencode2-export",
    version: 1,
    exportSession,
    importSession,
  };
};
