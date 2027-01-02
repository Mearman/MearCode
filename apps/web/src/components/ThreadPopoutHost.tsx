import { APP_DISPLAY_NAME } from "~/branding";
import { useBroadcastMode } from "~/hooks/useBroadcastMode";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { type NavigateOptions, RouterContextProvider, useRouter } from "@tanstack/react-router";
import { T } from "gt-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { onWindowMenuAction } from "../browser/windowMenuAction";
import { ComposerHandleContext } from "../composerHandleContext";
import { OwnerWindowContext } from "../lib/ownerWindow";
import { keyboardDocument } from "../lib/stageWindow";
import { isBrowserSurfaceFocused } from "../lib/previewFocus";
import { moveWorkspaceFocus, startWorkspaceFocusIn } from "../lib/workspaceFocus";
import { usePanelAnimationSettings } from "../panelAnimations";
import { linkedThreadSurface } from "../linkedThreadSurface";
import type { AppRouter } from "../router";
import {
  type CommandHandlers,
  registerCommands,
  runMainWindowCommand,
} from "../shortcuts/dispatcher";
import { useEnvironmentConnected } from "../state/environments";
import { textDirection } from "../textDirection";
import { isThreadRoutePathname } from "../threadRoutes";
import {
  closeAllThreadPopouts,
  provideThreadPopoutChat,
  takeOverLinkedWindow,
} from "../extraWindows";
import { chatPaneHandlers } from "../shortcuts/chatPaneCommands";
import {
  closeThreadPopout,
  popoutThreads,
  revealThreadPopout,
  useThreadPopoutStore,
  type ThreadPopout,
} from "../threadPopoutStore";
import type { ChatComposerHandle } from "./chat/ChatComposer";
import { registerOpenFavoriteEditorCommand } from "./chat/OpenInPickerShortcut";
import { ConfirmDialogHost } from "./ConfirmDialogHost";
import { QuitHoldOverlay } from "./QuitHoldOverlay";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "./ui/empty";
import { dispatchPreviewAction, type PreviewAction } from "./preview/previewActionBus";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { PortalContainerContext } from "./ui/portal-container";
import { SharedTooltipProvider } from "./ui/shared-tooltip";

provideThreadPopoutChat(() => import("./threadPopoutChat"));

/**
 * The router as a pop-out's chat uses it. The app has one router, and its location is what the
 * main window shows, so a pop-out never follows it. Going somewhere from a pop-out is a request
 * to show that place: in the window of the thread it names, or else in the main window, which
 * comes to the front.
 */
export function createPopoutRouter(router: AppRouter): AppRouter {
  const navigate = async (options: NavigateOptions) => {
    const location = router.buildLocation(options);
    const target = useThreadPopoutStore
      .getState()
      .popouts.flatMap((popout) => popoutThreads(popout))
      .find((threadRef) => isThreadRoutePathname(location.pathname, threadRef));
    if (target !== undefined && (await revealThreadPopout(target))) return;
    void window.desktopBridge?.revealWindow();
    return router.navigate(options);
  };
  return Object.create(router, { navigate: { value: navigate } });
}

// The app-wide commands a pop-out has no place for. Their keys bring the main window forward.
const MAIN_WINDOW_COMMANDS = [
  "commandPalette.toggle",
  "filePicker.toggle",
  "projectSearch.toggle",
  "chat.new",
  "chat.newLocal",
  "chat.newWithoutProject",
  "usage.open",
  "theme.select",
  "themeEditor.toggle",
] as const satisfies ReadonlyArray<KeybindingCommand>;

/**
 * A pop-out window's own keys and focus: moving between its areas, and the app-wide commands,
 * which run in the main window. The chat registers its thread's commands itself.
 */
