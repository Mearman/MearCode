import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { chatTabs, resolveWindowFocus } from "@t3tools/client-runtime/workspace-layout";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import type { ThreadPopoutPlace } from "@t3tools/contracts/ipc";
import { create } from "zustand";

import { isElectron } from "./env";
import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import { readAppliedThemeCss, subscribeThemeCss } from "./themeCss";
import { keyboardDocument, visibleWindow } from "./lib/stageWindow";
import { installFollowingResizeObserver } from "./lib/followingResizeObserver";
import { trackPenPresses } from "./lib/pressPointer";
import { useWorkspaceLayoutStore } from "./workspaceLayoutStore";

/** An extra window of the desktop app, with the tabs that its layout has, or with a linked thread. */
export interface ThreadPopout {
  /** The id of the window's layout. For a linked thread, which has none, the thread's key. */
  readonly key: string;
  /** The window's name, which is how the desktop app finds it. */
  readonly name: string;
  /** Set for a linked environment's thread, shown read-only until this client connects to it. */
  readonly linked?: LinkedThreadPopout | undefined;
  readonly window: Window;
  /** Where React draws what the window shows. */
  readonly chat: HTMLElement;
  /** Where the window's menus, popovers, tooltips and dialogs mount. */
  readonly popups: HTMLElement;
  readonly stopMirroringStyles: () => void;
}

interface LinkedThreadPopout {
  readonly target: LinkedThreadTarget;
  readonly threadRef: ScopedThreadRef;
  /** Loaded with the window, so it is not part of the app's startup chunks. */
  readonly LinkedThread: typeof import("./components/chat/LinkedThreadPane").LinkedThread;
}

/**
 * The extra windows that are open. Each is an empty document this page draws into, so it shares this
 * page's connections, drafts and thread state instead of starting a client.
 *
 * Desktop only: a browser freezes the frames, timers and resize observers of a covered or
 * background page, which would freeze the pop-outs it draws. The desktop app keeps its page running.
 */
export const useThreadPopoutStore = create<{
  readonly popouts: ReadonlyArray<ThreadPopout>;
  /**
   * The quote each popped-out thread last went to, by its key. The main window keeps a quote in its URL;
   * a pop-out must leave that URL alone.
   */
  readonly citations: Readonly<Record<string, ThreadPopoutCitation>>;
  /** The `key` of the pop-out the user last worked in; null when that is the main window. */
  readonly workingKey: string | null;
}>(() => ({ popouts: [], citations: {}, workingKey: null }));

export interface ThreadPopoutCitation {
  readonly citation: AssistantCitation;
  /** Changes on every click, so the same quote can be revealed again. */
  readonly activation: string;
}

export const threadPopoutsSupported = isElectron;

// `window.open` reuses a window that has the same name, and a closing window keeps its name for a
// moment. A fresh name for each pop-out always makes a new window.
let openedPopouts = 0;

type Layouts = ReturnType<typeof useWorkspaceLayoutStore.getState>["layouts"];

/** The threads whose chat is a tab of an extra window, shown or behind another one. */
export function popoutThreads(
  popout: ThreadPopout,
  layouts: Layouts = useWorkspaceLayoutStore.getState().layouts,
): ReadonlyArray<ScopedThreadRef> {
  if (popout.linked) return [popout.linked.threadRef];
  const layout = layouts[popout.key];
  return layout === undefined
    ? []
    : chatTabs(layout).map(({ data }) => scopeThreadRef(data.environmentId, data.threadId));
}

const popoutWithThread = (
  popouts: ReadonlyArray<ThreadPopout>,
  layouts: Layouts,
  key: string | null,
): ThreadPopout | undefined =>
  key === null
    ? undefined
    : popouts.find((popout) =>
        popoutThreads(popout, layouts).some((threadRef) => scopedThreadKey(threadRef) === key),
      );

/** The extra window that has the thread's chat, if one does. */
export const findThreadPopout = (threadRef: ScopedThreadRef): ThreadPopout | undefined =>
  popoutWithThread(
    useThreadPopoutStore.getState().popouts,
    useWorkspaceLayoutStore.getState().layouts,
    scopedThreadKey(threadRef),
  );

export function useThreadPopout(threadRef: ScopedThreadRef | null): ThreadPopout | undefined {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  const popouts = useThreadPopoutStore((state) => state.popouts);
  return useWorkspaceLayoutStore(({ layouts }) => popoutWithThread(popouts, layouts, key));
}

