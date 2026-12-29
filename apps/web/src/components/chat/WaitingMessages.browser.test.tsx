import type { CommandOutboxEntry } from "@t3tools/client-runtime/platform";
import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { WaitingMessageList } from "./WaitingMessages";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("thread");
const entry = (id: string, more: Partial<CommandOutboxEntry> = {}): CommandOutboxEntry => ({
  commandId: CommandId.make(id),
  environmentId,
  threadId,
  action: {
    type: "message",
    messageId: MessageId.make(id),
    text: `Text of ${id}`,
    attachments: [],
    creationSource: "web",
  },
  queuedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
  shown: { thread: null, latestRunId: null },
  state: "waiting",
  cursors: [],
  ...more,
});

it("says what waits and why a message was not sent, and offers what can be done", async () => {
  const pressed: Array<string> = [];
  const press = (what: string) => (id: string) => pressed.push(`${what} ${id}`);
  await using _screen = await render(
    <WaitingMessageList
      entries={[
        entry("one", { state: "failed", failure: { reason: "stopped-or-held" } }),
        entry("two"),
        entry("three", { state: "attempted" }),
      ]}
      keeping="kept"
      canRestore
      canSetBack={({ commandId }) => commandId === "one"}
      onSetBack={({ commandId }) => press("back")(commandId)}
      onSendAnyway={press("anyway")}
      onSendTheRest={press("rest")}
      onRestore={press("restore")}
    />,
  );
  await expect
    .element(page.getByText("The thread was stopped or held in the meantime."))
    .toBeVisible();
  await expect.element(page.getByText("Waiting on this device")).toBeVisible();
  // The server may have it, so it can be neither taken back nor sent again.
  await expect.element(page.getByText("Checking whether it arrived")).toBeVisible();
  expect(page.getByRole("button", { name: "Put back in the composer" }).elements()).toHaveLength(2);

  await page.getByRole("button", { name: "Set the mode back" }).click();
  await page.getByRole("button", { name: "Send anyway" }).click();
  await page.getByRole("button", { name: "Send the ones after it" }).click();
  await page.getByRole("button", { name: "Put back in the composer" }).last().click();
  expect(pressed).toEqual(["back one", "anyway one", "rest one", "restore two"]);
});
