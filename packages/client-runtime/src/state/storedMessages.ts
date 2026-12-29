import type { CommandId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2SeenThread,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import type {
  CommandOutboxEntries,
  CommandOutboxEntry,
  MessageAction,
  StoredActionOf,
} from "../platform/storedAction.ts";

type MessageEntry = CommandOutboxEntry & {
  readonly action: MessageAction | StoredActionOf<"compact">;
};

/** Whether this outbox delivers the entry as a message. One with `local` is its app's to send. */
export const isMessageEntry = (entry: CommandOutboxEntry): entry is MessageEntry =>
  entry.local === undefined &&
  entry.setAside === undefined &&
  (entry.action.type === "message" ||
    entry.action.type === "queued-message" ||
    entry.action.type === "steer" ||
    entry.action.type === "restart" ||
    entry.action.type === "compact");

/**
 * Whether an earlier message of the thread keeps this one waiting. One that failed does until the
 * person lets the rest go: the later ones were usually written assuming it.
 */
export const waitsBehindAnother = (entries: CommandOutboxEntries, entry: CommandOutboxEntry) => {
  for (const other of entries) {
    if (other.commandId === entry.commandId) return false;
    if (
      other.environmentId === entry.environmentId &&
      other.threadId === entry.threadId &&
      isMessageEntry(other) &&
      !(other.state === "failed" && other.letsPass === true)
    ) {
      return true;
    }
  }
  return false;
};

export const isOnThread = (thread: ScopedThreadRef) => (entry: CommandOutboxEntry) =>
  entry.environmentId === thread.environmentId && entry.threadId === thread.threadId;

/** What the person sees of the thread as they write, with the commands of this device for it. */
export const seenThread = (
  row: OrchestrationV2ThreadShell,
  ownCommandIds: ReadonlyArray<CommandId>,
): OrchestrationV2SeenThread => {
  const { holdCauses = [], ...changes } = row.sendState ?? {};
  return {
    ...changes,
    runtimeMode: row.runtimeMode,
    interactionMode: row.interactionMode,
    latestRunId: row.activeRunId ?? row.latestRunId,
    holdCauses,
    ownCommandIds,
  };
};

const latestRunOf = (row: OrchestrationV2ThreadShell) => ({
  requestedAt: row.latestRunRequestedAt ?? null,
  stopRequested: row.latestRunStopRequested === true,
});

/** What an entry keeps of the thread besides what is sent, for a server that compares nothing. */
export const shownForMessage = (
  row: OrchestrationV2ThreadShell,
  ahead: CommandOutboxEntries,
): CommandOutboxEntry["shown"] => {
  const actions = ahead.flatMap((entry) =>
    isMessageEntry(entry) && entry.action.type !== "compact" ? [entry.action] : [],
  );
  return {
    thread: null,
    latestRunId: row.activeRunId ?? row.latestRunId,
    title: row.title,
    ...(ahead.length === 0 && row.itemCount === 0 && row.latestRunId === null
      ? { isEmpty: true as const }
      : {}),
    run: latestRunOf(row),
    modesAhead: {
      runtimeModes: actions.flatMap(({ runtimeMode }) => runtimeMode ?? []),
      interactionModes: actions.flatMap(({ interactionMode }) => interactionMode ?? []),
    },
  };
};

const sameTime = (a: DateTime.Utc | null, b: DateTime.Utc | null) =>
  a === null || b === null ? a === b : DateTime.toEpochMillis(a) === DateTime.toEpochMillis(b);

/** Whether the run that the thread shows is the one that was shown, and not another of its id. */
const isShownRun = (
  row: OrchestrationV2ThreadShell,
  { shown }: Pick<CommandOutboxEntry, "shown">,
) =>
  (row.activeRunId ?? row.latestRunId) === shown.latestRunId &&
  sameTime(row.latestRunRequestedAt ?? null, shown.run?.requestedAt ?? null);

/**
 * Why the person has to be asked before an entry that waited goes to a stock server, which compares
 * nothing itself. It names no change, so a mode that was changed and changed back cannot be seen.
 */
export const stockObjection = (
  entry: {
    readonly action: {
      readonly type: string;
      readonly seen?: OrchestrationV2SeenThread;
      readonly runtimeMode?: OrchestrationV2ThreadShell["runtimeMode"];
      readonly interactionMode?: OrchestrationV2ThreadShell["interactionMode"];
    };
    readonly shown: CommandOutboxEntry["shown"];
    readonly confirmed?: true;
  },
  row: OrchestrationV2ThreadShell,
): "mode-changed" | "stopped-or-held" | "run-not-known" | "run-stopped" | undefined => {
  const { action, shown } = entry;
  if (entry.confirmed === true) return undefined;
  if (
    row.latestRunStopRequested === true &&
    !(shown.run?.stopRequested === true && isShownRun(row, entry))
  ) {
    return action.type === "steer" || action.type === "restart" ? "run-stopped" : "stopped-or-held";
  }
  if (action.seen === undefined) return undefined;
  const { runtimeModes = [], interactionModes = [] } = shown.modesAhead ?? {};
  if (
    ![action.seen.runtimeMode, ...runtimeModes].includes(row.runtimeMode) ||
    ![action.seen.interactionMode, ...interactionModes].includes(row.interactionMode)
  ) {
    return "mode-changed";
  }
  if (action.type === "compact") return undefined;
  const { runtimeMode = row.runtimeMode, interactionMode = row.interactionMode } = action;
  // It could undo a change that was made and taken back meanwhile.
  return runtimeMode === row.runtimeMode && interactionMode === row.interactionMode
    ? undefined
    : "mode-changed";
};

/** Whether somebody has used a thread that was empty when its first message was written. */
export const usedSinceShown = (
  { shown }: Pick<CommandOutboxEntry, "shown">,
  row: OrchestrationV2ThreadShell,
) => shown.isEmpty === true && (row.itemCount > 0 || row.latestRunId !== null);

/** The modes to set back after a stock server took them ahead of a message that it then refused. */
export const modesToSetBack = (
  { failure }: Pick<CommandOutboxEntry, "failure">,
  thread: Pick<OrchestrationV2ThreadShell, "runtimeMode" | "interactionMode"> | null,
) => {
  const before = failure?.modesBefore;
  if (before === undefined || thread === null) return undefined;
  const { runtimeMode = thread.runtimeMode, interactionMode = thread.interactionMode } = before;
  if (runtimeMode === thread.runtimeMode && interactionMode === thread.interactionMode) {
    return undefined;
  }
  return {
    ...(runtimeMode === thread.runtimeMode ? {} : { runtimeMode }),
    ...(interactionMode === thread.interactionMode ? {} : { interactionMode }),
  };
};

/** Whether the run that a steer or restart names is still the active one. */
export const targetIsActive = (entry: MessageEntry, row: OrchestrationV2ThreadShell) =>
  (entry.action.type === "steer" || entry.action.type === "restart") &&
  row.activeRunId === entry.action.targetRunId &&
  isShownRun(row, entry);

/** A steer or restart whose run is over by itself, as the ordinary message it becomes. */
export const asQueuedMessage = (
  entry: CommandOutboxEntry,
  commandId: CommandId,
): CommandOutboxEntry => {
  const { action } = entry;
  if (action.type !== "steer" && action.type !== "restart") return entry;
  const { targetRunId: _targetRunId, ...message } = action;
  const { failure: _failure, inFlightUntil: _inFlightUntil, ...rest } = entry;
  return {
    ...rest,
    commandId,
    action: { ...message, type: "queued-message" },
    state: "waiting",
    cursors: [],
  };
};

/** The entries after `oldId` became `newId`, which later messages have to name as this device's. */
export const withRenamedCommand = (
  entries: CommandOutboxEntries,
  oldId: CommandId,
  newId: CommandId,
): CommandOutboxEntries =>
  entries.map((entry) => {
    // The content of an attempted entry never changes.
    if (entry.state !== "waiting" || !isMessageEntry(entry)) return entry;
    const { action } = entry;
    if (action.seen?.ownCommandIds.includes(oldId) !== true) return entry;
    const ownCommandIds = action.seen.ownCommandIds.map((id) => (id === oldId ? newId : id));
    return { ...entry, action: { ...action, seen: { ...action.seen, ownCommandIds } } };
  });

/** The refusals after which a steer or restart goes on as an ordinary message without a question. */
export const endedByItself = (reason: string | undefined) =>
  reason === "run-ended" || reason === "run-cut-by-restart";
