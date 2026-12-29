import { describe, expect, it } from "@effect/vitest";
import { EnvironmentNotRegisteredError } from "@t3tools/client-runtime/connection";
import { isTransportConnectionErrorMessage } from "@t3tools/client-runtime/errors";
import {
  makeCommandOutboxStore,
  memoryCommandOutboxStorage,
} from "@t3tools/client-runtime/platform";
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationDispatchCommandError } from "@t3tools/contracts/orchestrationDispatch";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { mSource } from "gt-react-native";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as Socket from "effect/socket/Socket";
import { beforeEach, onTestFinished, vi } from "vite-plus/test";

const outboxFiles = vi.hoisted(() => new Map<string, string | Error>());
const queueDirectory = vi.hoisted(() => ({ exists: true }));

vi.mock("expo-file-system", () => {
  // Records of the queue before the shared outbox are keyed by their bare name, any other file by
  // its path.
  const QUEUE_DIRECTORY = "/documents/thread-outbox";

  class Directory {
    readonly path: string;

    get exists() {
      return this.path !== QUEUE_DIRECTORY || queueDirectory.exists;
    }

    constructor(...parts: ReadonlyArray<string | Directory>) {
      this.path = parts.map((part) => (typeof part === "string" ? part : part.path)).join("/");
    }

    create() {}

    delete() {
      if (this.path === QUEUE_DIRECTORY) queueDirectory.exists = false;
    }

    list() {
      return this.path === QUEUE_DIRECTORY
        ? Array.from(outboxFiles.keys())
            .filter((key) => !key.startsWith("/"))
            .map((name) => new File(this, name))
        : [];
    }
  }

  class File {
    readonly key: string;
    readonly name: string;
    readonly parentDirectory: Directory;

    constructor(directory: string | Directory, name: string) {
      this.name = name;
      this.parentDirectory = new Directory(directory);
      const { path } = this.parentDirectory;
      this.key = path === QUEUE_DIRECTORY ? name : `${path}/${name}`;
    }

    get exists() {
      return outboxFiles.has(this.key);
    }

    create() {
      outboxFiles.set(this.key, "");
    }

    write(contents: string) {
      outboxFiles.set(this.key, contents);
    }

    moveSync(file: File) {
      const contents = outboxFiles.get(this.key);
      if (contents === undefined) throw new Error("Missing file");
      outboxFiles.set(file.key, contents);
      outboxFiles.delete(this.key);
    }

    delete() {
      outboxFiles.delete(this.key);
    }

    async text(): Promise<string> {
      const contents = outboxFiles.get(this.key);
      if (contents instanceof Error) throw contents;
      if (contents === undefined) throw new Error("Missing file");
      return contents;
    }
  }

  return {
    File,
    Directory,
    Paths: { document: "/documents" },
  };
});

import {
  decodeQueuedThreadMessage,
  encodeQueuedThreadMessage,
  isQueuedThreadCreationSendable,
  resolveThreadOutboxDeliveryAction,
  resolveThreadOutboxDispatchStep,
  resolveThreadOutboxFailureAction,
  resolveQueuedThreadSettings,
  shouldRetryThreadOutboxDelivery,
  type QueuedThreadMessage,
} from "./thread-outbox-model";
import { createThreadOutboxManager, ThreadOutboxManagerError } from "./thread-outbox-manager";
import { createThreadOutboxStorage, type ThreadOutboxStorage } from "./thread-outbox-storage";

function queuedMessage(input: {
  readonly environmentId?: string;
  readonly threadId?: string;
  readonly messageId: string;
  readonly createdAt: string;
}): QueuedThreadMessage {
  return {
    environmentId: EnvironmentId.make(input.environmentId ?? "environment-1"),
    threadId: ThreadId.make(input.threadId ?? "thread-1"),
    messageId: MessageId.make(input.messageId),
    commandId: CommandId.make(`command-${input.messageId}`),
    text: input.messageId,
    attachments: [],
    createdAt: input.createdAt,
  };
}

/** The app after a start: only the files are left of the run before. */
const startApp = async () => {
  vi.resetModules();
  return (await import("./thread-outbox-storage")).expoThreadOutboxStorage;
};
/** The shared outbox without files, and what it holds of the queue. */
const sharedOutbox = () => {
  const storage = createThreadOutboxStorage(
    makeCommandOutboxStore(memoryCommandOutboxStorage()),
    async () => [],
  );
  return { storage, stored: async () => (await storage.load()).messages };
};

