import { type Destination, openIntentOf } from "@t3tools/client-runtime/activation";

import { type ThreadRouteTarget, resolveThreadRouteTarget } from "../threadRoutes";
import { activationIntentOf } from "./activation";

const THREAD_ROUTES = new Set(["/_chat/$environmentId/$threadId", "/_chat/draft/$draftId"]);

interface NavigationHistory {
  readonly location: { readonly pathname: string; readonly search: string };
  readonly createHref: (path: string) => string;
  push: (path: string, ...rest: never[]) => void;
}

export interface ModifiedNavigationHost {
  readonly document: EventTarget;
  /** The app's own address, which tells its links from links out of it. */
  readonly location: () => URL;
  /** A browser can give a page a tab of its own; the desktop app cannot. */
  readonly browser: boolean;
  readonly openTab: (href: string) => void;
  readonly threadDestination: (target: ThreadRouteTarget, open: () => void) => Destination;
}

interface NavigationRouter {
  readonly history: NavigationHistory;
  readonly matchRoutes: (
    pathname: string,
    search: object,
  ) => ReadonlyArray<{
    readonly routeId: string;
    readonly params: Record<string, string | undefined>;
  }>;
}

/** Gives a page a browser tab of its own. */
export const openBrowserTab = (href: string): void => void window.open(href, "_blank");

const heldIntent = (event: MouseEvent) => {
  const intent = openIntentOf(activationIntentOf(event));
  return intent === "background" || intent === "beside" ? intent : undefined;
};

let click: MouseEvent | undefined;
let answering = false;
let stated: "background" | "beside" | undefined;

/**
 * Runs `open`, whose navigation before its first wait goes where `intent` says. For a handler that
 * answers a key press itself, which has no click for the navigation to read.
 */
export function navigateWithIntent<T>(
  intent: "background" | "beside" | undefined,
  open: () => T,
): T {
  const before = stated;
  stated = intent ?? before;
  try {
    return open();
  } finally {
    stated = before;
  }
}

const claimed = new WeakSet<Event>();

/** Marks a click whose modifier selects rather than opens, so what it happens to show stays put. */
export function claimClick(event: Event): void {
  claimed.add(event);
}

/** Runs a destination's opener, so the navigation it does is not answered a second time. */
export function answerOnce(open: () => void): void {
  const before = answering;
  answering = true;
  try {
    open();
  } finally {
    answering = before;
  }
}

/**
 * Where the click being dispatched asks to open, if it holds a modifier no handler has answered.
 * Work that awaits before it shows something reads this first: afterwards the click is past.
 */
export function heldNavigationIntent(): "background" | "beside" | undefined {
  // Only while the click is still being dispatched is what follows its doing, and a handler that
  // already answered the modifier has prevented the default.
  if (answering) return undefined;
  if (stated !== undefined) return stated;
  if (!click || click.eventPhase === 0 || click.defaultPrevented || claimed.has(click)) {
    return undefined;
  }
  return heldIntent(click);
}

const pathnameOf = (path: string): string => path.split(/[?#]/u)[0] ?? path;

/** The search parameter that names which item a page shows, such as a workflow run. */
const ITEM_PARAM = "run";

const itemOf = (search: string): string | null => new URLSearchParams(search).get(ITEM_PARAM);

/**
 * Whether going to `path` only changes the page shown, as a toggle or a filter does. Picking
 * another item does not: that is a row, which has a second way to open.
 */
const staysOnPage = (
  path: string,
  current: { readonly pathname: string; readonly search: string },
): boolean => {
  if (pathnameOf(path) !== current.pathname) return false;
  const next = itemOf(path.split("#")[0]?.split("?")[1] ?? "");
  return next === null || next === itemOf(current.search);
};

/**
 * Answers a held modifier on navigation that no destination handled: a button that navigates, or a
 * link to somewhere in the app. A thread opens in a tab or a split. A page has neither, so a browser
 * opens its own tab and the desktop app goes there.
 */
export function installModifiedNavigation(router: NavigationRouter, host: ModifiedNavigationHost) {
  const { history } = router;
  const push = history.push.bind(history);

  const threadAt = (pathname: string): ThreadRouteTarget | null => {
    const match = router.matchRoutes(pathname, {}).at(-1);
    return match && THREAD_ROUTES.has(match.routeId)
      ? resolveThreadRouteTarget(match.params)
      : null;
  };

  // A split navigates to the chat it focuses, which must not be answered a second time.
  const openThread = (
    target: ThreadRouteTarget,
    intent: "background" | "beside",
    open: () => void,
  ) => answerOnce(() => host.threadDestination(target, open)(intent));

  history.push = (path, ...rest) => {
    const go = () => push(path, ...rest);
    const intent = heldNavigationIntent();
    const pathname = pathnameOf(path);
    if (intent === undefined || staysOnPage(path, history.location)) return go();
    const target = threadAt(pathname);
    if (target !== null) return openThread(target, intent, go);
    if (!host.browser) return go();
    host.openTab(history.createHref(path));
  };

  /** The in-app path a link leads to, or undefined for a link out of the app. */
  const appPathOf = (href: string): string | undefined => {
    const base = host.location();
    const url = new URL(href, base);
    if (url.protocol !== base.protocol || url.host !== base.host) return undefined;
    // The desktop app routes in the fragment.
    if (!host.browser) return url.hash.startsWith("#/") ? url.hash.slice(1) : undefined;
    return `${url.pathname}${url.search}${url.hash}`;
  };

  const activateLink = (event: Event) => {
    const click = event as MouseEvent;
    if (click.defaultPrevented) return;
    const intent = heldIntent(click);
    if (intent === undefined) return;
    const target = click.target as (EventTarget & Partial<Element>) | null;
    const link = target?.closest?.("a[href]");
    const href = link?.getAttribute("href");
    if (!href || link?.getAttribute("target") === "_blank") return;
    const path = appPathOf(href);
    if (path === undefined) return;
    const thread = threadAt(pathnameOf(path));
    // A browser gives a page link its own tab without help.
    if (thread === null && host.browser) return;
    click.preventDefault();
    if (thread === null) return push(path);
    openThread(thread, intent, () => push(path));
  };

  const remember = (event: Event) => {
    click = event as MouseEvent;
  };
  for (const type of ["click", "auxclick"]) {
    host.document.addEventListener(type, remember, { capture: true });
    host.document.addEventListener(type, activateLink);
  }
}
