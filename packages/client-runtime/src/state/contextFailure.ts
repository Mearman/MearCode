import type { RunId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_FAILURE_KINDS,
  type OrchestrationV2ProviderFailure,
  type ProviderFailureKind,
} from "@t3tools/contracts/orchestrationV2";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import * as Atom from "effect/reactivity/Atom";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { ThreadStructure } from "./models.ts";

/** The failure's kind, or null without one and for one this build does not know. */
export const providerFailureKind = (
  failure: Pick<OrchestrationV2ProviderFailure, "kind"> | null | undefined,
): ProviderFailureKind | null =>
  PROVIDER_FAILURE_KINDS.find((known) => known === failure?.kind) ?? null;

/** Notices the person closed, by the run they are about. */
export const dismissedContextFailuresAtom = Atom.make<ReadonlySet<RunId>>(new Set<RunId>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("context-failure:dismissed"),
);

export interface ContextFailure {
  readonly runId: RunId;
  readonly kind: Exclude<ProviderFailureKind, "nothing_to_compact">;
  /** A question or approval waits, and a message now would not start a turn. */
  readonly requestPending: boolean;
}

/** That the thread's newest run failed on the size of its context, or on compacting it. */
export function selectContextFailure(
  projection: Pick<ThreadStructure, "runs" | "turnItems" | "runtimeRequests"> | null,
): ContextFailure | null {
  const run = projection === null ? null : latestExecutedRun(projection.runs);
  if (projection === null || run === null) return null;
  const kind = providerFailureKind(latestRootProviderFailure(run, projection.turnItems));
  return kind === null || kind === "nothing_to_compact"
    ? null
    : {
        runId: run.id,
        kind,
        requestPending: projection.runtimeRequests.some((request) => request.status === "pending"),
      };
}

export function presentContextFailure(
  { kind }: Pick<ContextFailure, "kind">,
  { canCompact }: Pick<ContextFailureChoices, "canCompact">,
  resolve: M = mSource,
): { readonly title: string; readonly description: string } {
  if (kind !== "compaction_failed") {
    return {
      title: resolve(msg("The conversation is too large for the model")),
      description: canCompact
        ? resolve(
            msg(
              "Compact it, or go on without the earlier messages. Sending again fails the same way.",
            ),
          )
        : resolve(msg("Go on without the earlier messages. Sending again fails the same way.")),
    };
  }
  return {
    title: resolve(msg("The conversation could not be compacted")),
    description: canCompact
      ? resolve(msg("Try again, or go on without the earlier messages. Nothing was removed."))
      : resolve(msg("Go on without the earlier messages. Nothing was removed.")),
  };
}

export interface ContextFailureChoices {
  readonly canCompact: boolean;
  /** Arm a new provider session for the next message, as `/clear` does. */
  readonly canStartFresh: boolean;
  readonly canStartThread: boolean;
}

/** The ways out that can work now, so a notice offers no other. */
export function contextFailureChoices(input: {
  readonly failure: ContextFailure | null;
  readonly slashCommands: ReadonlyArray<{ readonly name: string }> | undefined;
  /** The server can start a fresh session in the same thread. */
  readonly freshContext: boolean;
  /** This client may start turns on the machine. */
  readonly canOperate: boolean;
}): ContextFailureChoices {
  const canSend = input.failure !== null && input.canOperate && !input.failure.requestPending;
  return {
    canCompact:
      canSend &&
      input.failure?.kind !== "request_too_large" &&
      input.slashCommands?.some((command) => command.name === "compact") === true,
    canStartFresh: canSend && input.freshContext,
    canStartThread: input.failure !== null && input.canOperate,
  };
}