/** The chat the user is in, in an extra window. Undefined where it only has other tabs. */
export function popoutThread(popout: ThreadPopout): ScopedThreadRef | undefined {
  if (popout.linked) return popout.linked.threadRef;
  const { layouts, focus } = useWorkspaceLayoutStore.getState();
  const chat = resolveWindowFocus(layouts[popout.key], focus[popout.key])?.thread;
  return chat && scopeThreadRef(chat.environmentId, chat.threadId);
}

/**
 * The pop-out the user is working in, if it is not the main window. The app's dialogs and toasts
 * are hosted once, in the main window's tree; they draw in this window so the user sees them.
 */
export function useWorkingThreadPopout(): ThreadPopout | undefined {
  return useThreadPopoutStore((state) =>
    state.popouts.find((popout) => popout.key === state.workingKey),
  );
}

/** `useWorkingThreadPopout` for code outside render. */
export function workingThreadPopout(): ThreadPopout | undefined {
  const { popouts, workingKey } = useThreadPopoutStore.getState();
  return popouts.find((popout) => popout.key === workingKey);
}

/** For focus in a window, or in a stage of it, which takes the keyboard without focusing its page. */
export function markWorkingWindow(view: Window): void {
  const popout = useThreadPopoutStore.getState().popouts.find((open) => open.window === view);
  useThreadPopoutStore.setState({ workingKey: popout?.key ?? null });
}

let watchingMainWindowFocus = false;
function watchMainWindowFocus(): void {
  if (watchingMainWindowFocus) return;
  watchingMainWindowFocus = true;
  window.addEventListener("focus", () => markWorkingWindow(window));
}

export function isThreadPoppedOut(threadRef: ScopedThreadRef): boolean {
  return findThreadPopout(threadRef) !== undefined;
}

/** The window that shows the thread by itself, if it has one. */
export function threadPopoutWindow(threadRef: ScopedThreadRef): Window | undefined {
  return findThreadPopout(threadRef)?.window;
}

/** Whether the user is looking at the thread in its own window. */
export function isThreadPopoutFocused(threadRef: ScopedThreadRef): boolean {
  const popout = findThreadPopout(threadRef);
  return popout !== undefined && keyboardDocument(popout.window).hasFocus();
}

/** Shows a quote of the thread in its own window. */
export function showThreadPopoutCitation(
  threadRef: ScopedThreadRef,
  citation: ThreadPopoutCitation,
): void {
  useThreadPopoutStore.setState((state) => ({
    citations: { ...state.citations, [scopedThreadKey(threadRef)]: citation },
  }));
}

/** The pop-out that has the keyboard, if one does. */
export function focusedThreadPopout(): ThreadPopout | undefined {
  return useThreadPopoutStore
    .getState()
    .popouts.find((popout) => keyboardDocument(popout.window).hasFocus());
}

let inputWindow: Window | null = typeof window === "undefined" ? null : window;
const inputWindowListeners = new Set<() => void>();

/** Records presses and keys in a window; a thread pop-out's must be tracked as well as this page's. */
function trackInputWindow(view: Window): void {
  const record = () => {
    const shownIn = visibleWindow(view);
    if (inputWindow === shownIn) return;
    inputWindow = shownIn;
    for (const listener of inputWindowListeners) listener();
  };
  // Assistive technology can click or open a menu without a press or key before it.
  for (const type of ["pointerdown", "keydown", "click", "contextmenu"]) {
    view.addEventListener(type, record, { capture: true });
  }
}

if (typeof window !== "undefined") trackInputWindow(window);

/** Runs `listener` when the user presses or types in another window than the last time. */
export function onInputWindowChange(listener: () => void): () => void {
  inputWindowListeners.add(listener);
  return () => inputWindowListeners.delete(listener);
}

/**
 * The pop-out the user last pressed or typed in, if that was not the main window. On macOS a
 * right-click in an inactive window leaves the keyboard in the active one, so focus can name a
 * window the user did not click.
 */
export function lastInputThreadPopout(): ThreadPopout | undefined {
  return useThreadPopoutStore.getState().popouts.find((popout) => popout.window === inputWindow);
}

/**
 * The clipboard of the window the user is working in. A document can write to the clipboard only
 * while it has focus, and a click in a pop-out leaves this page's document without it.
 */
export function focusedClipboard(): Clipboard {
  return (focusedThreadPopout()?.window.navigator ?? navigator).clipboard;
}

