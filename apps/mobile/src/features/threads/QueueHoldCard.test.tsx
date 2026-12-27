import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  sent: [] as Array<readonly [string, unknown]>,
}));

type ButtonProps = { label: string; disabled?: boolean; onPress: () => void };

vi.mock("@effect/atom-react", () => ({ useAtomValue: (value: unknown) => value }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, disabled, onPress }: ButtonProps) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "uuid" }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { get: () => new Map() } }));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: () => null,
  useEnvironmentServerConfig: () => ({
    environment: { capabilities: { queueWaitReasons: true } },
    settings: { providerInstances: {}, projectSettingsOverrides: {} },
  }),
}));
vi.mock("../../state/server", () => ({ environmentServerConfigsAtom: {} }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: {
    quietThreadAtom: () => ({ projection: state.projection }),
    threadOutlineAtom: () => ({ projection: state.projection }),
  },
  threadEnvironment: {
    resumeThreadQueue: "resume",
    retryWorkspacePreparation: "retry",
    cancelQueuedRun: "cancel",
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) => async (request: { readonly input: unknown }) => {
    state.sent.push([command, request.input]);
    return AsyncResult.success(undefined);
  },
}));
vi.mock("../../state/use-composer-drafts", () => ({ useComposerDraftSettings: () => ({}) }));
vi.mock("../agent-awareness/remoteRegistration", () => ({
  armAgentAwarenessLiveActivityForLocalWork: vi.fn(),
}));
vi.mock("./useThreadWorkspace", () => ({ useMissingWorkspace: () => null }));

import { HeldSendNotice, QueueHoldCard } from "./QueueHoldCard";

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

const target = { environmentId: "environment" as never, threadId: "thread" as never };

async function show(runs: ReadonlyArray<object>, element: ReactNode) {
  state.sent = [];
  state.projection = {
    thread: {
      id: "thread",
      projectId: "project",
      archivedAt: null,
      deletedAt: null,
      worktreePath: null,
    },
    runs,
    messages: [],
    turnItems: [],
    providerSessions: [],
    providerThreads: [],
    runtimeRequests: [],
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(() => root.render(element));
  return {
    text: () => container.textContent,
    press: (label: string) =>
      act(async () => {
        const button = [...container.querySelectorAll("button")].find(
          (candidate) => candidate.textContent === label,
        );
        if (button === undefined) throw new Error(`No button "${label}"`);
        button.click();
      }),
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

describe("QueueHoldCard", () => {
  it("says why an idle thread's queue is held and resumes it", async () => {
    using card = await show([stopped, held(2), held(3)], <QueueHoldCard target={target} />);
    expect(card.text()).toContain("Held after Stop · 2 messages waiting");
    await card.press("Resume queue");
    expect(state.sent).toEqual([["resume", { threadId: "thread" }]]);
  });

  it("offers Retry in place of a resume the server would refuse", async () => {
    using card = await show([stoppedSetup, held(2)], <QueueHoldCard target={target} />);
    expect(card.text()).toContain("The worktree has to be set up first");
    expect(card.text()).not.toContain("Resume queue");
    await card.press("Retry worktree setup");
    expect(state.sent).toEqual([["retry", { threadId: "thread", runId: "run:1" }]]);
  });

  it("says how many held messages a send runs and cancels them", async () => {
    using notice = await show([stopped, held(2), held(3)], <HeldSendNotice target={target} />);
    expect(notice.text()).toContain("Sending also runs 2 held messages");
    await notice.press("Cancel held messages");
    expect(state.sent).toEqual([
      ["cancel", { threadId: "thread", runId: "run:2" }],
      ["cancel", { threadId: "thread", runId: "run:3" }],
    ]);
  });
});
