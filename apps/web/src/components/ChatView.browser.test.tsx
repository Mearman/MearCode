import appCss from "../index.css?inline";
import { recordServerClock } from "@t3tools/client-runtime/clock";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  pendingThreadMessageJump,
  subscribeThreadMessageJump,
} from "@t3tools/client-runtime/thread-message-jump";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  EventId,
  MessageId,
  PlanId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import {
  HTML_RENDER_SELECTION_SCRIPT,
  injectHtmlRenderBootstrap,
} from "@t3tools/shared/htmlRender";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import {
  cdp,
  commands as browserCommands,
  page,
  userEvent,
  type Locator,
} from "vite-plus/test/browser";

// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { deriveTimelineWorking } from "~/components/ChatView.logic";
import { environmentCatalog } from "~/connection/catalog";
import { assistantCitationNavigation } from "~/lib/assistantCitationNavigation";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { isModelPickerOpen } from "~/modelPickerVisibility";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { environmentThreadDetails } from "~/state/threads";
import {
  composerFileNeedsReattach,
  DraftId,
  readComposerDraftPrompt,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { buildMessageContext } from "~/lib/composerContextRecords";
import {
  forgetVoiceRecording,
  readVoiceRecording,
  saveVoiceRecording,
} from "~/lib/voiceRecordingStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import {
  addPreparingComposerImages,
  removePreparingComposerImages,
} from "~/components/chat/preparingComposerImages";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { openThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import {
  closeChat,
  goToNextChat,
  goToNextChatTab,
  runBesideChat,
  openChatBeside,
  openChatInNewTab,
  toggleChatMaximized,
} from "~/chatPanes";
import { useTerminalUiStateStore } from "~/terminalUiStateStore";
import { enterPane } from "~/threadTabs";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  addThread,
  answerRpc,
  dispatchedCommands,
  holdThreadFrames,
  itemBase,
  installFakeEnvironment,
  pushProviderCheck,
  pushThreadEvent,
  rejectPendingCommand,
  removeThread,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { startWorkspaceFocus } from "~/lib/workspaceFocus";
import { trackPendingWorkspaceDefault } from "~/lib/draftWorkspaceDefaults";
import { act, fakeTimers, stubGlobal } from "../../test/render";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

/** The app's own stylesheet, which a test that measures positions needs, until disposed. */
function appStyle(): Disposable {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

async function desktopViewport(): Promise<AsyncDisposable> {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

/** Holds every call to `method` until `release`, then ends it with `end`, until disposed. */
class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Input[] = [];
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    return Effect.promise(() => held).pipe(Effect.andThen(end));
  });
  return { calls, release, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Null runs the real compression; a test sets it to hold an image in preparation.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

it("a new draft does not load its reserved thread before the server lists it", async () => {
  using _environment = installFakeEnvironment([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

function hostClockAhead(aheadMs: number): Disposable {
  recordServerClock(ENVIRONMENT_ID, {
    serverTimeMs: aheadMs,
    requestedAtMs: 0,
    receivedAtMs: 0,
  });
  return {
    [Symbol.dispose]: () =>
      recordServerClock(ENVIRONMENT_ID, {
        serverTimeMs: undefined,
        requestedAtMs: 0,
        receivedAtMs: 0,
      }),
  };
}

it("a first New worktree send reaches launch while Git status is pending", async () => {
  using _environment = installFakeEnvironment([]);
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  const draftId = DraftId.make("draft-git-status-pending");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-git-status-pending"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  await using _app = await openApp(`/draft/${draftId}`);
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  using _hostClock = hostClockAhead(120_000);
  await userEvent.click(editor);
  await insertText("Start without waiting for status");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
  const projectCheck = page.getByText("Check project and base branch", { exact: true }).first();
  await expect.element(projectCheck).toBeVisible();
  const setup = page.getByRole("region", { name: "Worktree setup" });
  await expect.element(setup.getByText("Check out files")).toBeVisible();
  await expect.element(setup.getByText("Start agent")).toBeVisible();
  await expect.element(setup.getByText(/^\d\.\ds$/).first()).toBeVisible();
  await userEvent.click(setup.getByRole("button", { name: "Details" }));
  await expect.element(setup.getByText("Project", { exact: true })).toBeVisible();
  launch.release();
  await expect.element(projectCheck).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Start without waiting for status");
});

it("reports a first send that stopped because the user left, and keeps the draft", async () => {
  using _environment = installFakeEnvironment([]);
  const workspace = Promise.withResolvers<{
    envMode: "local" | "worktree";
    startFromOrigin: boolean;
  }>();
  // A worktree launch waits for the project's layout commands.
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  const draftId = DraftId.make("draft-leave-after-send");
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const other = threadWithHistory("leave-after-send-other", 1);
  useComposerDraftStore.getState().setProjectDraftThreadId(projectRef, draftId, {
    threadId: ThreadId.make("thread-leave-after-send"),
    envMode: "local",
  });
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  const launch = vi.fn(() => Effect.never);
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch);
  await using app = await openApp(`/draft/${draftId}`);
  trackPendingWorkspaceDefault(
    draftId,
    projectRef,
    { envMode: "local", startFromOrigin: false },
    workspace.promise,
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("send after leaving");
  await userEvent.keyboard("{Enter}");
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${other.id}`),
  );
  workspace.resolve({ envMode: "worktree", startFromOrigin: false });
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Open draft", exact: true }));
  await expect.element(editor).toHaveTextContent("send after leaving");
  expect(launch).not.toHaveBeenCalled();

  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
  await expect.element(page.getByText("Message not sent")).not.toBeInTheDocument();
});

it("a waiting send follows Auto balance to another machine, but not a project switch", async () => {
  const other = EnvironmentId.make("environment-render-other");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: ProjectId.make("project-docs"), title: "docs" }],
    repositoryIdentity: {
      canonicalKey: "github.com/render/render",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/render/render",
      },
    },
  });
  let busy = other;
  let reading: Promise<unknown> = Promise.resolve();
  using _resources = answerRpc(WS_METHODS.serverGetHostResources, (_input, environmentId) =>
    Effect.promise(() => reading).pipe(
      Effect.as({
        sampledAt: 0,
        cpuUtilization: environmentId === busy ? 0.9 : 0.1,
        cpuCount: 8,
        availableMemoryBytes: 8_000,
        totalMemoryBytes: 16_000,
      }),
    ),
  );
  const launchedOn: EnvironmentId[] = [];
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (_input, environmentId) => {
    launchedOn.push(environmentId);
    return Effect.never;
  });
  const draftId = DraftId.make("draft-auto-moves");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-auto-moves"),
      envMode: "local",
      workspaceExplicit: true,
    });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(async () => {
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, other);
  });
  await using app = await openApp(`/draft/${draftId}`);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    loadBalancingEnabled: true,
  });
  const connectionId = "bearer:other";
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId: other, label: "Other", connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId: other,
        label: "Other",
        httpBaseUrl: "http://other.test",
        wsBaseUrl: "ws://other.test",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  const draft = () => useComposerDraftStore.getState().getDraftSession(draftId);
  await vi.waitFor(() => expect(draft()?.loadBalancedEnvironmentId).toBe(ENVIRONMENT_ID));
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("run where there is room");
  busy = ENVIRONMENT_ID;
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launchedOn).toEqual([other]));
  expect(page.getByText("Message not sent").query()).toBeNull();

  using _files = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.succeed({
      relativePath: "t3.json",
      contents: "",
      byteLength: 0,
      truncated: false,
      exists: false,
    }),
  );
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const store = useComposerDraftStore.getState();
  const changedNotice = page.getByText(/^Draft changed while preparing this message/);
  for (const wait of ["pick", "base"] as const) {
    const switched = DraftId.make(`draft-project-switch-${wait}`);
    const loaded = Promise.withResolvers<void>();
    store.setProjectDraftThreadId(projectRef, switched, {
      threadId: ThreadId.make(`thread-project-switch-${wait}`),
      envMode: "worktree",
      workspaceExplicit: true,
      environmentSelection: "auto",
      loadBalancedEnvironmentId: ENVIRONMENT_ID,
    });
    // A model picked by hand moves along, so the switch itself is no edit.
    store.setModelSelection(
      switched,
      { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
      { explicit: true },
    );
    const listRefs = vi.fn((_input: never, _environmentId: EnvironmentId) =>
      Effect.promise(() => loaded.promise).pipe(Effect.as({ refs: [] })),
    );
    using _refs = answerRpc(WS_METHODS.vcsListRefs, listRefs);
    if (wait === "pick") reading = loaded.promise;
    await app.router.navigate({ to: "/draft/$draftId", params: { draftId: switched } });
    await expect.element(editor).toHaveTextContent("");
    await userEvent.click(editor);
    await insertText("start in the right place");
    await userEvent.keyboard("{Enter}");
    if (wait === "base")
      await vi.waitFor(() => expect(listRefs).toHaveBeenCalledWith(expect.anything(), other));
    await userEvent.click(page.getByRole("combobox", { name: "render" }));
    await userEvent.click(page.getByRole("option", { name: /docs\s*On / }));
    await vi.waitFor(() => expect(store.getDraftSession(switched)?.environmentId).toBe(other));
    loaded.resolve();
    // The message was meant for the first project, so nothing may start in the picked one.
    await expect.element(changedNotice).toBeVisible();
    expect(launchedOn).toEqual([other]);
  }
});

it.each(["image only", "text with an image"] as const)(
  "a failed first send (%s) keeps the new draft and lets the user copy any failed message text",
  async (kind) => {
    using _environment = installFakeEnvironment([]);
    const slug = kind.replaceAll(" ", "-");
    const draftId = DraftId.make(`draft-${slug}-refused`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`thread-${slug}-refused`),
      });
    // A refusal fails at once; an interrupted launch would wait for a reconnect and be resent.
    using launch = holdRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(new LaunchRefused()),
    );
    await using _app = await openApp(`/draft/${draftId}`);
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    // The send needs the project, which arrives with the shell snapshot.
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    // Each case starts blank, so the pasted image sits beside the text rather than inline.
    expect(editor.element().textContent).toBe("");
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    if (kind === "text with an image") await insertText("Describe this");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
    await userEvent.keyboard("next draft");
    await expect.element(editor).toHaveTextContent("next draft");
    launch.release();

    await expect.element(page.getByText("Message not sent")).toBeVisible();
    await expect.element(editor).toHaveTextContent("next draft");
    if (kind === "image only") {
      // With no text there is nothing to copy.
      expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();
      return;
    }

    const copied = new DataTransfer();
    using _copyText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async (text) => {
        copied.setData("text/plain", text);
      });
    using _copy = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith("image/")) copied.items.add(new File([blob], "shot.png", { type }));
          else copied.setData(type, await blob.text());
        }
      }
    });
    await page.getByRole("button", { name: "Copy message", exact: true }).click();
    await vi.waitFor(() => expect(copied.getData("text/plain")).toContain("Describe this"));
    await editor.click();
    await act(() =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: copied, bubbles: true, cancelable: true }),
        ),
    );
    expect(editor.element().textContent).toContain("Describe this");
    await vi.waitFor(() =>
      expect(page.getByRole("img", { name: "shot.png" }).elements()).toHaveLength(1),
    );
  },
);

it.each(["new", "existing"] as const)(
  "Enter while an image compresses shows a cancellable banner, cancels on edit or Esc, and still sends after leaving a %s thread",
  async (kind) => {
    const thread = threadWithHistory(`upload-wait-${kind}`, 1);
    const other = threadWithHistory(`upload-wait-other-${kind}`, 1);
    using _environment = installFakeEnvironment(kind === "existing" ? [thread, other] : [other], {
      acceptCommands: true,
    });
    const draftId = DraftId.make(`draft-upload-wait-${kind}`);
    if (kind === "new") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
          threadId: thread.id,
        });
    }
    using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
    await using app = await openApp(
      kind === "new" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`,
    );
    const compressed = Promise.withResolvers<void>();
    compression.gate = compressed.promise;
    using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    // Enter arms the send and shows the banner plus a disabled spinner button.
    await userEvent.keyboard("check image{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    const waitingButton = page.getByRole("button", { name: "Sending when ready", exact: true });
    await expect.element(waitingButton).toBeDisabled();
    await expect.element(waitingButton).toHaveAttribute("aria-busy", "true");

    // Typing disarms the queued send and keeps the edit.
    await userEvent.keyboard(" now");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("check image now");

    // Enter arms again; Esc cancels cleanly.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();

    // Enter arms again; leaving the thread still sends once the image is ready.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
    await expect.element(page.getByText(`Answer 0 for upload-wait-other-${kind}.`)).toBeVisible();

    compressed.resolve();
    await vi.waitFor(() => {
      if (kind === "new") {
        expect(launch.calls).toHaveLength(1);
      } else {
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({
            type: "message.dispatch",
            threadId: thread.id,
            attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
          }),
        );
      }
    });
    launch.release();
  },
);

it("a file picked after the phone composer collapses still attaches", async () => {
  const thread = threadWithHistory("thread-40993", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(390, 844);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  await expect.element(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  expect(input).not.toBeNull();

  // Opening the native picker blurs the editor, which collapses the phone composer.
  (editor.element() as HTMLElement).blur();
  await expect.element(page.getByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  const files = new DataTransfer();
  files.items.add(new File([PNG], "picked.png", { type: "image/png" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));

  await expect.element(page.getByRole("img", { name: "picked.png" })).toBeVisible();
});

it("a stashed prompt ending in a file chip restores with the chip", async () => {
  using _environment = installFakeEnvironment([]);
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  await using _app = await openApp(`/draft/${draftId}`);
  const chip = page.getByRole("button", { name: "Preview package.json" });
  await expect.element(chip).toBeVisible();
  // The stash shortcut is a no-op until the shell snapshot lists the project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await expect.element(chip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check"));
  expect(editor.element().textContent).not.toContain("[package.json](package.json)");
  await expect.element(chip).toBeVisible();
});

// regression: #52584 "Ask a question" left the caret before the pull request chip, so `/` opened no menu
it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  await using app = await openApp("/");
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await app.router.navigate({ to: "/draft/$draftId", params: { draftId } });
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await insertText("/");
  // Typed text belongs after the chip; before it, `/` touches the chip's link and reads as a path.
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});

it("a message sends in browsers without Promise.withResolvers, such as Safari before 17.4", async () => {
  const thread = threadWithHistory("send-old-safari", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("Hi?");

  const withResolvers = Object.getOwnPropertyDescriptor(Promise, "withResolvers")!;
  using _oldSafari = {
    [Symbol.dispose]: () => Object.defineProperty(Promise, "withResolvers", withResolvers),
  };
  Reflect.deleteProperty(Promise, "withResolvers");
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(editor).not.toHaveTextContent("Hi?");
});

const provisionalRowState = () =>
  document.querySelector("[data-provisional-row]")?.getAttribute("data-provisional-row");

/** Records where each painted frame shows the bottom of `find`'s element, until disposed. */
function recordPaintedBottoms(find: () => Element | undefined): Disposable & {
  readonly values: ReadonlyArray<number>;
} {
  const values: number[] = [];
  // A new observer measures its element once the frame's layout and resize callbacks are done, which is what the frame paints.
  const painted = new IntersectionObserver((entries) => {
    for (const { target, boundingClientRect } of entries) {
      painted.unobserve(target);
      // React can reuse the element for other text of the same message.
      if (target === find()) values.push(boundingClientRect.bottom);
    }
  });
  let frame = 0;
  const next = () => {
    const element = find();
    if (element) painted.observe(element);
    // oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- Records frames and waits for none; only a painted frame shows a jump that corrects itself.
    frame = requestAnimationFrame(next);
  };
  next();
  return {
    values,
    [Symbol.dispose]: () => {
      cancelAnimationFrame(frame);
      painted.disconnect();
    },
  };
}

/** Loads the thread and expects no painted frame to show `message` away from its provisional row. */
async function expectKeptPlace(message: Locator, release: () => void) {
  const bottom = () => message.element().getBoundingClientRect().bottom;
  // Up long enough to have been read; a faster load opens at the end like any other.
  await vi.waitFor(() => expect(provisionalRowState()).toBe("read"), 5_000);
  const before = bottom();
  using painted = recordPaintedBottoms(() => message.elements()[0]);
  release();
  // Its own row has replaced it, and has been put back in its place.
  await vi.waitFor(() => expect(provisionalRowState()).toBeUndefined(), 10_000);
  await expect.element(page.getByText(/ · Loading messages\.\.\./)).not.toBeInTheDocument();
  const moved = painted.values.map((value) => Math.round(Math.abs(value - before)));
  expect(moved).not.toHaveLength(0);
  expect(Math.max(...moved), `per frame: ${moved.join(" ")}`).toBeLessThan(5);
  expect(Math.abs(bottom() - before)).toBeLessThan(5);
  expect(message.elements()).toHaveLength(1);
}

const timelineEl = () => document.querySelector(".messages-timeline-scroll")!;
const distanceFromEnd = () => {
  const { scrollHeight, scrollTop, clientHeight } = timelineEl();
  return scrollHeight - scrollTop - clientHeight;
};

it.for([
  { reply: "short", paragraphs: 1 },
  { reply: "longer than the list carries", paragraphs: 30 },
])(
  "a thread with no saved copy opens on its listed state and message, and a $reply reply stays put as its detail loads",
  async ({ paragraphs }) => {
    const history = threadWithHistory(`no-copy-${paragraphs}`, 8);
    const newest = history.items.at(-1);
    if (newest?.type !== "assistant_message") throw new Error("The thread ends with a reply.");
    const ending = "The last check passed.";
    const text = [
      ...Array.from({ length: paragraphs }, (_, index) => `Step ${index} changed a file.`),
      ending,
    ].join("\n\n");
    const thread = {
      ...history,
      items: [...history.items.slice(0, -1), { ...newest, text }],
      latestVisibleMessage: {
        id: newest.messageId,
        role: "assistant" as const,
        // As the server cuts it.
        text: paragraphs === 1 ? text : `…\n\n${text.slice(text.indexOf("Step 25"))}`,
        updatedAt: newest.updatedAt,
      },
    };
    using _environment = installFakeEnvironment([thread]);
    using frames = holdThreadFrames();
    using _style = appStyle();
    await using _viewport = await desktopViewport();
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);

    const message = page.getByText(ending);
    await expect.element(message).toBeVisible();
    await expect.element(page.getByText("Done · Loading messages...")).toBeVisible();
    await expect.element(page.getByText(thread.title).first()).toBeVisible();
    await expectKeptPlace(message, frames.release);
    await expect.element(page.getByText("Step 0 changed a file.")).toBeInTheDocument();
  },
);

/** `items` as the thread's last turn, with `newest` listed as its latest finished message. */
function threadEndingWith(
  name: string,
  turns: number,
  status: "running" | "completed",
  lastTurn: (at: (id: string, ordinal: number) => ReturnType<typeof itemBase>) => {
    readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly newest: {
      readonly id: string;
      readonly role: "user" | "assistant";
      readonly text: string;
    };
  },
): FakeThread {
  const history = threadWithHistory(name, turns);
  const runId = RunId.make(`${name}-run-${turns - 1}`);
  const { items, newest } = lastTurn((id, index) =>
    itemBase(history.id, runId, `${name}-${id}`, (turns - 1) * 2 + index),
  );
  return {
    ...history,
    runs: history.runs.map((run) =>
      run.id === runId && status === "running" ? { ...run, status, completedAt: null } : run,
    ),
    items: [...history.items.slice(0, -2), ...items],
    latestVisibleMessage: {
      ...newest,
      id: MessageId.make(newest.id),
      updatedAt: history.items[0]!.updatedAt,
    },
  };
}

const commands = (
  at: (id: string, ordinal: number) => ReturnType<typeof itemBase>,
  first: number,
  count: number,
) =>
  Array.from({ length: count }, (_, index) => ({
    ...at(`command-${index}`, first + index),
    type: "command_execution" as const,
    input: `echo step ${index}`,
  }));
const said = (base: ReturnType<typeof itemBase>, text: string, streaming = false) => ({
  ...base,
  type: "assistant_message" as const,
  messageId: MessageId.make(base.id),
  text,
  streaming,
});
const asked = (base: ReturnType<typeof itemBase>, text: string) => ({
  ...base,
  type: "user_message" as const,
  messageId: MessageId.make(base.id),
  text,
  attachments: [],
  inputIntent: "turn_start" as const,
  createdBy: "user" as const,
  creationSource: "web" as const,
});

it.for([
  {
    name: "tool calls after a running turn's note",
    thread: threadEndingWith("held-tools", 8, "running", (at) => {
      const note = said(at("note", 1), "Reading the parser first.");
      return {
        items: [
          asked(at("prompt", 0), "Fix the parser"),
          note,
          ...commands(at, 2, 3),
          { ...at("notice", 5), type: "system_notice", message: "The model changed." },
          ...commands((id, ordinal) => at(`later-${id}`, ordinal), 6, 3),
        ],
        newest: { id: note.id, role: "assistant", text: note.text },
      };
    }),
    text: "Reading the parser first.",
    away: true,
  },
  {
    name: "one line of tool calls under a note",
    thread: threadEndingWith("held-line", 8, "running", (at) => {
      const note = said(at("note", 1), "Reading the lexer first.");
      return {
        items: [asked(at("prompt", 0), "Fix the lexer"), note, ...commands(at, 2, 6)],
        newest: { id: note.id, role: "assistant", text: note.text },
      };
    }),
    text: "Reading the lexer first.",
    away: false,
  },
  {
    name: "a reply streaming under the newest prompt",
    thread: threadEndingWith("held-stream", 8, "running", (at) => {
      const prompt = asked(at("prompt", 0), "Explain the parser");
      const reply = Array.from({ length: 12 }, (_, index) => `Part ${index} of the answer.`);
      return {
        items: [prompt, said(at("reply", 1), reply.join("\n\n"), true)],
        newest: { id: prompt.id, role: "user", text: prompt.text },
      };
    }),
    text: "Explain the parser",
    away: true,
  },
  {
    name: "a plan card after a finished turn's reply",
    thread: threadEndingWith("held-card", 8, "completed", (at) => {
      const reply = said(at("reply", 1), "Here is how I would do it.");
      return {
        items: [
          asked(at("prompt", 0), "Plan the parser"),
          reply,
          {
            ...at("plan", 2),
            type: "proposed_plan",
            planId: PlanId.make("held-card-plan"),
            markdown: "# Parser\n\n1. Read it\n2. Change it\n3. Test it",
            streaming: false,
          },
        ],
        newest: { id: reply.id, role: "assistant", text: reply.text },
      };
    }),
    text: "Here is how I would do it.",
    away: true,
  },
  {
    name: "a notice a line tall after a finished turn's reply",
    thread: threadEndingWith("held-notice", 8, "completed", (at) => {
      const reply = said(at("reply", 1), "The notice comes next.");
      return {
        items: [
          asked(at("prompt", 0), "Check the parser"),
          reply,
          { ...at("notice", 2), type: "system_notice", message: "The agent restarted." },
        ],
        newest: { id: reply.id, role: "assistant", text: reply.text },
      };
    }),
    text: "The notice comes next.",
    away: true,
  },
  {
    name: "tool calls in a thread too short to scroll",
    thread: threadEndingWith("held-short", 1, "running", (at) => {
      const prompt = asked(at("prompt", 0), "Rename the lexer");
      return {
        items: [prompt, ...commands(at, 1, 2)],
        newest: { id: prompt.id, role: "user", text: prompt.text },
      };
    }),
    text: "Rename the lexer",
    away: true,
  },
])(
  "a provisional message keeps its place when it loads with $name",
  async ({ thread, text, away }) => {
    using _environment = installFakeEnvironment([thread]);
    using frames = holdThreadFrames();
    using _style = appStyle();
    await using _viewport = await desktopViewport();
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    const message = page.getByText(text, { exact: true });
    await expect.element(message).toBeVisible();
    await expect.element(page.getByText(/ · Loading messages\.\.\./)).toBeVisible();
    await expectKeptPlace(message, frames.release);
    const toEnd = page.getByRole("button", { name: "Scroll to end" });
    const later = {
      ...itemBase(thread.id, thread.runs.at(-1)!.id, `${thread.id}-later-plan`, 99),
      type: "proposed_plan" as const,
      planId: PlanId.make(`${thread.id}-later-plan`),
      markdown: "# Later plan\n\n1. Read it\n2. Change it\n3. Test it",
      streaming: false,
    };
    const addLater = () =>
      pushThreadEvent({
        id: EventId.make(`${thread.id}-later-plan`),
        type: "turn-item.updated",
        threadId: thread.id,
        runId: later.runId,
        occurredAt: later.updatedAt,
        payload: later,
      });
    if (!away) {
      // Nothing to notice moved, so the list still follows what the agent does next.
      addLater();
      await expect.element(page.getByText("Later plan")).toBeVisible();
      await vi.waitFor(() => expect(distanceFromEnd()).toBeLessThan(2), 5_000);
      return;
    }
    // Whatever loaded below the message is a press away, and stays there until it is pressed.
    await expect.element(toEnd).toBeVisible();
    const left = distanceFromEnd();
    expect(left).toBeGreaterThan(4);
    // A scroll the reader did not make, this close to the end, does not start following it again.
    timelineEl().scrollTop -= 1;
    const place = message.element().getBoundingClientRect().bottom;
    using painted = recordPaintedBottoms(() => message.elements()[0]);
    // The list reads a scroll in the frame after it.
    await vi.waitFor(() => expect(painted.values.length).toBeGreaterThan(2), 5_000);
    addLater();
    await vi.waitFor(() => expect(distanceFromEnd()).toBeGreaterThan(left + 40), 5_000);
    await expect.element(toEnd).toBeVisible();
    expect(Math.max(...painted.values.map((value) => Math.abs(value - place)))).toBeLessThan(5);
    await userEvent.click(toEnd);
    await vi.waitFor(() => expect(distanceFromEnd()).toBeLessThan(2), 5_000);
    // The blank space that kept a short thread's message down there goes with the hold.
    await vi.waitFor(() =>
      expect(
        document.querySelector("[data-provisional-space]")!.getBoundingClientRect().height,
      ).toBe(0),
    );
  },
);

it("a provisional reply offers no copying, quoting or reading aloud until its thread loads", async () => {
  const thread = threadEndingWith("held-actions", 3, "completed", (at) => {
    const reply = said(at("reply", 1), "The parser is fixed.");
    return {
      items: [asked(at("prompt", 0), "Fix the parser"), reply],
      newest: { id: reply.id, role: "assistant", text: reply.text },
    };
  });
  using _environment = installFakeEnvironment([thread]);
  using frames = holdThreadFrames();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`, () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      readAloud: { ...DEFAULT_CLIENT_SETTINGS.readAloud, provider: "system" },
    });
  });
  const message = page.getByText("The parser is fixed.");
  await expect.element(message).toBeVisible();
  const actions = () => {
    const row = message.element().closest("[data-timeline-row-id]")!;
    return ["Copy message", "Reply to this response", "Read aloud", "Copy message link"].filter(
      (name) => row.querySelector(`[aria-label="${name}"]`) !== null,
    );
  };
  // What a selection has to sit in to be quoted, asked about in a side chat or read from there.
  const quotable = () =>
    message
      .element()
      .closest("[data-timeline-row-id]")!
      .querySelector("[data-assistant-citation-source]") !== null;
  expect(actions()).toEqual(["Copy message link"]);
  expect(quotable()).toBe(false);

  frames.release();
  await expect.element(page.getByText("held-actions: question 0")).toBeInTheDocument();
  await vi.waitFor(() =>
    expect(actions()).toEqual([
      "Copy message",
      "Reply to this response",
      "Read aloud",
      "Copy message link",
    ]),
  );
  expect(quotable()).toBe(true);
});

it("a citation of text the thread list cut off waits for the thread to load", async () => {
  const quoted = "The first check failed.";
  const text = [quoted, ...Array.from({ length: 30 }, (_, index) => `Step ${index} ran.`)].join(
    "\n\n",
  );
  const thread = threadEndingWith("held-citation", 3, "completed", (at) => {
    const reply = said(at("reply", 1), text);
    return {
      items: [asked(at("prompt", 0), "Fix the parser"), reply],
      newest: {
        id: reply.id,
        role: "assistant",
        text: `…\n\n${text.slice(text.indexOf("Step 25"))}`,
      },
    };
  });
  using _environment = installFakeEnvironment([thread]);
  using frames = holdThreadFrames();
  using _style = appStyle();
  await using _viewport = await desktopViewport();
  await using app = await openApp("/");
  await app.router.navigate(
    assistantCitationNavigation(
      {
        version: 1,
        environmentId: ENVIRONMENT_ID,
        threadId: thread.id,
        messageId: thread.latestVisibleMessage!.id,
        text: quoted,
        start: 0,
        end: quoted.length,
        prefix: "",
        suffix: "",
      },
      null,
    ),
  );
  await expect.element(page.getByText("Step 29 ran.")).toBeVisible();
  await expect.element(page.getByText("Done · Loading messages...")).toBeVisible();
  await expect.element(page.getByText("The quoted text has changed")).not.toBeInTheDocument();

  frames.release();
  await expect.element(page.getByText(quoted)).toBeInViewport();
  await expect.element(page.getByText("The quoted text has changed")).not.toBeInTheDocument();
});

it("a rejected send leaves the timeline when a new draft was typed meanwhile", async () => {
  const thread = threadWithHistory("rejected-send", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText("Failed prompt")).toBeVisible();
  await userEvent.keyboard("Next draft");

  await rejectPendingCommand("Attachment 'sample.png' cannot be sent.");

  await expect.element(page.getByText("Attachment 'sample.png' cannot be sent.")).toBeVisible();
  await expect.element(page.getByText("Failed prompt")).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Next draft");
});

it("a send leaves a queued message alone that was opened for an edit before it ended", async () => {
  const history = threadWithHistory("rejected-send-edit", 1);
  const queuedRun = {
    ...history.runs[0]!,
    id: RunId.make("queued-run"),
    ordinal: 2,
    userMessageId: MessageId.make("queued-user"),
    status: "queued" as const,
    startedAt: null,
    completedAt: null,
  };
  const thread = { ...history, runs: [...history.runs, queuedRun] };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt");
  // The send waits for this image, so it clears its draft after the edit opened.
  const image = { id: "image", name: "shot.png", file: new File([PNG], "shot.png"), hidden: false };
  const draftKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  addPreparingComposerImages(draftKey, [image]);
  await userEvent.keyboard("{Enter}");
  await userEvent.click(page.getByLabelText("Edit queued message"));
  // The placeholder of a queued run whose message is not loaded.
  await expect.element(editor).toHaveTextContent("Queued message");
  removePreparingComposerImages(draftKey, new Set([image.id]));
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );

  await rejectPendingCommand("The message was refused.");
  await expect.element(page.getByText("The message was refused.")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "queued-run.edit", text: "Queued message" }),
    ),
  );
});

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it("Escape in the empty composer dismisses usage limits, then stops the shown run", async () => {
  const history = threadWithHistory("stopping", 1);
  const runningRun = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [runningRun] };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [
      {
        ...CODEX_PROVIDER,
        usageLimits: {
          checkedAt: "2026-01-01T00:00:00.000Z",
          windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 40 }],
        },
      },
    ],
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await insertText("/usage-limits");
  await userEvent.keyboard("{Enter}");
  const dismissUsage = page.getByRole("button", { name: "Dismiss usage limits" });
  await expect.element(dismissUsage).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dismissUsage).not.toBeInTheDocument();
  expect(
    dispatchedCommands().some(({ type }) => /^(thread\.stop|run\.interrupt)$/.test(type)),
  ).toBe(false);

  await userEvent.keyboard("{Escape}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "run.interrupt", runId: runningRun.id, holdQueue: true }),
    ),
  );
  // The accepted interrupt's events never arrive, so the run stays active, as it does while
  // the provider is still stopping.
  await expect
    .element(page.getByRole("button", { name: "Stopping" }), { timeout: 2_000 })
    .toBeDisabled();
});

it("/side sends the draft's attachments and context, and keeps them when it does not start", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("side-attachments", 1);
  let holdFork = false;
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => holdFork && command.type === "thread.fork",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  const image = page.getByRole("img", { name: "shot.png" });
  const sendImageToSideChat = async () => {
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(image).toBeVisible();
    await insertText("/side what is this?");
    await userEvent.keyboard("{Enter}");
    await expect.element(image).not.toBeInTheDocument();
  };
  // The tab opens once the start finished; until then `/side` refuses another side chat.
  const sideChatTabs = page.getByRole("button", { name: "Side chat", exact: true });
  const sentMessage = async (fields: Record<string, unknown>, openTabs: number) => {
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", ...fields }),
      ),
    );
    await expect.element(sideChatTabs).toHaveLength(openTabs);
  };

  await sendImageToSideChat();
  await sentMessage(
    {
      text: "what is this?",
      attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
      context: {
        version: 1,
        records: [expect.objectContaining({ kind: "image", attachmentId: "upload-1" })],
      },
    },
    1,
  );

  // A reply alone is enough to send.
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  await userEvent.click(editor);
  await insertText("/side ");
  await userEvent.keyboard("{Enter}");
  await sentMessage(
    {
      context: expect.objectContaining({
        records: [expect.objectContaining({ kind: "response" })],
      }),
    },
    2,
  );

  // A failed start puts the message back after the draft typed meanwhile.
  holdFork = true;
  await sendImageToSideChat();
  await insertText("next draft");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toHaveLength(
      3,
    ),
  );
  await rejectPendingCommand("Side chats are paused.");
  await expect.element(image).toBeVisible();
  await vi.waitFor(() =>
    expect((editor.element() as HTMLElement).innerText.split("\n").filter(Boolean)).toEqual([
      "next draft",
      "/side what is this?",
    ]),
  );
});

it("/fork from the command menu leaves a draft with an image alone, as sending /fork does", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("fork-attachments", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  await insertText("/fork");
  await userEvent.click(page.getByText("/fork", { exact: true }).last());

  await expect
    .poll(() => dispatchedCommands().filter((command) => command.type === "thread.fork"), {
      timeout: 1_000,
    })
    .toHaveLength(0);
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
});

it("picks the highlighted suggestion by keyboard and pointer, and forgets the highlight when the search changes", async () => {
  const thread = threadWithHistory("file-suggestions", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const answerQuery = Promise.withResolvers<void>();
  using _search = answerRpc(WS_METHODS.projectsSearchEntries, ({ query }: { query: string }) =>
    Effect.promise(async () => {
      if (query) await answerQuery.promise;
      const paths = query ? ["c.ts", "d.ts"] : ["a.ts", "b.ts", "c.ts", "d.ts"];
      return { entries: paths.map((path) => ({ path, kind: "file" })), truncated: false };
    }),
  );
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  // Enter inserts the row the editor names, so it must be the one shown as selected.
  const expectHighlighted = (file: string) =>
    vi.waitFor(() => {
      const named = editor.element().getAttribute("aria-activedescendant");
      const selected = document.querySelectorAll(
        '[data-composer-command-drawer] [role="option"][aria-selected="true"]',
      );
      expect([...selected].map((row) => [row.id, row.textContent])).toEqual([[named, file]]);
    });

  await insertText("@");
  await expectHighlighted("a.ts");
  await userEvent.keyboard("{ArrowUp}{ArrowUp}{ArrowDown}{ArrowUp}");
  await expectHighlighted("c.ts");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe("[c.ts](c.ts) "));

  await insertText("@");
  await expectHighlighted("a.ts");
  await page.getByRole("option", { name: "c.ts" }).hover();
  await expectHighlighted("c.ts");
  // The old results stay up until the new search answers.
  await insertText("t");
  await expectHighlighted("a.ts");
  await userEvent.keyboard("{Backspace}");
  await expectHighlighted("a.ts");
  await insertText("t");
  answerQuery.resolve();
  await expectHighlighted("c.ts");
  await page.getByRole("option", { name: "d.ts" }).click();
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toBe("[c.ts](c.ts) [d.ts](d.ts) "),
  );
});

it("/side in a thread pop-out opens its side chat in that window", async () => {
  const thread = threadWithHistory("side-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const prompt = "/side what is this?";
  useComposerDraftStore.getState().setPrompt(threadRef, prompt);

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const send = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  send.click();

  await vi.waitFor(() => expect(popout.querySelector("[data-side-chat-pane]")).not.toBeNull());
  expect(document.querySelector("[data-side-chat-pane]")).toBeNull();
  expect(dispatchedCommands()).toContainEqual(
    expect.objectContaining({
      type: "message.dispatch",
      threadId: selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        threadRef,
      ).activeSurfaceId?.slice("thread:".length),
      text: "what is this?",
    }),
  );
  expect(readComposerDraftPrompt(threadRef)).toBe("");
});

it("keeps existing side chat tabs with their own pop-out through close, reopen and return", async () => {
  const parent = threadWithHistory("popout-parent", 1);
  const sideChat = { ...threadWithHistory("popout-side", 1), sideChatOf: parent.id };
  const other = threadWithHistory("popout-other", 1);
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const otherRef = scopeThreadRef(ENVIRONMENT_ID, other.id);
  const sideAnswer = `Answer 0 for ${sideChat.id}.`;
  using _environment = installFakeEnvironment([parent, sideChat, other], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${parent.id}`);
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  act(() => useRightPanelStore.getState().openThread(parentRef, sideChat.id));
  await expect.element(page.getByText(sideAnswer)).toBeVisible();

  const load = () => import("./threadPopoutChat");
  expect(await openThreadPopout(parentRef, load)).toBe(true);
  expect(await openThreadPopout(otherRef, load)).toBe(true);
  const parentWindow = threadPopoutWindow(parentRef)!;
  const otherWindow = threadPopoutWindow(otherRef)!;
  const pane = () => parentWindow.document.querySelector("[data-side-chat-pane]");
  await vi.waitFor(() => expect(pane()?.textContent).toContain(sideAnswer));
  expect(otherWindow.document.querySelector("[data-side-chat-pane]")).toBeNull();
  expect(document.querySelector("[data-side-chat-pane]")).toBeNull();

  const mac = /Mac/.test(navigator.platform);
  const press = (view: Window, key: string, shiftKey = false) => {
    const KeyEvent = (view as typeof window).KeyboardEvent;
    return act(() => {
      view.document.dispatchEvent(
        new KeyEvent("keydown", {
          key,
          shiftKey,
          bubbles: true,
          cancelable: true,
          metaKey: mac,
          ctrlKey: !mac,
        }),
      );
    });
  };
  // The key closes the part of the window the user is in, which is the side chat.
  const down = new (parentWindow as typeof window).PointerEvent("pointerdown", { bubbles: true });
  await act(() => pane()!.dispatchEvent(down));
  await press(parentWindow, "w");
  await vi.waitFor(() => expect(pane()).toBeNull());
  await press(otherWindow, "t", true);
  expect(otherWindow.document.querySelector("[data-side-chat-pane]")).toBeNull();
  await press(parentWindow, "t", true);
  await vi.waitFor(() => expect(pane()?.textContent).toContain(sideAnswer));
  await page.getByRole("button", { name: "Bring back here" }).click();
  await expect.element(page.getByText(sideAnswer)).toBeVisible();
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, parentRef).surfaces,
  ).toEqual([expect.objectContaining({ kind: "thread", threadId: sideChat.id })]);
  expect(threadPopoutWindow(otherRef)).toBe(otherWindow);
  // In its chat the key closes the window, which brings the thread back.
  await press(otherWindow, "w");
  await vi.waitFor(() => expect(threadPopoutWindow(otherRef)).toBeUndefined());
});

it("returns focus to the pop-out composer when one of its menus closes", async () => {
  const thread = threadWithHistory("menu-focus-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popoutWindow = threadPopoutWindow(threadRef)!;
  const popout = popoutWindow.document;
  const trigger = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[aria-label="GPT-5.4"]');
    expect(button).not.toBeNull();
    return button!;
  });
  // The main window keeps focus on its own field while the user works in the pop-out.
  const mainInput = document.body.appendChild(document.createElement("input"));
  using _mainInput = { [Symbol.dispose]: () => mainInput.remove() };
  mainInput.focus();

  await act(async () => {
    trigger.focus();
    trigger.click();
  });
  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
  const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
  await act(async () => {
    popout.activeElement?.dispatchEvent(
      new PopoutKeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  await vi.waitFor(() =>
    expect(popout.activeElement?.getAttribute("contenteditable")).toBe("true"),
  );
});

it("copies selected Markdown and user context chips in a thread pop-out", async () => {
  const baseThread = threadWithHistory("copy-popout", 1);
  const messageContext = buildMessageContext({
    terminalContexts: [
      {
        id: "term-popout-1",
        threadId: baseThread.id,
        createdAt: "2026-01-01T00:00:00.000Z",
        terminalId: "default",
        terminalLabel: "Terminal 1",
        lineStart: 1,
        lineEnd: 2,
        text: "echo popout-context-ok",
      },
    ],
    reviewComments: [],
    previewAnnotations: [],
  })!;
  const terminalRecord = messageContext.records[0]!;
  const userMessageText = `Check ${formatComposerContextReference(terminalRecord)} please`;
  const firstUserItem = baseThread.items[0]!;
  const thread = {
    ...baseThread,
    items: [
      firstUserItem.type === "user_message"
        ? { ...firstUserItem, text: userMessageText, context: messageContext }
        : firstUserItem,
      ...baseThread.items.slice(1),
    ],
  };
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const answer = `Answer 0 for ${thread.id}.`;
  await expect.element(page.getByText(answer)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const paragraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find((p) => p.textContent === answer);
    expect(match).toBeDefined();
    return match!;
  });
  const range = popout.createRange();
  range.selectNodeContents(paragraph);
  const selection = popout.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  paragraph.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));

  // The handler once read the main window's selection and left the copy to the browser.
  expect(clipboardData.getData("text/plain")).toBe(answer);

  // Context chips were dropped because the handler read the main window's empty selection.
  window.getSelection()?.removeAllRanges();
  const userParagraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find(
      (p) => p.textContent?.includes("Check") && p.textContent?.includes("please"),
    );
    expect(match).toBeDefined();
    return match!;
  });
  const userRange = popout.createRange();
  userRange.selectNodeContents(userParagraph);
  selection.removeAllRanges();
  selection.addRange(userRange);
  const userClipboardData = new DataTransfer();
  userParagraph.dispatchEvent(
    new ClipboardEvent("copy", {
      bubbles: true,
      cancelable: true,
      clipboardData: userClipboardData,
    }),
  );

  expect(userClipboardData.getData("text/plain")).toBe(userMessageText);
  // Chips are buttons, which the rich text copy drops as controls.
  const pasted = new DOMParser().parseFromString(
    userClipboardData.getData("text/html"),
    "text/html",
  );
  expect(pasted.body.textContent).toBe(`Check ${terminalRecord.label} please`);
  expect(pasted.querySelector("button, svg")).toBeNull();
  expect(
    decodeComposerContextFragment(userClipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME))
      ?.records,
  ).toEqual([terminalRecord]);
});

