import type { OutboxNotice } from "@t3tools/client-runtime/state/outbox-notices";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const app = vi.hoisted(() => ({
  answers: [] as Array<number>,
  alerts: 0,
  closed: [] as Array<unknown>,
  setState: (_state: string) => {},
}));
vi.mock("../../ui/uikit.ts", () => ({
  showAlert: async () => {
    app.alerts += 1;
    return app.answers.shift() ?? 0;
  },
}));
vi.mock("../../platform/deviceSignals.ts", () => ({
  onAppStateChange: (listener: (state: string) => void) => {
    app.setState = listener;
    return () => {};
  },
}));
vi.mock("../../state/threads.ts", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const Effect = await import("effect/Effect");
  const outboxNoticesAtom = Atom.make<ReadonlyArray<OutboxNotice>>([
    {
      id: "x",
      title: "Title",
      description: "Description",
      about: { type: "unreadable", ids: ["x"] },
    },
  ]);
  const closeOutboxNotice = {
    label: "close",
    run: (_registry: unknown, notice: unknown) =>
      Effect.sync(() => {
        app.closed.push(notice);
      }),
  };
  return { threadEnvironment: { outboxNoticesAtom, closeOutboxNotice } };
});

import { installOutboxNotice } from "./outboxNotice.ts";

beforeEach(() => {
  app.alerts = 0;
  app.closed = [];
});

it("closes nothing while there is no screen to show it on, and asks again in the foreground", async () => {
  app.answers = [-1, 1];
  const stop = installOutboxNotice();
  await vi.waitFor(() => expect(app.alerts).toBe(1));
  app.setState("background");
  expect(app.closed).toEqual([]);
  await vi.waitFor(() => {
    app.setState("active");
    expect(app.closed).toEqual([{ about: { type: "unreadable", ids: ["x"] }, answer: "delete" }]);
  });
  expect(app.alerts).toBe(2);
  stop();
});
