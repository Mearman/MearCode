import type { OutboxNotice } from "@t3tools/client-runtime/state/outbox-notices";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";

const { closed } = vi.hoisted(() => ({ closed: [] as Array<unknown> }));
vi.mock("../state/threads", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const Effect = await import("effect/Effect");
  const { CommandId } = await import("@t3tools/contracts/baseSchemas");
  const outboxNoticesAtom = Atom.make<ReadonlyArray<OutboxNotice>>([
    {
      id: "settle",
      title: "It was not settled",
      description: "The thread changed.",
      about: { type: "failed", commandId: CommandId.make("settle") },
    },
    {
      id: "unreadable",
      title: "It cannot be read",
      description: "It was not sent.",
      about: { type: "unreadable", ids: ["x"] },
    },
  ]);
  const closeOutboxNotice = {
    label: "close",
    run: (_registry: unknown, notice: unknown) =>
      Effect.sync(() => {
        closed.push(notice);
      }),
  };
  return { threadEnvironment: { outboxNoticesAtom, closeOutboxNotice } };
});

import { OutboxNoticeToasts } from "./OutboxNoticeToasts";
import { ToastProvider } from "./ui/toast";

it("shows each notice once after a remount, and closes only what was answered", async () => {
  const ui = (key: string) => (
    <ToastProvider>
      <OutboxNoticeToasts key={key} />
    </ToastProvider>
  );
  await using screen = await render(ui("one"), { router: "/" });
  await expect.element(page.getByText("It was not settled")).toBeInTheDocument();
  await screen.rerender(ui("two"));
  await vi.waitFor(() => {
    expect(page.getByText("It was not settled").elements()).toHaveLength(1);
    expect(page.getByText("It cannot be read").elements()).toHaveLength(1);
  });
  expect(closed).toEqual([]);

  await page.getByRole("button", { name: "Delete" }).click();
  await vi.waitFor(() =>
    expect(closed).toEqual([{ about: { type: "unreadable", ids: ["x"] }, answer: "delete" }]),
  );
});