it("accepts a suggested prompt when clicking the Tab hint", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-desktop-suggestion", 1);
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId: thread.runs[0]!.id, text: "Run the checks" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  await page.viewport(1280, 800);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Run the checks");
});

it("shows and accepts a suggested prompt on touch-only iPad and collapsed phone composers", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-touch-suggestion", 1);
  const runId = thread.runs[0]!.id;
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId, text: "Check the touch composer tests" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  const realMatchMedia = window.matchMedia.bind(window);
  using _touchOnly = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    if (query === "(any-pointer: fine)" || query === "(pointer: coarse)") {
      return {
        matches: query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList;
    }
    return realMatchMedia(query);
  });
  await page.viewport(390, 844);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);

  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  // Collapsed phone composer surfaces the suggestion before expanding.
  await expect
    .element(page.getByRole("button", { name: "Expand composer" }))
    .toHaveTextContent("Check the touch composer tests");
  await page.getByRole("button", { name: "Expand composer" }).click();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(editor.element().textContent).toBe(""));

  // At iPad width with no fine pointer, the expanded composer shows and accepts the suggestion.
  await page.viewport(820, 1180);
  await expect.element(page.getByText(/Check the touch composer tests/)).toBeVisible();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
});

it("pastes oversized local files as path chips in full access and keeps the limit error otherwise", async () => {
  const thread = threadWithHistory("oversized-local-paste", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  await insertText("extract this OLD please");
  await userEvent.keyboard(
    "{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}",
  );

  const archive = new File(["x"], "Fight Night Round 3 (USA).7z", {
    type: "application/x-7z-compressed",
  });
  Object.defineProperty(archive, "size", { value: 51 * 1024 * 1024 });
  const dispatchFilePaste = (files: File[]) => {
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: ["Files", "text/plain"],
        files,
        items: files.map((file) => ({
          kind: "file",
          type: file.type,
          getAsFile: () => file,
          webkitGetAsEntry: () => ({ isDirectory: false }),
        })),
        getData: (format: string) =>
          format === "text/plain" ? files.map((file) => file.name).join("\n") : "",
      },
    });
    editor.element().dispatchEvent(event);
  };

  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }

  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: "extract this [Fight Night Round 3 (USA).7z](/tmp/Fight%20Night%20Round%203%20%28USA%29.7z) please",
      }),
    ),
  );

  // Mixed ordinary-file + oversized local paste mid-prompt keeps both chips together at the caret.
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  await userEvent.click(editor);
  await insertText("check this please");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  const note = new File(["hello"], "note.txt", { type: "text/plain" });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([note, archive]);
    });
  }
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toMatch(
      /^check this \[note\.txt\]\(t3-context:\/\/v1\/file\/[^)]+\) \[Fight Night Round 3 \(USA\)\.7z\]\(\/tmp\/Fight%20Night%20Round%203%20%28USA%29\.7z\) please$/,
    ),
  );
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
  });

  // On a WSL local backend, Windows paths convert before insertion.
  {
    const toLocalBackendPath = vi.fn(async (_backendId: string, windowsPath: string) =>
      windowsPath.replace(/^C:\\Users\\test\\/, "/mnt/c/Users/test/").replaceAll("\\", "/"),
    );
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [{ id: "primary", runningDistro: "Ubuntu" }],
      getPathForFile: (file: File) => `C:\\Users\\test\\${file.name}`,
      toLocalBackendPath,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
    expect(toLocalBackendPath).toHaveBeenCalledWith(
      "primary",
      "C:\\Users\\test\\Fight Night Round 3 (USA).7z",
    );
    await expect
      .element(
        page.getByRole("button", {
          name: "Preview /mnt/c/Users/test/Fight Night Round 3 (USA).7z",
        }),
      )
      .toBeVisible();
  }

  // Outside full access, the same local file still hits the attachment size limit error.
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    useComposerDraftStore.getState().setRuntimeMode(threadRef, "approval-required");
  });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }
  await expect.element(page.getByText(/exceeds the .* attachment limit\./)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .not.toBeInTheDocument();
});

