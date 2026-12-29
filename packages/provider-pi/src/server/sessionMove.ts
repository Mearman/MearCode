import type { ProviderAdapterSessionMove } from "@t3tools/provider-core/server/ProviderAdapter";
import {
  forEachLine,
  importedSessionId,
  incompleteSession,
  makeSessionFiles,
  missingSession,
  sessionMoveFailed,
} from "@t3tools/provider-core/server/sessionFileMove";
import {
  encodeJson,
  isObject,
  type Json,
  makeToolCalls,
  parseObject,
  pick,
  type SessionSecrets,
  type ToolCalls,
  unfinishedCallText,
} from "@t3tools/provider-core/server/sessionTranscript";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

/** Pi rewrites older files to this version when it opens them. */
const SESSION_VERSION = 3;
const TEXT_FIELDS = ["type", "text"];
const IMAGE_FIELDS = ["type", "data", "mimeType"];
const ASSISTANT_FIELDS = [
  "role",
  "api",
  "provider",
  "model",
  "stopReason",
  "errorMessage",
  "timestamp",
];
const BASH_FIELDS = [
  "role",
  "command",
  "output",
  "exitCode",
  "cancelled",
  "truncated",
  "timestamp",
];
// The machine a session comes from counts its tokens.
const NO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/**
 * After the bar is the id of an OpenAI item, which the API refuses without the reasoning that came
 * before it. Pi sends a call without one when there is none.
 */
const callId = (id: string) => id.split("|", 1)[0] ?? id;

const contentBlocks = (content: unknown): ReadonlyArray<Json> =>
  Array.isArray(content) ? content.filter(isObject) : [];

const portableBlocks = (content: unknown, calls: ToolCalls, secrets: SessionSecrets) =>
  contentBlocks(content).flatMap((block): ReadonlyArray<Json> => {
    if (block.type === "text") return [pick(block, TEXT_FIELDS)];
    if (block.type === "image") return [pick(block, IMAGE_FIELDS)];
    if (block.type !== "toolCall" || typeof block.id !== "string") return [];
    const name = typeof block.name === "string" ? block.name : "tool";
    return calls.result(block.id) !== undefined
      ? [
          {
            type: "toolCall",
            id: callId(block.id),
            name,
            arguments: secrets.toolInput(name, block.arguments),
          },
        ]
      : [{ type: "text", text: unfinishedCallText(name) }];
  });

const portableMessage = (
  message: Json,
  calls: ToolCalls,
  secrets: SessionSecrets,
): Json | undefined => {
  switch (message.role) {
    case "user": {
      const content =
        typeof message.content === "string"
          ? message.content
          : portableBlocks(message.content, calls, secrets);
      return content.length === 0
        ? undefined
        : { ...pick(message, ["role", "timestamp"]), content };
    }
    case "assistant": {
      const content = portableBlocks(message.content, calls, secrets);
      if (content.length === 0) return undefined;
      const calling = content.some((block) => block.type === "toolCall");
      return {
        ...pick(message, ASSISTANT_FIELDS),
        content,
        usage: NO_USAGE,
        ...(message.stopReason === "toolUse" && !calling ? { stopReason: "stop" } : {}),
      };
    }
    case "toolResult": {
      const id = message.toolCallId;
      if (typeof id !== "string" || calls.result(id) === undefined) return undefined;
      const shown = calls.output(id, message.content);
      return {
        ...pick(message, ["role", "toolName", "isError", "timestamp"]),
        toolCallId: callId(id),
        content:
          typeof shown === "string"
            ? [{ type: "text", text: shown }]
            : portableBlocks(shown, calls, secrets),
      };
    }
    // What the person ran with `!`. Pi keeps one with `!!` from the model.
    case "bashExecution":
      return message.excludeFromContext === true ? undefined : pick(message, BASH_FIELDS);
    default:
      return undefined;
  }
};

/** The content that Pi shows the model in place of what an earlier entry holds. */
const portableReplacement = (
  replacement: unknown,
  target: Json,
  calls: ToolCalls,
  secrets: SessionSecrets,
) => {
  if (replacement === null) return null;
  if (!isObject(replacement)) return undefined;
  const message = portableMessage({ ...target, content: replacement.content }, calls, secrets);
  return message === undefined ? null : { content: message.content };
};

