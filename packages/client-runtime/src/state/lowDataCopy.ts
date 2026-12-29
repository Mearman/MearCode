import type { LowDataMode } from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-i18n";

import type { Metered } from "./lowData.ts";

export const LOW_DATA_MODES: ReadonlyArray<LowDataMode> = ["off", "on", "automatic"];

export const LOW_DATA_MODE_LABELS: Record<LowDataMode, string | Msg> = {
  off: msg({ context: "setting state" })`Off`,
  on: msg({ context: "setting state" })`On`,
  automatic: msg("Automatic"),
};

export const LOW_DATA_DESCRIPTION = msg(
  "Hold back what you did not ask for: saving threads ahead, refreshing, and the extras around a thread. Threads you open, messages, answers and waiting questions always load at once.",
);

const AUTOMATIC_WITH_METERING = msg(
  "Automatic is on while this device's connection is metered, and for an environment whose connection is slow.",
);
const AUTOMATIC_WITHOUT_METERING = msg(
  "Automatic is on for an environment whose connection is slow. This device does not say whether its connection is metered.",
);

/** What decides in automatic mode, once the system has answered. */
export const automaticLowDataNote = (metered: Metered): string | null =>
  metered === "asking"
    ? null
    : metered === null
      ? AUTOMATIC_WITHOUT_METERING
      : AUTOMATIC_WITH_METERING;
