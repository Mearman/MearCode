import { useAppForeground } from "./appState";
import { useDelayedStatusWhileOpen } from "./useDelayedStatusWhileOpen";

export function useDelayedStatus<A>(
  statusKey: string,
  status: A | null,
  showDelayMs?: number,
): A | null {
  return useDelayedStatusWhileOpen(useAppForeground(), statusKey, status, showDelayMs);
}
