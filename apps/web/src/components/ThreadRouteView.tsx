import { useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  threadErrorText,
  threadFamilyRead,
  type ThreadSyncError,
  visibilityParentKey,
} from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { Link, Navigate, useNavigate, useRouterState } from "@tanstack/react-router";
import { T, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import ChatView from "./ChatView";
import { PoppedOutThreadState } from "./ThreadPopoutHost";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import {
  BackgroundThreadContext,
  HiddenThreadContext,
  useDeferredBackgroundInert,
} from "./chat/backgroundThread";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { ChatPaneControls } from "./workspace/ChatPaneControls";
import { type WindowChat, WorkspacePane, WorkspaceWindow } from "./workspace/WorkspaceWindow";
import { useWorkspaceWindow } from "./workspace/workspaceWindowContext";
import type { WorkspaceThread } from "@t3tools/client-runtime/workspace-layout";
import { threadRefOf } from "../threadTabs";
import { chatRoute, closeChatTabOf, goToChat, readUnstartedDraftId } from "../chatPanes";
import { useComposerDraftStore } from "../composerDraftStore";
import { isElectron } from "../env";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { useThreadPopout } from "../threadPopoutStore";
import { mainWorkspaceWindowId } from "../workspaceLayoutStore";
import { useAnyEnvironmentHiding, useQuietThreadShell } from "../state/entities";
import { environmentUnreachableAtom } from "../state/presentation";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { environmentShell, useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadShells, threadFamilies, useEnvironmentThread } from "../state/threads";
import {
  buildThreadRouteParams,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
  type ThreadRouteRenderState,
  type ThreadRouteTarget,
} from "../threadRoutes";

const NO_THREAD = Atom.make(undefined);

/**
 * Keeps the family of an open thread the shell leaves out (an older settled thread) in the shell
 * rows until the route leaves it, so every reader of its shell row finds it.
 */
export function useOpenThreadFamily(threadRef: ScopedThreadRef | null, missing: boolean) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  // Sticks to the route thread, so the row the family brings in does not release it.
  const [mountedKey, setMountedKey] = useState<string | null>(null);
  const nextKey = missing || mountedKey === key ? key : null;
  if (nextKey !== mountedKey) setMountedKey(nextKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the open thread's family in the thread family registry until the route leaves it
  useEffect(() => {
    const ref = mountedKey === null ? null : parseScopedThreadKey(mountedKey);
    if (ref === null) return;
    return threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
  }, [mountedKey]);
}

/**
 * The load error of an unloaded thread, or null. Each retry clears the error while it runs, so
 * the failure stays until a retry succeeds or the thread changes.
 */
export function useThreadLoadFailure(
  threadRef: ScopedThreadRef | null,
  renderState: ThreadRouteRenderState,
  error: Option.Option<ThreadSyncError>,
): ThreadSyncError | null {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  const [last, setLast] = useState<{ key: string; error: ThreadSyncError } | null>(null);
  const next =
    renderState === "failed" && key !== null && Option.isSome(error)
      ? last?.key === key && last.error.message === error.value.message
        ? last
        : { key, error: error.value }
      : renderState === "loading" && last?.key === key
        ? last
        : null;
  if (next !== last) setLast(next);
  return next?.error ?? null;
}

/**
 * The window's chats: the one the route names, in the pane the user is in, and those open beside it.
 * Rendered by the `_chat` layout, since an element only survives a route swap when the same parent
 * renders it. `background` keeps the threads mounted, inert and in place under Settings or Usage.
 */
export function ThreadRouteView({
  target,
  background = false,
}: {
  target: ThreadRouteTarget;
  background?: boolean;
}) {
  const navigate = useNavigate();
  const inert = useDeferredBackgroundInert(background);
  const linkedRef = useRouteChatRef(target);
  return (
    <SidebarInset
      className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh"
      inert={inert}
    >
      {linkedRef === null ? (
        <ThreadPane target={target} background={background} pane={null} />
      ) : (
        <WorkspaceWindow
          windowId={mainWorkspaceWindowId()}
          threadRef={linkedRef}
          onGoToChat={(thread, { opened }) => {
            if (!background) void navigate({ ...chatRoute(thread), replace: !opened });
          }}
        >
          {(pane) => (
            <ChatPaneThread
              linked={
                scopedThreadKey(pane.threadRef) === scopedThreadKey(linkedRef) ? target : null
              }
              background={background}
              pane={pane}
            />
          )}
        </WorkspaceWindow>
      )}
    </SidebarInset>
  );
}

/** The thread whose chat the route shows, or null for the link of a draft that is gone. */
function useRouteChatRef(target: ThreadRouteTarget): ScopedThreadRef | null {
  const draftId = target.kind === "draft" ? target.draftId : null;
  const session = useComposerDraftStore((store) =>
    draftId === null ? null : store.getDraftSession(draftId),
  );
  const promoted = useComposerDraftStore((store) =>
    draftId === null ? null : store.getPromotedDraftRedirect(draftId),
  );
  if (target.kind === "server") return target.threadRef;
  return session ? scopeThreadRef(session.environmentId, session.threadId) : (promoted ?? null);
}

/** Only the route says that a thread is a draft, so the other panes look for one. */
function ChatPaneThread({
  linked,
  background,
  pane,
}: {
  readonly linked: ThreadRouteTarget | null;
  readonly background: boolean;
  readonly pane: WindowChat;
}) {
  const threadRef = scopeThreadRef(pane.threadRef.environmentId, pane.threadRef.threadId);
  const draftId = useComposerDraftStore(() =>
    linked === null ? readUnstartedDraftId(threadRef) : null,
  );
  const target: ThreadRouteTarget =
    linked ?? (draftId === null ? { kind: "server", threadRef } : { kind: "draft", draftId });
  return <ThreadPane target={target} background={background} pane={pane} />;
}

/**
 * One thread's chat, or why it cannot be shown. Unkeyed so opening one server thread after another
 * reuses one ChatView. Draft promotion runs in the draft store; this only follows the redirect it
 * leaves behind. A thread that is gone takes its pane with it, or the page if that is the last one.
 */
function ThreadPane({
  target,
  background,
  pane,
}: {
  readonly target: ThreadRouteTarget;
  readonly background: boolean;
  /** Null for a link without a thread. */
  readonly pane: WindowChat | null;
}) {
  const navigate = useNavigate();
  const linked = pane?.focused !== false;
  // A chat that shares its window or its pane closes its tab; one alone leaves for the home page.
  const closesPane = pane?.split === true || pane?.sharesPane === true;
  const paneThread = pane?.threadRef;
  // Matches still name the thread being left while a navigation away from it loads.
  const navigating = useRouterState({ select: (state) => state.isLoading });
  const draftId = target.kind === "draft" ? target.draftId : null;
  const draftSession = useComposerDraftStore((store) =>
    draftId === null ? null : store.getDraftSession(draftId),
  );
  const draftRedirect = useComposerDraftStore((store) =>
    draftId === null ? null : store.getPromotedDraftRedirect(draftId),
  );
  const serverThreadRef = target.kind === "server" ? target.threadRef : null;
  const serverThreadShell = useQuietThreadShell(serverThreadRef);
  // One view per thread: its own window has the chat, so this one offers the way back.
  const poppedOut = useThreadPopout(serverThreadRef) !== undefined;
  const shellStatus = useEnvironmentShellStatus(serverThreadRef?.environmentId ?? null);
  const environmentUnreachable = useAtomValue(
    environmentUnreachableAtom(serverThreadRef?.environmentId ?? null),
  );
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(shellStatus);
  const draftThread = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftThreadByRef(serverThreadRef) : null,
  );
  // Reached from the sidebar before finalize, the thread still has its draft.
  const serverThreadDraftId = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftIdByRef(serverThreadRef) : null,
  );
  // The ChatView that carried a draft keeps its key through the redirect to its thread, and only
  // until the route leaves that thread, so later visits reuse the shared unkeyed ChatView.
  const [handoffKey, setHandoffKey] = useState<{ threadKey: string; key: string } | null>(null);
  const nextHandoffKey =
    draftId !== null && draftSession === null && draftRedirect
      ? handoffKey?.key === draftId
        ? handoffKey
        : { threadKey: scopedThreadKey(draftRedirect), key: draftId }
      : serverThreadRef && handoffKey?.threadKey === scopedThreadKey(serverThreadRef)
        ? handoffKey
        : serverThreadRef && serverThreadDraftId
          ? { threadKey: scopedThreadKey(serverThreadRef), key: serverThreadDraftId }
          : null;
  if (nextHandoffKey !== handoffKey) {
    setHandoffKey(nextHandoffKey);
  }
  // Until the shell lists the thread, its own load (HTTP, then the socket)
  // decides whether it exists. Read only then: once listed, ChatView keeps
  // this stream open and its updates need not re-render the route.
  const unlistedThreadRef =
    target.kind === "server" && serverThreadShell === null && draftThread === null
      ? target.threadRef
      : null;
  const unlistedThreadDetail = useEnvironmentThread(
    unlistedThreadRef?.environmentId ?? null,
    unlistedThreadRef?.threadId ?? null,
  );
  useOpenThreadFamily(serverThreadRef, bootstrapComplete && unlistedThreadRef !== null);
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const unlistedThread = Option.getOrNull(Option.map(unlistedThreadDetail.data, (p) => p.thread));
  const unlistedParentKey =
    unlistedThreadRef === null || unlistedThread === null
      ? null
      : visibilityParentKey(unlistedThreadRef.environmentId, unlistedThread);
  const unlistedParentShell = useQuietThreadShell(
    unlistedParentKey === null ? null : parseThreadKey(unlistedParentKey),
  );
  const hidingAnywhere = useAnyEnvironmentHiding();
  const draftRedirectShell = useQuietThreadShell(draftRedirect ?? null);
  const hiddenByTagFilter = serverThreadRef !== null && hiddenKeys.has(threadKey(serverThreadRef));
  // A new visit cannot rely on cached detail to decide whether a root is visible.
  const needsVisibilityCheck =
    hidingAnywhere &&
    unlistedThreadRef !== null &&
    !(
      unlistedParentKey !== null &&
      unlistedParentShell !== null &&
      !hiddenKeys.has(unlistedParentKey)
    );
  const checkingVisibility = useAtomValue(
    needsVisibilityCheck
      ? threadFamilies.familyAtom(unlistedThreadRef.environmentId, unlistedThreadRef.threadId)
      : NO_THREAD,
    (family) => family !== undefined && threadFamilyRead(family) === "pending",
  );
  const removedAt = useAtomValue(
    unlistedThreadRef === null
      ? NO_THREAD
      : environmentShell.stateValueAtom(unlistedThreadRef.environmentId),
    (shell) => shell?.removedAt.get(unlistedThreadRef!.threadId),
  );
  // Only a continuously open route can keep its cached detail through a partial shell.
  const key = serverThreadRef === null ? null : scopedThreadKey(serverThreadRef);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const previouslyOpen = key !== null && openKey === key;
  const hiddenTags = useAtomValue(
    needsVisibilityCheck
      ? serverEnvironment.hiddenThreadTagsAtom(unlistedThreadRef.environmentId)
      : NO_THREAD,
  );
  // An already visible thread can stay mounted while its family loads, unless its parent is hidden
  // or, for a root, its detail learned a hidden tag first.
  const offShellBlocked =
    needsVisibilityCheck &&
    !(
      previouslyOpen &&
      checkingVisibility &&
      (unlistedParentKey === null
        ? !hiddenTags?.some((tag) => unlistedThread?.tags?.includes(tag))
        : !hiddenKeys.has(unlistedParentKey))
    );
  const renderState = resolveThreadRouteRenderState({
    previouslyOpen,
    removedAt,
    bootstrapComplete,
    serverThreadExists: serverThreadShell !== null,
    serverThreadDeleted: serverThreadShell?.deletedAt != null,
    unlistedThreadDetail,
    draftThreadExists: draftThread !== null,
    environmentUnreachable,
  });
  const nextOpenKey =
    renderState === "ready" &&
    !hiddenByTagFilter &&
    !offShellBlocked &&
    (bootstrapComplete || openKey === key)
      ? key
      : null;
  if (nextOpenKey !== openKey) setOpenKey(nextOpenKey);
  const loadFailure = useThreadLoadFailure(
    unlistedThreadRef,
    renderState,
    unlistedThreadDetail.error,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending file drops and navigates the router home once a server thread is confirmed missing
  useEffect(() => {
    if (target.kind !== "server" || !bootstrapComplete) {
      return;
    }
    if (renderState === "missing") {
      const { clearPendingFileDropsForThread } = useSidebarPendingFileDropStore.getState();
      clearPendingFileDropsForThread(target.threadRef);
      // A navigation under way, such as archive opening the project's draft, is not replaced.
      if (linked && navigating) return;
      if (closesPane && paneThread !== undefined) closeChatTabOf(threadRefOf(paneThread));
      else if (!background) void navigate({ to: "/", replace: true });
    }
  }, [
    background,
    bootstrapComplete,
    closesPane,
    linked,
    navigate,
    navigating,
    paneThread,
    renderState,
    target,
  ]);

  let view: React.ReactNode = null;
  let redirect: React.ReactNode = null;
  /** The thread may not be shown, so it leaves the screen. */
  let leaves = false;
  if (target.kind === "draft") {
    if (
      draftSession &&
      hiddenKeys.has(
        threadKey({ environmentId: draftSession.environmentId, threadId: draftSession.threadId }),
      )
    ) {
      // A draft whose thread is already live and hidden (mid-promotion): never mount it.
      leaves = true;
    } else if (draftSession) {
      view = (
        <ChatView
          key={target.draftId}
          draftId={target.draftId}
          environmentId={draftSession.environmentId}
          threadId={draftSession.threadId}
          routeKind="draft"
          forceExpandedMobileComposer
        />
      );
    } else if (draftRedirect && hiddenKeys.has(threadKey(draftRedirect))) {
      // Back to a promoted draft whose thread is now hidden: never mount it.
      leaves = true;
    } else if (draftRedirect && hidingAnywhere && draftRedirectShell === null) {
      // While hiding, a thread outside the live list is judged by the server route, unmounted here.
      redirect = (
        <Navigate
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(draftRedirect)}
          replace
        />
      );
    } else if (draftRedirect) {
      // Same slot and key as the server route renders, so the swap keeps this instance.
      view = (
        <ChatView
          key={target.draftId}
          environmentId={draftRedirect.environmentId}
          threadId={draftRedirect.threadId}
          routeKind="server"
        />
      );
      redirect = (
        <Navigate
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(draftRedirect)}
          replace
        />
      );
    } else {
      leaves = true;
    }
  } else if (renderState === "unreachable" || (offShellBlocked && environmentUnreachable)) {
    view = (
      <ThreadPaneState>
        <UnreachableEnvironmentState />
      </ThreadPaneState>
    );
  } else if (hiddenByTagFilter) {
    leaves = true;
  } else if (loadFailure !== null) {
    view = (
      <ThreadPaneState>
        <ThreadLoadFailedState error={loadFailure} />
      </ThreadPaneState>
    );
  } else if (offShellBlocked) {
    // A fresh shell can omit a visible settled root until its family arrives.
    if (bootstrapComplete && unlistedThread !== null && !checkingVisibility) {
      leaves = true;
    }
  } else if (poppedOut) {
    view = (
      <ThreadPaneState>
        <PoppedOutThreadState threadRef={target.threadRef} />
      </ThreadPaneState>
    );
  } else if (renderState === "ready" || (renderState === "loading" && serverThreadShell !== null)) {
    view = (
      <ChatView
        key={nextHandoffKey?.key}
        environmentId={target.threadRef.environmentId}
        threadId={target.threadRef.threadId}
        routeKind="server"
      />
    );
  }

  if (leaves) {
    if (closesPane) redirect = <CloseChatTab thread={paneThread} />;
    else redirect = background ? null : <Navigate to="/" replace />;
  } else if (background || !linked) {
    // Only the chat the user is in sends the window to its thread's own link.
    redirect = null;
  }
  return (
    <>
      <BackgroundThreadContext value={background || !linked}>
        <HiddenThreadContext value={background}>{view}</HiddenThreadContext>
      </BackgroundThreadContext>
      {redirect}
    </>
  );
}

