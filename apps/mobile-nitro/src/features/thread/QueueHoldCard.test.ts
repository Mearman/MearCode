import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  released: [] as Array<unknown>,
  cancelled: [] as Array<unknown>,
}));

// The native renderer cannot run here, so the card is called once and its elements are read.
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: (initial: unknown) => [initial, () => undefined],
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: (value: unknown) => value }));
vi.mock("nitro-ui-renderer", () => ({ Text: "Text", View: "View" }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  atomCommandFailureMessage: () => "failed",
  isAtomCommandInterrupted: () => false,
  runAtomCommand: async (_registry: unknown, _command: unknown, request: { input: unknown }) => {
    state.cancelled.push(request.input);
    return AsyncResult.success(undefined);
  },
}));
vi.mock("../../i18n/messages.ts", async () => {
  const { mSource } = await import("gt-i18n");
  return { m: mSource, useMessages: () => mSource };
});
vi.mock("../../navigation/rootNavigation.ts", () => ({ openAppLink: vi.fn() }));
vi.mock("../../state/registry.ts", () => ({ appAtomRegistry: {} }));
vi.mock("../../state/server.ts", () => ({
  serverEnvironment: {
    configValueAtom: () => ({
      environment: { capabilities: { queueWaitReasons: true } },
      settings: { providerInstances: {}, projectSettingsOverrides: {} },
    }),
  },
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/threadRun.ts", () => ({
  releaseHold: async (_target: unknown, action: unknown) => {
    state.released.push(action);
    return AsyncResult.success(undefined);
  },
}));
vi.mock("../../state/threads.ts", () => ({
  environmentThreadDetails: {
    quietThreadAtom: () => ({ projection: state.projection }),
    threadOutlineAtom: () => ({ projection: state.projection }),
  },
  environmentThreadShells: { threadShellAtom: () => null },
  threadEnvironment: { cancelQueuedRun: {} },
}));
vi.mock("../../ui/Button.tsx", () => ({ Button: "Button" }));
vi.mock("../../ui/theme.ts", () => ({ useTheme: () => ({}) }));
vi.mock("../../ui/uikit.ts", () => ({ showAlert: vi.fn() }));
vi.mock("./useThreadWorkspace.ts", () => ({ useMissingWorkspace: () => null }));

import { HeldSendNotice, QueueHoldCard } from "./QueueHoldCard.tsx";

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

function setRuns(runs: ReadonlyArray<object>) {
  state.released = [];
  state.cancelled = [];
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
}

interface Shown {
  readonly texts: ReadonlyArray<string>;
  readonly buttons: ReadonlyMap<string, () => void>;
}

function read(node: ReactNode): Shown {
  const texts: Array<string> = [];
  const buttons = new Map<string, () => void>();
  const visit = (child: ReactNode): void => {
    if (Array.isArray(child)) return child.forEach(visit);
    if (typeof child === "string") return void texts.push(child);
    if (!isValidElement<{ children?: ReactNode; label?: string; onPress?: () => void }>(child)) {
      return;
    }
    const { label, onPress, children } = child.props;
    if (label !== undefined && onPress !== undefined) buttons.set(label, onPress);
    visit(children);
  };
  visit(node);
  return { texts, buttons };
}

describe("QueueHoldCard", () => {
  it("says why an idle thread's queue is held and resumes it", async () => {
    setRuns([stopped, held(2), held(3)]);
    const { texts, buttons } = read(QueueHoldCard({ target }));
    expect(texts).toEqual(["Held after Stop · 2 messages waiting"]);
    buttons.get("Resume queue")?.();
    await vi.waitFor(() => expect(state.released).toMatchObject([{ kind: "resume" }]));
  });

  it("offers Retry in place of a resume the server would refuse", () => {
    setRuns([stoppedSetup, held(2)]);
    const { texts, buttons } = read(QueueHoldCard({ target }));
    expect(texts).toContain("The worktree has to be set up first");
    expect([...buttons.keys()]).toEqual(["Retry worktree setup"]);
    buttons.get("Retry worktree setup")?.();
    expect(state.released).toMatchObject([{ kind: "retry_worktree", runId: "run:1" }]);
  });

  it("says how many held messages a send runs and cancels them", async () => {
    setRuns([stopped, held(2), held(3)]);
    const { texts, buttons } = read(HeldSendNotice({ target }));
    expect(texts).toEqual(["Sending also runs 2 held messages"]);
    buttons.get("Cancel held messages")?.();
    await vi.waitFor(() =>
      expect(state.cancelled).toEqual([
        { threadId: "thread", runId: "run:2" },
        { threadId: "thread", runId: "run:3" },
      ]),
    );
  });
});
