import type { ServerBlockedPath, ServerConfig } from "@t3tools/contracts/server";
import { mSource, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import { formatRelativeTimeLabel } from "../relativeTime.ts";

export interface BlockedPathNotice {
  readonly key: string;
  readonly title: string;
  /** Absent where only the number of further places is said. */
  readonly fix: string | null;
  /** What the host was doing there, and since when it knows. */
  readonly detail: string;
}

type Operation = NonNullable<ServerBlockedPath["operation"]>;

function operationText(operation: Operation, resolve: M): string {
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
    case "permission":
      return resolve(msg`T3 Code does not have permission to read ${{ path }} on ${{ host }}`);
    case "privacy":
      return resolve(msg`macOS does not let T3 Code read ${{ path }} on ${{ host }}`);
    case "stalled":
    case undefined:
      return resolve(msg`${{ path }} on ${{ host }} is not answering`);
  }
}

/** macOS grants access to the program that started the server, so the setting depends on it. */
function privacyFixText(host: string, blocked: ServerBlockedPath, resolve: M): string {
  switch (blocked.startedBy) {
    case "service":
      return blocked.program === undefined
        ? resolve(
            msg`On ${{ host }}, open System Settings > Privacy & Security > Full Disk Access and add the program that the background service runs. Then restart the background service.`,
          )
        : resolve(
            msg`On ${{ host }}, open System Settings > Privacy & Security > Full Disk Access and add ${{ program: blocked.program }}. Then restart the background service.`,
          );
    case "ssh":
      return resolve(
        msg`On ${{ host }}, open System Settings > General > Sharing, select the info button next to Remote Login and turn on Allow full disk access for remote users. Then connect over SSH again and restart T3 Code.`,
      );
    case "terminal":
      return resolve(
        msg`On ${{ host }}, open System Settings > Privacy & Security > Files & Folders, or Full Disk Access, and allow the terminal app that T3 Code was started from. Then restart that app and T3 Code.`,
      );
    case "desktop":
    case undefined:
      return resolve(
        msg`On ${{ host }}, open System Settings > Privacy & Security > Files & Folders, or Full Disk Access, and allow T3 Code. Then restart T3 Code.`,
      );
  }
}

function fixText(host: string, blocked: ServerBlockedPath, mac: boolean, resolve: M): string {
  switch (blocked.cause) {
    case "permission":
      return resolve(
        msg`On ${{ host }}, give the user that runs T3 Code permission to read this path.`,
      );
    case "privacy":
      return privacyFixText(host, blocked, resolve);
    case "stalled":
    case undefined:
      return mac
        ? resolve(
            msg`On ${{ host }}, answer any macOS prompt asking for access. If the path is on a network or external drive, check that the drive is connected.`,
          )
        : resolve(
            msg`On ${{ host }}, check that the drive or network share with this path is connected.`,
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
  if (config == null) return [];
  const mac = config.environment.platform.os === "darwin";
  return (config.blockedPaths ?? []).map((blocked): BlockedPathNotice => {
    const when = formatRelativeTimeLabel(blocked.since, resolve, nowMs);
    const noticed = resolve(msg`Noticed ${{ when }}`);
    if (blocked.path !== undefined) {
      return {
        key: `${blocked.operation}:${blocked.path}`,
        title: titleText(hostLabel, blocked.path, blocked, resolve),
        fix: fixText(hostLabel, blocked, mac, resolve),
        detail:
          blocked.operation === undefined
            ? noticed
            : `${operationText(blocked.operation, resolve)} · ${noticed}`,
      };
    }
    if (blocked.more !== undefined) {
      return {
        key: "more",
        title: resolve(
          msg`${plural(
            { count: blocked.more },
            {
              one: part`${{ count: blocked.more }} more place on ${{ host: hostLabel }} is blocked`,
              other: part`${{ count: blocked.more }} more places on ${{ host: hostLabel }} are blocked`,
            },
          )}`,
        ),
        fix: null,
        detail: noticed,
      };
    }
    return {
      key: "hidden",
      title: resolve(msg`T3 Code on ${{ host: hostLabel }} cannot use a file or folder it needs`),
      fix: resolve(
        msg`Someone with permission to maintain ${{ host: hostLabel }} can see which one and how to fix it.`,
      ),
      detail: noticed,
    };
  });
}

/** The same places in a few words, for a list of facts. */
export function blockedPathsSummary(
  blockedPaths: ReadonlyArray<ServerBlockedPath>,
  resolve: M = mSource,
): string {
  return blockedPaths
    .map((blocked) =>
      blocked.path !== undefined
        ? blocked.path
        : blocked.more !== undefined
          ? resolve(msg`${{ count: blocked.more }} more`)
          : resolve(msg("A file or folder")),
    )
    .join(", ");
}
