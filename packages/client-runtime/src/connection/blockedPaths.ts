import type { ServerBlockedPath, ServerConfig } from "@t3tools/contracts/server";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { formatRelativeTimeLabel } from "../relativeTime.ts";

export interface BlockedPathNotice {
  readonly key: string;
  readonly title: string;
  readonly fix: string;
  /** What the host was doing there, and since when it knows. */
  readonly detail: string;
}

function operationText(operation: ServerBlockedPath["operation"], resolve: M): string {
  switch (operation) {
    case "read-folder":
      return resolve(msg("Reading a project folder"));
    case "start-process":
      return resolve(msg("Starting a process"));
    case "check-disk":
      return resolve(msg("Checking free disk space"));
    case "read-secret":
      return resolve(msg("Reading a saved secret"));
    case "find-sessions":
      return resolve(msg("Looking for past sessions"));
  }
}

function titleText(host: string, path: string, blocked: ServerBlockedPath, resolve: M): string {
  switch (blocked.cause) {
    case "stalled":
      return resolve(msg`${{ path }} on ${{ host }} is not answering`);
    case "permission":
      return resolve(msg`T3 Code does not have permission to read ${{ path }} on ${{ host }}`);
    case "privacy":
      return resolve(msg`macOS does not let T3 Code read ${{ path }} on ${{ host }}`);
  }
}

function fixText(host: string, cause: ServerBlockedPath["cause"], mac: boolean, resolve: M) {
  switch (cause) {
    case "stalled":
      return mac
        ? resolve(
            msg`On ${{ host }}, answer any macOS prompt asking for access. If the path is on a network or external drive, check that the drive is connected.`,
          )
        : resolve(
            msg`On ${{ host }}, check that the drive or network share with this path is connected.`,
          );
    case "permission":
      return resolve(
        msg`On ${{ host }}, give the user that runs T3 Code permission to read this path.`,
      );
    case "privacy":
      return resolve(
        msg`On ${{ host }}, open System Settings > Privacy & Security > Files & Folders, or Full Disk Access, and allow T3 Code. Then restart T3 Code.`,
      );
  }
}

/** What the connected host cannot use now and how to fix it, one notice for each place. */
export function blockedPathNotices(
  hostLabel: string,
  config: Pick<ServerConfig, "blockedPaths" | "environment"> | null | undefined,
  nowMs: number,
  resolve: M = mSource,
): ReadonlyArray<BlockedPathNotice> {
  const blockedPaths = config?.blockedPaths;
  const oldest = blockedPaths?.[0];
  if (config == null || blockedPaths === undefined || oldest === undefined) return [];
  const detail = (blocked: ServerBlockedPath) => {
    const when = formatRelativeTimeLabel(blocked.since, resolve, nowMs);
    return `${operationText(blocked.operation, resolve)} · ${resolve(msg`noticed ${{ when }}`)}`;
  };
  const withPaths = blockedPaths.flatMap((blocked) =>
    blocked.path === undefined ? [] : [{ blocked, path: blocked.path }],
  );
  // The host leaves out every path or none, by what this client may do there.
  if (withPaths.length === 0) {
    return [
      {
        key: "hidden",
        title: resolve(msg`T3 Code on ${{ host: hostLabel }} cannot use a file or folder it needs`),
        fix: resolve(
          msg`Someone with permission to maintain ${{ host: hostLabel }} can see which one and how to fix it.`,
        ),
        detail: detail(oldest),
      },
    ];
  }
  const mac = config.environment.platform.os === "darwin";
  return withPaths.map(({ blocked, path }) => ({
    key: `${blocked.operation}:${blocked.cause}:${path}`,
    title: titleText(hostLabel, path, blocked, resolve),
    fix: fixText(hostLabel, blocked.cause, mac, resolve),
    detail: detail(blocked),
  }));
}