/** Records as each released version of the app wrote them. */
const storedByOldVersions = () => {
  const record = (schemaVersion: number, id: string, more: object) => ({
    schemaVersion,
    environmentId: "environment-1",
    threadId: `thread-${id}`,
    messageId: id,
    commandId: `command-${id}`,
    text: `Text of ${id}`,
    attachments: [],
    createdAt: "2026-06-08T10:00:01.000Z",
    ...more,
  });
  const settings = {
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "approval-required",
    interactionMode: "plan",
  };
  return {
    v1: record(1, "v1", {
      attachments: [
        {
          id: "photo",
          previewUri: "data:image/png;base64,AAAA",
          type: "image",
          name: "photo.png",
          mimeType: "image/png",
          sizeBytes: 3,
          dataUrl: "data:image/png;base64,AAAA",
        },
      ],
    }),
    v2: record(2, "v2", settings),
    v3: record(3, "v3", {
      ...settings,
      creation: {
        projectId: "project-1",
        projectTitle: "Project",
        projectCwd: "/repo",
        workspaceMode: "worktree",
        branch: "main",
        worktreePath: null,
      },
    }),
    v4: record(4, "v4", {
      ...settings,
      attachments: [
        {
          id: "report",
          type: "file",
          name: "report.pdf",
          mimeType: "application/pdf",
          sizeBytes: 42,
          fileUri: "file:///documents/t3-composer-attachments/report.pdf",
          uploadedAttachmentId: "uploaded-report",
          uploadEnvironmentId: "environment-1",
        },
      ],
      dispatchMode: "queue",
      compactBeforeSend: true,
      freshContext: true,
      restoreToDraft: false,
    }),
    task: record(4, "task", {
      ...settings,
      creation: {
        projectId: "project-1",
        workspaceMode: "worktree",
        branch: null,
        worktreePath: null,
        startFromOrigin: true,
        pullRequestReference: "https://example.com/pull/123",
        repositories: ["/repo/api"],
        startsFromRepositoryDefaults: true,
        group: { id: "group", name: "Group" },
      },
      sourceDraftKey: "new-task:draft",
    }),
    auto: record(4, "auto", { dispatchMode: "auto" }),
    steer: record(4, "steer", { dispatchMode: "steer" }),
    restart: record(4, "restart", { dispatchMode: "restart" }),
  };
};

