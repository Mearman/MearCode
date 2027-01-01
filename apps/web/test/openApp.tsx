import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { Profiler, type ProfilerOnRenderCallback } from "react";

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
  return {
    ...screen,
    router,
    async [Symbol.asyncDispose]() {
      style.remove();
      await screen[Symbol.asyncDispose]();
      // The page keeps its window over the tests of a file, and a window keeps the chats it had open.
      useWorkspaceLayoutStore.setState({ layouts: {}, windows: {}, focus: {}, threads: {} });
    },
  };
}
