import { queueHoldNotice } from "@t3tools/client-runtime/state/queue-hold";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { QueueHoldNoticeLine } from "./QueueHoldLine";

const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const run = (ordinal: number, fields: object) => ({
  id: `run:${ordinal}`,
  ordinal,
  userMessageId: `message:${ordinal}`,
  providerInstanceId: "codex",
  modelSelection: { instanceId: "codex", model: "model" },
  requestedAt: now,
  startedAt: null,
  completedAt: null,
  ...fields,
});
const held = (ordinal: number) =>
  run(ordinal, { status: "queued", queueHeld: true, queueHoldCause: "stopped" });
const stopped = run(1, { status: "interrupted", startedAt: now, completedAt: now });
const stoppedSetup = run(1, {
  status: "interrupted",
  workspacePreparation: { type: "worktree", baseRef: "main" },
});

const config = {
  environment: { capabilities: { queueWaitReasons: true } },
  settings: { providerInstances: {}, projectSettingsOverrides: {} },
} as unknown as ServerConfig;

function renderHold(runs: ReadonlyArray<object>, onPress: () => void) {
  const projection = {
    ...makeThreadProjectionFixture(),
    runs,
  } as unknown as OrchestrationV2ThreadProjection;
  const notice = queueHoldNotice(projection, config, false);
  if (notice === null) throw new Error("The queue is not held");
  return render(
    <QueueHoldNoticeLine notice={notice} canOperateThread disabled={false} onPress={onPress} />,
  );
}

it("says why an idle thread's queue is held, how many messages wait and resumes it", async () => {
  let presses = 0;
  await using _screen = await renderHold([stopped, held(2), held(3)], () => (presses += 1));
  await expect.element(page.getByText("Held after Stop · 2 messages waiting")).toBeVisible();
  await page.getByRole("button", { name: "Resume queue" }).click();
  expect(presses).toBe(1);
});

it("offers Retry in place of a resume the server would refuse", async () => {
  await using _screen = await renderHold([stoppedSetup, held(2)], () => undefined);
  await expect.element(page.getByText("The worktree has to be set up first")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Retry worktree setup" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Resume queue" })).not.toBeInTheDocument();
});