const collectCalls = (message: Json, calls: ToolCalls) => {
  if (message.role === "toolResult" && typeof message.toolCallId === "string") {
    calls.answered(message.toolCallId);
  }
  if (message.role !== "assistant") return;
  for (const block of contentBlocks(message.content)) {
    if (block.type === "toolCall" && typeof block.id === "string") {
      calls.called(block.id, typeof block.name === "string" ? block.name : null, block.arguments);
    }
  }
};

/**
 * Moves a Pi session, one file with a tree of entries, as the branch the thread is on. Only the
 * conversation passes, also on the way in: Pi's extensions read their state back from the rest.
 */
export const makePiSessionMove = ({
  sessionsDir,
  secrets,
  fileSystem,
  path,
}: {
  readonly sessionsDir: Effect.Effect<string>;
  readonly secrets: SessionSecrets;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}): ProviderAdapterSessionMove => {
  const files = makeSessionFiles({ fileSystem, path });

  /** Writes the branch that ends at `headId`, or at the newest entry, and says where it ends. */
  const rewrite = Effect.fn("PiSessionMove.rewrite")(function* (input: {
    readonly source: string;
    readonly size: number;
    readonly target: string;
    readonly as?: { readonly id: string; readonly cwd: string };
    readonly headId?: string | undefined;
    readonly lastTurnId?: string | undefined;
    readonly maxBytes: number;
  }) {
    const lines = files.lines(input.source, input.size);
    const parents = new Map<string, string | null>();
    const messages = new Set<string>();
    let leafId: string | undefined;
    yield* forEachLine(lines, (line) => {
      const entry = parseObject(line);
      if (entry === undefined || entry.type === "session" || typeof entry.id !== "string") return;
      parents.set(entry.id, typeof entry.parentId === "string" ? entry.parentId : null);
      leafId = entry.id;
      if (entry.type === "message") messages.add(entry.id);
    });
    const branchTo = (tip: string | undefined) => {
      const found = new Set<string>();
      let next: string | null | undefined = tip;
      while (next != null && parents.has(next) && !found.has(next)) {
        found.add(next);
        next = parents.get(next);
      }
      return found;
    };
    let branch = branchTo(input.headId ?? leafId);
    // A stopped turn can end before T3 Code learns where Pi is, and then the head is the one before.
    if (input.lastTurnId !== undefined && !branch.has(input.lastTurnId)) {
      const newest = branchTo(leafId);
      if (parents.has(input.lastTurnId)) {
        // A turn that is on neither branch would be left behind without a word.
        if (!newest.has(input.lastTurnId) || !newest.has(input.headId ?? "")) {
          return yield* incompleteSession();
        }
        branch = newest;
      } else if (/^[0-9a-f]{8}$|^[0-9a-f-]{36}$/.test(input.lastTurnId)) {
        return yield* incompleteSession();
      } else if ([...newest].some((id) => !branch.has(id) && messages.has(id))) {
        // T3 Code's own name for the turn does not say whether what came after is it, or was left.
        return yield* incompleteSession();
      }
    }
    // Where each entry is on the branch, counted from its end.
    const fromEnd = new Map([...branch].map((id, index) => [id, index]));

    const calls = makeToolCalls(secrets);
    const edited = new Map<string, Json | undefined>();
    const branchEntry = (line: string): (Json & { readonly id: string }) | undefined => {
      const entry = parseObject(line);
      return typeof entry?.id === "string" && branch.has(entry.id)
        ? { ...entry, id: entry.id }
        : undefined;
    };
    yield* forEachLine(lines, (line) => {
      const entry = branchEntry(line);
      if (entry?.type === "context_edit" && typeof entry.targetId === "string") {
        edited.set(entry.targetId, undefined);
      }
      if (entry?.type === "message" && isObject(entry.message)) collectCalls(entry.message, calls);
    });

    const kept: Array<string> = [];
    // Those of `kept` that are further from the end than all before them, in their order.
    const furthest: Array<{ readonly id: string; readonly fromEnd: number }> = [];
    /** The first kept entry that is no further from the end than `start`, found by halving. */
    const firstFrom = (start: number) => {
      let [low, high] = [0, furthest.length];
      while (low < high) {
        const middle = (low + high) >> 1;
        if (furthest[middle]!.fromEnd <= start) high = middle;
        else low = middle + 1;
      }
      return furthest[low]?.id;
    };
    const portableEntry = (entry: Json & { readonly id: string }): Json | undefined => {
      switch (entry.type) {
        case "message": {
          if (!isObject(entry.message)) return undefined;
          const message = portableMessage(entry.message, calls, secrets);
          if (message === undefined) return undefined;
          if (edited.has(entry.id)) {
            edited.set(entry.id, pick(entry.message, ["role", "toolCallId"]));
          }
          return { type: "message", message };
        }
        case "compaction": {
          if (typeof entry.summary !== "string") return undefined;
          const start =
            typeof entry.firstKeptEntryId === "string"
              ? fromEnd.get(entry.firstKeptEntryId)
              : undefined;
          return {
            ...pick(entry, ["type", "summary", "tokensBefore"]),
            // Its own id stands for nothing kept from before the summary.
            firstKeptEntryId:
              start === undefined ? entry.id : (firstFrom(start) ?? entry.id),
          };
        }
        case "branch_summary":
          return typeof entry.summary === "string"
            ? { ...pick(entry, ["type", "summary"]), fromId: kept.at(-1) ?? "root" }
            : undefined;
        case "context_edit": {
          const target =
            typeof entry.targetId === "string" ? edited.get(entry.targetId) : undefined;
          if (target === undefined) return undefined;
          const replacement = portableReplacement(entry.replacement, target, calls, secrets);
          return replacement === undefined
            ? undefined
            : { ...pick(entry, ["type", "targetId"]), replacement };
        }
        default:
          return undefined;
      }
    };

    let hasHeader = false;
    let conversation = false;
    const written = yield* files.rewrite({
      lines,
      target: input.target,
      maxBytes: input.maxBytes,
      portable: (line) => {
        if (!hasHeader) {
          const header = parseObject(line);
          if (header?.type !== "session" || header.version !== SESSION_VERSION) return undefined;
          hasHeader = true;
          return {
            line: encodeJson({ ...pick(header, ["type", "version", "timestamp"]), ...input.as }),
            targetBytes: input.as === undefined ? 0 : Buffer.byteLength(encodeJson(input.as)) - 1,
          };
        }
        const entry = branchEntry(line);
        const portable = entry === undefined ? undefined : portableEntry(entry);
        if (entry === undefined || portable === undefined) return undefined;
        const parentId = kept.at(-1) ?? null;
        kept.push(entry.id);
        const place = fromEnd.get(entry.id)!;
        if (place < (furthest.at(-1)?.fromEnd ?? Infinity)) {
          furthest.push({ id: entry.id, fromEnd: place });
        }
        conversation ||= portable.type === "message";
        return {
          line: secrets.text(
            encodeJson({ ...pick(entry, ["id", "timestamp"]), parentId, ...portable }),
          ),
        };
      },
    });
    const headId = kept.at(-1);
    if (!hasHeader || !conversation || headId === undefined) return yield* incompleteSession();
    return { ...written, headId };
  });

  const exportSession: ProviderAdapterSessionMove["exportSession"] = Effect.fn(
    "PiSessionMove.exportSession",
  )(
    // Pi's native id is the path of the session's file.
    function* ({ nativeThreadId: source, headId, lastNativeTurnId, directory, maxBytes }) {
      const info = yield* fileSystem
        .lstat(source)
        .pipe(Effect.catchTags({ PlatformError: () => Effect.undefined }));
      if (info?.type !== "File") return yield* missingSession();
      const target = path.join(directory, "session.jsonl");
      const written = yield* rewrite({
        source,
        size: Number(info.size),
        target,
        headId,
        lastTurnId: lastNativeTurnId,
        maxBytes,
      });
      return { path: target, ...written };
    },
    Effect.catchTags({ PlatformError: sessionMoveFailed("Its session file could not be read.") }),
  );

  const importSession: ProviderAdapterSessionMove["importSession"] = Effect.fn(
    "PiSessionMove.importSession",
  )(
    function* ({ threadId, path: source, sha256, headId, cwd, maxBytes }) {
      const size = yield* files.verify(source, sha256);
      const id = importedSessionId("pi-session", threadId);
      const folder = yield* fileSystem.realPath(cwd);
      const target = path.join(
        yield* sessionsDir,
        `--${folder.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`,
        `${id}.jsonl`,
      );
      const as = { id, cwd: folder };
      const { written, undo } = yield* files.place(target, (partial) =>
        rewrite({ source, size, target: partial, as, headId, maxBytes }),
      );
      return { nativeThreadId: target, headId: written.headId, undo };
    },
    Effect.catchTags({
      PlatformError: sessionMoveFailed("Its session could not be saved on this machine."),
    }),
  );

  return { format: "pi-session", version: 1, exportSession, importSession };
};