it("opening the right panel keeps the chat on screen", async () => {
  const thread = threadWithHistory("thread-panel", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  act(() => useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "diff"));

  // The chat once rendered forever here, and the app's error screen replaced both.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-active-tab='true']")).toHaveTextContent("Diff"),
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("drags a panel terminal to a pane of its own, and gives another thread the chat's", async () => {
  const thread = threadWithHistory("thread-panes", 1);
  const other = threadWithHistory("thread-other", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread, other]);
  // The tab is dragged to where the styles put the chat.
  using _style = appStyle();
  const terminal = {
    threadId: thread.id,
    terminalId: "term-1",
    cwd: "/repo",
    worktreePath: null,
    status: "running",
    pid: 1,
    exitCode: null,
    exitSignal: null,
    hasRunningSubprocess: false,
    label: "Terminal 1",
    updatedAt: "2026-03-17T19:12:28.000Z",
  };
  const live = (event: object) => Stream.concat(Stream.make(event), Stream.never);
  using _metadata = answerRpc(WS_METHODS.subscribeTerminalMetadata, () =>
    live({ type: "snapshot", terminals: [terminal], managerId: "manager" }),
  );
  const attach = vi.fn(() =>
    live({ type: "snapshot", snapshot: { ...terminal, history: "$ ", sequence: 1 } }),
  );
  using _attach = answerRpc(WS_METHODS.terminalAttach, attach);
  await page.viewport(1400, 900);
  useRightPanelStore.getState().openTerminal(threadRef, "term-1");
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const canvas = await vi.waitFor(() => {
    const found = document.querySelector('[data-terminal-owner="right-panel"] canvas');
    expect(found).not.toBeNull();
    return found!;
  });
  const paneOf = (element: Element) =>
    element.closest("[data-tabset]")?.getAttribute("data-tabset-id");
  expect(paneOf(canvas)).toBe("panel");

  const tab = document.querySelector('[data-right-panel-tabbar] [data-active-tab="true"]')!;
  const chatPane = document.querySelector('[data-tabset-id="chat"]')!;
  const { width, height } = chatPane.getBoundingClientRect();
  await userEvent.dragAndDrop(tab, chatPane, {
    steps: 8,
    targetPosition: { x: width - 20, y: height / 2 },
  });
  await vi.waitFor(() => expect(paneOf(canvas)).toMatch(/^tabs/));
  expect(attach).toHaveBeenCalledOnce();

  // What the user opens now goes beside the terminal they moved, until they go back to the chat.
  enterPane(threadRef, undefined);
  // The panel takes the next thread where it is, since a list that mounts or moves starts over. The
  // chat keeps its element when its tabs leave and its pane takes their room.
  const chatBefore = document.querySelector("[data-chat-column]")!;
  const panel = useRightPanelStore.getState();
  panel.open(threadRef, "pull-requests");
  panel.open(scopeThreadRef(ENVIRONMENT_ID, other.id), "pull-requests");
  const list = await vi.waitFor(() => {
    const tabs = document.querySelectorAll('[data-workspace-content="tab"] > *');
    const found = Array.from(tabs).find((tab) => tab.textContent?.includes("pull request"));
    expect(found).toBeDefined();
    return found!;
  }, 5_000);
  const removed: Node[] = [];
  const moves = new MutationObserver((records) => {
    for (const record of records) removed.push(...record.removedNodes);
  });
  moves.observe(document.querySelector("[data-workspace-window]")!, {
    childList: true,
    subtree: true,
  });
  await act(() => app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` as never }));
  await expect.element(page.getByText(`Answer 0 for ${other.id}.`)).toBeVisible();
  const chat = document.querySelector("[data-chat-column]")!;
  expect(chat).toBe(chatBefore);
  expect(removed.filter((node) => node.contains(list))).toEqual([]);
  expect(list.isConnected).toBe(true);
  moves.disconnect();
  expect(paneOf(page.getByTestId("composer-editor").element())).toBe("chat");
  expect(document.querySelector('[data-tabset-id^="tabs"]')).toBeNull();
});

/** The composer of each chat on screen, by the thread in its header. */
const composersByThread = () =>
  new Map(
    Array.from(document.querySelectorAll("[data-chat-column]"), (column) => [
      column.querySelector("h2")?.textContent ?? "",
      column.querySelector<HTMLElement>('[data-testid="composer-editor"]')!,
    ]),
  );

it("opens a thread in a split pane, and types and shortcuts go to the pane the user is in", async () => {
  const [alpha, beta] = [threadWithHistory("alpha", 1), threadWithHistory("beta", 1)];
  using _environment = installFakeEnvironment([alpha, beta], { acceptCommands: true });
  await page.viewport(1400, 900);
  using focus = new DisposableStack();
  // As the app does on the page. It moves focus by itself, so only this test, which is about focus, has it.
  await using app = await openApp(`/${ENVIRONMENT_ID}/${alpha.id}`, (router) =>
    focus.defer(startWorkspaceFocus(router)),
  );
  const path = () => app.router.state.location.pathname;
  const composer = (thread: FakeThread) => composersByThread().get(thread.title)!;
  await expect.element(page.getByText("Answer 0 for alpha.")).toBeVisible();
  const alphaComposer = composer(alpha);
  await userEvent.type(alphaComposer, "for alpha");

  await userEvent.keyboard("{ControlOrMeta>}k{/ControlOrMeta}");
  const palette = page.getByTestId("command-palette");
  await expect.element(palette.getByRole("combobox")).toHaveFocus();
  await userEvent.keyboard("split right");
  await palette.getByText("Split right…").click();
  await expect.element(palette.getByRole("combobox")).toHaveFocus();
  await userEvent.keyboard("beta");
  await palette.getByText("Thread beta").click();
  await expect.element(page.getByText("Answer 0 for beta.")).toBeVisible();
  await vi.waitFor(() => expect(document.activeElement).toBe(composer(beta)));
  expect(path()).toBe(`/${ENVIRONMENT_ID}/${beta.id}`);
  // The chat that was open made room without mounting again.
  expect(composer(alpha)).toBe(alphaComposer);
  await userEvent.keyboard("for beta");
  expect(composer(beta).textContent).toBe("for beta");
  expect(alphaComposer.textContent).toBe("for alpha");

  // The panel belongs to the chat the user is in, so going there waits for the press to end: the
  // panel would otherwise move what is under the pointer.
  const answer = page.getByText("Answer 0 for alpha.").element();
  const press = { bubbles: true, isPrimary: true, pointerId: 1 };
  await act(() => void answer.dispatchEvent(new PointerEvent("pointerdown", press)));
  expect(path()).toBe(`/${ENVIRONMENT_ID}/${beta.id}`);
  await act(() => void answer.dispatchEvent(new PointerEvent("pointerup", press)));
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${alpha.id}`));
  await page.getByText("Answer 0 for alpha.").click();
  await userEvent.keyboard("!");
  await vi.waitFor(() => expect(alphaComposer.textContent).toBe("for alpha!"));
  await vi.waitFor(() => expect(document.activeElement).toBe(alphaComposer));
  expect(composer(beta).textContent).toBe("for beta");

  // F6 goes through one chat after the other, and the link goes along.
  for (const [thread, area] of [
    [beta, "conversation"],
    [beta, "composer"],
  ] as const) {
    await userEvent.keyboard("{F6}");
    const focused = document.activeElement?.closest("[data-workspace-area]");
    expect(focused?.getAttribute("data-workspace-area")).toBe(area);
    await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${thread.id}`));
  }
  await act(() => void goToNextChat(1));
  await vi.waitFor(() => expect(document.activeElement).toBe(alphaComposer));

  // Off screen the chat is not mounted, and it comes back with its draft.
  await act(() => void toggleChatMaximized());
  await vi.waitFor(() => expect([...composersByThread().keys()]).toEqual([alpha.title]));
  await act(() => void goToNextChat(1));
  await vi.waitFor(() => expect([...composersByThread().keys()]).toEqual([beta.title]));
  await vi.waitFor(() => expect(composer(beta).textContent).toBe("for beta"));
  await act(() => void toggleChatMaximized());
  await vi.waitFor(() => expect(composersByThread().size).toBe(2));

  // Going between panes replaces the link, so Back leaves the split the way it was opened.
  await act(() => app.router.history.back());
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${alpha.id}`));
  expect(composersByThread().size).toBe(2);

  // In a chat the key closes its pane, and never the last one of the main window.
  const closeKey = "{ControlOrMeta>}w{/ControlOrMeta}";
  await userEvent.keyboard(closeKey);
  await vi.waitFor(() => expect([...composersByThread().keys()]).toEqual([beta.title]));
  await vi.waitFor(() => expect(document.activeElement).toBe(composer(beta)));
  await userEvent.keyboard(closeKey);
  expect([...composersByThread().keys()]).toEqual([beta.title]);
  expect(composer(beta).textContent).toBe("for beta");
});

