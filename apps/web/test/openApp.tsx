import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { Profiler, type ProfilerOnRenderCallback } from "react";
import { onTestFinished } from "vite-plus/test";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useWorkspaceLayoutStore } from "~/workspaceLayoutStore";
import { render } from "./render";

type AppRouter = ReturnType<typeof getRouter>;

/**
 * Boots the whole app at `path`, with onboarding done. Install the fake environment first.
 * `beforeRender` gets the loaded router, for a test that watches where the first render goes.
 * `onRender` hears each commit of the app, for a test that counts them.
 */
export async function openApp(
  path: string,
  beforeRender?: (router: AppRouter) => void,
  onRender?: ProfilerOnRenderCallback,
) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  beforeRender?.(router);
  // Most tests have no app stylesheet. A Workspace without a height gives its panes none, and one
  // without the app's rules gives a closed panel as much room as the chat. Under the stylesheet
  // these rules change nothing.
  const style = document.createElement("style");
  style.textContent = `
    [data-workspace-window] { height: 600px }
    [data-workspace] { height: 100% }
    [data-split-id="window"] > [data-panel]:has([data-split-id="chat-column"]) { flex-grow: 100 !important }
  `;
  document.head.append(style);
  // AppRoot brings its own router.
  const app = <AppRoot router={router} />;
  const screen = await render(
    onRender === undefined ? (
      app
    ) : (
      <Profiler id="app" onRender={onRender}>
        {app}
      </Profiler>
    ),
    { router: false },
  );
  let isOpen = true;
  const dispose = async () => {
    if (!isOpen) return;
    isOpen = false;
    style.remove();
    await screen[Symbol.asyncDispose]();
    // The page keeps its window over the tests of a file, and a window keeps the chats it had open.
    useWorkspaceLayoutStore.setState({ layouts: {}, windows: {}, focus: {}, threads: {} });
  };
  // A test that timed out keeps running and has not disposed of its app. That app and the next test's would
  // each save the one layout as their own address has it, without end, and the page would stop answering.
  onTestFinished(dispose);
  return { ...screen, router, [Symbol.asyncDispose]: dispose };
}
