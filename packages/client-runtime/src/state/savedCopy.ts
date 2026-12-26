import { msg, part, select } from "gt-i18n";
import type { M, Msg } from "gt-i18n";
import * as DateTime from "effect/DateTime";

import { formatRelativeTimeSentence, type ElapsedUnit } from "../relativeTime.ts";

const lastInStep = ({ unit, count }: ElapsedUnit): string | Msg =>
  msg`Saved copy, last in step ${select(
    { unit },
    {
      now: "just now",
      minutes: part`${{ count }}m ago`,
      hours: part`${{ count }}h ago`,
      other: part`${{ count }}d ago`,
    },
  )}`;

// A header line is cut off at its end, so the age comes first.
const ageThenCopy = ({ unit, count }: ElapsedUnit): string | Msg =>
  msg`${select(
    { unit },
    {
      now: "Just now",
      minutes: part`${{ count }}m ago`,
      hours: part`${{ count }}h ago`,
      other: part`${{ count }}d ago`,
    },
  )} · saved copy`;

type SavedCopyInput = {
  /** Content of this thread or environment is on screen. */
  readonly hasContent: boolean;
  readonly connected: boolean;
  readonly lastConfirmedAt: number | undefined;
};

function label(
  sentence: (age: ElapsedUnit) => string | Msg,
  input: SavedCopyInput,
  resolve: M,
  nowMs: number,
): string | null {
  if (!input.hasContent || input.connected) return null;
  if (input.lastConfirmedAt === undefined) return resolve(msg("Saved copy"));
  return formatRelativeTimeSentence(
    DateTime.formatIso(DateTime.makeUnsafe(input.lastConfirmedAt)),
    sentence,
    resolve,
    nowMs,
  );
}

/**
 * What to say about content shown from a machine that is not connected. Null when the machine is
 * connected or nothing is shown. A copy saved without a time is still named a copy.
 */
export const savedCopyLabel = (input: SavedCopyInput, resolve: M, nowMs: number) =>
  label(lastInStep, input, resolve, nowMs);

/** `savedCopyLabel` for a header too narrow for the sentence: the age, then what it is the age of. */
export const savedCopyHeaderLabel = (input: SavedCopyInput, resolve: M, nowMs: number) =>
  label(ageThenCopy, input, resolve, nowMs);
