import { describe, expect, it } from "@effect/vitest";

import { createPresentedOverThread } from "./presentedOverThread.ts";

function setup(thread: string | null) {
  const log: string[] = [];
  const presented = createPresentedOverThread({
    close: () => log.push("close"),
    closeMenus: () => log.push("close menus"),
  });
  presented.readShownThreadWith(() => thread);
  presented.showing(thread);
  log.length = 0;
  return { presented, log };
}

describe("createPresentedOverThread", () => {
  it("closes what was opened over another thread, once", () => {
    const { presented, log } = setup("a");
    presented.opened();
    presented.showing("a");
    expect(log).toEqual([]);
    presented.showing("b");
    presented.showing("b");
    expect(log).toEqual(["close menus", "close"]);
  });

  it("closes when no thread is shown any more", () => {
    const { presented, log } = setup("a");
    presented.opened();
    presented.showing(null);
    expect(log).toEqual(["close menus", "close"]);
  });

  it("closes a question until it is answered", async () => {
    const { presented, log } = setup("a");
    void presented.untilAnswered(new Promise(() => {}));
    presented.showing("b");
    expect(log).toEqual(["close menus", "close"]);

    const answered = setup("a");
    await answered.presented.untilAnswered(Promise.resolve(0));
    answered.presented.showing("b");
    expect(answered.log).toEqual(["close menus"]);
  });
});
