import type { CommandId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2RefusalReason } from "@t3tools/contracts/orchestrationV2";
import { msg, type M, part, plural } from "gt-i18n";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { Marked } from "../errors/translatable.ts";
import type { CommandOutboxContents, OutboxKeeping } from "../platform/commandOutboxStore.ts";
import type { CommandOutboxEntry, CommandOutboxFailure } from "../platform/storedAction.ts";
import type { OutboxFailureReason } from "./commandOutbox.ts";
import { type AtomCommand, runAtomCommand } from "./runtime.ts";
import { isMessageEntry } from "./storedMessages.ts";

/** Something stored on the device that will not be sent, shown until the person answers it. */
export interface OutboxNotice {
  readonly id: string;
  readonly title: Marked;
  readonly description: Marked;
  readonly about:
    | { readonly type: "failed"; readonly commandId: CommandId }
    /** The text of a message whose machine was removed. It stays until the person deletes it. */
    | { readonly type: "set-aside"; readonly commandId: CommandId }
    /** These can be deleted, and otherwise stay for a version that can read them. */
    | { readonly type: "unreadable"; readonly ids: ReadonlyArray<string> };
}
export type OutboxNoticeAnswer = "dismiss" | "delete";
export interface ClosedOutboxNotice {
  readonly about: OutboxNotice["about"];
  readonly answer: OutboxNoticeAnswer;
}

export interface OutboxNoticeButton {
  readonly title: Marked;
  readonly style: "default" | "cancel" | "destructive";
  readonly answer: OutboxNoticeAnswer;
}
const GOT_IT: ReadonlyArray<OutboxNoticeButton> = [
  { title: msg("Got it"), style: "default", answer: "dismiss" },
];
const KEEP_OR_DELETE: ReadonlyArray<OutboxNoticeButton> = [
  {
    title: msg({ context: "button, keeps changes stored on this device" })`Keep`,
    style: "cancel",
    answer: "dismiss",
  },
  {
    title: msg({ context: "button, deletes changes stored on this device" })`Delete`,
    style: "destructive",
    answer: "delete",
  },
];
/** The buttons of an alert about the notice. */
export const outboxNoticeButtons = ({ type }: OutboxNotice["about"]) =>
  type === "failed" ? GOT_IT : KEEP_OR_DELETE;

/**
 * The answer that pressing the button at `index` gives. An alert that was never on screen, or that
 * went away by itself, has no such index.
 */
export const outboxNoticeAnswer = (
  about: OutboxNotice["about"],
  index: number,
): OutboxNoticeAnswer | "not-shown" => outboxNoticeButtons(about)[index]?.answer ?? "not-shown";

const REASONS: Record<
  Exclude<OutboxFailureReason, "refused" | OrchestrationV2RefusalReason>,
  Marked
> = {
  "thread-changed": msg("The thread changed in the meantime, so this was not applied."),
  "thread-gone": msg("The thread is no longer in the list."),
  "history-lost": msg("It may already have been applied, so it was not sent again."),
  ended: msg("The snooze ended before it could be sent."),
};
/** By the reason a MearCode server gives. A stock server gives only its own text. */
const REFUSALS: Record<OrchestrationV2RefusalReason, Marked> = {
  "already-answered": msg("It was already answered."),
  expired: msg("The request has expired."),
  "run-ended": msg("The turn it was for has ended."),
  "run-cut-by-restart": msg("A restart interrupted the turn it was for."),
  "run-stopped": msg("The turn it was for was stopped."),
  "run-not-known": msg("The environment does not know the turn it was for."),
  moved: msg("The thread has moved to another environment."),
  "not-allowed": msg("This connection does not allow it."),
  "mode-changed": msg("The thread’s mode was changed in the meantime."),
  "stopped-or-held": msg("The thread was stopped or held in the meantime."),
  withdrawn: msg("It was taken back before it arrived."),
};
const REFUSED = msg("The environment refused it.");

/** Why a stored action was not sent, for the person. */
export const outboxFailureText = ({ reason, detail }: CommandOutboxFailure): Marked =>
  Object.entries({ ...REFUSALS, ...REASONS }).find(([known]) => known === reason)?.[1] ??
  detail ??
  REFUSED;

const titleOf = ({ action, shown }: CommandOutboxEntry): Marked => {
  const thread = shown.title;
  if (action.type === "settle") {
    return thread === undefined
      ? msg("A thread was not settled")
      : msg`“${{ thread }}” was not settled`;
  }
  if (action.type === "snooze") {
    return thread === undefined
      ? msg("A thread was not snoozed")
      : msg`“${{ thread }}” was not snoozed`;
  }
  return msg("A stored action was not sent");
};

