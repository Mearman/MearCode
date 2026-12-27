import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";

import type { PreparedConnection } from "./model.ts";

const NANOS_PER_MS = 1_000_000n;

/** When a round trip is late: outright, or against the quickest of the rounds around it. */
interface LateLimit {
  readonly nanos: bigint;
  /** TCP waits a round trip and some 200 ms before it sends a lost packet again. */
  readonly overNeighbours: (quickest: bigint) => bigint;
}

// Clearing needs a quicker link than showing, so one that hovers around a limit stays put.
const SLOW: LateLimit = {
  nanos: 1_000n * NANOS_PER_MS,
  overNeighbours: (quickest) => (quickest * 3n) / 2n + 150n * NANOS_PER_MS,
};
const STEADY: LateLimit = {
  nanos: 600n * NANOS_PER_MS,
  overNeighbours: (quickest) => (quickest * 5n) / 4n + 100n * NANOS_PER_MS,
};

// Matches how often the apps ping an idle link, so each ping is a round of its own.
const ROUND_NANOS = 10_000n * NANOS_PER_MS;
// Loss delays some replies among others that arrive in time, so late rounds need not follow
// each other.
const JUDGED_ROUNDS = 18;
const LATE_ROUNDS_WHEN_SLOW = 4;
const STEADY_ROUNDS_WHEN_CLEAR = 12;
// Fewer than LATE_ROUNDS_WHEN_SLOW, so that moving to a longer route does not read as loss.
const EARLIER_NEIGHBOURS = 3;
// Pings stop while frames arrive, and then only the activity report every 75 seconds is timed.
// The window must hold enough of those to judge a link that streams without a pause.
const MAX_ROUND_AGE_NANOS = 1_500_000n * NANOS_PER_MS;
// How long before the news of a resume a reply that the suspension held up can arrive.
const RESUME_NEWS_DELAY_NANOS = 1_000n * NANOS_PER_MS;

interface Round {
  readonly startedAt: bigint;
  readonly endedAt: bigint;
  /** The slowest round trip seen in the round. */
  readonly delay: bigint;
}

interface LinkQuality {
  /** Counts a round trip that has ended. Like the others, returns whether the link is slow now. */
  readonly roundTrip: (sentAt: bigint, repliedAt: bigint) => boolean;
  /** Counts a request whose sender stopped waiting, if it had waited long enough to be late. */
  readonly gaveUp: (sentAt: bigint, gaveUpAt: bigint) => boolean;
  /** Leaves out what a suspension held up, and the first round trip after it. */
  readonly resumed: (resumedAt: bigint) => boolean;
}

/**
 * Whether slow replies can be the link's fault. A server on this device answers without a network,
 * except behind an SSH forward, which listens on loopback too.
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
 * Judges a link by the round trips it makes anyway, on a monotonic clock in nanoseconds. Round
 * trips that end close together count once, because one stall holds up everything in flight.
 */
export function makeLinkQuality(): LinkQuality {
  let rounds: ReadonlyArray<Round> = [];
  let slow = false;
  let countFrom: bigint | undefined;
  let resuming = false;

  const lateRounds = (last: number, limit: LateLimit) =>
    rounds.slice(-last).filter((round) => {
      const position = rounds.indexOf(round);
      const quickest = rounds
        .slice(Math.max(0, position - EARLIER_NEIGHBOURS), position)
        .reduce((least, { delay }) => (delay < least ? delay : least), round.delay);
      return round.delay >= limit.nanos || round.delay >= limit.overNeighbours(quickest);
    }).length;

  const roundTrip = (sentAt: bigint, endedAt: bigint) => {
    if (countFrom !== undefined && sentAt < countFrom) return slow;
    if (resuming) {
      resuming = false;
      countFrom = endedAt;
      return slow;
    }
    const delay = endedAt - sentAt;
    const latest = rounds.at(-1);
    if (latest !== undefined && endedAt - latest.startedAt < ROUND_NANOS) {
      const slowest = delay > latest.delay ? delay : latest.delay;
      rounds = [...rounds.slice(0, -1), { ...latest, endedAt, delay: slowest }];
    } else {
      rounds = [
        ...rounds.filter((round) => endedAt - round.startedAt <= MAX_ROUND_AGE_NANOS),
        { startedAt: endedAt, endedAt, delay },
      ].slice(-(JUDGED_ROUNDS + EARLIER_NEIGHBOURS));
    }
    slow = slow
      ? rounds.length < STEADY_ROUNDS_WHEN_CLEAR || lateRounds(STEADY_ROUNDS_WHEN_CLEAR, STEADY) > 0
      : lateRounds(JUDGED_ROUNDS, SLOW) >= LATE_ROUNDS_WHEN_SLOW;
    return slow;
  };

  return {
    roundTrip,
    gaveUp: (sentAt, gaveUpAt) =>
      gaveUpAt - sentAt >= SLOW.nanos ? roundTrip(sentAt, gaveUpAt) : slow,
    resumed: (resumedAt) => {
      rounds = rounds.filter((round) => resumedAt - round.endedAt > RESUME_NEWS_DELAY_NANOS);
      countFrom = resumedAt;
      resuming = true;
      return slow;
    },
  };
}