const shownListeners = new Set<(threadRef: ScopedThreadRef, windowId: string) => void>();
/** Hears which thread an extra window is raised for, which can be behind another tab there. */
export function onThreadPopoutReveal(
  listener: (threadRef: ScopedThreadRef, windowId: string) => void,
): () => void {
  shownListeners.add(listener);
  return () => shownListeners.delete(listener);
}

/** Raises the window that has the thread, shows the thread there, and reports whether it took focus. */
export async function revealThreadPopout(threadRef: ScopedThreadRef): Promise<boolean> {
  const popout = findThreadPopout(threadRef);
  if (!popout) return false;
  for (const listener of shownListeners) listener(threadRef, popout.key);
  return revealPopout(popout);
}

/** Raises an extra window and reports whether it took focus. */
export async function revealPopout(popout: ThreadPopout): Promise<boolean> {
  const isOpen = () => useThreadPopoutStore.getState().popouts.includes(popout);
  if (popout.window.closed) return false;
  const bridge = window.desktopBridge;
  if (!bridge) return false;
  const focused = await bridge.revealThreadPopout(popout.name).catch(() => false);
  return isOpen() && !popout.window.closed && focused;
}

interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean;
}

function windowControlsOverlayOf(view: Window | null): WindowControlsOverlay | undefined {
  const navigator: (Navigator & { windowControlsOverlay?: WindowControlsOverlay }) | undefined =
    view?.navigator;
  return navigator?.windowControlsOverlay;
}

/**
 * Copies this page's styles and root attributes into `child`, and keeps them current. The `wco`
 * class is the child's own: each window reports whether its native buttons cover its page.
 */
function mirrorDocumentStyles(child: Document): () => void {
  const copies = new Map<Node, Node>();
  const overlay = windowControlsOverlayOf(child.defaultView);
  const syncHead = () => {
    const sources = document.head.querySelectorAll('style, link[rel="stylesheet"]');
    const live = new Set<Node>(sources);
    for (const [source, copy] of copies) {
      if (live.has(source)) continue;
      copy.parentNode?.removeChild(copy);
      copies.delete(source);
    }
    for (const source of sources) {
      const previous = copies.get(source);
      if (previous?.textContent === source.textContent) continue;
      const copy = child.importNode(source, true);
      if (previous) previous.parentNode?.replaceChild(copy, previous);
      else child.head.appendChild(copy);
      copies.set(source, copy);
    }
  };
  const syncRoot = () => {
    const source = document.documentElement;
    for (const name of child.documentElement.getAttributeNames()) {
      if (!source.hasAttribute(name)) child.documentElement.removeAttribute(name);
    }
    for (const name of source.getAttributeNames()) {
      child.documentElement.setAttribute(name, source.getAttribute(name) ?? "");
    }
    child.documentElement.classList.toggle("wco", overlay?.visible === true);
  };
  syncHead();
  syncRoot();
  // A theme's own CSS is a constructed sheet, which only the document that made it can use.
  const view = child.defaultView;
  const themeCopy = view ? new view.CSSStyleSheet() : null;
  const syncThemeCss = () => themeCopy?.replaceSync(readAppliedThemeCss());
  if (themeCopy) child.adoptedStyleSheets = [themeCopy];
  syncThemeCss();
  const stopThemeCss = subscribeThemeCss(syncThemeCss);
  const headObserver = new MutationObserver(syncHead);
  headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  const rootObserver = new MutationObserver(syncRoot);
  rootObserver.observe(document.documentElement, { attributes: true });
  overlay?.addEventListener("geometrychange", syncRoot);
  return () => {
    headObserver.disconnect();
    rootObserver.disconnect();
    overlay?.removeEventListener("geometrychange", syncRoot);
    stopThemeCss();
  };
}

/**
 * Marks the pop-out's body while macOS draws its window buttons over the page, which it does
 * except in full screen. A new pop-out starts windowed unless it opens from a full screen window;
 * then the desktop app sends its state once at creation. The root's attributes are this page's,
 * which `mirrorDocumentStyles` copies over.
 */
function trackWindowButtons(child: Document, name: string): () => void {
  if (!isMacPlatform(navigator.platform)) return () => {};
  child.body.toggleAttribute("data-popout-window-buttons", true);
  const onChange = window.desktopBridge?.onWindowFullscreenStateChange;
  if (typeof onChange !== "function") return () => {};
  return onChange((fullscreen) => {
    child.body.toggleAttribute("data-popout-window-buttons", !fullscreen);
    child.body.toggleAttribute("data-window-fullscreen", fullscreen);
  }, name);
}

