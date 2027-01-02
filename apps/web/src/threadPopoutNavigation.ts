import type { AnyRouter, ParsedLocation } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { getMessages } from "gt-react";

import { openThreadLinkPrompt } from "./components/promptLinks/linkedPrompt";
import { getClientSettings } from "./hooks/useSettings";
import { assistantCitationFromLocation, sideChatParentId } from "./lib/assistantCitationNavigation";
import { randomUUID } from "./lib/utils";
import { readThreadShell } from "./state/entities";
import {
  popoutThreads,
  revealThreadPopout,
  showThreadPopoutCitation,
  useThreadPopoutStore,
} from "./threadPopoutStore";
import { isThreadRoutePathname } from "./threadRoutes";

function matchesThread(path: string, ref: ScopedThreadRef): boolean {
  if (isThreadRoutePathname(path, ref)) return true;
  const linked = /^\/linked\/[^/]+(\/[^/]+\/[^/]+\/?)$/.exec(path)?.[1];
  return linked !== undefined && isThreadRoutePathname(linked, ref);
}

function threadToReveal(location: ParsedLocation): ScopedThreadRef | undefined {
  if (!getClientSettings().focusPoppedOutThreads) return undefined;
  return useThreadPopoutStore
    .getState()
    .popouts.flatMap((popout) => popoutThreads(popout))
    .find((threadRef) => matchesThread(location.pathname, threadRef));
}

function forwardThreadLink(
  location: ParsedLocation,
  threadRef: ScopedThreadRef,
  search: string,
): void {
  if (new URLSearchParams(search).has("prompt")) {
    void getMessages().then((m) => openThreadLinkPrompt(threadRef, search, m));
  }
  const citation = assistantCitationFromLocation(location.href);
  if (citation?.environmentId !== threadRef.environmentId) return;
  const sourceRef = scopeThreadRef(citation.environmentId, citation.threadId);
  if (
    citation.threadId === threadRef.threadId ||
    sideChatParentId(readThreadShell(sourceRef)) === threadRef.threadId
  ) {
    showThreadPopoutCitation(threadRef, {
      citation,
      activation: location.state.assistantCitationActivation ?? randomUUID(),
    });
  }
}

/** Desktop prompt links carry raw query text that must survive router serialisation. */
export async function focusPoppedOutThreadForPromptLink(
  router: AnyRouter,
  path: string,
): Promise<boolean> {
  const url = new URL(path, "https://app.invalid");
  const location = router.buildLocation({ to: url.pathname });
  const threadRef = threadToReveal(location);
  if (threadRef === undefined || !(await revealThreadPopout(threadRef))) return false;
  forwardThreadLink(location, threadRef, url.search);
  return true;
}

/** A successful hand-off leaves the main window's history and mounted view alone. */
export function installThreadPopoutNavigation(router: AnyRouter): void {
  const commit = router.commitLocation;
  const load = router.load;
  let navigation = 0;

  router.commitLocation = async (location) => {
    const request = ++navigation;
    const threadRef = threadToReveal(location);
    if (threadRef !== undefined) {
      const focused = await revealThreadPopout(threadRef);
      if (request !== navigation) return;
      if (focused) {
        forwardThreadLink(location, threadRef, location.searchStr);
        return;
      }
    }
    return commit(location);
  };

  router.load = async (options) => {
    const request = ++navigation;
    const action = options?.action?.type;
    const previous = router.state.resolvedLocation;
    // Push and replace already tried the hand-off before committing. Loads without a history
    // action after startup can also be invalidations of the current route.
    if (
      action !== "PUSH" &&
      action !== "REPLACE" &&
      (action !== undefined || previous === undefined)
    ) {
      const entry = router.history.location;
      const location = router.parseLocation(entry);
      const threadRef = threadToReveal(location);
      if (threadRef !== undefined) {
        const focused = await revealThreadPopout(threadRef);
        if (request !== navigation) return;
        if (focused) {
          forwardThreadLink(location, threadRef, entry.search);
          const fallback =
            previous !== undefined && !matchesThread(previous.pathname, threadRef)
              ? previous
              : router.buildLocation({ to: "/" });
          // On a history traversal the router still compares commits with the page we just left.
          // Refresh the comparison so restoring that page actually replaces the detached entry.
          router.updateLatestLocation();
          return commit({ ...fallback, replace: true, resetScroll: false, ignoreBlocker: true });
        }
      }
    }
    return load(options);
  };
}