describe("thread outbox", () => {
  beforeEach(() => {
    queueDirectory.exists = true;
  });

  it("keeps what every released version stored, and lets none of it steer or restart a run", async () => {
    onTestFinished(() => outboxFiles.clear());
    const stored = storedByOldVersions();
    for (const [name, record] of Object.entries(stored)) {
      outboxFiles.set(`${name}.json`, JSON.stringify(record));
    }

    const { messages, errors } = await (await startApp()).load();
    expect(errors).toEqual([]);
    expect(
      messages
        .toSorted((a, b) => a.messageId.localeCompare(b.messageId))
        .map(({ dispatchMode: _, ...content }) => content),
    ).toEqual(
      Object.values(stored)
        .toSorted((a, b) => a.messageId.localeCompare(b.messageId))
        .map((record) => {
          const {
            schemaVersion: _version,
            dispatchMode: _mode,
            ...content
          } = {
            dispatchMode: undefined,
            ...record,
          };
          return content;
        }),
    );
    // The old records name no run, and one that is active on arrival may never have been seen here.
    expect(
      Object.fromEntries(messages.map((message) => [message.messageId, message.dispatchMode])),
    ).toEqual({
      v1: undefined,
      v2: undefined,
      v3: undefined,
      v4: "queue",
      task: undefined,
      auto: undefined,
      steer: "queue",
      restart: "queue",
    });

    // They are now in the shared outbox alone, and are still there after a restart.
    expect([...outboxFiles.keys()]).toEqual(["/documents/command-outbox.json"]);
    await expect((await startApp()).load()).resolves.toEqual({ messages, errors: [] });
  });

  it("holds a message back while its old file cannot be removed, and never brings it back", async () => {
    onTestFinished(() => outboxFiles.clear());
    const message = queuedMessage({ messageId: "stuck", createdAt: "2026-06-08T10:00:01.000Z" });
    outboxFiles.set("stuck.json", JSON.stringify(encodeQueuedThreadMessage(message)));
    const removeKey = outboxFiles.delete.bind(outboxFiles);
    const remove = vi.spyOn(outboxFiles, "delete").mockImplementation((key) => {
      if (key === "stuck.json") throw new Error("not permitted");
      return removeKey(key);
    });
    onTestFinished(() => remove.mockRestore());
    await expect((await startApp()).load()).resolves.toMatchObject({
      messages: [],
      errors: [{ operation: "remove", fileName: "stuck.json" }],
    });
    remove.mockRestore();

    const storage = await startApp();
    await expect(storage.load()).resolves.toEqual({ messages: [message], errors: [] });
    await storage.remove(message);
    await expect((await startApp()).load()).resolves.toEqual({ messages: [], errors: [] });
  });

  it.effect("holds back cleanup while it has a message that this version cannot read", () =>
    Effect.gen(function* () {
      const store = makeCommandOutboxStore(memoryCommandOutboxStorage());
      const storage = createThreadOutboxStorage(store, async () => []);
      const message = queuedMessage({ messageId: "whole", createdAt: "2026-06-08T10:00:01.000Z" });
      yield* Effect.promise(() => storage.write(message));
      yield* store.importEntries([{ commandId: "newer", action: { type: "newer" }, local: {} }]);
      expect(yield* Effect.promise(() => storage.load())).toMatchObject({
        messages: [message],
        errors: [{ operation: "read-message" }],
      });
    }),
  );

  it("holds back cleanup while the outbox itself cannot be read", async () => {
    onTestFinished(() => outboxFiles.clear());
    outboxFiles.set("/documents/command-outbox.json", "{ cut off");
    await expect((await startApp()).load()).resolves.toMatchObject({
      messages: [],
      errors: [{ operation: "read-message" }],
    });
  });

  it.effect("remembers an attempt through a later change of the message", () =>
    Effect.gen(function* () {
      const store = makeCommandOutboxStore(memoryCommandOutboxStorage());
      const storage = createThreadOutboxStorage(store, async () => []);
      const message = queuedMessage({ messageId: "sent", createdAt: "2026-06-08T10:00:01.000Z" });
      yield* Effect.promise(() => storage.write(message));
      const cursors = [{ eventLogId: "log", sequence: 7 }];
      yield* store.update((entries) =>
        entries.map((entry) => ({ ...entry, state: "attempted" as const, cursors })),
      );
      yield* Effect.promise(() => storage.write({ ...message, text: "with its upload" }));
      expect((yield* store.update((entries) => entries)).entries).toMatchObject([
        { state: "attempted", cursors, action: { text: "with its upload" } },
      ]);
    }),
  );

  it("removes the old directory once it is empty", async () => {
    onTestFinished(() => outboxFiles.clear());
    outboxFiles.set("odd.json", "{");
    await (await startApp()).load();
    expect(queueDirectory.exists).toBe(true);
    outboxFiles.delete("odd.json");
    await (await startApp()).load();
    expect(queueDirectory.exists).toBe(false);
  });

  it.each(["read", "json", "schema"] as const)(
    "recovers usable messages without permitting cleanup after a record %s failure",
    async (failure) => {
      onTestFinished(() => outboxFiles.clear());
      const first = queuedMessage({
        messageId: "message-1",
        createdAt: "2026-06-08T10:00:01.000Z",
      });
      const second = queuedMessage({
        environmentId: "environment-2",
        messageId: "message-2",
        createdAt: "2026-06-08T10:00:02.000Z",
      });
      outboxFiles.set(
        "message-2.json",
        failure === "read"
          ? new Error("storage unavailable")
          : failure === "json"
            ? "{"
            : JSON.stringify({ ...second, schemaVersion: 999 }),
      );
      outboxFiles.set("message-1.json", JSON.stringify(encodeQueuedThreadMessage(first)));
      const unreadable = outboxFiles.get("message-2.json");

      const storage = await startApp();
      await expect(storage.load()).resolves.toMatchObject({
        messages: [first],
        errors: [{ operation: "read-message", fileName: "message-2.json" }],
      });

      const registry = AtomRegistry.make();
      onTestFinished(() => registry.dispose());
      const manager = createThreadOutboxManager({
        registry,
        storage,
        warn: () => {},
      });
      await expect(manager.load()).resolves.toBe(false);
      const recovered = registry.get(manager.queuedMessagesByThreadKeyAtom)[
        "environment-1:thread-1"
      ]![0]!;
      expect(recovered).toEqual(first);
      await expect(manager.confirmQueued(recovered)).resolves.toBe(true);
      const edited = { ...recovered, text: "Edited after recovery" };
      await expect(manager.update(edited)).resolves.toBe(true);
      const beforeRetry = registry.get(manager.queuedMessagesByThreadKeyAtom);
      await expect(manager.load()).resolves.toBe(false);
      expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toBe(beforeRetry);
      await expect(manager.clearEnvironment(first.environmentId)).rejects.toMatchObject({
        operation: "clear-environment-load",
      });
      expect(outboxFiles.get("message-2.json")).toBe(unreadable);
      await expect(storage.load()).resolves.toMatchObject({ messages: [edited] });

      await expect(manager.remove(edited)).resolves.toBe(edited);
      await expect(storage.load()).resolves.toMatchObject({ messages: [] });

      outboxFiles.set("message-2.json", JSON.stringify(encodeQueuedThreadMessage(second)));
      await expect(manager.load()).resolves.toBe(true);
      expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
        "environment-2:thread-1": [second],
      });
      await expect(storage.load()).resolves.toEqual({
        messages: [second],
        errors: [],
      });
    },
  );

  // regression: #29729 Cursor runs its own Fast default when the turn carries no fastMode
  it("sends the Fast off the picker shows for a model without a Fast selection", () => {
    const cursor = { instanceId: ProviderInstanceId.make("cursor"), model: "composer-2.5" };
    const providers = [
      {
        instanceId: cursor.instanceId,
        showInteractionModeToggle: true,
        models: [
          {
            slug: cursor.model,
            capabilities: {
              optionDescriptors: [
                { id: "fastMode", label: "Fast", type: "boolean", currentValue: true } as const,
              ],
            },
          },
        ],
      },
    ];
    const thread = {
      modelSelection: cursor,
      runtimeMode: "full-access",
      interactionMode: "default",
    } as const;
    const message = queuedMessage({ messageId: "fast", createdAt: "2026-11-03T10:00:00.000Z" });
    const fastOn = { ...cursor, options: [{ id: "fastMode", value: true }] };

    expect(resolveQueuedThreadSettings(message, thread, providers).modelSelection.options).toEqual([
      { id: "fastMode", value: false },
    ]);
    expect(
      resolveQueuedThreadSettings({ ...message, modelSelection: fastOn }, thread, providers)
        .modelSelection,
    ).toEqual(fastOn);
  });

  it("keeps atom state aligned with durable writes and removals", async () => {
    const registry = AtomRegistry.make();
    const shared = sharedOutbox().storage;
    const removalCause = new Error("remove failed");
    let failRemoval = true;
    const storage: ThreadOutboxStorage = {
      ...shared,
      remove: async (message) => {
        if (failRemoval) {
          throw removalCause;
        }
        await shared.remove(message);
      },
    };
    const manager = createThreadOutboxManager({ registry, storage });
    const message = queuedMessage({
      messageId: "message-1",
      createdAt: "2026-06-08T10:00:01.000Z",
    });

    await manager.enqueue(message);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [message],
    });

    await expect(manager.remove(message)).rejects.toEqual(
      new ThreadOutboxManagerError({
        operation: "remove",
        environmentId: message.environmentId,
        threadId: message.threadId,
        messageId: message.messageId,
        cause: removalCause,
      }),
    );
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [message],
    });

    failRemoval = false;
    await manager.remove(message);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({});
    registry.dispose();
  });

  it("rolls an enqueued message back out when the durable write fails", async () => {
    const registry = AtomRegistry.make();
    const writeCause = new Error("disk full");
    const manager = createThreadOutboxManager({
      registry,
      storage: {
        load: async () => ({ messages: [], errors: [] }),
        write: async () => {
          throw writeCause;
        },
        remove: async () => undefined,
      },
    });
    const message = queuedMessage({
      messageId: "message-1",
      createdAt: "2026-06-08T10:00:01.000Z",
    });

    await expect(manager.enqueue(message)).rejects.toEqual(
      new ThreadOutboxManagerError({
        operation: "enqueue",
        environmentId: message.environmentId,
        threadId: message.threadId,
        messageId: message.messageId,
        cause: writeCause,
      }),
    );
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({});
    registry.dispose();
  });

  it("updates a queued message in place but never resurrects a removed one", async () => {
    const registry = AtomRegistry.make();
    const { storage, stored } = sharedOutbox();
    const manager = createThreadOutboxManager({ registry, storage });
    const message = queuedMessage({
      messageId: "message-1",
      createdAt: "2026-06-08T10:00:01.000Z",
    });

    await manager.enqueue(message);
    const edited = { ...message, text: "edited" };
    await expect(manager.update(edited)).resolves.toBe(true);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [edited],
    });
    expect(await stored()).toEqual([edited]);

    await manager.remove(edited);
    await expect(manager.update({ ...message, text: "stale flush" })).resolves.toBe(false);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({});
    expect(await stored()).toEqual([]);
    registry.dispose();
  });

  it("composes concurrent modifications of one message instead of rejecting the later one", async () => {
    const registry = AtomRegistry.make();
    const { storage, stored } = sharedOutbox();
    const manager = createThreadOutboxManager({ registry, storage });
    const message = queuedMessage({
      messageId: "message-two-uploads",
      createdAt: "2026-06-08T10:00:01.000Z",
    });
    await manager.enqueue(message);

    // Two attachments finishing together each record their upload on the same message.
    const results = await Promise.all([
      manager.modify(message.messageId, (current) => ({ ...current, text: `${current.text} a` })),
      manager.modify(message.messageId, (current) => ({ ...current, text: `${current.text} b` })),
    ]);

    expect(results).toEqual([true, true]);
    const composed = { ...message, text: `${message.text} a b` };
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [composed],
    });
    expect(await stored()).toEqual([composed]);
    await manager.remove(composed);
    await expect(manager.modify(message.messageId, (current) => current)).resolves.toBe(false);
    registry.dispose();
  });

  it("rejects a stale revision before its payload reaches durable storage", async () => {
    const registry = AtomRegistry.make();
    const writes: string[] = [];
    const manager = createThreadOutboxManager({
      registry,
      storage: {
        load: async () => ({ messages: [], errors: [] }),
        write: async (message) => {
          writes.push(message.text);
        },
        remove: async () => undefined,
      },
    });
    const original = queuedMessage({
      messageId: "message-edit-race",
      createdAt: "2026-06-08T10:00:01.000Z",
    });
    const edited = { ...original, text: "keep my changes" };

    await manager.enqueue(original);
    const revision = manager.revisionOf(original.messageId);
    await manager.update(edited);

    await expect(manager.update({ ...original, text: "stale upload" }, revision)).resolves.toBe(
      false,
    );
    expect(writes).toEqual([original.text, "keep my changes"]);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [edited],
    });
    registry.dispose();
  });

  it("refuses to remove a message that was rewritten after the removal decision", async () => {
    const registry = AtomRegistry.make();
    const { storage, stored } = sharedOutbox();
    const manager = createThreadOutboxManager({ registry, storage });
    const original = queuedMessage({
      messageId: "message-remove-race",
      createdAt: "2026-06-08T10:00:01.000Z",
    });
    const edited = { ...original, text: "edited while restoring" };

    await manager.enqueue(original);
    const revision = manager.revisionOf(original.messageId);
    await manager.update(edited);

    await expect(manager.remove(original, revision)).resolves.toBe(null);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [edited],
    });
    expect(await stored()).toEqual([edited]);

    await expect(manager.remove(edited, manager.revisionOf(edited.messageId))).resolves.toEqual(
      edited,
    );
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({});
    registry.dispose();
  });

  it("retries instead of parking a file message while the server config loads", () => {
    expect(
      resolveThreadOutboxDispatchStep({
        deliveryAction: "send",
        fileAttachments: [{ name: "report.pdf", sizeBytes: 42 }],
        serverConfig: null,
      }),
    ).toEqual({ step: "retry" });
  });

  it("gates a sending file message on the server's file support and limit", () => {
    const unsupported = resolveThreadOutboxDispatchStep({
      deliveryAction: "send",
      fileAttachments: [{ name: "report.pdf", sizeBytes: 42 }],
      serverConfig: { maxFileUploadBytes: undefined },
    });
    expect(unsupported.step === "restore" && unsupported.reason(mSource)).toBe(
      "This server does not support file attachments.",
    );
    const oversized = resolveThreadOutboxDispatchStep({
      deliveryAction: "send",
      fileAttachments: [{ name: "big.zip", sizeBytes: 2 * 1024 * 1024 }],
      serverConfig: { maxFileUploadBytes: 1024 * 1024 },
    });
    expect(oversized.step === "restore" && oversized.reason(mSource)).toBe(
      "'big.zip' exceeds the 1 MB attachment limit.",
    );
    expect(
      resolveThreadOutboxDispatchStep({
        deliveryAction: "send",
        fileAttachments: [{ name: "report.pdf", sizeBytes: 42 }],
        serverConfig: { maxFileUploadBytes: 1024 * 1024 },
      }),
    ).toEqual({ step: "send" });
  });

  it("only removes a missing-thread message after shell synchronization is live", () => {
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: false,
        threadExists: false,
        shellStatus: "synchronizing",
        environmentConnected: true,
      }),
    ).toBe("wait");
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: false,
        threadExists: false,
        shellStatus: "live",
        environmentConnected: true,
      }),
    ).toBe("remove");
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: false,
        threadExists: true,
        shellStatus: "live",
        environmentConnected: true,
      }),
    ).toBe("send");
  });

  it("removes a missing-thread message only after a settled family read when idle children can be omitted", () => {
    const missing = {
      isCreation: false,
      threadExists: false,
      shellStatus: "live",
      environmentConnected: true,
    } as const;
    expect(resolveThreadOutboxDeliveryAction({ ...missing, familyRead: "pending" })).toBe("wait");
    expect(resolveThreadOutboxDeliveryAction({ ...missing, familyRead: "failed" })).toBe("wait");
    expect(resolveThreadOutboxDeliveryAction({ ...missing, familyRead: "settled" })).toBe("remove");
  });

  it("sends existing-thread messages whenever connected so queued messages can steer", () => {
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: false,
        threadExists: true,
        shellStatus: "live",
        environmentConnected: true,
      }),
    ).toBe("send");
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: false,
        threadExists: true,
        shellStatus: "live",
        environmentConnected: false,
      }),
    ).toBe("wait");
  });

  it("sends queued creations once connected and live, removing already-created ones", () => {
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: true,
        threadExists: false,
        shellStatus: "cached",
        environmentConnected: false,
      }),
    ).toBe("wait");
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: true,
        threadExists: false,
        shellStatus: "synchronizing",
        environmentConnected: true,
      }),
    ).toBe("wait");
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: true,
        threadExists: false,
        shellStatus: "live",
        environmentConnected: true,
      }),
    ).toBe("send");
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: true,
        threadExists: true,
        shellStatus: "live",
        environmentConnected: true,
      }),
    ).toBe("remove");
  });

  it("round-trips queued PR checkout sources and gates incomplete creations from sending", () => {
    const base = queuedMessage({
      messageId: "message-1",
      createdAt: "2026-06-08T10:00:01.000Z",
    });
    const creationMessage = {
      ...base,
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
      creation: {
        projectId: ProjectId.make("project-1"),
        workspaceMode: "worktree",
        branch: "fork/feature",
        worktreePath: null,
        startFromOrigin: false,
        pullRequestReference: "https://github.com/acme/repo/pull/123",
      },
    } satisfies QueuedThreadMessage;

    expect(decodeQueuedThreadMessage(encodeQueuedThreadMessage(creationMessage))).toEqual(
      creationMessage,
    );
    expect(isQueuedThreadCreationSendable(creationMessage)).toBe(true);
    expect(
      isQueuedThreadCreationSendable({
        ...creationMessage,
        creation: { ...creationMessage.creation, branch: null },
      }),
    ).toBe(false);
    expect(
      isQueuedThreadCreationSendable({
        ...creationMessage,
        creation: { ...creationMessage.creation, branch: "" },
      }),
    ).toBe(false);
    const plainFolderCreation = {
      ...creationMessage,
      creation: {
        ...creationMessage.creation,
        branch: null,
        repositories: ["/workspace/api"],
        startsFromRepositoryDefaults: true,
      },
    } satisfies QueuedThreadMessage;
    expect(decodeQueuedThreadMessage(encodeQueuedThreadMessage(plainFolderCreation))).toEqual(
      plainFolderCreation,
    );
    expect(isQueuedThreadCreationSendable(plainFolderCreation)).toBe(true);
    expect(isQueuedThreadCreationSendable({ ...creationMessage, modelSelection: undefined })).toBe(
      false,
    );
    expect(isQueuedThreadCreationSendable(base)).toBe(false);
    expect(isQueuedThreadCreationSendable({ ...creationMessage, text: "  " })).toBe(false);
    expect(
      isQueuedThreadCreationSendable({
        ...creationMessage,
        text: "",
        attachments: [
          {
            id: "image-1",
            type: "image",
            name: "photo.png",
            mimeType: "image/png",
            sizeBytes: 3,
            fileUri: "file:///documents/t3-composer-attachments/photo.png",
            previewUri: "file:///documents/t3-composer-attachments/photo.png",
            uploadedAttachmentId: "pending-photo-png",
            uploadEnvironmentId: EnvironmentId.make("environment-1"),
          },
        ],
      }),
    ).toBe(true);
  });

  it("retries transport failures but drops deterministic command failures", () => {
    expect(shouldRetryThreadOutboxDelivery(new Error("Socket is not connected"))).toBe(true);
    expect(
      shouldRetryThreadOutboxDelivery({
        _tag: "ConnectionTransientError",
        message: "temporarily unavailable",
      }),
    ).toBe(true);
    expect(shouldRetryThreadOutboxDelivery(new Error("Thread no longer exists"))).toBe(false);
    expect(
      shouldRetryThreadOutboxDelivery(
        new OrchestrationDispatchCommandError({ message: "Thread no longer exists" }),
      ),
    ).toBe(false);
    expect(
      shouldRetryThreadOutboxDelivery(
        new EnvironmentAuthorizationError({
          message: "Missing scope",
          requiredScope: "orchestration:operate",
        }),
      ),
    ).toBe(false);
  });

  it("does not resend a settings change the server already rejected", () => {
    // A rejected command ID is answered from its receipt forever, so retrying it never succeeds.
    const rejected = new OrchestrationDispatchCommandError({
      message:
        "Command message-1:runtime-mode was previously rejected: Failed to dispatch orchestration command thread.runtime-mode.set (message-1:runtime-mode).",
    });
    expect(
      resolveThreadOutboxFailureAction({
        stage: "settings-sync",
        error: rejected,
        interrupted: false,
      }),
    ).toBe("restore");
  });

  it("retries every in-flight transport failure by tag, not by message text", () => {
    const socketReasons = [
      new Socket.SocketReadError({ cause: new Error("The network connection was lost.") }),
      new Socket.SocketWriteError({ cause: new Error("Broken pipe") }),
      new Socket.SocketCloseError({ code: 1006 }),
      new Socket.SocketOpenError({ kind: "Timeout", cause: new Error("timeout") }),
    ];
    for (const reason of socketReasons) {
      const error = new RpcClientError.RpcClientError({ reason });
      expect(isTransportConnectionErrorMessage(error.message)).toBe(
        reason._tag === "SocketCloseError" || reason._tag === "SocketOpenError",
      );
      expect(shouldRetryThreadOutboxDelivery(error)).toBe(true);
    }
    expect(
      shouldRetryThreadOutboxDelivery(
        new RpcClientError.RpcClientError({
          reason: new RpcClientError.RpcClientDefect({
            message: "Error decoding message",
            cause: new Error("Unexpected end of JSON input"),
          }),
        }),
      ),
    ).toBe(true);
    expect(
      shouldRetryThreadOutboxDelivery(
        new EnvironmentRpcUnavailableError({
          environmentId: "environment-1",
          message: "Home is not connected.",
        }),
      ),
    ).toBe(true);
    expect(
      shouldRetryThreadOutboxDelivery(
        new EnvironmentNotRegisteredError({ environmentId: EnvironmentId.make("environment-1") }),
      ),
    ).toBe(true);
  });
});
