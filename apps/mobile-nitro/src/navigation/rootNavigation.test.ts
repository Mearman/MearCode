import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

type Route = {
  readonly name: string;
  readonly key: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly state?: { readonly key: string; readonly index: number; readonly routes: Route[] };
};

const log = vi.hoisted(() => [] as string[]);
const native = vi.hoisted(() => ({ reportSheetClosed: (): void => {} }));

vi.mock("app-t3uikit", () => ({
  T3UIKit: class {
    presentSheet(...[, , , , onDismiss]: [unknown, unknown, unknown, unknown, () => void]) {
      native.reportSheetClosed = onDismiss;
    }
    chooseOption() {
      return new Promise(() => {});
    }
    closePresented() {
      log.push("close");
    }
    closeMenus() {}
    setComposeTabHidden() {}
    setComposeFabShown() {}
  },
}));
vi.mock("nitro-ui-core", () => ({ Platform: { OS: "ios" } }));
vi.mock("nitro-ui-renderer", () => ({ ViewController: class {} }));
vi.mock("../platform/native.ts", () => ({
  copyText: () => {},
  t3Platform: () => ({ setForegroundSuppressedDeepLink: () => {} }),
}));
vi.mock("./splitView.ts", async () => ({
  ...(await import("./splitView.logic.ts")),
  useIsSplitExpanded: () => false,
}));
vi.mock("../features/forge/forgeList.tsx", () => ({ selectForgeList: () => {} }));
vi.mock("../features/prompt-links/newTaskPromptLink.ts", () => ({
  resolvePendingNewTaskPromptLink: () => {},
  takeNewTaskPromptLink: () => {},
}));
vi.mock("../features/prompt-links/threadPromptLink.ts", () => ({
  resolvePendingThreadPromptLink: () => {},
  takeThreadPromptLink: () => {},
}));
vi.mock("../state/environments.ts", () => ({}));
vi.mock("../state/newChat.ts", () => ({ beginNewChat: () => {} }));
vi.mock("../state/threads.ts", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const empty = Atom.make(null);
  return {
    environmentProjects: { projectsAtom: Atom.make([]) },
    environmentThreadShells: { threadShellAtom: () => empty },
  };
});

import { chooseOption, presentSheet } from "../ui/uikit.ts";
import { attachRootNavigation, openAppLink, recordRootNavigationState } from "./rootNavigation.ts";
import { registerTabSplitController, unregisterTabSplitController } from "./splitView.logic.ts";

const environmentId = EnvironmentId.make("environment");
const threadRoute = (threadId: string, name = "Thread"): Route => ({
  name,
  key: `${name}-${threadId}`,
  params: { environmentId, threadId },
});
const link = (threadId: string, kind: "thread" | "thread-git" = "thread") =>
  openAppLink({ kind, environmentId, threadId: ThreadId.make(threadId) });
const openSheet = () =>
  presentSheet(
    {} as never,
    "Queued",
    "",
    () => {},
    () => {},
  );

/** The app's tabs with these pages open, and what a link does to them in `log`. */
function showing(input: {
  readonly chats: Route[];
  readonly pullRequests?: Route[];
  readonly tab?: "Chats" | "PullRequests";
}) {
  const stack = (key: string, routes: Route[]) => ({ key, index: routes.length - 1, routes });
  const tabs: Route[] = [
    {
      name: "Chats",
      key: "tab-chats",
      state: stack("chats", [{ name: "Chats", key: "home" }, ...input.chats]),
    },
    {
      name: "PullRequests",
      key: "tab-prs",
      state: stack("prs", [
        { name: "PullRequestList", key: "list" },
        ...(input.pullRequests ?? []),
      ]),
    },
  ];
  const index = input.tab === "PullRequests" ? 1 : 0;
  attachRootNavigation({
    isReady: () => true,
    getRootState: () => ({
      key: "root",
      index: 0,
      routes: [{ name: "Tabs", key: "tabs", state: { key: "tabs-state", index, routes: tabs } }],
    }),
    getCurrentRoute: () => tabs[index]?.state?.routes.at(-1),
    navigate: (_: string, params: { screen: string }) => log.push(`tab ${params.screen}`),
    dispatch: (action: {
      type: string;
      target: string;
      payload: { name?: string; count?: number };
    }) =>
      log.push(`${action.type} ${action.payload.name ?? action.payload.count} on ${action.target}`),
  } as never);
}

describe("a sheet over a thread", () => {
  afterEach(() => {
    native.reportSheetClosed();
    log.length = 0;
  });

  it("closes before a link shows another thread, and only once", () => {
    showing({ chats: [threadRoute("a")] });
    openSheet();
    link("b", "thread-git");
    expect(log).toEqual([
      "close",
      "tab Chats",
      "SHOW_DETAIL Thread on chats",
      "PUSH GitOverview on chats",
    ]);

    showing({ chats: [threadRoute("b")] });
    recordRootNavigationState();
    expect(log.filter((entry) => entry === "close")).toHaveLength(1);
  });

  it("stays for a link to the thread it is over", () => {
    showing({ chats: [threadRoute("a")] });
    openSheet();
    link("a");
    recordRootNavigationState();
    expect(log).toEqual(["tab Chats"]);
  });

  it("closes when the thread goes without a link", () => {
    showing({ chats: [threadRoute("a")] });
    openSheet();
    showing({ chats: [] });
    recordRootNavigationState();
    expect(log).toEqual(["close"]);
  });

  it("closes a native option list too", () => {
    showing({ chats: [threadRoute("a")] });
    void chooseOption("Snooze until", []);
    link("b");
    expect(log[0]).toBe("close");
  });

  it("closes when its page is in the tab a link leaves", () => {
    showing({
      chats: [threadRoute("b")],
      pullRequests: [threadRoute("a"), threadRoute("a", "ThreadAgents")],
      tab: "PullRequests",
    });
    const inspector = {
      isInspectorSheetOpen: () => true,
      hideInspector: () => log.push("hide inspector"),
    } as never;
    registerTabSplitController("PullRequests", inspector);
    link("b");
    unregisterTabSplitController("PullRequests", inspector);
    expect(log).toEqual(["hide inspector", "POP 1 on prs", "tab Chats"]);
  });
});
