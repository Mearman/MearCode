import {
  delayedStatusDeadline,
  shownDelayedStatus,
  stepDelayedStatus,
} from "@t3tools/client-runtime/delayed-status";
import { useState } from "react";

import { useDeadlinePassed } from "./clock";

/** `useDelayedStatus` for a caller that says whether the app is open, so it needs no React Native. */
export function useDelayedStatusWhileOpen<A>(
  foreground: boolean,
  statusKey: string,
  status: A | null,
  showDelayMs?: number,
): A | null {
  // The delay starts over when the app is opened, so a brief reconnect then stays hidden too.
  const key = foreground ? statusKey : "app-closed";
  const value = foreground ? status : null;
  const [state, setState] = useState(() =>
    stepDelayedStatus<A>(null, { key, value, deadlinePassed: false, showDelayMs }, Date.now),
  );
  const deadlinePassed = useDeadlinePassed(delayedStatusDeadline(state));
  const next = stepDelayedStatus(state, { key, value, deadlinePassed, showDelayMs }, Date.now);
  if (next !== state) setState(next);
  return shownDelayedStatus(next, key);
}
