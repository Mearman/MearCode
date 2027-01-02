import { type Destination, openIntentOf } from "@t3tools/client-runtime/activation";

import { type ThreadRouteTarget, resolveThreadRouteTarget } from "../threadRoutes";
import { activationIntentOf } from "./activation";

const THREAD_ROUTES = new Set(["/_chat/$environmentId/$threadId", "/_chat/draft/$draftId"]);

interface NavigationHistory {
  readonly location: { readonly pathname: string };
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
  readonly matchRoutes: (pathname: string, search: object) => ReadonlyArray<{
    readonly routeId: string;
    readonly params: Record<string, string | undefined>;
  }>;
}

const heldIntent = (event: MouseEvent) => {
  const intent = openIntentOf(activationIntentOf(event));
  return intent === "background" || intent === "beside" ? intent : undefined;
};

const pathnameOf = (path: string): string => path.split(/[?#]/u)[0] ?? path;

/**
 * Answers a held modifier on navigation that no destination handled: a button that navigates, or a
 * link to somewhere in the app. A thread opens in a tab or a split. A page has neither, so a browser
 * opens its own tab and the desktop app goes there.
 */
export function installModifiedNavigation(router: NavigationRouter, host: ModifiedNavigationHost) {
  const { history } = router;
  const push = history.push.bind(history);
  let click: MouseEvent | undefined;
  let opening = false;

  const threadAt = (pathname: string): ThreadRouteTarget | null => {
    const match = router.matchRoutes(pathname, {}).at(-1);
    return match && THREAD_ROUTES.has(match.routeId)
      ? resolveThreadRouteTarget(match.params)
      : null;
  };

  const openThread = (
    target: ThreadRouteTarget,
    intent: "background" | "beside",
    open: () => void,
  ) => {
    // A split navigates to the chat it focuses, which must not be answered a second time.
    opening = true;
    try {
      host.threadDestination(target, open)(intent);
    } finally {
      opening = false;
    }
  };

  history.push = (path, ...rest) => {
    const go = () => push(path, ...rest);
    // Only while the click is still being dispatched is this navigation its doing. A handler that
    // already answered the modifier has prevented the default.
    const intent =
      !opening && click && click.eventPhase !== 0 && !click.defaultPrevented
        ? heldIntent(click)
        : undefined;
    const pathname = pathnameOf(path);
    // A change within the page shown is a toggle or a filter, which has no second way to open.
    if (intent === undefined || pathname === history.location.pathname) return go();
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