/**
 * A node made by another window's document is not an instance of this page's `Element`, which
 * breaks `instanceof` checks across the app and its libraries. React, and libraries that portal
 * into a node of their own, make nodes with the document they draw in. The pop-out's document
 * makes them with this page's document instead, and adopts them when they are inserted.
 */
function makeNodesWithThisDocument(child: Document): void {
  // Electron ties a <webview> to the page of the document that makes it.
  const createWebview = child.createElement.bind(child);
  Object.defineProperties(child, {
    createElement: {
      value: (name: string, options?: ElementCreationOptions) =>
        name === "webview" ? createWebview(name) : document.createElement(name, options),
    },
    createElementNS: { value: document.createElementNS.bind(document) },
    createTextNode: { value: document.createTextNode.bind(document) },
    createComment: { value: document.createComment.bind(document) },
    createDocumentFragment: { value: document.createDocumentFragment.bind(document) },
  });
}

// Preload only guards the main window; Blink pastes PRIMARY on an uncancelled middle mouseup.
function suppressPrimaryPaste(event: MouseEvent): void {
  if (event.button === 1) event.preventDefault();
}

/** Makes an empty window ready for this page to draw into. Returns what stops the style copy. */
export function prepareDrawnWindow(child: Window): () => void {
  makeNodesWithThisDocument(child.document);
  installFollowingResizeObserver(window);
  installFollowingResizeObserver(child as typeof window);
  trackPenPresses(child.document);
  trackInputWindow(child);
  if (window.desktopBridge?.getPrimaryPasteEnabled?.() === false) {
    child.addEventListener("mouseup", suppressPrimaryPaste, true);
  }
  return mirrorDocumentStyles(child.document);
}

export function createDrawnContainer(
  child: Document,
  role: "data-app-root" | "data-popup-root",
): HTMLElement {
  const container = document.createElement("div");
  container.toggleAttribute(role, true);
  child.body.appendChild(container);
  return container;
}

/**
 * The packaged app loads its styles from files. A chat drawn before they arrive is measured
 * unstyled, and the timeline keeps the widest width it has measured.
 */
export function stylesLoaded(child: Document): Promise<unknown> {
  const pending = [
    ...child.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  ].filter((link) => link.sheet === null);
  return Promise.all(
    pending.map(
      (link) =>
        new Promise((resolve) => {
          link.addEventListener("load", resolve, { once: true });
          link.addEventListener("error", resolve, { once: true });
        }),
    ),
  );
}

// One entry for each open that is still waiting. `closeAllPopouts` calls them.
const cancelPendingOpens = new Set<() => void>();

/** What an extra window loads first: what it draws, which is not part of the app's startup chunks. */
export type LoadPopoutContent = () => Promise<typeof import("./components/threadPopoutChat")>;

/**
 * Opens an extra window. `show` runs once the window is listed, to put tabs in it before it draws.
 * Undefined when a window could not be made, and null when it closed or was cancelled meanwhile.
 */
