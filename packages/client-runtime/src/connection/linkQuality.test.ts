import { describe, expect, it } from "@effect/vitest";

import { makeLinkQuality } from "./linkQuality.ts";

const nanos = (millis: number) => BigInt(millis) * 1_000_000n;
const ROUND_MS = 10_000;

function link() {
  const quality = makeLinkQuality();
  let now = 0;
  const reply = (delay: number) => quality.roundTrip(nanos(now - delay), nanos(now));
  return {
    wait: (millis: number) => {
      now += millis;
    },
    reply,
    /** One round trip per round, as an idle link's pings make. */
    rounds: (delays: ReadonlyArray<number>) =>
      delays.map((delay) => {
        now += ROUND_MS + delay;
        return reply(delay);
      }),
  };
}

const times = (count: number, delay: number) => Array.from({ length: count }, () => delay);

describe("link quality", () => {
  it("is slow once high delay lasts, and recovers once the link has been quick for a while", () => {
    const { rounds } = link();
    expect(rounds(times(6, 80))).toEqual(times(6, 0).map(() => false));
    expect(rounds(times(3, 1_500))).toEqual([false, false, true]);
    expect(rounds(times(6, 80))).toEqual([true, true, true, true, true, false]);
  });

  it("is slow when loss delays only some replies", () => {
    const { rounds } = link();
    expect(rounds([2_000, 80, 2_000, 80, 2_000])).toEqual([false, false, false, false, true]);
  });

  it("ignores a brief spike, however many replies it held up", () => {
    const { rounds, reply, wait } = link();
    rounds(times(6, 80));
    wait(ROUND_MS);
    const spike = times(20, 4_000).map((delay) => {
      wait(100);
      return reply(delay);
    });
    expect([...spike, ...rounds(times(6, 80))]).not.toContain(true);
  });

  it("does not add up spikes that lie far apart", () => {
    const { rounds, wait } = link();
    rounds([4_000, 4_000]);
    wait(3_600_000);
    expect(rounds([4_000])).toEqual([false]);
  });

  it("still judges a streaming link, where only activity reports are timed", () => {
    const { rounds, reply, wait } = link();
    const reports = (delays: ReadonlyArray<number>) =>
      delays.map((delay) => {
        wait(75_000);
        return reply(delay);
      });
    rounds(times(6, 80));
    expect(reports(times(3, 1_500))).toEqual([false, false, true]);
    expect(reports(times(6, 80)).at(-1)).toEqual(false);
  });

  it("does not flap when the delay hovers around the limit", () => {
    const { rounds } = link();
    const hovering = Array.from({ length: 5 }, () => [...times(6, 1_010), ...times(6, 990)]).flat();
    const seen = rounds(hovering);
    const changes = seen.filter((slow, index) => slow !== (seen[index - 1] ?? false));
    expect(changes).toEqual([true]);
  });
});