it("keeps several threads as tabs of one pane, with only the one shown mounted", async () => {
  // Names of their own, since the drafts of threads of other tests are kept.
  const names = ["ant", "bee", "cat"];
  const [alpha, beta, gamma] = names.map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
    FakeThread,
  ];
  using _environment = installFakeEnvironment([alpha, beta, gamma], { acceptCommands: true });
  await page.viewport(1400, 900);
  using _style = appStyle();
  await using app = await openApp(`/${ENVIRONMENT_ID}/${alpha.id}`);
  const path = () => app.router.state.location.pathname;
  const tabs = () =>
    Array.from(document.querySelectorAll("[data-chat-tab]"), (tab) => tab.textContent ?? "");
  await expect.element(page.getByText("Answer 0 for ant.")).toBeVisible();
  await userEvent.type(composersByThread().get("Thread ant")!, "for ant");
  // One chat alone in its pane has no strip, as before.
  expect(tabs()).toEqual([]);

  // A middle click on a sidebar thread opens it as a tab behind the chat, which stays.
  const row = (title: string) => page.getByText(title).first().element();
  await act(() => {
    const target = row("Thread bee");
    for (const type of ["mousedown", "mouseup", "auxclick"])
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 1 }));
  });
  await vi.waitFor(() => expect(tabs()).toEqual(["Thread ant", "Thread bee"]));
  expect(path()).toBe(`/${ENVIRONMENT_ID}/${alpha.id}`);
  await page.getByRole("tab", { name: /^Thread bee/ }).click();
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${beta.id}`));
  // The pane shows one chat, and the one behind it is not mounted.
  expect([...composersByThread().keys()]).toEqual(["Thread bee"]);

  // Its tab shows it again, with the draft it had.
  await page.getByRole("tab", { name: /^Thread ant/ }).click();
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${alpha.id}`));
  await vi.waitFor(() => expect([...composersByThread().keys()]).toEqual(["Thread ant"]));
  await vi.waitFor(() =>
    expect(composersByThread().get("Thread ant")!.textContent).toBe("for ant"),
  );

  // A plain click opens a thread in the place of the preview, not of the tab that was kept.
  await page.getByText("Thread cat").first().click();
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${gamma.id}`));
  await vi.waitFor(() => expect(tabs()).toEqual(["Thread cat", "Thread bee"]));

  // The keyboard goes round the tabs, and the close key closes the one the user is in.
  await act(() => void goToNextChatTab(1));
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${beta.id}`));
  await userEvent.click(composersByThread().get("Thread bee")!);
  await userEvent.keyboard("{ControlOrMeta>}w{/ControlOrMeta}");
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${gamma.id}`));
  await vi.waitFor(() => expect(tabs()).toEqual([]));

  // And it opens again where it was.
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}t{/Shift}{/ControlOrMeta}");
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${beta.id}`));
  await vi.waitFor(() => expect(tabs()).toEqual(["Thread cat", "Thread bee"]));

  // A tab dragged to a pane's edge leaves for a pane of its own.
  const tab = page.getByRole("tab", { name: /^Thread bee/ }).element();
  const from = tab.getBoundingClientRect();
  const pane = document.querySelector('[data-tabset-id="chat"]')!.getBoundingClientRect();
  const fire = (type: string, clientX: number, clientY: number) =>
    tab.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId: 1,
        button: type === "pointermove" ? -1 : 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
        clientY,
      }),
    );
  await act(() => {
    fire("pointerdown", from.x + 4, from.y + 4);
    fire("pointermove", from.x + 30, from.y + 30);
    fire("pointermove", pane.right - 20, pane.top + pane.height / 2);
  });
  await act(() => void fire("pointerup", pane.right - 20, pane.top + pane.height / 2));
  await vi.waitFor(() =>
    expect([...composersByThread().keys()]).toEqual(["Thread cat", "Thread bee"]),
  );
  expect(tabs()).toEqual([]);
});

