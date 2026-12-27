import { blockedPathNotices } from "@t3tools/client-runtime/connection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";

/** What a connected machine cannot read or reach, each with its fix. */
export function BlockedPathNotices({
  hostLabel,
  serverConfig,
}: {
  readonly hostLabel: string;
  readonly serverConfig: Pick<ServerConfig, "blockedPaths" | "environment"> | null;
}) {
  const m = useMessages();
  const now = useNowMinute(serverConfig?.blockedPaths !== undefined);
  const notices = blockedPathNotices(hostLabel, serverConfig, Date.parse(`${now}:00Z`), m);
  if (notices.length === 0) return null;
  return (
    <ul className="mt-1 grid gap-1 text-xs">
      {notices.map((notice) => (
        <li key={notice.key}>
          <p className="wrap-anywhere text-warning-foreground">{notice.title}</p>
          {notice.fix === null ? null : (
            <p className="wrap-anywhere text-foreground">{notice.fix}</p>
          )}
          <p className="text-muted-foreground">{notice.detail}</p>
        </li>
      ))}
    </ul>
  );
}
