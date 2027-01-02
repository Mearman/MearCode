import { resolveWindowFocus } from "@t3tools/client-runtime/workspace-layout";
import { guestThreads } from "@t3tools/client-runtime/workspace-windows";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { RouterContextProvider, useNavigate, useRouter } from "@tanstack/react-router";
import { type CSSProperties, useEffect } from "react";
import { createPortal } from "react-dom";

import { APP_DISPLAY_NAME } from "~/branding";

import { chatRoute } from "../chatPanes";
import {
  closeAllThreadPopouts,
  closeEmptyWindow,
  followExtraWindows,
  restoreExtraWindows,
} from "../extraWindows";
import { useBroadcastMode } from "../hooks/useBroadcastMode";
import { useRouteChatRef } from "../hooks/useRouteChatRef";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { OwnerWindowContext } from "../lib/ownerWindow";
import { usePanelAnimationSettings } from "../panelAnimations";
import type { AppRouter } from "../router";
import { useQuietThreadShell } from "../state/entities";
import { type ThreadPopout, useThreadPopoutStore } from "../threadPopoutStore";
import { threadRefOf } from "../threadTabs";
import { mainWorkspaceWindowId, useWorkspaceLayoutStore } from "../workspaceLayoutStore";
import { ConfirmDialogHost } from "./ConfirmDialogHost";
import { QuitHoldOverlay } from "./QuitHoldOverlay";
import { ReopenClosedViewShortcut } from "./ReopenClosedViewShortcut";
import { ChatPaneThread } from "./ThreadRouteView";
import { createPopoutRouter, startPopoutWindow } from "./ThreadPopoutHost";
import { PortalContainerContext } from "./ui/portal-container";
import { SharedTooltipProvider } from "./ui/shared-tooltip";
import { provideWorkspaceHost } from "./workspaceHostSlot";
import { mainWorkspaceElements, mainWorkspaceMount } from "./workspace/mainWorkspace";
import { takeTabDrops } from "./workspace/tabDrag";
import { createWorkspaceElements, type WorkspaceElements } from "./workspace/workspaceElements";
import { type WorkspaceWindowProps, WorkspaceWindows } from "./workspace/WorkspaceWindow";

const loadPopoutContent = () => import("./threadPopoutChat");

/** What an extra window keeps for as long as it is open. */
interface WindowParts {
  readonly mount: HTMLElement;
  readonly elements: WorkspaceElements;
  readonly router: AppRouter;
  readonly onEmpty: () => void;
}
const windowParts = new WeakMap<ThreadPopout, WindowParts>();

function partsOf(popout: ThreadPopout, router: AppRouter): WindowParts {
  const known = windowParts.get(popout);
  if (known !== undefined) return known;
  const mount = document.createElement("div");
  mount.className = "contents";
  const parts = {
    mount,
    elements: createWorkspaceElements(popout.window.document),
    router: createPopoutRouter(router),
    onEmpty: () => closeEmptyWindow(popout.key),
  };
  windowParts.set(popout, parts);
  return parts;
}

/**
 * Draws the chats and tabs of every window: the main one's, for the page with the chats to show, and those
 * of the extra windows. It is beside the pages, so that no change of page mounts what they show again.
 */