function CloseChatTab({ thread }: { readonly thread: WorkspaceThread | undefined }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the tab of a thread that may not be shown, as Navigate leaves its page
  useEffect(() => void (thread && closeChatTabOf(threadRefOf(thread))), [thread]);
  return null;
}

/** What a pane shows in place of a chat, under a header with the pane's own controls. */
function ThreadPaneState({ children }: { readonly children: React.ReactNode }) {
  const workspaceWindow = useWorkspaceWindow();
  const split = workspaceWindow?.chat.split === true;
  return (
    <WorkspacePane
      paneId="chat"
      window={workspaceWindow}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {isElectron || split ? (
        <WorkspacePageHeader electron={isElectron}>
          {split ? <ChatPaneControls /> : null}
        </WorkspacePageHeader>
      ) : null}
      {children}
    </WorkspacePane>
  );
}

/** What a panel shows for a thread that has a pane of its own in the window. */
export function ThreadInOtherPaneState({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>This thread is open in another pane</T>
        </EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" onClick={() => goToChat(threadRef)}>
          <T>Go to pane</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function ThreadLoadFailedState({ error }: { error: ThreadSyncError }) {
  const messages = useMessages();
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Could not load this thread</T>
        </EmptyTitle>
        <EmptyDescription>{threadErrorText(error, messages)}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function UnreachableEnvironmentState() {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Thread unavailable</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>This thread is on an environment this app is not connected to.</T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button render={<Link to="/settings/connections" />} size="sm">
          <T>Open Environments</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
