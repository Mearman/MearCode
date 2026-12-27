import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";

import type { PreparedConnection } from "./model.ts";

const NANOS_PER_MS = 1_000_000n;

// Matches how often the apps ping an idle link, so each ping is a round of its own.
const ROUND_NANOS = 10_000n * NANOS_PER_MS;
// Longer than the 75 seconds between activity reports, the only round trips that are timed while
// frames keep arriving. After a longer pause the earlier rounds say nothing about the link now.
const MAX_PAUSE_NANOS = 150_000n * NANOS_PER_MS;
// How long before the news of a resume a reply that the suspension held up can arrive.
const RESUME_NEWS_DELAY_NANOS = 1_000n * NANOS_PER_MS;

// Delay: most of the last rounds took a second. Clearing needs a longer run without one, so a
// delay that wavers around the limit does not flicker.
const DELAYED_NANOS = 1_000n * NANOS_PER_MS;
const DELAY = { rounds: 6, shown: 4, clearRounds: 12 };

// Loss: TCP sends a lost packet again after a round trip and some 200 ms, so loss is a share of
// replies that are late by that much. Healthy Wi-Fi delays about one reply in ten as long. The
// share that tells them apart takes this many rounds to measure.
const LOSS = { rounds: 36, shown: 10, clearRounds: 24, clearLate: 1 };
const resentNanos = (usual: bigint) => (usual * 3n) / 2n + 150n * NANOS_PER_MS;

interface Round {
  readonly startedAt: bigint;
  readonly endedAt: bigint;
  /** The slowest round trip seen in the round. */
  readonly delay: bigint;
}

interface LinkQuality {
  /** Counts a round trip that has ended. Like the others, returns whether the link is slow now. */
  readonly roundTrip: (sentAt: bigint, repliedAt: bigint) => boolean;
  /**
   * Counts a request whose sender stopped waiting, if that was late already. An earlier end only
   * says that the reply would have taken longer.
   */
  readonly gaveUp: (sentAt: bigint, gaveUpAt: bigint) => boolean;
  /** Leaves out what a suspension held up, and the first round trip after it. */
  readonly resumed: (resumedAt: bigint) => boolean;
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
 * Judges a link by the round trips it makes anyway, on a monotonic clock in nanoseconds. Round
 * trips that end close together count once, because one stall holds up everything in flight.
 */
export function makeLinkQuality(): LinkQuality {
  let rounds: ReadonlyArray<Round> = [];
  let delayed = false;
  let losing = false;
  let countFrom: bigint | undefined;
  let resuming = false;

  const delayedRounds = (last: number) =>
    rounds.slice(-last).filter((round) => round.delay >= DELAYED_NANOS).length;

  // A lost round stands out from the link's quickest quarter, which wide jitter does not, and from
  // the round before it, which a longer route does only once.
  const lateRounds = (last: number) => {
    const delays = rounds.slice(-LOSS.rounds).map((round) => round.delay);
    const ascending = [...delays].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const quickQuarter = ascending[Math.floor((ascending.length - 1) / 4)] ?? 0n;
    return delays.filter((delay, index) => {
      const before = delays[index - 1];
      return (
        index >= delays.length - last &&
        before !== undefined &&
        delay >= resentNanos(before > quickQuarter ? before : quickQuarter)
      );
    }).length;
  };

  const judge = () => {
    delayed = delayed
      ? rounds.length < DELAY.clearRounds || delayedRounds(DELAY.clearRounds) > 0
      : delayedRounds(DELAY.rounds) >= DELAY.shown;
    losing = losing
      ? rounds.length < LOSS.clearRounds || lateRounds(LOSS.clearRounds) > LOSS.clearLate
      : lateRounds(LOSS.rounds) >= LOSS.shown;
    return delayed || losing;
  };

  const roundTrip = (sentAt: bigint, endedAt: bigint) => {
    if (countFrom !== undefined && sentAt < countFrom) return delayed || losing;
    if (resuming) {
      resuming = false;
      countFrom = endedAt;
      return delayed || losing;
    }
    const delay = endedAt - sentAt;
    const latest = rounds.at(-1);
    if (latest !== undefined && endedAt - latest.startedAt < ROUND_NANOS) {
      const slowest = delay > latest.delay ? delay : latest.delay;
      rounds = [...rounds.slice(0, -1), { ...latest, endedAt, delay: slowest }];
    } else {
      rounds = [
        ...(latest !== undefined && endedAt - latest.endedAt > MAX_PAUSE_NANOS ? [] : rounds),
        { startedAt: endedAt, endedAt, delay },
      ].slice(-LOSS.rounds);
    }
    return judge();
  };

  return {
    roundTrip,
    gaveUp: (sentAt, gaveUpAt) =>
      gaveUpAt - sentAt >= DELAYED_NANOS ? roundTrip(sentAt, gaveUpAt) : delayed || losing,
    resumed: (resumedAt) => {
      rounds = rounds.filter((round) => resumedAt - round.endedAt > RESUME_NEWS_DELAY_NANOS);
      countFrom = resumedAt;
      resuming = true;
      return delayed || losing;
    },
  };
}
