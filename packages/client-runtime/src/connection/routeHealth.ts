import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import * as Option from "effect/Option";

import { resolveMarkedText } from "../errors/translatable.ts";
import { formatRelativeTimeLabel } from "../relativeTime.ts";
import type { ConnectionRoute, ConnectionRouteSource } from "./catalog.ts";
import type { ConnectionAttemptError, RouteFailure, RouteHealth } from "./model.ts";
import { isLearned } from "./routes.ts";

/** How much a failure says about why the machine is out of reach; a higher rank explains more. */
function failureRank(error: ConnectionAttemptError, answered: boolean): number {
  if (error._tag === "ConnectionBlockedError") {
    // A T3 Connect or tunnel refusal cannot explain why a direct route failed.
    return error.hop === "relay" || error.hop === "tunnel" ? 0 : 7;
  }
  // The machine or its proxy answered, even if the answer could not be read.
  if (
    answered ||
    error.httpStatus !== undefined ||
    (error.hop === "server" && error.reason === "remote-unavailable")
  ) {
    return 6;
  }
  switch (error.failureCause) {
    // Read from the system. It explains one route, and not that the machine itself is off.
    case "certificate_untrusted":
    case "local_network_ios":
      return 4;
    case "certificate_possible":
    case "local_network_macos":
    case "local_network_browser":
      return 2;
    case undefined:
      return error.hop === "server" ? 3 : 1;
    // T3 Connect reported it about the machine or its tunnel.
    default:
      return 5;
  }
}

/**
 * The failure to show for an attempt that ended in `returned`: a host's refusal over an error
 * from the machine, over silence. `returned` still decides what is retried, and is what shows
 * unless another route got further.
 */
export function explainingFailure(
  failures: Iterable<Pick<RouteFailure, "error" | "answered">>,
  returned: ConnectionAttemptError,
): ConnectionAttemptError {
  // These say what happens next, which no other route's failure changes.
  if (returned.reason === "approval-pending" || returned.reason === "unsupported") return returned;
  const recorded = [...failures];
  let shown = returned;
  let rank = failureRank(
    returned,
    recorded.some((failure) => failure.error === returned && failure.answered),
  );
  for (const failure of recorded) {
    const next = failureRank(failure.error, failure.answered);
    if (next > rank) {
      shown = failure.error;
      rank = next;
    }
  }
  return shown;
}

export type RouteOrigin = ConnectionRouteSource | "t3-connect" | "unknown";

/** Where a saved route came from. Routes saved before this was recorded are "unknown". */
export function routeOrigin(route: ConnectionRoute): RouteOrigin {
  if (route.target._tag === "RelayConnectionTarget") return "t3-connect";
  if (route.target._tag === "PrimaryConnectionTarget") return "this-app";
  const profile = Option.getOrNull(route.profile);
  return profile?.source ?? (isLearned(route) ? "reported" : "unknown");
}

export function routeOriginText(origin: RouteOrigin, resolve: M = mSource): string {
  switch (origin) {
    case "typed":
      return resolve(msg("Typed in"));
    case "pairing-link":
      return resolve(msg("Added from a pairing link"));
    case "reported":
      return resolve(msg("Reported by the machine"));
    case "this-app":
      return resolve(msg("Set up by this app"));
    case "t3-connect":
      return resolve(msg("From T3 Connect"));
    case "unknown":
      return resolve(msg("Source not known"));
  }
}

export interface RouteHealthText {
  /** Set on the route that worked last, while it is not the one in use. */
  readonly lastWorked: string | null;
  readonly failure: string | null;
}

/** What is known about one saved route, in words. */
export function routeHealthText(
  input: {
    readonly health: RouteHealth;
    readonly routeId: string;
    readonly inUse: boolean;
    readonly nowMs: number;
  },
  resolve: M = mSource,
): RouteHealthText {
  const ago = (at: number) =>
    formatRelativeTimeLabel(DateTime.formatIso(DateTime.makeUnsafe(at)), resolve, input.nowMs);
  const last = input.health.lastConnected;
  const failed = input.health.failures.get(input.routeId);
  return {
    lastWorked:
      input.inUse || last?.routeId !== input.routeId
        ? null
        : last.at === null
          ? resolve(msg("Worked last"))
          : resolve(msg`Last worked ${{ when: ago(last.at) }}`),
    failure:
      failed === undefined
        ? null
        : resolve(
            msg`Failed ${{ when: ago(failed.at) }}: ${{
              reason:
                failed.error.i18nMessage === undefined
                  ? failed.error.detail
                  : resolveMarkedText(failed.error.i18nMessage, resolve),
            }}`,
          ),
  };
}
