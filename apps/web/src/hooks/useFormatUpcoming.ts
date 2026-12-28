import { useMessages } from "gt-react";

import { formatUpcomingTimestamp } from "../timestampFormat";
import { useClientSettings } from "./useSettings";

/** Formats a time to come, which can be on another day, in the person's language and clock. */
export function useFormatUpcoming(): (iso: string) => string {
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (iso) => formatUpcomingTimestamp(iso, timestampFormat, undefined, undefined, m);
}
