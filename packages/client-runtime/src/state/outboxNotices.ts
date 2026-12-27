import type { CommandId } from "@t3tools/contracts/baseSchemas";
import { msg, type M, part, plural } from "gt-i18n";
import * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { Marked } from "../errors/translatable.ts";
import type { CommandOutboxContents, OutboxKeeping } from "../platform/commandOutboxStore.ts";
import type { CommandOutboxEntry, CommandOutboxFailure } from "../platform/storedAction.ts";
import type { OutboxFailureReason } from "./commandOutbox.ts";
import type { AtomCommand } from "./runtime.ts";

/** Something stored on the device that will not be sent, shown until the person dismisses it. */
export interface OutboxNotice {
  readonly id: string;
  readonly title: Marked;
  readonly description: Marked;
  /** What to discard when it is dismissed. Absent for entries that stay because nobody can read them. */
  readonly commandId?: CommandId;
}

const REASONS: Record<Exclude<OutboxFailureReason, "refused">, Marked> = {
  "thread-changed": msg("The thread changed in the meantime, so this was not applied."),
  "thread-gone": msg("The thread is no longer there."),
  "history-lost": msg(
    "The environment may have been restored from a backup, so this was not sent again.",
  ),
  ended: msg("The snooze ended before it could be sent."),
};
const REFUSED = msg("The environment refused it.");

const reasonText = ({ reason, detail }: CommandOutboxFailure): Marked =>
  detail ??
  Object.entries(REASONS).find(([known]) => known === reason)?.[1] ??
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
  const count = unreadable.length;
  return [
    ...entries.flatMap((entry) =>
      entry.failure === undefined
        ? []
        : [
            {
              id: entry.commandId,
              commandId: entry.commandId,
              title: titleOf(entry),
              description: reasonText(entry.failure),
            },
          ],
    ),
    ...(count === 0
      ? []
      : [
          {
            id: "unreadable",
            title: msg("Some stored changes cannot be read"),
            description: msg`${plural({ count }, { one: part`This version cannot read ${{ count }} change stored on this device. It is kept and was not sent.`, other: part`This version cannot read ${{ count }} changes stored on this device. They are kept and were not sent.` })}`,
          },
        ]),
  ];
};

/** How a row says that its thread has a change waiting on the device. */
export const waitingChangeText = (
  keeping: OutboxKeeping,
  resolve: M,
): { readonly label: string; readonly detail: string } => {
  switch (keeping) {
    case "kept":
      return {
        label: resolve(msg({ context: "thread waiting to sync with its environment" })`Pending`),
        detail: resolve(msg("Waiting to sync with its environment")),
      };
    case "may-be-removed":
      return {
        label: resolve(msg({ context: "thread waiting to sync with its environment" })`Pending`),
        detail: resolve(
          msg(
            "Waiting to sync with its environment. This device may delete the change before that, and a private window does when it closes.",
          ),
        ),
      };
    case "until-closed":
      return {
        label: resolve(
          msg({ context: "change waiting to sync, lost when the page closes" })`Not saved`,
        ),
        detail: resolve(
          msg(
            "Waiting to sync with its environment. This browser saves nothing, so the change is lost when you close this page.",
          ),
        ),
      };
  }
};

/**
 * Shows one notice at a time with `show`, which ends when the person has dismissed it. One that
 * stays stored is shown once until the app starts again. Returns how to stop.
 */
export function presentOutboxNotices(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly noticesAtom: Atom.Atom<ReadonlyArray<OutboxNotice>>;
  readonly discard: AtomCommand<CommandId, boolean, unknown>;
  readonly show: (notice: OutboxNotice) => Promise<void>;
}): () => void {
  const { registry, noticesAtom } = input;
  const shown = new Set<string>();
  let isShowing = false;
  let isStopped = false;
  const presentNext = async () => {
    if (isShowing || isStopped) return;
    const notice = registry.get(noticesAtom).find(({ id }) => !shown.has(id));
    if (notice === undefined) return;
    isShowing = true;
    shown.add(notice.id);
    try {
      await input.show(notice);
      if (notice.commandId !== undefined) {
        await Effect.runPromise(Effect.ignore(input.discard.run(registry, notice.commandId)));
      }
    } finally {
      isShowing = false;
    }
    void presentNext();
  };
  const unsubscribe = registry.subscribe(noticesAtom, () => void presentNext(), {
    immediate: true,
  });
  return () => {
    isStopped = true;
    unsubscribe();
  };
}
