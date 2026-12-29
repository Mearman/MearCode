import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { installThreadPopoutNavigation } from "./threadPopoutNavigation";
import { type ThreadPopout, useThreadPopoutStore } from "./threadPopoutStore";

const threadRef = {
  environmentId: EnvironmentId.make("home"),
  threadId: ThreadId.make("detached"),
};
const detachedPath = "/home/detached";
const reveal = vi.fn<(name: string) => Promise<boolean>>();
let settings = DEFAULT_CLIENT_SETTINGS;

vi.mock("./hooks/useSettings", () => ({ getClientSettings: () => settings }));
vi.mock("./lib/assistantCitationNavigation", () => ({ assistantCitationFromLocation: () => null }));
vi.mock("./components/promptLinks/linkedPrompt", () => ({ openThreadLinkPrompt: vi.fn() }));
vi.mock("./i18n/runtime", () => ({ getMessages: vi.fn() }));

beforeEach(() => {
  settings = DEFAULT_CLIENT_SETTINGS;
  reveal.mockReset().mockResolvedValue(true);
  vi.stubGlobal("window", { desktopBridge: { revealThreadPopout: reveal } });
  useThreadPopoutStore.setState({
    popouts: [
      {
        key: scopedThreadKey(threadRef),
        name: "detached-window",
        threadRef,
        // Route tests only read the window’s closed flag, without mounting its portal.
        window: { closed: false } as Window,
        chat: {} as HTMLElement,
        popups: {} as HTMLElement,
        ChatView: () => null,
        LinkedThread: () => null,
        stopMirroringStyles: () => {},
      } satisfies ThreadPopout,
    ],
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  useThreadPopoutStore.setState({ popouts: [] });
});

function navigationRouter(initialEntries: string[]) {
  const root = createRootRoute();
  const home = createRoute({ getParentRoute: () => root, path: "/" });
  const thread = createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" });
  const router = createRouter({
    routeTree: root.addChildren([home, thread]),
    history: createMemoryHistory({ initialEntries }),
    isServer: false,
  });
  installThreadPopoutNavigation(router);
  return router;
}

it("focuses the existing window by default and keeps the current route and history", async () => {
  const router = navigationRouter(["/"]);

  await router.navigate({ to: "/$environmentId/$threadId", params: threadRef });

  expect(reveal).toHaveBeenCalledExactlyOnceWith("detached-window");
  expect(router.history.location.pathname).toBe("/");
  expect(router.history.length).toBe(1);
});

it.each([
  { enabled: false, focusResult: true, revealCalls: 0 },
  { enabled: true, focusResult: false, revealCalls: 1 },
])(
  "loads the requested thread when focus is disabled or refused ($enabled, $focusResult)",
  async ({ enabled, focusResult, revealCalls }) => {
    reveal.mockResolvedValue(focusResult);
    settings = { ...DEFAULT_CLIENT_SETTINGS, focusPoppedOutThreads: enabled };
    const router = navigationRouter(["/"]);

    await router.navigate({ to: "/$environmentId/$threadId", params: threadRef });

    expect(router.state.location.pathname).toBe(detachedPath);
    expect(reveal).toHaveBeenCalledTimes(revealCalls);
  },
);

it("opens the thread route if its window closes before the native focus reply", async () => {
  const reply = Promise.withResolvers<boolean>();
  reveal.mockReturnValue(reply.promise);
  const router = navigationRouter(["/"]);
  const opening = router.navigate({ to: "/$environmentId/$threadId", params: threadRef });

  useThreadPopoutStore.setState({ popouts: [] });
  reply.resolve(true);
  await opening;

  expect(router.state.location.pathname).toBe(detachedPath);
});

it("focuses the window when startup or history lands on the detached thread", async () => {
  const initial = navigationRouter([detachedPath]);
  await initial.load();
  expect(initial.history.location.pathname).toBe("/");

  const router = navigationRouter([detachedPath, "/"]);
  await router.load();
  router.stores.resolvedLocation.set(router.state.location);
  router.history.back();
  await router.load({ action: { type: "BACK" } });

  expect(reveal).toHaveBeenCalledTimes(2);
  expect(router.history.location.pathname).toBe("/");
});