export const outboxNotices = ({
  entries,
  unreadable,
}: CommandOutboxContents): ReadonlyArray<OutboxNotice> => {
  // Once kept, they are mentioned again only beside a new one.
  const ids = unreadable.every(({ kept }) => kept) ? [] : unreadable.map(({ id }) => id);
  const count = ids.length;
  return [
    ...entries.flatMap(({ commandId, action, shown, setAside }) =>
      setAside === undefined || setAside.account !== undefined || !("text" in action)
        ? []
        : [
            {
              id: commandId,
              title: setAside.draft
                ? msg`Unsent text for ${{ machine: setAside.machine }}, which was removed`
                : msg`A message for “${{ thread: shown.title ?? setAside.machine }}” was not sent, because ${{ machine: setAside.machine }} was removed`,
              description: action.text,
              about: { type: "set-aside" as const, commandId },
            },
          ],
    ),
    ...entries.flatMap((entry) =>
      // A message is shown where it was written. Answering a notice would delete its text.
      entry.state !== "failed" ||
      entry.failure === undefined ||
      entry.local !== undefined ||
      entry.setAside !== undefined ||
      isMessageEntry(entry)
        ? []
        : [
            {
              id: entry.commandId,
              title: titleOf(entry),
              description: outboxFailureText(entry.failure),
              about: { type: "failed" as const, commandId: entry.commandId },
            },
          ],
    ),
    ...(count === 0
      ? []
      : [
          {
            id: `unreadable:${JSON.stringify(ids)}`,
            title: msg("Some stored changes cannot be read"),
            description: msg`${plural({ count }, { one: part`This version cannot read ${{ count }} change stored on this device, so it was not sent. A later version may be able to.`, other: part`This version cannot read ${{ count }} changes stored on this device, so they were not sent. A later version may be able to.` })}`,
            about: { type: "unreadable" as const, ids },
          },
        ]),
  ];
};

const NAMED_TEXTS = 3;
const NAMED_LENGTH = 60;
/** What the question before a removal says of unsent text, or null when there is none. */
export const unsentRemovalNote = (texts: ReadonlyArray<string>, resolve: M): string | null => {
  const count = texts.length;
  if (count === 0) return null;
  const names = texts.slice(0, NAMED_TEXTS).map((text) => {
    const line = text.trim().split("\n")[0] ?? "";
    return `“${line.length > NAMED_LENGTH ? `${line.slice(0, NAMED_LENGTH)}…` : line}”`;
  });
  return [
    resolve(
      msg`${plural({ count }, { one: part`You have ${{ count }} unsent text for it. The text stays on this device, without its attachments:`, other: part`You have ${{ count }} unsent texts for it. They stay on this device, without their attachments:` })}`,
    ),
    ...names,
    ...(count > NAMED_TEXTS ? ["…"] : []),
  ].join("\n");
};

/** What a row shows for a change that waits: whether the device is sure to keep it. */
export const waitingChangeLabel = (keeping: OutboxKeeping): Marked => {
  switch (keeping) {
    case "kept":
      return msg({ context: "thread waiting to sync with its environment" })`Pending`;
    case "may-be-removed":
      return msg({
        context: "change waiting to sync, the device may delete it first",
      })`May be lost`;
    case "until-closed":
      return msg({ context: "change waiting to sync, lost when the page closes" })`Not saved`;
  }
};

/** The same with the explanation, for a row that has a tooltip. */
export const waitingChangeText = (
  keeping: OutboxKeeping,
  resolve: M,
): { readonly label: string; readonly detail: string } => ({
  label: resolve(waitingChangeLabel(keeping)),
  detail: resolve(WAITING_DETAILS[keeping]),
});
const WAITING_DETAILS: Record<OutboxKeeping, Marked> = {
  kept: msg("Waiting to sync with its environment"),
  "may-be-removed": msg(
    "Waiting to sync with its environment. This device may delete the change before that, and a private window does when it closes.",
  ),
  "until-closed": msg(
    "Waiting to sync with its environment. This browser saves nothing, so the change is lost when you close this page.",
  ),
};

/**
 * Shows one notice at a time with `show`, which ends with the person's answer. After "not-shown" the
 * notice is kept, and shown when the app comes to the foreground or the notices change. After
 * "replaced" it is shown again at once, so `show` then has to wait until nothing else is on screen.
 * Returns how to stop.
 */
export function presentOutboxNotices(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly noticesAtom: Atom.Atom<ReadonlyArray<OutboxNotice>>;
  readonly close: AtomCommand<ClosedOutboxNotice, void, unknown>;
  readonly show: (notice: OutboxNotice) => Promise<OutboxNoticeAnswer | "not-shown" | "replaced">;
  readonly onForeground?: (listener: () => void) => () => void;
}): () => void {
  const { registry, noticesAtom } = input;
  const shown = new Set<string>();
  let isShowing = false;
  let isStopped = false;
  const presentNext = async () => {
    if (isShowing) return;
    isShowing = true;
    try {
      while (!isStopped) {
        const notice = registry.get(noticesAtom).find(({ id }) => !shown.has(id));
        if (notice === undefined) return;
        const { id, about } = notice;
        const answer = await input.show(notice).catch(() => "not-shown" as const);
        if (answer === "not-shown") return;
        if (answer === "replaced") continue;
        shown.add(id);
        // One that could not be closed stays stored, and is shown again after the next start.
        await runAtomCommand(registry, input.close, { about, answer }).catch(() => undefined);
      }
    } finally {
      isShowing = false;
    }
  };
  const present = () => void presentNext();
  const unsubscribe = registry.subscribe(noticesAtom, present, { immediate: true });
  const stopForeground = input.onForeground?.(present);
  return () => {
    isStopped = true;
    unsubscribe();
    stopForeground?.();
  };
}
