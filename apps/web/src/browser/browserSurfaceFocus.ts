import type { FocusEvent } from "react";

import { visibleWindow } from "../lib/stageWindow";
import { useBrowserSurfaceStore } from "./browserSurfaceStore";
import { enterStage, leaveStage } from "./stage";

/** 1 follows Tab, -1 follows Shift+Tab. */
type TabDirection = 1 | -1;

const GUARD_SELECTOR = "[data-browser-surface-guard]";

/** The guard a Tab from the app is on its way through, until focus reaches it. */
let entering: Element | null = null;

const stageOf = (tabId: string) => useBrowserSurfaceStore.getState().stageByTabId[tabId];

function isTabStop(node: Node): boolean {
  return (
    node instanceof HTMLElement &&
    node.tabIndex >= 0 &&
    !node.matches(":disabled") &&
    node.closest("[inert]") === null &&
    node.checkVisibility({ visibilityProperty: true })
  );
}

/** The tab stop next to an element in its document, wrapping at the ends. */
function adjacentTabStop(from: Element, direction: TabDirection): HTMLElement | null {
  const { ownerDocument } = from;
  const walker = ownerDocument.createTreeWalker(
    ownerDocument.body,
    NodeFilter.SHOW_ELEMENT,
    (node) => (isTabStop(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP),
  );
  walker.currentNode = from;
  let stop = direction === 1 ? walker.nextNode() : walker.previousNode();
  if (stop === null) {
    walker.currentNode = ownerDocument.body;
    if (direction === 1) stop = walker.nextNode();
    else for (let last = walker.lastChild(); last; last = walker.lastChild()) stop = last;
  }
  return stop instanceof HTMLElement ? stop : null;
}

/**
 * Tab from the control beside a slot enters its page. Focus moves to the guard at the page's edge
 * and the key is pressed again there, so Chromium picks the page's first or last stop.
 */
function enterBrowserSurfaceOnTab(slot: Element, tabId: string, event: KeyboardEvent): void {
  if (event.key !== "Tab" || event.defaultPrevented) return;
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const stage = stageOf(tabId);
  const guards = stage?.window.document.querySelectorAll<HTMLElement>(GUARD_SELECTOR);
  const guard = guards?.[event.shiftKey ? guards.length - 1 : 0];
  if (!stage || !guard) return;
  let neighbor = adjacentTabStop(slot, event.shiftKey ? 1 : -1);
  // A sheet's focus trap wraps from its closing guard to its first control.
  const sheet = slot.closest('[data-slot="sheet-popup"]');
  if (sheet && neighbor?.hasAttribute("data-base-ui-focus-guard")) {
    neighbor = adjacentTabStop(sheet, 1);
  }
  if (neighbor === null || neighbor !== slot.ownerDocument.activeElement) return;
  event.preventDefault();
  entering = guard;
  guard.focus({ preventScroll: true });
  void enterStage(stage, event.shiftKey ? "backward" : "forward");
}

/** Puts a tab's page in the tab order at its slot while the slot is mounted. */
export function connectBrowserSurfaceFocus(slot: Element, tabId: string): () => void {
  const view = slot.ownerDocument.defaultView ?? window;
  const enterOnTab = (event: KeyboardEvent) => enterBrowserSurfaceOnTab(slot, tabId, event);
  view.addEventListener("keydown", enterOnTab);
  return () => view.removeEventListener("keydown", enterOnTab);
}

/** Sends focus that reached a guard back to the app, as if the page sat inside its slot. */
export function leaveBrowserSurface(
  event: FocusEvent<HTMLElement>,
  tabId: string,
  edge: TabDirection,
): void {
  const guard = event.currentTarget;
  if (entering === guard) {
    entering = null;
    return;
  }
  // An agent's press in the page focuses what last had focus here, and must not move the keyboard.
  guard.blur();
  const stage = stageOf(tabId);
  const slot = visibleWindow(guard.ownerDocument.defaultView ?? window).document.querySelector(
    `[data-browser-surface-slot="${CSS.escape(tabId)}"][data-browser-surface-visible]`,
  );
  if (!stage || !slot) return;
  void leaveStage(stage).then(() => adjacentTabStop(slot, edge)?.focus());
}

/** Gives the page the keyboard, where it last had focus. */
export function focusBrowserPage(tabId: string): void {
  const stage = stageOf(tabId);
  if (!stage) return;
  stage.window.document.querySelector("webview")?.focus();
  void enterStage(stage);
}

/** Takes the keyboard from the page to an element of the window around it. */
export function focusBesideBrowserPage(tabId: string, element: HTMLElement): void {
  const stage = stageOf(tabId);
  const focus = () => element.focus({ preventScroll: true });
  if (stage) void leaveStage(stage).then(focus);
  else focus();
}

/** Gives the app's own controls over the page the keyboard, such as its find bar. */
export function focusBrowserControls(tabId: string): void {
  const stage = stageOf(tabId);
  if (stage) void enterStage(stage);
}

/** Whether the page, or a control over it, has the keyboard. */
export const isBrowserStageFocused = (tabId: string): boolean =>
  stageOf(tabId)?.window.document.hasFocus() ?? false;
