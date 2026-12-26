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

/**
 * What to say about content shown from a machine that is not connected. Null when the machine is
 * connected or nothing is shown. A copy saved without a time is still named a copy.
 */
export function savedCopyLabel(
  input: {
    /** Content of this thread or environment is on screen. */
    readonly hasContent: boolean;
    readonly connected: boolean;
    readonly lastConfirmedAt: number | undefined;
  },
  resolve: M,
  nowMs: number,
): string | null {
  if (!input.hasContent || input.connected) return null;
  if (input.lastConfirmedAt === undefined) return resolve(msg("Saved copy"));
  return formatRelativeTimeSentence(
    DateTime.formatIso(DateTime.makeUnsafe(input.lastConfirmedAt)),
    lastInStep,
    resolve,
    nowMs,
  );
}
