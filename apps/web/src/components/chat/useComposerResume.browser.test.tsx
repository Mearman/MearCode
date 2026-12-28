import { CommandId, EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  startedTurn: null as ReturnType<typeof deferred<unknown>> | null,
  failure: null as Error | null,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => async (value: { readonly input: unknown }) => {
    state.startedTurn?.resolve(value.input);
    return state.failure === null
      ? AsyncResult.success(undefined)
      : AsyncResult.failure(Cause.fail(state.failure));
  }) as never,
}));

import { render } from "../../../test/render";
import type { ComposerHandleRef } from "../../composerHandleContext";
import { useComposerResume } from "./useComposerResume";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function setup() {
  const startedTurn = deferred<unknown>();
  state.startedTurn = startedTurn;
  state.failure = null;
  return { startedTurn };
}

const threadA = ThreadId.make("thread:a");
const threadAModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
const threadBModel = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus" };

function composerShowing(selectedModelSelection: typeof threadAModel) {
  return { getSendContext: () => ({ selectedModelSelection }) } as never;
}

function ResumeButton(props: {
  readonly composerRef: ComposerHandleRef;
  readonly persistSettings: () => Promise<AtomCommandResult<void, unknown>>;
  readonly setThreadError?: Parameters<typeof useComposerResume>[0]["setThreadError"];
}) {
  const { onResume } = useComposerResume({
    environmentId: EnvironmentId.make("environment:test"),
    routeThreadKey: "environment:test:thread:a",
    currentRouteThreadKeyRef: { current: "environment:test:thread:a" },
    activeThread: { id: threadA, unreadableFields: ["runtimeMode"] } as never,
    resumableRunId: RunId.make("run:interrupted"),
    hasHeldQueuedRuns: false,
    canResume: true,
    isSendBusy: false,
    isRevertingCheckpoint: false,
    threadDetailLoading: false,
    activeEnvironmentUnavailable: false,
    runtimeMode: "full-access",
    localCheckoutBranchMismatch: null,
    composerRef: props.composerRef,
    persistThreadSettingsForNextTurn: props.persistSettings,
    clearUsageLimitsFor: () => undefined,
    scrollToEnd: () => undefined,
    setThreadError: props.setThreadError ?? (() => undefined),
  });
  return (
    <button type="button" onClick={() => void onResume()}>
      Resume
    </button>
  );
}

it("continues on the resumed thread's model after the composer moves to another thread", async () => {
  const { startedTurn } = setup();
  const settingsPersisted = deferred<AtomCommandResult<void, unknown>>();
  // ChatView keeps one composer across thread routes, so its ref follows navigation.
  const composerRef: ComposerHandleRef = { current: composerShowing(threadAModel) };
  await using screen = await render(
    <ResumeButton composerRef={composerRef} persistSettings={() => settingsPersisted.promise} />,
  );

  await screen.getByRole("button", { name: "Resume" }).click();
  composerRef.current = composerShowing(threadBModel);
  settingsPersisted.resolve(AsyncResult.success(undefined));

  expect(await startedTurn.promise).toMatchObject({
    threadId: threadA,
    manualContinuationOfRunId: "run:interrupted",
    modelSelection: threadAModel,
  });
});

it("says why an unreadable thread does not resume, only while it stays unreadable", async () => {
  setup();
  state.failure = new OrchestrationV2DispatchCommandError({
    commandId: CommandId.make("resume"),
    commandType: "message.dispatch",
    message: "This version cannot read some settings of this thread. Set them again: tools.",
    reason: "unreadable-settings",
  });
  const setThreadError = vi.fn();
  await using screen = await render(
    <ResumeButton
      composerRef={{ current: composerShowing(threadAModel) }}
      persistSettings={async () => AsyncResult.success(undefined)}
      setThreadError={setThreadError}
    />,
  );
  await screen.getByRole("button", { name: "Resume" }).click();
  await vi.waitFor(() =>
    expect(setThreadError).toHaveBeenLastCalledWith(
      threadA,
      "Some settings of this thread cannot be read",
      { whileUnreadable: true },
    ),
  );
});
