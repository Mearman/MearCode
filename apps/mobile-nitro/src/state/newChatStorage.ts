import {
  type CommandOutboxEntry,
  type CommandOutboxFiles,
  type CommandOutboxStoreShape,
  encodeUnsentMessage,
  outboxIdentityOf,
  unsentMessageEntry,
  unsentMessageOf,
} from "@t3tools/client-runtime/platform";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { SavedDraftAttachment } from "./savedDraftAttachment.ts";

/** Where versions before the shared outbox kept every chat. */
const OLD_FILE = "thread-outbox.json";
/** The ids of what was moved out of it, for as long as it cannot be removed. */
const IMPORTED_FILE = "thread-outbox-imported.json";

/** What the shared outbox has no field for and keeps as it is. */
const localFields = {
  pairingId: Schema.optional(Schema.String),
  attachments: Schema.Array(SavedDraftAttachment),
  title: Schema.String,
  projectId: ProjectId,
  projectTitle: Schema.String,
  projectCwd: Schema.String,
  workspaceMode: Schema.Literals(["local", "worktree"]),
  /** The checkout's branch, or a new worktree's base; null takes HEAD. */
  branch: Schema.NullOr(Schema.String),
  startFromOrigin: Schema.Boolean,
  /** Tracked repositories a new worktree takes, by path; absent leaves the choice to the server. */
  repositories: Schema.optional(Schema.Array(Schema.String)),
  /** A pull request whose worktree the thread runs in, checked out at its head first. */
  pullRequestReference: Schema.optional(Schema.String),
  /** The group the thread starts in, under the group's name when it is sent. */
  group: Schema.optional(ThreadGroup),
};
const QueuedNewChat = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  messageId: MessageId,
  commandId: CommandId,
  text: Schema.String,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  /** Context chips the first message carries, such as the pull request it is about. */
  context: Schema.optional(OrchestrationMessageContext),
  createdAt: Schema.String,
  /** Why the server refused it; it then waits for Retry or Delete. */
  failure: Schema.optional(Schema.String),
  ...localFields,
});
export type QueuedNewChat = typeof QueuedNewChat.Type;

const LocalFields = Schema.Struct(localFields);
const decodeLocal = Schema.decodeUnknownOption(LocalFields);
const encodeLocal = Schema.encodeSync(LocalFields);
const decodeOldFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ chats: Schema.Array(Schema.Unknown) })),
);
const decodeOldChat = Schema.decodeUnknownOption(QueuedNewChat);
const ImportedIds = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeImported = Schema.decodeUnknownOption(ImportedIds);
const encodeImported = Schema.encodeSync(ImportedIds);

const storedChat = (chat: QueuedNewChat) => ({
  type: "new-thread-draft" as const,
  message: chat,
  local: encodeLocal(chat),
});

/** Undefined for an entry of another kind, and for a chat that this version cannot read. */
const chatOfEntry = (entry: CommandOutboxEntry): QueuedNewChat | undefined => {
  const stored = unsentMessageOf(entry);
  if (stored?.type !== "new-thread-draft") return undefined;
  const local = Option.getOrUndefined(decodeLocal(stored.local));
  const { modelSelection, runtimeMode, interactionMode } = stored.message;
  if (
    local === undefined ||
    modelSelection === undefined ||
    runtimeMode === undefined ||
    interactionMode === undefined
  ) {
    return undefined;
  }
  return { ...stored.message, modelSelection, runtimeMode, interactionMode, ...local };
};

/** For the store: whether this version can read a message that this app stored. */
export const canReadNewChat = (entry: CommandOutboxEntry) => chatOfEntry(entry) !== undefined;

const entryOfOldChat = (raw: unknown) =>
  decodeOldChat(raw).pipe(Option.flatMap((chat) => encodeUnsentMessage(storedChat(chat))));
const chatsInOldFile = (text: string) =>
  Option.map(decodeOldFile(text), ({ chats }) =>
    chats.map((raw) => Option.getOrElse(entryOfOldChat(raw), () => raw)),
  );
/** The entries of a chat, or of a whole old file, that was imported before it could be read. */
const readOldRecord = (raw: unknown): ReadonlyArray<unknown> | undefined =>
  Option.getOrUndefined(
    typeof raw === "string"
      ? chatsInOldFile(raw)
      : Option.map(entryOfOldChat(raw), (entry) => [entry]),
  );

/** The unsent new chats among the entries of the outbox that all stored actions share. */
export function createNewChatStorage(store: CommandOutboxStoreShape, files: CommandOutboxFiles) {
  /**
   * Moves the old file into the outbox, once. What was moved is noted before anything is listed, so
   * a file that cannot be removed brings nothing back that was sent or deleted since. A chat that
   * cannot be read is stored as it is. The outbox tells the person of it, and each start tries it
   * again.
   */
  const importOldFile = async () => {
    const text = await files.read(OLD_FILE);
    if (text !== null) {
      const imported = decodeImported((await files.read(IMPORTED_FILE)) ?? "[]").pipe(
        Option.getOrElse((): ReadonlyArray<string> => []),
      );
      const known = new Set(imported);
      const raws =
        text.trim() === ""
          ? []
          : Option.getOrElse(chatsInOldFile(text), (): ReadonlyArray<unknown> => [text]);
      const added = raws.filter((raw) => !known.has(outboxIdentityOf(raw)));
      if (added.length > 0) {
        await Effect.runPromise(store.importEntries(added));
        await files.write(
          IMPORTED_FILE,
          encodeImported([...imported, ...added.map(outboxIdentityOf)]),
        );
      }
      try {
        await files.remove(OLD_FILE);
      } catch {
        // The next start tries again.
        return;
      }
    }
    // Only an old file needs the note. One that is left does no harm.
    await files.remove(IMPORTED_FILE).catch(() => undefined);
  };

  return {
    /** Fails while the old file cannot be read or its chats cannot be stored. */
    load: async (): Promise<ReadonlyArray<QueuedNewChat>> => {
      await importOldFile();
      await Effect.runPromise(store.reviseUnreadable(readOldRecord));
      const { entries } = await Effect.runPromise(store.update((stored) => stored));
      return entries.flatMap((entry) => chatOfEntry(entry) ?? []);
    },
    /** Replaces every chat that `load` returns with `chats`. */
    save: async (chats: ReadonlyArray<QueuedNewChat>): Promise<void> => {
      const next = chats.map((chat) => unsentMessageEntry(storedChat(chat)));
      await Effect.runPromise(
        store.update((stored) => [...stored.filter((entry) => !canReadNewChat(entry)), ...next]),
      );
    },
  };
}