it("drops a chat's tab where the line between the tabs is", async () => {
  const [alpha, beta, gamma] = ["kiwi", "lynx", "mole"].map((name) =>
    threadWithHistory(name, 1),
  ) as [FakeThread, FakeThread, FakeThread];
  using _environment = installFakeEnvironment([alpha, beta, gamma], { acceptCommands: true });
  await page.viewport(1400, 900);
  using _style = appStyle();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${alpha.id}`);
  const tabs = () => Array.from(document.querySelectorAll<HTMLElement>("[data-chat-tab]"));
  const titles = () => tabs().map((tab) => tab.textContent ?? "");
  await expect.element(page.getByText("Answer 0 for kiwi.")).toBeVisible();
  for (const { id } of [beta, gamma])
    await act(() => void openChatInNewTab({ environmentId: ENVIRONMENT_ID, threadId: id }));
  await vi.waitFor(() => expect(titles()).toEqual(["Thread kiwi", "Thread lynx", "Thread mole"]));

  /** Drags a tab to a share of the way across another one. */
  const drag = async (from: number, to: number, share: number) => {
    const tab = tabs()[from]!;
    const start = tab.getBoundingClientRect();
    const end = tabs()[to]!.getBoundingClientRect();
    const fire = (type: string, clientX: number) =>
      tab.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          isPrimary: true,
          pointerId: 1,
          button: type === "pointermove" ? -1 : 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX,
          clientY: start.top + start.height / 2,
        }),
      );
    const x = end.left + end.width * share;
    await act(() => {
      fire("pointerdown", start.left + 4);
      fire("pointermove", x);
    });
    await act(() => void fire("pointerup", x));
  };
  // Past the middle of the second tab is between it and the third.
  await drag(0, 1, 0.75);
  await vi.waitFor(() => expect(titles()).toEqual(["Thread lynx", "Thread kiwi", "Thread mole"]));
  await drag(2, 0, 0.25);
  await vi.waitFor(() => expect(titles()).toEqual(["Thread mole", "Thread lynx", "Thread kiwi"]));
  // Let go over itself, a tab stays.
  await drag(0, 0, 0.75);
  expect(titles()).toEqual(["Thread mole", "Thread lynx", "Thread kiwi"]);
});

// The router skips onBeforeNavigate once it has redirected, which opening Settings does.
it("opens a thread picked in the palette in a new tab or a split pane after a redirect", async () => {
  const [alpha, beta, gamma] = ["hen", "ibex", "jay"].map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
    FakeThread,
  ];
  using _environment = installFakeEnvironment([alpha, beta, gamma], { acceptCommands: true });
  await page.viewport(1400, 900);
  using _style = appStyle();
  await using app = await openApp(`/${ENVIRONMENT_ID}/${alpha.id}`);
  const path = () => app.router.state.location.pathname;
  const tabs = () =>
    Array.from(document.querySelectorAll("[data-chat-tab]"), (tab) => tab.textContent ?? "");
  await expect.element(page.getByText("Answer 0 for hen.")).toBeVisible();
  await act(() => app.router.navigate({ to: "/settings" }));
  await vi.waitFor(() => expect(path()).toBe("/settings/general"));
  await act(() => app.router.history.back());
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${alpha.id}`));
  await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();

  const palette = page.getByTestId("command-palette");
  await userEvent.keyboard("{ControlOrMeta>}k{/ControlOrMeta}");
  await expect.element(palette.getByRole("combobox")).toHaveFocus();
  await userEvent.keyboard("new tab");
  await palette.getByText("Open thread in new tab…").click();
  await expect.element(palette.getByPlaceholder("Open a thread in a new tab…")).toHaveFocus();
  await userEvent.keyboard("ibex");
  await palette.getByText("Thread ibex").click();
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${beta.id}`));
  await vi.waitFor(() => expect(tabs()).toEqual(["Thread hen", "Thread ibex"]));

  // What the palette runs for a split, with the pick's navigation.
  await act(() =>
    runBesideChat("right", () =>
      app.router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ENVIRONMENT_ID, threadId: gamma.id },
      }),
    ),
  );
  await vi.waitFor(() =>
    expect([...composersByThread().keys()]).toEqual(["Thread ibex", "Thread jay"]),
  );
});

it("renders a shown chat's stream as often with chats waiting behind it, and a hidden one never", async () => {
  const names = ["elk", "fox", "gnu"];
  const [shown, hidden, other] = names.map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
    FakeThread,
  ];
  using _environment = installFakeEnvironment([shown, hidden, other], { acceptCommands: true });
  await page.viewport(1400, 900);
  using _style = appStyle();
  let commits = 0;
  await using app = await openApp(`/${ENVIRONMENT_ID}/${shown.id}`, undefined, () => {
    commits += 1;
  });
  const path = () => app.router.state.location.pathname;
  const tabs = () =>
    Array.from(document.querySelectorAll("[data-chat-tab]"), (tab) => tab.textContent ?? "");
  await expect.element(page.getByText("Answer 0 for elk.")).toBeVisible();
  const UPDATES = 20;
  /** Streams text into a thread's answer, one update at a time, and counts the app's commits. */
  const stream = async (thread: FakeThread, round: string) => {
    const answer = thread.items.find((item) => item.type === "assistant_message")!;
    const before = commits;
    for (let index = 0; index < UPDATES; index++) {
      await act(() =>
        pushThreadEvent({
          id: EventId.make(`${thread.id}-${round}-${index}`),
          type: "turn-item.updated",
          threadId: thread.id,
          runId: answer.runId,
          occurredAt: answer.updatedAt,
          payload: { ...answer, text: `${round} ${index} for ${thread.id}.` },
        } as never),
      );
    }
    return commits - before;
  };
  const middleClick = async (title: string) => {
    const target = page.getByText(title).first().element();
    await act(() => {
      for (const type of ["mousedown", "mouseup", "auxclick"])
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 1 }));
    });
  };

  // Alone in its pane, as every chat was before tabs.
  const alone = await stream(shown, "alone");
  await expect.element(page.getByText(`alone ${UPDATES - 1} for elk.`)).toBeVisible();

  // With two chats waiting behind it as tabs.
  await middleClick("Thread fox");
  await vi.waitFor(() => expect(tabs()).toEqual(["Thread elk", "Thread fox"]));
  await middleClick("Thread gnu");
  await vi.waitFor(() => expect(tabs()).toEqual(["Thread elk", "Thread fox", "Thread gnu"]));
  await page.getByRole("tab", { name: /^Thread elk/ }).click();
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${shown.id}`));
  await vi.waitFor(() => expect([...composersByThread().keys()]).toEqual(["Thread elk"]));
  const withTabs = await stream(shown, "tabs");
  await expect.element(page.getByText(`tabs ${UPDATES - 1} for elk.`)).toBeVisible();

  // A hidden chat's thread streams without a render, where it is still subscribed at all.
  const quiet = await stream(hidden, "hidden").catch((error: unknown) => {
    expect(String(error)).toContain("No subscription");
    return 0;
  });
  console.info(
    `Commits for ${UPDATES} stream updates: shown chat alone ${alone}, with two hidden tabs ${withTabs}, hidden tab ${quiet}`,
  );
  // Scrolling and focus commit now and then by themselves. Another commit for each update would add UPDATES.
  expect(withTabs - alone).toBeLessThan(UPDATES);
  expect(quiet).toBe(0);
});

