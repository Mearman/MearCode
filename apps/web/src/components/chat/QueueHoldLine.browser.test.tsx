import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { HeldProviderSettings } from "@t3tools/client-runtime/state/queue-hold";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { environmentThreadDetails } from "../../state/threads";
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
const held = (ordinal: number, queueHoldCause = "stopped") =>
  run(ordinal, { status: "queued", queueHeld: true, queueHoldCause });
const stopped = run(1, { status: "interrupted", startedAt: now, completedAt: now });
const stoppedSetup = run(1, {
  status: "interrupted",
  workspacePreparation: { type: "worktree", baseRef: "main" },
});
const environmentId = EnvironmentId.make("environment:test");
const fixture = makeThreadProjectionFixture();
const threadId = fixture.thread.id;

/** The client's own thread state, holding a thread with these runs, and its server's config. */
function heldThread(runs: ReadonlyArray<object>) {
  const projection = { ...fixture, runs } as unknown as OrchestrationV2ThreadProjection;
  const config = {
    environment: { capabilities: { queueWaitReasons: true } },
    settings: {
      providerInstances: {},
      projectSettingsOverrides: {
        [fixture.thread.projectId]: { providerInstances: { disabled: { enabled: false } } },
      },
    },
  } as unknown as ServerConfig;
  const threadAtom = environmentThreadDetails.quietThreadAtom(
    scopeThreadRef(environmentId, threadId),
  );
  const registry = AtomRegistry.make({
    initialValues: [Atom.initialValue(threadAtom, { environmentId, projection })],
  });
  // An atom that nothing has mounted drops its seeded value.
  registry.mount(threadAtom);
  return { registry, config, [Symbol.dispose]: () => registry.dispose() };
}

function renderHold(
  { registry, config }: ReturnType<typeof heldThread>,
  onOpenProviderSettings: (settings: HeldProviderSettings) => void = () => undefined,
  width?: number,
) {
  return render(
    <RegistryContext.Provider value={registry}>
      <div style={{ width }}>
        <QueueHoldLine
          environmentId={environmentId}
          threadId={threadId}
          serverConfig={config}
          canOperateThread
          disabled={false}
          workspaceMissing={false}
          onContinueThread={async () => undefined}
          onOpenProviderSettings={onOpenProviderSettings}
        />
      </div>
    </RegistryContext.Provider>,
  );
}

it("says why an idle thread's queue is held, how many messages wait and offers to resume", async () => {
  using thread = heldThread([stopped, held(2), held(3)]);
  await using _screen = await renderHold(thread);
  await expect.element(page.getByText("Held after Stop · 2 messages waiting")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Resume queue" })).toBeEnabled();
});

it("offers Retry in place of a resume the server would refuse", async () => {
  using thread = heldThread([stoppedSetup, held(2, "restart")]);
  await using _screen = await renderHold(thread);
  // The reason and the hint are one line of text.
  await expect
    .element(page.getByText("Held after a restart · 1 message waiting", { exact: false }))
    .toBeVisible();
  await expect.element(page.getByText("The worktree has to be set up first")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Retry worktree setup" })).toBeEnabled();
  await expect.element(page.getByRole("button", { name: "Resume queue" })).not.toBeInTheDocument();
});

it.each([
  { place: "a phone", width: 390 },
  { place: "a chat beside an open panel", width: 480 },
])("shows all of its text in $place", async ({ width }) => {
  const modelSelection = { instanceId: "disabled", model: "model" };
  using thread = heldThread([stopped, { ...held(2, "provider_disabled"), modelSelection }]);
  await using screen = await renderHold(thread, undefined, width);
  const line = screen.getByText("1 message waiting", { exact: false });
  await expect.element(line).toBeVisible();
  await expect.element(screen.getByText(/Enable the provider/)).toBeVisible();
  const text = line.element();
  expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth);
});

it("opens the project's own settings for a provider that the project turned off", async () => {
  const opened: Array<HeldProviderSettings> = [];
  const modelSelection = { instanceId: "disabled", model: "model" };
  using thread = heldThread([stopped, { ...held(2, "provider_disabled"), modelSelection }]);
  await using _screen = await renderHold(thread, (settings) => opened.push(settings));
  await page.getByRole("button", { name: "Open provider settings" }).click();
  expect(opened).toEqual([
    { environmentId, instanceId: "disabled", projectId: fixture.thread.projectId },
  ]);
});
