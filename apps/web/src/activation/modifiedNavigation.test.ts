import { describe, expect, it, vi } from "vite-plus/test";

import { installModifiedNavigation } from "./modifiedNavigation";

/** The platform modifier of whichever machine runs the test. */
const mod = /mac/i.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };

function setup(browser: boolean) {
  const push = vi.fn();
  const history = {
    location: { pathname: "/env/current" },
    createHref: (path: string) => (browser ? path : `#${path}`),
    push: push as (path: string) => void,
  };
  const destination = vi.fn();
  const document = new EventTarget();
  const openTab = vi.fn();
  installModifiedNavigation(
    {
      history,
      matchRoutes: (pathname) => {
        const [, environmentId, threadId] = pathname.split("/");
        return environmentId === "env"
          ? [{ routeId: "/_chat/$environmentId/$threadId", params: { environmentId, threadId } }]
          : [{ routeId: "/_chat/settings", params: {} }];
      },
    },
    {
      document,
      location: () => new URL("https://app.test/env/current"),
      browser,
      openTab,
      threadDestination: () => destination,
    },
  );
  /** Runs `handler` while a click with `modifiers` is being dispatched. */
  const click = (modifiers: object, handler: () => void) => {
    const event = Object.assign(new Event("click", { cancelable: true }), {
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      ...modifiers,
    });
    document.addEventListener("click", handler, { once: true });
    document.dispatchEvent(event);
  };
  return { history, push, destination, openTab, click };
}

describe("installModifiedNavigation", () => {
  it("opens a thread a button navigates to in a tab or a split, and stays put", () => {
    const { history, push, destination, click } = setup(true);
    click(mod, () => history.push("/env/other"));
    click({ ...mod, shiftKey: true }, () => history.push("/env/other"));

    expect(destination.mock.calls).toEqual([["background"], ["beside"]]);
    expect(push).not.toHaveBeenCalled();
  });

  it("gives a page its own browser tab, and goes there on the desktop", () => {
    const web = setup(true);
    web.click(mod, () => web.history.push("/settings"));
    expect(web.openTab).toHaveBeenCalledExactlyOnceWith("/settings");
    expect(web.push).not.toHaveBeenCalled();

    const desktop = setup(false);
    desktop.click(mod, () => desktop.history.push("/settings"));
    expect(desktop.push).toHaveBeenCalledExactlyOnceWith("/settings");
    expect(desktop.openTab).not.toHaveBeenCalled();
  });

  it("leaves plain clicks, later navigations and changes within a page alone", () => {
    const { history, push, destination, click } = setup(true);
    click({}, () => history.push("/env/other"));
    click(mod, () => history.push("/env/current?panel=files"));
    click(mod, () => {});
    history.push("/env/other");

    expect(push).toHaveBeenCalledTimes(3);
    expect(destination).not.toHaveBeenCalled();
  });
});