it("drops a sidebar thread at a pane's edge, attaches each pane's terminal once, and closes panes", async () => {
  const names = ["alpha", "beta", "gamma"];
  const [alpha, beta, gamma] = names.map((name) => threadWithHistory(name, 1)) as [
    FakeThread,
    FakeThread,
    FakeThread,
  ];
  using _environment = installFakeEnvironment([alpha, beta, gamma], { acceptCommands: true });
  const terminal = (threadId: ThreadId) => ({
    threadId,
    terminalId: "term-1",
    cwd: "/repo",
    worktreePath: null,
    status: "running",
    pid: 1,
    exitCode: null,
    exitSignal: null,
    hasRunningSubprocess: false,
    label: "Terminal 1",
    updatedAt: "2026-03-17T19:12:28.000Z",
  });
  const live = (event: object) => Stream.concat(Stream.make(event), Stream.never);
  using _metadata = answerRpc(WS_METHODS.subscribeTerminalMetadata, () =>
    live({
      type: "snapshot",
      terminals: [terminal(alpha.id), terminal(beta.id)],
      managerId: "manager",
    }),
  );
  const attached: string[] = [];
  using _attach = answerRpc(WS_METHODS.terminalAttach, ({ threadId }: { threadId: ThreadId }) => {
    attached.push(threadId);
    return live({
      type: "snapshot",
      snapshot: { ...terminal(threadId), history: "$ ", sequence: 1 },
    });
  });
  for (const { id } of [alpha, beta]) {
    useTerminalUiStateStore.getState().setTerminalOpen(scopeThreadRef(ENVIRONMENT_ID, id), true);
  }
  await page.viewport(1400, 900);
  // Where a thread drops depends on where the panes are.
  using _style = appStyle();
  await using app = await openApp(`/${ENVIRONMENT_ID}/${alpha.id}`);
  const path = () => app.router.state.location.pathname;
  await expect.element(page.getByText("Answer 0 for alpha.")).toBeVisible();

  const dragTo = async (title: string, x: number, y: number) => {
    const row = page.getByText(title).first().element();
    const from = row.getBoundingClientRect();
    const fire = (type: string, clientX: number, clientY: number) =>
      (type === "pointerdown" ? row : document).dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          isPrimary: true,
          pointerId: 1,
          button: type === "pointermove" ? -1 : 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX,
          clientY,
        }),
      );
    await act(() => {
      fire("pointerdown", from.x + 2, from.y + 2);
      fire("pointermove", from.x + 30, from.y + 2);
      fire("pointermove", x, y);
      fire("pointermove", x + 1, y);
    });
    await act(() => void fire("pointerup", x + 1, y));
  };
  const pane = document.querySelector('[data-tabset-id="chat"]')!.getBoundingClientRect();
  await dragTo("Thread beta", pane.right - 20, pane.top + pane.height / 2);
  await vi.waitFor(() =>
    expect([...composersByThread().keys()]).toEqual(["Thread alpha", "Thread beta"]),
  );
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${beta.id}`));

  for (const step of [1, 1, 1] as const) await act(() => void goToNextChat(step));
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${alpha.id}`));
  await vi.waitFor(() => expect(attached.toSorted()).toEqual(["alpha", "beta"]));

  // The pane a window starts with can go like any other.
  await act(() => void closeChat());
  await vi.waitFor(() => expect([...composersByThread().keys()]).toEqual(["Thread beta"]));
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${beta.id}`));
  await act(() => openChatBeside(scopeThreadRef(ENVIRONMENT_ID, gamma.id), "bottom"));
  await vi.waitFor(() => expect(composersByThread().size).toBe(2));
  await act(() => void goToNextChat(1));
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${beta.id}`));

  // A thread that is gone takes its pane with it, and the user stays where they are.
  await act(() => removeThread(gamma.id));
  await vi.waitFor(() => expect([...composersByThread().keys()]).toEqual(["Thread beta"]));
  expect(path()).toBe(`/${ENVIRONMENT_ID}/${beta.id}`);

  // A press in another pane goes there first, so what it starts opens there.
  await act(() => openChatBeside(scopeThreadRef(ENVIRONMENT_ID, alpha.id), "right"));
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${alpha.id}`));
  const betaPane = composersByThread().get("Thread beta")!.closest("[data-chat-column]")!;
  const fork = page
    .elementLocator(betaPane)
    .getByRole("button", { name: "Fork from this response" })
    .element();
  // The press ends and clicks before the link has followed the user to the pane.
  await act(() => {
    for (const type of ["pointerdown", "pointerup", "click"])
      fork.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1 }));
  });
  await vi.waitFor(
    () =>
      expect([...composersByThread().keys()]).toEqual([
        expect.stringContaining("fork"),
        "Thread alpha",
      ]),
    { timeout: 5_000 },
  );
});

it("starts a new thread in its pane while the user is in another", async () => {
  const other = threadWithHistory("beside-new", 1);
  using _environment = installFakeEnvironment([other], { acceptCommands: true });
  const threadId = ThreadId.make("new-in-pane");
  const draftId = DraftId.make("draft-in-pane");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId,
      envMode: "local",
      workspaceExplicit: true,
    });
  const launched = Promise.withResolvers<void>();
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, () => {
    launched.resolve();
    return Effect.never;
  });
  await page.viewport(1400, 900);
  await using app = await openApp(`/draft/${draftId}`);
  const path = () => app.router.state.location.pathname;
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await act(() => openChatBeside(scopeThreadRef(ENVIRONMENT_ID, other.id), "right"));
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${other.id}`));
  await act(() => void goToNextChat(1));
  await vi.waitFor(() => expect(path()).toBe(`/draft/${draftId}`));
  await userEvent.click(composersByThread().get("New thread")!);
  await userEvent.keyboard("start here{Enter}");
  await act(() => void goToNextChat(1));
  await launched.promise;
  await act(() => addThread({ ...threadWithHistory("started", 1), id: threadId }));

  await expect.element(page.getByText("Answer 0 for started.")).toBeVisible();
  expect([...composersByThread().keys()]).toEqual(["Thread started", "Thread beside-new"]);
  expect(path()).toBe(`/${ENVIRONMENT_ID}/${other.id}`);

  // The link of one chat names a message the other does not have.
  const jumps = new Set<string>();
  const stopJumps = subscribeThreadMessageJump(() => {
    for (const id of [threadId, other.id])
      if (pendingThreadMessageJump(scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, id))))
        jumps.add(id);
  });
  using _jumps = { [Symbol.dispose]: stopJumps };
  await act(() => app.router.navigate({ to: `${path()}?message=elsewhere` as never }));
  await vi.waitFor(() => expect(jumps).toContain(other.id));
  await act(() => void goToNextChat(1));
  await vi.waitFor(() => expect(path()).toBe(`/${ENVIRONMENT_ID}/${threadId}`));
  expect([...jumps]).toEqual([other.id]);
});

