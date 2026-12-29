import { createRouter, RouterHistory } from "@tanstack/react-router";

import { isElectron } from "./env";
import { installThreadPopoutNavigation } from "./threadPopoutNavigation";
import { observeNavigationBlockers } from "./lib/navigationBlockers";
import { routeTree } from "./routeTree.gen";

export function getRouter(history: RouterHistory) {
  const router = createRouter({
    routeTree,
    history: observeNavigationBlockers(history),
    context: {},
    defaultPreload: "intent",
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