function WorkspaceHost() {
  const router = useRouter();
  const navigate = useNavigate();
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  const linkedRef = useRouteChatRef(shownTarget);
  const popouts = useThreadPopoutStore((state) => state.popouts);
  const extras = popouts.filter(({ linked }) => linked === undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the native windows again that were open when the app was last, and closes them when a page without the app shell, such as /connect, unmounts this host
  useEffect(() => {
    const stop = followExtraWindows();
    void restoreExtraWindows(loadPopoutContent);
    return () => {
      stop();
      closeAllThreadPopouts();
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- has the main window take tabs dragged to it from any other, also while it shows a page without chats
  useEffect(() => takeTabDrops(window), []);
  const main: ReadonlyArray<WorkspaceWindowProps> =
    linkedRef === null
      ? []
      : [
          {
            windowId: mainWorkspaceWindowId(),
            view: window,
            mount: mainWorkspaceMount,
            router,
            elements: mainWorkspaceElements,
            linked: linkedRef,
            onGoToChat: (thread, { opened }) => {
              if (!modalOpen) void navigate({ ...chatRoute(thread), replace: !opened });
            },
          },
        ];
  const windows = [
    ...main,
    ...extras.map((popout): WorkspaceWindowProps => {
      const { mount, elements, router: popoutRouter, onEmpty } = partsOf(popout, router);
      return {
        windowId: popout.key,
        view: popout.window,
        popups: popout.popups,
        mount,
        elements,
        router: popoutRouter,
        onEmpty,
      };
    }),
  ];
  return (
    <>
      {extras.map((popout) => (
        <ExtraWindow key={popout.key} popout={popout} parts={partsOf(popout, router)} />
      ))}
      <WorkspaceWindows windows={windows}>
        {(chat) => {
          const isMain = chat.windowId === mainWorkspaceWindowId();
          const isLinked =
            isMain &&
            linkedRef !== null &&
            scopedThreadKey(chat.threadRef) === scopedThreadKey(linkedRef);
          return (
            <ChatPaneThread
              linked={isLinked ? shownTarget : null}
              background={isMain && modalOpen}
              isMain={isMain}
              pane={chat}
            />
          );
        }}
      </WorkspaceWindows>
    </>
  );
}

provideWorkspaceHost(WorkspaceHost);

// The page with the chats comes from here, so that what draws them is there with it. A bare import of this
// file in its route would be in the app's first chunks.
export { ThreadRouteView } from "./ThreadRouteView";

/** The thread an extra window is about: the chat the user is in, or that of a tab without its chat. */
function useWindowThread(windowId: string): ScopedThreadRef | null {
  const layout = useWorkspaceLayoutStore((state) => state.layouts[windowId]);
  const focus = useWorkspaceLayoutStore((state) => state.focus[windowId]);
  const thread =
    resolveWindowFocus(layout, focus)?.thread ?? (layout && guestThreads(layout)[0]) ?? null;
  return thread && threadRefOf(thread);
}

/** What is in an extra window around its panes: its name, its keys and the dialogs of its own. */
function ExtraWindow({
  popout,
  parts,
}: {
  readonly popout: ThreadPopout;
  readonly parts: WindowParts;
}) {
  const { key: windowId, window: view, popups } = popout;
  const threadRef = useWindowThread(windowId);
  const title = useQuietThreadShell(threadRef)?.title;
  const broadcasting = useBroadcastMode(view);
  const panelAnimations = usePanelAnimationSettings();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the window's key scopes and area focus, and stops them when it closes
  useEffect(() => startPopoutWindow(view, windowId), [view, windowId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- has the native window take tabs dragged to it from any other
  useEffect(() => takeTabDrops(view), [view]);
  return createPortal(
    <div
      className="flex h-dvh min-h-0 flex-col bg-background text-foreground"
      data-panel-animations={panelAnimations.active ? "true" : "false"}
      style={{ "--panel-animation-duration": `${panelAnimations.durationMs}ms` } as CSSProperties}
    >
      {/* React moves a title to the head of the document it is drawn in: the native window's name. */}
      <title>{broadcasting ? APP_DISPLAY_NAME : (title ?? APP_DISPLAY_NAME)}</title>
      <RouterContextProvider router={parts.router}>
        <OwnerWindowContext value={view}>
          <PortalContainerContext value={popups}>
            <ConfirmDialogHost />
            <QuitHoldOverlay />
            <SharedTooltipProvider>
              {threadRef === null ? null : (
                <ReopenClosedViewShortcut popoutThreadRef={threadRef} windowId={windowId} />
              )}
            </SharedTooltipProvider>
          </PortalContainerContext>
        </OwnerWindowContext>
      </RouterContextProvider>
      <div
        className="contents"
        ref={(host) => {
          host?.append(parts.mount);
        }}
      />
    </div>,
    popout.chat,
  );
}