export async function openPopout({
  key,
  place,
  load,
  linked,
  show,
}: {
  readonly key: string;
  readonly place?: ThreadPopoutPlace | undefined;
  // The caller imports the content. The EPUB preview page bundles this store too, and an import()
  // here makes Rolldown move the main page's modules into extra eagerly loaded chunks.
  readonly load: LoadPopoutContent;
  readonly linked?: Omit<LinkedThreadPopout, "LinkedThread"> | undefined;
  readonly show?: (() => void) | undefined;
}): Promise<ThreadPopout | null | undefined> {
  let cancelled = false;
  // The window and its style mirror until the store lists them. An open that stops before then
  // closes both.
  let pending: { readonly window: Window; readonly stopMirroringStyles: () => void } | null = null;
  const cancel = () => {
    cancelled = true;
    pending?.window.close();
  };
  cancelPendingOpens.add(cancel);
  try {
    openedPopouts += 1;
    const name = `t3-thread-popout:${openedPopouts}`;
    await window.desktopBridge?.allowThreadPopout(name, place);
    if (cancelled) return null;
    const child = window.open("about:blank", name, "popup");
    if (child === null) return undefined;
    const stopMirroringDocument = prepareDrawnWindow(child);
    const stopTrackingWindowButtons = trackWindowButtons(child.document, name);
    const stopMirroringStyles = () => {
      stopMirroringDocument();
      stopTrackingWindowButtons();
    };
    pending = { window: child, stopMirroringStyles };
    // A window closed while it gets ready never reports its styles as loaded.
    const closed = new Promise<"closed">((resolve) => {
      child.addEventListener("pagehide", () => resolve("closed"), { once: true });
    });
    // The chat loads here, with the first window, so pages without one do not download it. It must
    // not load under Suspense instead: React holds a suspended tree back for a moment before it
    // shows it, and the composer's editor is destroyed when its first render is not shown at once.
    const ready = await Promise.race([Promise.all([load(), stylesLoaded(child.document)]), closed]);
    if (ready === "closed" || cancelled || child.closed) return null;
    // The chat's file icons point at a sprite, which they find only in their own document.
    ready[0].ensurePierreIconSprite(child.document);
    const popout: ThreadPopout = {
      key,
      name,
      ...(linked ? { linked: { ...linked, LinkedThread: ready[0].LinkedThread } } : {}),
      window: child,
      chat: createDrawnContainer(child.document, "data-app-root"),
      popups: createDrawnContainer(child.document, "data-popup-root"),
      stopMirroringStyles,
    };
    child.addEventListener("pagehide", () => hearPagehide(name));
    watchMainWindowFocus();
    child.addEventListener("focus", () => useThreadPopoutStore.setState({ workingKey: key }));
    // A new window opens in front, but the user can leave it while the chat loads.
    useThreadPopoutStore.setState((state) => ({
      popouts: [...state.popouts, popout],
      workingKey: child.document.hasFocus() ? key : state.workingKey,
    }));
    pending = null;
    show?.();
    return popout;
  } finally {
    // Also when the content fails to load, which the caller reports.
    pending?.stopMirroringStyles();
    pending?.window.close();
    cancelPendingOpens.delete(cancel);
  }
}

/** What `extraWindows` does, which the modules below it and the EPUB preview page cannot import. */
interface ExtraWindowActions {
  readonly open: (
    threadRef: ScopedThreadRef,
    load?: LoadPopoutContent,
    linked?: LinkedThreadTarget,
  ) => Promise<boolean>;
  readonly bringBack: (threadRef: ScopedThreadRef) => void;
  readonly userCloses: (popout: ThreadPopout) => void;
}
let actions: ExtraWindowActions | undefined;
export function provideExtraWindowActions(provided: ExtraWindowActions): void {
  actions = provided;
}

/**
 * Opens a thread in an extra window of its own, or raises the one it already has. False when the window
 * could not be made, and where the page has no host for it. `popOutThread` reports that to the user.
 */
export const openThreadPopout: ExtraWindowActions["open"] = async (threadRef, load, linked) =>
  isThreadPoppedOut(threadRef)
    ? revealThreadPopout(threadRef)
    : ((await actions?.open(threadRef, load, linked)) ?? false);

/** Brings a thread that has a window of its own back to the main window. */
export const closeThreadPopout = (threadRef: ScopedThreadRef): void =>
  actions?.bringBack(threadRef);

/** A desktop app that asks before a window closes has this page close it. One that does not, closed it. */
function hearPagehide(name: string): void {
  const popout = useThreadPopoutStore.getState().popouts.find((open) => open.name === name);
  if (popout === undefined) return;
  const asks = window.desktopBridge?.onThreadPopoutEvent !== undefined;
  // Unasked, the app is quitting, and the window opens again with it.
  if (!popout.linked && !asks && actions) actions.userCloses(popout);
  else dropPopout(popout);
}

/** Takes a window off the list and closes it. What it drew has to be elsewhere by then, or is lost. */
export function dropPopout(popout: ThreadPopout): void {
  if (!useThreadPopoutStore.getState().popouts.includes(popout)) return;
  useThreadPopoutStore.setState((state) => ({
    popouts: state.popouts.filter((entry) => entry !== popout),
    workingKey: state.workingKey === popout.key ? null : state.workingKey,
  }));
  popout.stopMirroringStyles();
  const close = window.desktopBridge?.closeThreadPopout;
  // Closed by itself it would ask this page first.
  if (close && !popout.window.closed) void close(popout.name).catch(() => popout.window.close());
  else popout.window.close();
}

/** Forgets the quote a thread went to in its window, once it has none. */
export function forgetThreadPopoutCitation(threadRef: ScopedThreadRef): void {
  useThreadPopoutStore.setState((state) => {
    const { [scopedThreadKey(threadRef)]: _citation, ...citations } = state.citations;
    return { citations };
  });
}

/** Cancels the windows that are still opening. */
export function cancelOpeningPopouts(): void {
  for (const cancel of cancelPendingOpens) cancel();
}
