import { savedCopyLabel } from "@t3tools/client-runtime/state/saved-copy";
import { useMessages } from "gt-react";

import { useNowMinute } from "./useNowMinute";

/** `savedCopyLabel` in the active language, refreshed each minute. */
export function useSavedCopyLabel(input: Parameters<typeof savedCopyLabel>[0]): string | null {
  const m = useMessages();
  return savedCopyLabel(input, m, Date.parse(`${useNowMinute(!input.connected)}:00Z`));
}
