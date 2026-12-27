import type {
  ClosedOutboxNotice,
  OutboxNotice,
} from "@t3tools/client-runtime/state/outbox-notices";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { OutboxNoticeToastList } from "./OutboxNoticeToasts";
import { ToastProvider } from "./ui/toast";

const notices: ReadonlyArray<OutboxNotice> = [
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
];

it("shows each notice once after a remount, and closes only what was answered", async () => {
  const closed: Array<ClosedOutboxNotice> = [];
  const onAnswer = (notice: ClosedOutboxNotice) => closed.push(notice);
  const ui = (key: string) => (
    <ToastProvider>
      <OutboxNoticeToastList key={key} notices={notices} onAnswer={onAnswer} />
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
