const NANOS_PER_MS = 1_000_000n;

// Leaving needs a much quicker link than entering, so one that hovers around a limit stays put.
const SLOW_ROUND_TRIP_NANOS = 1_000n * NANOS_PER_MS;
const STEADY_ROUND_TRIP_NANOS = 600n * NANOS_PER_MS;
// Matches how often the apps ping an idle link, so each ping is a round of its own.
const ROUND_NANOS = 10_000n * NANOS_PER_MS;
const JUDGED_ROUNDS = 6;
// Pings stop while frames arrive, and then only the activity report every 75 seconds is timed.
// The window must hold enough of those to judge a link that streams without a pause.
const MAX_ROUND_AGE_NANOS = 600_000n * NANOS_PER_MS;
// TCP hides loss: a lost packet arrives late, among others that arrive in time. So late rounds
// are counted over the window and need not follow each other.
const LATE_ROUNDS_WHEN_SLOW = 3;

interface Round {
  readonly startedAt: bigint;
  /** The slowest round trip seen in the round. */
  readonly delay: bigint;
}

interface LinkQuality {
  /** Counts a round trip that has ended, and returns whether the link is slow now. */
  readonly roundTrip: (sentAt: bigint, repliedAt: bigint) => boolean;
}

/**
 * Judges a link by the round trips it makes anyway, on a monotonic clock in nanoseconds. Round
 * trips that end close together count once, because one stall holds up everything in flight.
 */
export function makeLinkQuality(): LinkQuality {
  let rounds: ReadonlyArray<Round> = [];
  let slow = false;
  return {
    roundTrip: (sentAt, repliedAt) => {
      const delay = repliedAt - sentAt;
      const latest = rounds.at(-1);
      if (latest !== undefined && repliedAt - latest.startedAt < ROUND_NANOS) {
        if (delay > latest.delay) rounds = [...rounds.slice(0, -1), { ...latest, delay }];
      } else {
        rounds = [
          ...rounds.filter((round) => repliedAt - round.startedAt <= MAX_ROUND_AGE_NANOS),
          { startedAt: repliedAt, delay },
        ].slice(-JUDGED_ROUNDS);
      }
      slow = slow
        ? rounds.length < JUDGED_ROUNDS ||
          rounds.some((round) => round.delay >= STEADY_ROUND_TRIP_NANOS)
        : rounds.filter((round) => round.delay >= SLOW_ROUND_TRIP_NANOS).length >=
          LATE_ROUNDS_WHEN_SLOW;
      return slow;
    },
  };
}