it("leaves a deleted thread's link when the environment has no other threads", async () => {
  const deleted = { ...threadWithHistory("thread-deleted", 1), deleted: true as const };
  using _environment = installFakeEnvironment([deleted]);
  await page.viewport(1400, 900);
  const deletedPath = `/${ENVIRONMENT_ID}/${deleted.id}`;
  const leftDeletedThread = Promise.withResolvers<string>();
  await using _app = await openApp(deletedPath, ({ history }) => {
    const unsubscribe = history.subscribe(() => {
      if (history.location.pathname === deletedPath) return;
      unsubscribe();
      leftDeletedThread.resolve(history.location.pathname);
    });
  });

  expect(await leftDeletedThread.promise).toBe("/");
});

it("a delegated thread names its source by the environment's current name in both places", async () => {
  // The source was renamed after it delegated, and this client is connected to it.
  const delegated = {
    ...threadWithHistory("thread-delegated", 1),
    linkOrigin: { sessionId: "session-source", label: "T3 Code · old-name", access: "full-access" },
    delegatedFrom: {
      environmentId: ENVIRONMENT_ID,
      threadId: ThreadId.make("parent"),
      title: "Parent",
    },
  } as const;
  using _environment = installFakeEnvironment([delegated]);
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${delegated.id}`);

  await expect.element(page.getByText("Subagent of")).toBeVisible();
  await expect
    .element(page.getByText(/^From /), { timeout: 5_000 })
    .toHaveTextContent("From Render scenarios");
});

it.each([
  ["its file finishes uploading", true],
  ["the thread's earlier command is answered", false],
])("a sent message keeps its prompt in the saved draft until %s", async (_until, hasFile) => {
  const thread = threadWithHistory(hasFile ? "thread-56383" : "thread-behind-command", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "thread.visit",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // The upload never finishes, as on a slow link when the page reloads.
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  if (hasFile) {
    const input = document.querySelector<HTMLInputElement>(
      'form[data-chat-composer-form] input[type="file"]',
    );
    const files = new DataTransfer();
    files.items.add(new File(["step 1 took 9s\n"], "build.log", { type: "text/plain" }));
    input!.files = files.files;
    input!.dispatchEvent(new Event("change", { bubbles: true }));
    await expect.element(page.getByText("build.log").first()).toBeVisible();
    await userEvent.click(editor);
  }
  await insertText("Summarise the slowest steps");
  await userEvent.keyboard("{Enter}");
  // The composer is empty again; a reload must still bring back the unsent prompt.
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(""));
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  expect(readComposerDraftPrompt(threadRef)).toContain("Summarise the slowest steps");
});

it("recovers a saved voice recording from IndexedDB when reloaded mid-upload", async () => {
  const thread = threadWithHistory("thread-voice-reload", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const recording = new File([new Uint8Array(32_044)], "recording-1700000000000.wav", {
    type: "audio/wav",
  });
  saveVoiceRecording(recording);
  using _cleanup = { [Symbol.dispose]: () => forgetVoiceRecording(recording.name) };
  await vi.waitFor(async () =>
    expect(
      await readVoiceRecording({ name: recording.name, sizeBytes: recording.size }),
    ).not.toBeNull(),
  );

  useComposerDraftStore.getState().addFiles(threadRef, [
    {
      type: "file",
      id: "voice-reload-1",
      name: recording.name,
      mimeType: "audio/wav",
      sizeBytes: recording.size,
      file: recording,
    },
  ]);
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  const hydrated = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
  expect(hydrated && composerFileNeedsReattach(hydrated)).toBe(true);

  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  await vi.waitFor(() => {
    const recovered = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
    expect(recovered?.file).toBeInstanceOf(File);
    expect(recovered?.uploadedAttachmentId).toBe("upload-1");
  });
  await expect.element(page.getByText("Attach again")).not.toBeInTheDocument();
});

// regression: #57058 clicking the open thread's sidebar row again left focus on the row
it("clicking the open thread's sidebar row again keeps the composer ready to type", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("refocus-alpha", 1);
  const beta = threadWithHistory("refocus-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  await using app = await openApp(`/${ENVIRONMENT_ID}/${alpha.id}`);
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  await expect.element(betaRow).toBeVisible();

  await userEvent.click(betaRow);
  await vi.waitFor(() => expect(app.router.state.location.pathname).toContain(beta.id));
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
});

it("F2 right after clicking the open thread's sidebar row still starts its rename", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("rename-alpha", 1);
  const beta = threadWithHistory("rename-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${beta.id}`);
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
  const focusedKeys: string[] = [];
  const recordKey = (event: Event) => {
    if (event instanceof KeyboardEvent) focusedKeys.push(event.key);
  };
  editor.element().addEventListener("keydown", recordKey);
  await userEvent.keyboard("{F2}");
  editor.element().removeEventListener("keydown", recordKey);
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${betaKey}"] input`)).toHaveFocus(),
  );
  // The focused surface (a terminal, when one has focus) must not also receive the F2.
  expect(focusedKeys).toEqual([]);
});

it("a confirmed sidebar rename shows the new title while the server is saving it", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("rename-pending", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "thread.metadata.update",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const threadKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  const row = await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>(
      `[role="button"][data-sidebar-row="${threadKey}"]`,
    );
    expect(element).not.toBeNull();
    return element!;
  });
  await userEvent.click(page.elementLocator(row));
  await userEvent.keyboard("{F2}");
  const input = await vi.waitFor(() => {
    const element = document.querySelector<HTMLInputElement>(
      `[data-sidebar-row="${threadKey}"] input`,
    );
    expect(element).toHaveFocus();
    return element!;
  });
  await userEvent.fill(page.elementLocator(input), "Deployment tasks");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("thread.metadata.update"),
  );

  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${threadKey}"] input`)).toBeNull(),
  );
  expect(document.querySelector(`[data-sidebar-row="${threadKey}"]`)?.textContent).toContain(
    "Deployment tasks",
  );
  expect(document.querySelector(`[data-sidebar-row="${threadKey}"]`)?.textContent).not.toContain(
    thread.title,
  );
});

it("/fork in an embedded side chat forks from its last completed response", async () => {
  await page.viewport(1400, 900);
  const parent = threadWithHistory("parent-fork", 1);
  const sideChat = { ...threadWithHistory("side-fork", 1), sideChatOf: parent.id };
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const sideChatRef = scopeThreadRef(ENVIRONMENT_ID, sideChat.id);
  using _environment = installFakeEnvironment([parent, sideChat], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${parent.id}`);
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  act(() => useRightPanelStore.getState().openThread(parentRef, sideChat.id));
  await expect.element(page.getByText(`Answer 0 for ${sideChat.id}.`)).toBeVisible();

  const sideEditor = page.getByTestId("side-thread-pane").getByTestId("composer-editor");
  await userEvent.click(sideEditor);
  await insertText("/fork");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(
      dispatchedCommands().find((command) => command.type === "thread.fork"),
      "side chat /fork dispatches thread.fork",
    ).toEqual(
      expect.objectContaining({
        sourceThreadId: sideChat.id,
        sourcePoint: { type: "run", runId: sideChat.runs[0]!.id },
      }),
    );
  });
  await expect
    .element(page.getByRole("textbox", { name: `Message ${sideChat.title} fork`, exact: true }))
    .toBeVisible();
  expect(readComposerDraftPrompt(sideChatRef)).toBe("");
});

it("a model picked for an existing thread reaches the server before any message is sent", async () => {
  const stored = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const thread = { ...threadWithHistory("thread-model-pick", 1), modelSelection: stored };
  const aliasThread = {
    ...threadWithHistory("thread-model-alias", 1),
    modelSelection: { ...stored, model: "gpt-5-codex" },
  };
  using _environment = installFakeEnvironment([thread, aliasThread], { acceptCommands: true });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("Answer 0 for thread-model-pick.")).toBeVisible();

  const modelSets = () =>
    dispatchedCommands().filter((command) => command.type === "thread.model-selection.set");

  await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
  await page.getByRole("option", { name: /GPT-5\.5/ }).click();
  await vi.waitFor(() =>
    expect(modelSets()).toEqual([
      expect.objectContaining({
        threadId: thread.id,
        modelSelection: { instanceId: "codex", model: "gpt-5.5" },
      }),
    ]),
  );

  // A thread stored under an alias keeps its options when its canonical model is picked.
  await userEvent.keyboard("{Escape}");
  await app.router.navigate({ href: `/${ENVIRONMENT_ID}/${aliasThread.id}` });
  await expect.element(page.getByText("Answer 0 for thread-model-alias.")).toBeVisible();
  await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await vi.waitFor(() =>
    expect(modelSets().at(-1)).toEqual(
      expect.objectContaining({ threadId: aliasThread.id, modelSelection: stored }),
    ),
  );
});

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

/** A Claude thread whose 250k-token context went cold long ago, with its native thread kept for handoff. */
function coldClaudeThread(threadId = "thread-claude") {
  const thread = threadWithHistory(threadId, 3, {
    instanceId: CLAUDE,
    model: "claude-opus-4-6",
  });
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const providerThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make("provider-thread-claude"),
    driver: CLAUDE_DRIVER,
    providerInstanceId: CLAUDE,
    providerSessionId: null,
    appThreadId: thread.id,
    ownerNodeId: null,
    nativeThreadRef: { driver: CLAUDE_DRIVER, nativeId: "native-claude", strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 3,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: { usedTokens: 250_000, maxTokens: 1_000_000 },
    nativeMetadata: null,
    goal: null,
    createdAt: at,
    updatedAt: at,
  };
  return { ...thread, providerThreads: [providerThread] };
}

it("sends a Codex follow-up on a cold Claude thread without compacting first", async () => {
  const thread = coldClaudeThread();
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 2 for ${thread.id}.`)).toBeVisible();
  const compactAndSend = page.getByRole("button", { name: "Compact and send" });
  await expect.element(compactAndSend).toBeVisible();

  await page.getByRole("button", { name: "Claude Opus 4.6", exact: true }).click();
  // The picker lists only the active provider's models until you search.
  await userEvent.type(page.getByPlaceholder("Search models..."), "GPT-5.4");
  await page.getByRole("option", { name: "GPT-5.4", exact: false }).click();
  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
  await expect.element(compactAndSend).not.toBeInTheDocument();
  // Picking a model leaves the composer's settings menu open.
  await userEvent.keyboard("{Escape}");

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.type(editor, "keep going");
  await userEvent.keyboard("{Enter}");

  const messages = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "message.dispatch"
        ? [{ text: command.text, instanceId: command.modelSelection?.instanceId }]
        : [],
    );
  const sent = { text: "keep going", instanceId: CODEX_PROVIDER.instanceId };
  await vi.waitFor(() => expect(messages()).toContainEqual(sent));
  expect(messages()).toEqual([sent]);
});

