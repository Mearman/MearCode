import { createRouter, RouterHistory } from "@tanstack/react-router";

import { isElectron } from "./env";
import { isGuestPage } from "./guestPage";
import { installThreadPopoutNavigation } from "./threadPopoutNavigation";
import { observeNavigationBlockers } from "./lib/navigationBlockers";
import { routeTree } from "./routeTree.gen";

export function getRouter(history: RouterHistory) {
  const router = createRouter({
    routeTree,
    history: observeNavigationBlockers(history),
    context: {},
    // A guest cannot open app pages, so preloading one only sends requests to the owner's server.
    defaultPreload: isGuestPage() ? false : "intent",
  });
  if (isElectron) installThreadPopoutNavigation(router);
  return router;
}

export type AppRouter = ReturnType<typeof getRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