export function startPopoutWindow(view: Window, windowId: string): () => void {
  const commands: CommandHandlers = {};
  for (const command of MAIN_WINDOW_COMMANDS) {
    commands[command] = (event) => {
      if (!runMainWindowCommand(command, event)) return false;
      void window.desktopBridge?.revealWindow();
    };
  }
  // Runs in place without revealing the main window; mirrored styles and toasts update this pop-out.
  commands["appearance.cycle"] = (event) => runMainWindowCommand("appearance.cycle", event);
  // The main window's handlers act on the thread of its route. This window's panel hears the
  // action instead, and checks what the user may do.
  const previewCommand = (action: PreviewAction) => (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    dispatchPreviewAction(action, view);
  };
  commands["preview.toggle"] = previewCommand("toggle-panel");
  const moveFocus = (direction: 1 | -1) => (event: KeyboardEvent) => {
    if (event.isComposing) return false;
    event.preventDefault();
    event.stopPropagation();
    moveWorkspaceFocus(direction, undefined, view.document);
  };
  const stops = [
    // From a browser page, which swallows its own keys.
    onWindowMenuAction(view, (action) => {
      if (action === "workspace.focusNext") moveWorkspaceFocus(1, "panel", view.document);
      if (action === "workspace.focusPrevious") moveWorkspaceFocus(-1, "panel", view.document);
      if (action === "preview.toggle") dispatchPreviewAction("toggle-panel", view);
    }),
    startWorkspaceFocusIn(view.document),
    registerCommands(commands, { view }),
    registerCommands(chatPaneHandlers(windowId), { view }),
    registerCommands(
      {
        "preview.refresh": previewCommand("refresh"),
        "preview.focusUrl": previewCommand("focus-url"),
        "preview.zoomIn": previewCommand("zoom-in"),
        "preview.zoomOut": previewCommand("zoom-out"),
        "preview.resetZoom": previewCommand("reset-zoom"),
      },
      {
        view,
        when: () => isBrowserSurfaceFocused(keyboardDocument(view)),
        context: () => ({ previewOpen: true, rightPanelOpen: true }),
      },
    ),
    // Capture phase, so the key also leaves widgets that swallow keys, such as the terminal.
    registerCommands(
      { "workspace.focusNext": moveFocus(1), "workspace.focusPrevious": moveFocus(-1) },
      { view, capture: true },
    ),
    registerOpenFavoriteEditorCommand(view),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

function LinkedThreadWindow({
  popout,
  linked: { target, threadRef, LinkedThread },
}: {
  readonly popout: ThreadPopout;
  readonly linked: NonNullable<ThreadPopout["linked"]>;
}) {
  const router = useRouter();
  const [popoutRouter] = useState(() => createPopoutRouter(router));
  // Once this client connects to its environment, the thread is one of this client's own.
  const connected = useEnvironmentConnected(threadRef.environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaves the native window to the host of windows that hold tabs, of which the thread can then be one
  useEffect(() => {
    if (connected) takeOverLinkedWindow(popout);
  }, [connected, popout]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the pop-out window's key scopes and area focus, and stops them when it closes
  useEffect(() => startPopoutWindow(popout.window, popout.key), [popout.key, popout.window]);
  const panelAnimations = usePanelAnimationSettings();
  const broadcasting = useBroadcastMode(popout.window);
  const composerRef = useRef<ChatComposerHandle | null>(null);

  return createPortal(
    <div
      className="flex h-dvh min-h-0 flex-col bg-background text-foreground"
      data-panel-animations={panelAnimations.active ? "true" : "false"}
      style={{ "--panel-animation-duration": `${panelAnimations.durationMs}ms` } as CSSProperties}
    >
      {/* React moves a title to the head of the document it is drawn in: the native window's name. */}
      <title>{broadcasting ? APP_DISPLAY_NAME : target.title}</title>
      <RouterContextProvider router={popoutRouter}>
        <OwnerWindowContext value={popout.window}>
          <PortalContainerContext value={popout.popups}>
            <ConfirmDialogHost />
            <QuitHoldOverlay />
            <SharedTooltipProvider>
              <ComposerHandleContext value={composerRef}>
                <LinkedThread
                  panelRef={null}
                  surface={linkedThreadSurface(target)}
                  visible
                  autoConnect={false}
                  renderHeader={(title) => (
                    <WorkspacePageHeader electron className="relative bg-background">
                      <h1 className="truncate" dir={textDirection(title)}>
                        {title}
                      </h1>
                    </WorkspacePageHeader>
                  )}
                />
              </ComposerHandleContext>
            </SharedTooltipProvider>
          </PortalContainerContext>
        </OwnerWindowContext>
      </RouterContextProvider>
    </div>,
    popout.chat,
  );
}

/** Draws the windows of linked environments' threads. `WorkspaceHost` draws those that hold tabs. */
export function ThreadPopoutHost() {
  const popouts = useThreadPopoutStore((state) => state.popouts);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the native windows when a route without the app shell, such as /connect, unmounts this host
  useEffect(() => closeAllThreadPopouts, []);
  return popouts.map((popout) =>
    popout.linked === undefined ? null : (
      <LinkedThreadWindow key={popout.key} popout={popout} linked={popout.linked} />
    ),
  );
}

/** What the main window shows for a thread that is open in its own window. */
export function PoppedOutThreadState({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>This thread is in its own window</T>
        </EmptyTitle>
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        <Button size="sm" onClick={() => closeThreadPopout(threadRef)}>
          <T>Bring back here</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => void revealThreadPopout(threadRef)}>
          <T>Show window</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