it("the context meter drops Claude's limit when Codex is picked, before any message is sent", async () => {
  const thread = coldClaudeThread("thread-context-meter");
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
  await page.viewport(1400, 900);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`, () =>
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      threadDetailsItems: { context: true },
    }),
  );
  const toggleDetails = page.getByRole("button", { name: "Toggle thread details panel" });
  await toggleDetails.click();
  const claudeContext = page.getByText("250k / 1m", { exact: true });
  await expect.element(claudeContext).toBeVisible();

  await page.getByRole("button", { name: "Claude Opus 4.6", exact: true }).click();
  await userEvent.type(page.getByPlaceholder("Search models..."), "GPT-5.4");
  await page.getByRole("option", { name: "GPT-5.4", exact: false }).click();
  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
  // Using the picker dismissed the details popover.
  await userEvent.keyboard("{Escape}");
  await expect.element(toggleDetails).toHaveAttribute("aria-pressed", "false");
  await toggleDetails.click();
  await expect.element(page.getByText("Local checkout", { exact: true })).toBeVisible();
  await expect.element(claudeContext).not.toBeInTheDocument();
});

async function openBootstrapThread(codex: Record<string, unknown>) {
  const thread = { ...threadWithHistory("thread-bootstrap", 0), title: "New thread" };
  await using stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment([thread], { providers: [codex, CLAUDE_PROVIDER], acceptCommands: true }),
  );
  stack.use(await openApp(`/${ENVIRONMENT_ID}/${thread.id}`));
  return stack.move();
}

// `t3` in a folder makes one empty thread there on Codex, whether or not Codex is installed.
it("the empty thread the server made on Codex uses the agent that is set up", async () => {
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    message: "Codex CLI (`codex`) is not installed or not on PATH.",
    setup: { canAuthenticate: true, canInstall: true },
  });

  await expect.element(page.getByRole("button", { name: /Opus 4\.6/ })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "GPT-5.4", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText(/Codex is not set up/)).not.toBeInTheDocument();

  // The first message goes to the agent the composer shows.
  const editor = page.getByTestId("composer-editor");
  // The send needs the project, which arrives with the shell snapshot.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("hello{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        modelSelection: expect.objectContaining({ instanceId: CLAUDE_PROVIDER.instanceId }),
      }),
    ),
  );
});

it("keeps Codex while it is still being checked", async () => {
  // The first status before a check reads as not installed, but is not known yet.
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
  });

  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
});

it("folds large logs containing thread links in both focused and redirected pastes", async () => {
  const thread = threadWithHistory("paste-thread-link", 1);
  using _environment = installFakeEnvironment([thread]);
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  const log = "retrying build job\n".repeat(2_000);
  const pasteLog = (target: Element, environment: string) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      `see https://app.t3.codes/threads/${environment}/${thread.id}\n${log}`,
    );
    target.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  };
  pasteLog(editor.element(), ENVIRONMENT_ID);
  await expect.element(editor.getByText("pasted-text.txt")).toBeVisible();
  (editor.element() as HTMLElement).blur();
  pasteLog(document.body, "unavailable");
  await expect.element(editor.getByText("pasted-text-2.txt")).toBeVisible();
  expect(editor.element().textContent).not.toContain("retrying build job");
});

// ChatView calls this once per render, so its calls count the screen's renders.
vi.mock(import("~/components/ChatView.logic"), async (original) => {
  const logic = await original();
  return { ...logic, deriveTimelineWorking: vi.fn(logic.deriveTimelineWorking) };
});

it("a tool call's start and finish reach the timeline without rendering the chat screen", async () => {
  const history = threadWithHistory("tools", 1);
  const startedAt = "2026-03-17T19:12:28.000Z";
  const run = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = {
    ...history,
    runs: [run],
    // While a run is live the shell lists no background work, so the watch comes from its link.
    pullRequests: [
      {
        host: "github.com",
        repository: "example/repo",
        number: 1,
        url: "https://github.com/example/repo/pull/1",
        source: "agent" as const,
        linkedAt: startedAt,
        snapshot: null,
        stack: null,
        watch: {
          startedAt,
          headSha: null,
          failedChecks: [],
          passed: false,
          passedChecks: [],
          remarksThrough: startedAt,
          remarkIds: [],
          conflicting: false,
          wakes: 0,
        },
      },
    ],
  };
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
  await expect.element(page.getByText(/Watching pull request #1/)).toBeVisible();
  const command = (id: string, ordinal: number, status: "running" | "completed") =>
    pushThreadEvent({
      id: EventId.make(`event-${id}-${status}`),
      type: "turn-item.updated",
      threadId: thread.id,
      occurredAt: thread.items[0]!.updatedAt,
      payload: {
        ...thread.items[0]!,
        id: TurnItemId.make(id),
        ordinal,
        status,
        completedAt: status === "completed" ? thread.items[0]!.updatedAt : null,
        type: "command_execution",
        input: id === "warm-up" ? "pwd" : `ls ${id}`,
        output: "",
        exitCode: status === "completed" ? 0 : null,
      } as never,
    } as never);

  const delivered = () =>
    appAtomRegistry
      .get(
        environmentThreadDetails.quietVisibleTurnItemsAtom(
          scopeThreadRef(ENVIRONMENT_ID, thread.id),
        ),
      )
      .map((row) => [row.item.id, row.item.status]);
  // The first tool row releases what the open thread still holds. `act` returns once React has
  // rendered for all that arrived, so none of it is counted.
  await act(async () => {
    command("warm-up", 2, "running");
    command("warm-up", 2, "completed");
    await vi.waitFor(() => expect(delivered()).toContainEqual(["warm-up", "completed"]));
  });
  const renders = vi.mocked(deriveTimelineWorking);
  renders.mockClear();

  await act(async () => {
    for (const [index, id] of ["first", "second"].entries()) {
      command(id, index + 3, "running");
      command(id, index + 3, "completed");
    }
    await vi.waitFor(() => expect(delivered()).toContainEqual(["second", "completed"]));
  });
  await expect.element(page.getByText("Ran ls")).toBeVisible();
  expect(renders, "ChatView rendered for a tool status change").not.toHaveBeenCalled();
});

it("a provider check that finds nothing new does not render the chat screen", async () => {
  const thread = threadWithHistory("provider-check", 1);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  // `act` returns once React has rendered for all that arrived.
  const check = (checkedAt: string) =>
    act(async () => {
      pushProviderCheck(checkedAt);
      await vi.waitFor(() =>
        expect(
          appAtomRegistry
            .get(serverEnvironment.providersValueAtom(ENVIRONMENT_ID))
            ?.map((provider) => provider.checkedAt),
        ).toEqual([checkedAt]),
      );
    });
  await check("2026-03-17T20:12:28.000Z");
  const renders = vi.mocked(deriveTimelineWorking);
  renders.mockClear();

  await check("2026-03-17T21:12:28.000Z");
  expect(renders, "ChatView rendered for a provider check").not.toHaveBeenCalled();
});

// regression: #65493
it("opening the sidebar sheet with its shortcut closes the composer model picker", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-65493", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(700, 800);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  if (!trigger) throw new Error("composer model picker trigger missing");
  const search = page.getByPlaceholder("Search models...");
  const beforeFocus = document.activeElement;
  await userEvent.hover(trigger);
  await expect.element(search).toBeInTheDocument();
  await expect.element(search).not.toBeVisible();
  expect(isModelPickerOpen()).toBe(false);
  expect(document.activeElement).toBe(beforeFocus);
  const preparedInput = search.element();
  await browserCommands.pointerDown();
  try {
    await expect.element(search).toBeVisible();
    expect(search.element()).toBe(preparedInput);
    // In a short window the menu can open under the mouse before release.
    await page.getByRole("option").first().hover({ force: true });
  } finally {
    await browserCommands.pointerUp();
  }
  await expect.element(search).toHaveFocus();

  await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-mobile="true"][data-open]')).not.toBeNull(),
  );
  await expect.element(search).not.toBeInTheDocument();
});

it("the Cite shortcut quotes HTML preview text when the last input in the chat was a click", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("cite-preview", 1);
  const reply = thread.items[1]!;
  const html =
    injectHtmlRenderBootstrap(`<!doctype html><html><body style="margin:0;font:20px sans-serif"><span>Revenue</span><script>
    parent.postMessage({ loaded: true }, "*");
    addEventListener("message", ({ data }) => {
      if (data.params?.shortcuts?.some(({ key }) => key === "u")) parent.postMessage({ canCite: true }, "*");
    });
  </script></body></html>`);
  using _asset = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({
      // The open comment swallows the query the app adds to the URL.
      relativeUrl: `data:text/html,${encodeURIComponent(`${html}${HTML_RENDER_SELECTION_SCRIPT}<!--`)}`,
      expiresAt: Number.MAX_SAFE_INTEGER,
    }),
  );
  using _environment = installFakeEnvironment(
    [
      {
        ...thread,
        items: [
          thread.items[0]!,
          {
            id: TurnItemId.make("cite-preview-render"),
            threadId: thread.id,
            runId: reply.runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: reply.startedAt,
            completedAt: reply.completedAt,
            updatedAt: reply.updatedAt,
            type: "dynamic_tool",
            toolName: "mcp__t3-code__html_render",
            input: { title: "Chart", height: 200 },
            output: {
              structuredContent: {
                htmlRender: { attachmentId: "cite-preview.html", title: "Chart", height: 200 },
              },
              content: [],
            },
          },
          { ...reply, ordinal: 2 },
        ],
      },
    ],
    {
      keybindings: [
        ...DEFAULT_RESOLVED_KEYBINDINGS,
        {
          command: "chat.citeSelection",
          shortcut: {
            key: "u",
            ctrlKey: true,
            shiftKey: true,
            altKey: false,
            metaKey: false,
            modKey: false,
          },
        },
      ],
    },
  );
  let loaded = false;
  let canCite = false;
  const listener = new AbortController();
  using _listener = { [Symbol.dispose]: () => listener.abort() };
  window.addEventListener(
    "message",
    ({ data }) => {
      loaded ||= data?.loaded === true;
      canCite ||= data?.canCite === true;
    },
    { signal: listener.signal },
  );
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const chart = page.getByTitle("Chart");
  await expect.element(chart).toBeInTheDocument();
  // The frame loads lazily, once it is on screen.
  chart.element().scrollIntoView();
  await vi.waitFor(() => expect(loaded).toBe(true));
  await userEvent.click(page.getByText("ran the tests"));
  await userEvent.dblClick(chart, { position: { x: 20, y: 10 } });
  await expect
    .element(page.getByRole("button", { name: "Cite selection in composer" }))
    .toBeVisible();
  await vi.waitFor(() => expect(canCite).toBe(true));

  const windowFocused = new Promise((resolve) =>
    window.addEventListener("focus", resolve, { once: true }),
  );
  const chord = { modifiers: 10, key: "U", code: "KeyU", windowsVirtualKeyCode: 85 };
  {
    using _timers = fakeTimers();
    await cdp().send("Input.dispatchKeyEvent", { ...chord, type: "rawKeyDown" });
    await windowFocused;
    // ChatView refocuses the composer two frames after window focus.
    await act(() => {
      vi.advanceTimersToNextFrame();
      vi.advanceTimersToNextFrame();
    });
    await cdp().send("Input.dispatchKeyEvent", { ...chord, type: "keyUp" });
  }

  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("Revenue");
  // regression: #67468
  await expect.element(page.getByPlaceholder("Add an optional comment...")).toBeVisible();
});

it("keeps an unused side chat with an unsent draft when closing its tab", async () => {
  await page.viewport(1400, 900);
  const parent = threadWithHistory("parent-draft", 1);
  const sideChat = { ...threadWithHistory("side-draft", 0), sideChatOf: parent.id };
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const sideChatRef = scopeThreadRef(ENVIRONMENT_ID, sideChat.id);
  using _environment = installFakeEnvironment([parent, sideChat], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${parent.id}`);
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  act(() => useRightPanelStore.getState().openThread(parentRef, sideChat.id));
  const pane = page.getByTestId("side-thread-pane");
  await userEvent.click(pane.getByTestId("composer-editor"));
  await insertText("unfinished notes");
  await vi.waitFor(() => expect(readComposerDraftPrompt(sideChatRef)).toBe("unfinished notes"));
  await userEvent.click(page.getByRole("button", { name: `Close ${sideChat.title}`, exact: true }));
  await expect.element(pane).not.toBeInTheDocument();
  expect(dispatchedCommands().map((command) => command.type)).not.toContain("thread.delete");
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}t{/Shift}{/ControlOrMeta}");
  // regression: #69750
  await expect.element(pane.getByTestId("composer-editor")).toHaveTextContent("unfinished notes");

  await userEvent.click(pane.getByTestId("composer-editor"));
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(readComposerDraftPrompt(sideChatRef)).toBe(""));
  await userEvent.click(page.getByRole("button", { name: `Close ${sideChat.title}`, exact: true }));
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("thread.delete"),
  );
});
