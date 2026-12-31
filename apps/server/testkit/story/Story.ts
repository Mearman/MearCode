import * as ProviderOps from "./ProviderOps.ts";
import { ProviderEvents } from "./ProviderEvents.ts";
import * as Runner from "./Runner.ts";
import * as Step from "./Step.ts";

export { Thread } from "./ThreadCommands.ts";
export type { StoryOptions, StoryRunner } from "./Runner.ts";
export type { Steps } from "./Step.ts";
export type { StoryProviderConfig } from "./StubAdapter.ts";

export const Story = {
  make: Runner.make,
  when: Step.when,
  whenBeforeEffects: Step.whenBeforeEffects,
  emitBeforeEffects: Step.emitBeforeEffects,
  rejected: Step.rejected,
  diff: Step.diff,
  call: Step.call,
  notCalled: Step.notCalled,
  tag: Step.tag,
  succeed: Step.succeed,
  fail: Step.fail,
  emit: Step.emit,
  projection: Step.projection,
  shell: Step.shell,
  events: Step.events,
  runs: Step.runs,
  absent: Step.absent,
  run: Step.run,
  backUpDatabase: Step.backUpDatabase,
  restoreDatabase: Step.restoreDatabase,
  browserFocus: Step.browserFocus,
  interruptCalls: Step.interruptCalls,
  resumeQueuedRuns: Step.resumeQueuedRuns,
  updateSettings: Step.updateSettings,
  failWrites: Step.failWrites,
  changeModeUnrecorded: Step.changeModeUnrecorded,
  advance: Step.advance,
  reconcile: Step.reconcile,
  runningTurn: Step.runningTurn,
  turnStarts: Step.turnStarts,
  turnInterrupts: Step.turnInterrupts,
};

/** The provider boundary: operation tokens matching any instance, error builders, and events. */
export const Provider = {
  ...Step.anyProvider,
  ...ProviderEvents,
  steerError: ProviderOps.steerError,
  rollbackError: ProviderOps.rollbackError,
  steerDeclined: ProviderOps.steerDeclined,
  startError: ProviderOps.startError,
  openSessionError: ProviderOps.openSessionError,
  ensureThreadError: ProviderOps.ensureThreadError,
  interruptError: ProviderOps.interruptError,
  forkError: ProviderOps.forkError,
};
