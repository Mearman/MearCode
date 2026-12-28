import { makeRunRecovery } from "@t3tools/client-runtime/state/run-recovery";
import { type AtomCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { MessageId } from "@t3tools/contracts/baseSchemas";

import { randomUUID } from "../platform/native.ts";
import { appAtomRegistry } from "./registry.ts";
import { environmentThreadDetails, threadEnvironment } from "./threads.ts";

const command =
  <W, A, E>(atom: AtomCommand<W, A, E>) =>
  (request: W) =>
    runAtomCommand(appAtomRegistry, atom, request, { reportFailure: false });

/** Retry, provider switch and Stop before a move, for a run that is quiet or has not started. */
export const runRecovery = makeRunRecovery({
  registry: appAtomRegistry,
  projectionAtom: environmentThreadDetails.threadAtom,
  queueAtom: environmentThreadDetails.queueWorkflowAtom,
  interruptTurn: command(threadEnvironment.interruptTurn),
  setRuntimeMode: command(threadEnvironment.setRuntimeMode),
  setInteractionMode: command(threadEnvironment.setInteractionMode),
  startTurn: command(threadEnvironment.startTurn),
  resumeQueue: command(threadEnvironment.resumeThreadQueue),
  retryWorkspacePreparation: command(threadEnvironment.retryWorkspacePreparation),
  newMessageId: () => MessageId.make(randomUUID()),
  creationSource: "mobile",
});
