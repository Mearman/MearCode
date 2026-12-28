import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";

import type { PreparedConnection } from "./model.ts";

const NANOS_PER_MS = 1_000_000n;

// Matches how often the apps ping an idle link, so each ping is a round of its own.
const ROUND_NANOS = 10_000n * NANOS_PER_MS;
// Longer than the 75 seconds between activity reports, the only round trips that are timed while
// frames keep arriving, and the 15 seconds after which one is given up on.
const MAX_GAP_NANOS = 150_000n * NANOS_PER_MS;
// Above what a radio that wakes up, unsteady Wi-Fi or one resent packet adds to a reply. A wrong
// label on a healthy link is worse than a missing one, so loss that delays replies less than this
// is not shown.
const LATE_NANOS = 1_000n * NANOS_PER_MS;
const JUDGED_ROUNDS = 12;
const LATE_ROUNDS_WHEN_SLOW = 4;

interface Round {
  readonly startedAt: bigint;
  /** Whether any round trip in the round was. */
  readonly late: boolean;
}

interface LinkQuality {
  /** Counts a round trip that has ended. Like the others, returns whether the link is slow now. */
  readonly roundTrip: (sentAt: bigint, repliedAt: bigint) => boolean;
  /**
   * Counts a request whose sender stopped waiting, if that was late already. An earlier end only
   * says that the reply would have taken longer.
   */
  readonly gaveUp: (sentAt: bigint, gaveUpAt: bigint) => boolean;
  /** Forgets the link, which may be another one after a suspension or a change of network. */
  readonly startOver: () => boolean;
}

/**
 * Whether slow replies can be the link's fault. A server reached at a loopback address answers
 * without a network, except behind an SSH forward, which listens on loopback too.
 */
export function crossesNetwork(
  connection: Pick<PreparedConnection, "target" | "httpBaseUrl">,
): boolean {
  return (
    connection.target._tag === "SshConnectionTarget" ||
    !isLocalLoopbackHost(new URL(connection.httpBaseUrl).hostname)
  );
}

/**
 * Judges a link by the round trips it makes anyway, on a monotonic clock in nanoseconds. It is slow
 * from the fourth late round among the last twelve until twelve in a row are in time. Round trips
 * that end close together count once, because one stall holds up everything in flight.
 */
export function makeLinkQuality(): LinkQuality {
  let rounds: ReadonlyArray<Round> = [];
  let slow = false;

  const startOver = () => {
    rounds = [];
    slow = false;
    return slow;
  };

  const roundTrip = (sentAt: bigint, endedAt: bigint) => {
    const late = endedAt - sentAt >= LATE_NANOS;
    const latest = rounds.at(-1);
    if (latest !== undefined && endedAt - latest.startedAt > MAX_GAP_NANOS) startOver();
    if (latest !== undefined && endedAt - latest.startedAt < ROUND_NANOS) {
      rounds = [...rounds.slice(0, -1), { ...latest, late: late || latest.late }];
    } else {
      rounds = [...rounds, { startedAt: endedAt, late }].slice(-JUDGED_ROUNDS);
    }
    slow = rounds.filter((round) => round.late).length >= (slow ? 1 : LATE_ROUNDS_WHEN_SLOW);
    return slow;
  };

  return {
    roundTrip,
    gaveUp: (sentAt, gaveUpAt) =>
      gaveUpAt - sentAt >= LATE_NANOS ? roundTrip(sentAt, gaveUpAt) : slow,
    startOver,
  };
}
