import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type CommandOutboxStoreShape,
  encodeUnsentMessage,
  unsentMessageEntry,
} from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { mobileCommandOutboxStore } from "./command-outbox-storage";
import {
  decodeQueuedThreadMessage,
  type QueuedThreadMessage,
  storedThreadMessage,
  threadMessageOfEntry,
} from "./thread-outbox-model";

/** Where versions before the shared outbox kept one file for each message. */
const OLD_DIRECTORY = "thread-outbox";

const inFlightWrites = new Set<Promise<void>>();

function trackInFlightWrite(operation: Promise<void>): Promise<void> {
  inFlightWrites.add(operation);
  void operation.catch(() => undefined).finally(() => inFlightWrites.delete(operation));
  return operation;
}

/** Waits for in-flight writes before app-update restart. */
export async function flushThreadOutboxWrites(): Promise<void> {
  while (inFlightWrites.size > 0) {
    await Promise.allSettled(inFlightWrites);
  }
}

export class ThreadOutboxStorageError extends Schema.TaggedError<ThreadOutboxStorageError>()(
  "ThreadOutboxStorageError",
  {
    operation: Schema.Literals(["load", "read-message", "write", "remove"]),
    environmentId: Schema.NullOr(EnvironmentId),
    threadId: Schema.NullOr(ThreadId),
    messageId: Schema.NullOr(MessageId),
    fileName: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Thread outbox storage operation ${this.operation} failed for environment ${this.environmentId ?? "unknown"}, thread ${this.threadId ?? "unknown"}, message ${this.messageId ?? "unknown"}, file ${this.fileName ?? "unknown"}.`;
  }
}

export interface ThreadOutboxLoadResult {
  readonly messages: ReadonlyArray<QueuedThreadMessage>;
  readonly errors: ReadonlyArray<ThreadOutboxStorageError>;
}

export interface ThreadOutboxStorage {
  readonly load: () => Promise<ThreadOutboxLoadResult>;
  readonly write: (message: QueuedThreadMessage) => Promise<void>;
  readonly remove: (message: QueuedThreadMessage) => Promise<void>;
}

interface OldMessageFile {
  readonly name: string;
  readonly text: () => Promise<string>;
  readonly delete: () => void;
}

async function oldMessageFiles(): Promise<ReadonlyArray<OldMessageFile>> {
  const { Directory, File, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.document, OLD_DIRECTORY);
  if (!directory.exists) return [];
  const entries = directory.list();
  if (entries.length === 0) {
    try {
      directory.delete();
    } catch (cause) {
      // An empty directory does no harm, and the messages must load.
      console.warn("[thread-outbox] could not remove the old directory", cause);
    }
  }
  return entries
    .filter((entry) => entry instanceof File)
    .filter(({ name }) => name.endsWith(".json"));
}

/** The queue's messages among the entries of the outbox that all stored actions share. */
export function createThreadOutboxStorage(
  store: CommandOutboxStoreShape,
  oldFiles: () => Promise<ReadonlyArray<OldMessageFile>>,
): ThreadOutboxStorage {
  const update = (change: Parameters<CommandOutboxStoreShape["update"]>[0]) =>
    Effect.runPromise(store.update(change));
  const isStoredAs = (message: QueuedThreadMessage) => {
    const id = message.messageId;
    return (entry: Parameters<typeof threadMessageOfEntry>[0]) =>
      entry.local !== undefined && "messageId" in entry.action && entry.action.messageId === id;
  };

  /**
   * Moves the old files into the outbox, and leaves one that cannot be read where it is. A file is
   * removed only once its message is stored. Returns the messages whose file could not be removed:
   * they have to wait, because a file that outlives its message would bring it back.
   */
  const importOldFiles = async (errors: Array<ThreadOutboxStorageError>) => {
    const failed = (fileName: string, operation: "read-message" | "remove", cause: unknown) =>
      errors.push(
        new ThreadOutboxStorageError({
          operation,
          environmentId: null,
          threadId: null,
          messageId: null,
          fileName,
          cause,
        }),
      );
    const readable: Array<{
      readonly file: OldMessageFile;
      readonly messageId: MessageId;
      readonly raw: unknown;
    }> = [];
    for (const file of await oldFiles()) {
      try {
        const message = decodeQueuedThreadMessage(JSON.parse(await file.text()));
        const raw = Option.getOrThrow(encodeUnsentMessage(storedThreadMessage(message)));
        readable.push({ file, messageId: message.messageId, raw });
      } catch (cause) {
        failed(file.name, "read-message", cause);
      }
    }
    await Effect.runPromise(store.importEntries(readable.map(({ raw }) => raw)));
    const waiting = new Set<MessageId>();
    for (const { file, messageId } of readable) {
      try {
        file.delete();
      } catch (cause) {
        waiting.add(messageId);
        failed(file.name, "remove", cause);
      }
    }
    return waiting;
  };

  return {
    load: async () => {
      const messages: Array<QueuedThreadMessage> = [];
      const errors: Array<ThreadOutboxStorageError> = [];
      const unreadable = (messageId: MessageId | null, cause: unknown) =>
        errors.push(
          new ThreadOutboxStorageError({
            operation: "read-message",
            environmentId: null,
            threadId: null,
            messageId,
            fileName: null,
            cause,
          }),
        );
      try {
        const waiting = await importOldFiles(errors);
        const stored = await update((entries) => entries);
        for (const entry of stored.entries) {
          try {
            const message = threadMessageOfEntry(entry);
            if (message !== undefined && !waiting.has(message.messageId)) messages.push(message);
          } catch (cause) {
            unreadable("messageId" in entry.action ? entry.action.messageId : null, cause);
          }
        }
        for (const { id, hasLocal } of stored.unreadable) {
          // It can own attachment files, which are not to be cleaned up.
          if (hasLocal) unreadable(null, new Error(`The stored entry ${id} cannot be read.`));
        }
      } catch (cause) {
        throw new ThreadOutboxStorageError({
          operation: "load",
          environmentId: null,
          threadId: null,
          messageId: null,
          fileName: null,
          cause,
        });
      }
      return { messages, errors };
    },
    write: async (message) => {
      try {
        const next = unsentMessageEntry(storedThreadMessage(message));
        const isMessage = isStoredAs(message);
        await trackInFlightWrite(
          update((entries) =>
            entries.some(isMessage)
              ? entries.map((entry) => {
                  if (!isMessage(entry)) return entry;
                  // What is known of an earlier attempt outlives a change of the message.
                  return { ...next, state: entry.state, cursors: entry.cursors };
                })
              : [...entries, next],
          ).then(() => undefined),
        );
      } catch (cause) {
        throw new ThreadOutboxStorageError({
          operation: "write",
          environmentId: message.environmentId,
          threadId: message.threadId,
          messageId: message.messageId,
          fileName: null,
          cause,
        });
      }
    },
    remove: async (message) => {
      try {
        const isMessage = isStoredAs(message);
        await update((entries) =>
          entries.some(isMessage) ? entries.filter((entry) => !isMessage(entry)) : entries,
        );
      } catch (cause) {
        throw new ThreadOutboxStorageError({
          operation: "remove",
          environmentId: message.environmentId,
          threadId: message.threadId,
          messageId: message.messageId,
          fileName: null,
          cause,
        });
      }
    },
  };
}

export const expoThreadOutboxStorage = createThreadOutboxStorage(
  mobileCommandOutboxStore,
  oldMessageFiles,
);
