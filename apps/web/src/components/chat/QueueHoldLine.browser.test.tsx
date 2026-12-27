import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  sent: [] as Array<readonly [string, unknown]>,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useQuietThreadProjection: (() => ({ projection: state.projection })) as never,
  useServerConfigs: (() =>
    new Map([
      [
        "environment:test",
        {
          environment: { capabilities: { queueWaitReasons: true } },
          settings: { providerInstances: {}, projectSettingsOverrides: {} },
        },
      ],
    ])) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: ((command: { readonly label: string }) =>
    async (request: { readonly input: unknown }) => {
      state.sent.push([command.label, request.input]);
      return AsyncResult.success(undefined);
    }) as never,
}));

import { threadEnvironment } from "../../state/threads";
import { render } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { QueueHoldLine } from "./QueueHoldLine";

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

function renderHold(runs: ReadonlyArray<object>) {
  state.sent = [];
  state.projection = {
    ...makeThreadProjectionFixture(),
    runs,
  } as unknown as OrchestrationV2ThreadProjection;
  return render(
    <QueueHoldLine
      environmentId={"environment:test" as never}
      threadId={"thread:test" as never}
      canOperateThread
      disabled={false}
      workspaceMissing={false}
      onContinueThread={async () => undefined}
    />,
  );
}

it("says why an idle thread's queue is held and resumes it", async () => {
  await using _screen = await renderHold([stopped, held(2), held(3)]);
  await expect.element(page.getByText("Held after Stop · 2 messages waiting")).toBeVisible();
  await page.getByRole("button", { name: "Resume queue" }).click();
  expect(state.sent).toEqual([
    [threadEnvironment.resumeThreadQueue.label, { threadId: "thread:test" }],
  ]);
});

it("offers Retry in place of a resume the server would refuse", async () => {
  await using _screen = await renderHold([stoppedSetup, held(2)]);
  await expect.element(page.getByText("The worktree has to be set up first")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Resume queue" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Retry worktree setup" }).click();
  expect(state.sent).toEqual([
    [
      threadEnvironment.retryWorkspacePreparation.label,
      { threadId: "thread:test", runId: "run:1" },
    ],
  ]);
});
