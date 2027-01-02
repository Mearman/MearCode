import { describe, expect, it, vi } from "vite-plus/test";

import { claimClick, installModifiedNavigation } from "./modifiedNavigation";

/** The platform modifier of whichever machine runs the test. */
const mod = /mac/i.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };

function setup(browser: boolean) {
  const push = vi.fn();
  const history = {
    location: { pathname: "/env/current", search: "" },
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
  const click = (modifiers: object, handler: (event: Event) => void) => {
    const event = Object.assign(new Event("click", { cancelable: true }), {
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      ...modifiers,
    });
    // Node drops `eventPhase` to none after the first listener; a browser keeps it until the end.
    let phase = 2;
    Object.defineProperty(event, "eventPhase", { get: () => phase });
    document.addEventListener("click", handler, { once: true });
    document.dispatchEvent(event);
    phase = 0;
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

  it("takes picking another run on a page as opening it, and not a claimed click", () => {
    const { history, push, openTab, click } = setup(true);
    history.location = { pathname: "/settings", search: "?run=a" };
    click(mod, () => history.push("/settings?run=b"));
    expect(openTab).toHaveBeenCalledExactlyOnceWith("/settings?run=b");

    click(mod, () => history.push("/settings?run=a&view=queue"));
    click(mod, (event) => {
      claimClick(event);
      history.push("/env/other");
    });
    // Both went where they were going: a view of the same run, and a click that selects.
    expect(push).toHaveBeenCalledTimes(2);
    expect(openTab).toHaveBeenCalledTimes(1);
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
