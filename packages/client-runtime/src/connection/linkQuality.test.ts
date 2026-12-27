import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";

import { crossesNetwork, makeLinkQuality } from "./linkQuality.ts";
import { BearerConnectionTarget, SshConnectionTarget } from "./model.ts";

const nanos = (millis: number) => BigInt(Math.round(millis)) * 1_000_000n;
const ROUND_MS = 10_000;

function link() {
  const quality = makeLinkQuality();
  let now = 0;
  const wait = (millis: number) => {
    now += millis;
  };
  const reply = (delay: number) => quality.roundTrip(nanos(now - delay), nanos(now));
  return {
    wait,
    reply,
    giveUp: (waited: number) => quality.gaveUp(nanos(now - waited), nanos(now)),
    resume: () => quality.resumed(nanos(now)),
    /** One round trip per round, as an idle link's pings make. */
    rounds: (delays: ReadonlyArray<number>) =>
      delays.map((delay) => {
        wait(ROUND_MS + delay);
        return reply(delay);
      }),
  };
}

const times = (count: number, delay: number) => Array.from({ length: count }, () => delay);

function seededRandom() {
  let seed = 1;
  return () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32;
    return seed / 2 ** 32;
  };
}

type Delay = (random: () => number) => number;

const between =
  (low: number, high: number): Delay =>
  (random) =>
    low + (high - low) * random();

/** A link that is quick but for a share of its replies, as Wi-Fi and a busy LAN are. */
const jittery =
  (base: Delay, share: number, extra: Delay): Delay =>
  (random) =>
    base(random) + (random() < share ? extra(random) : 0);

/** A link that loses this share of packets each way, whose sender resends them as TCP does. */
const lossy =
  (low: number, high: number, loss: number): Delay =>
  (random) => {
    let delay = between(low, high)(random);
    for (let direction = 0; direction < 2; direction += 1) {
      for (let resend = low + 200; random() < loss; resend *= 2) delay += resend;
    }
    return delay;
  };

function shown(delay: Delay) {
  const random = seededRandom();
  const seen = link().rounds(Array.from({ length: 8_000 }, () => delay(random)));
  return {
    share: seen.filter(Boolean).length / seen.length,
    changes: seen.filter((slow, index) => slow !== (seen[index - 1] ?? false)).length,
  };
}

describe("link quality", () => {
  it.each([
    ["a 2 ms LAN with a tenth of its replies at 160 ms", jittery(between(1, 2), 0.1, () => 158)],
    ["20 ms Wi-Fi with a tenth 170 to 300 ms later", jittery(() => 20, 0.1, between(170, 300))],
    ["replies anywhere from 40 to 300 ms", between(40, 300)],
    ["replies anywhere from 40 to 550 ms", between(40, 550)],
    ["a steady 700 to 800 ms", between(700, 800)],
    ["50 ms and 1% loss", lossy(50, 70, 0.01)],
    ["50 ms and 5% loss", lossy(50, 70, 0.05)],
  ])("does not show %s as slow", (_name, delay) => {
    expect(shown(delay).share).toBeLessThan(0.02);
  });

  it.each([
    ["20 ms and 20% loss", lossy(20, 25, 0.2)],
    ["50 ms and 20% loss", lossy(50, 70, 0.2)],
    ["200 ms and 20% loss", lossy(200, 260, 0.2)],
    ["50 ms and 30% loss", lossy(50, 70, 0.3)],
    ["a steady 1.2 s", between(1_100, 1_300)],
    ["0.9 to 1.5 s", between(900, 1_500)],
    ["stalls of seconds in two replies of five", jittery(() => 60, 0.4, between(1_500, 3_000))],
    ["a delay that wavers around one second", between(950, 1_050)],
  ])("shows %s as slow, without flicker", (_name, delay) => {
    const { share, changes } = shown(delay);
    expect(share).toBeGreaterThan(0.9);
    expect(changes).toBeLessThan(25);
  });

  it.each([
    ["four 160 ms replies in three minutes on a 2 ms LAN", 2, 160],
    ["four 290 ms replies in three minutes on 20 ms Wi-Fi", 20, 290],
  ])("does not show %s as slow", (_name, base, late) => {
    const quarter = [late, base, base, base];
    const seen = link().rounds([...times(18, base), ...times(4, 0).flatMap(() => quarter)]);
    expect(seen).not.toContain(true);
  });

  it("does not show a longer route as slow, even with one stall on it", () => {
    const seen = link().rounds([...times(36, 20), ...times(10, 185), 900, ...times(40, 185)]);
    expect(seen).not.toContain(true);
  });

  it("shows lasting delay soon, and clears whatever the steady delay is afterwards", () => {
    for (const steady of [80, 650, 950]) {
      const { rounds } = link();
      rounds(times(36, steady));
      expect(rounds(times(4, 1_500))).toEqual([false, false, false, true]);
      const after = rounds(times(40, steady));
      expect(after.indexOf(false)).toEqual(11);
      expect(after.slice(11)).not.toContain(true);
    }
  });

  it("clears once loss has ended", () => {
    const { rounds } = link();
    const random = seededRandom();
    const during = Array.from({ length: 200 }, () => lossy(50, 70, 0.3)(random));
    expect(rounds(during).at(-1)).toEqual(true);
    const after = rounds(times(40, 60));
    expect(after.indexOf(false)).toBeLessThan(25);
    expect(after.at(-1)).toEqual(false);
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

  it("judges a round by its slowest reply", () => {
    const { reply, wait } = link();
    const seen = times(4, 0).map(() => {
      wait(ROUND_MS);
      reply(1_500);
      wait(100);
      return reply(50);
    });
    expect(seen.at(-1)).toEqual(true);
  });

  it("does not flap when the delay moves to and fro across the limit", () => {
    const seen = link().rounds(times(10, 0).flatMap(() => [...times(6, 1_010), ...times(6, 990)]));
    const changes = seen.filter((slow, index) => slow !== (seen[index - 1] ?? false));
    expect(changes).toEqual([true]);
  });

  it("starts over after a pause, but does not clear on its first replies", () => {
    const spikes = link();
    spikes.rounds(times(3, 4_000));
    spikes.wait(300_000);
    expect(spikes.rounds([4_000])).toEqual([false]);

    const slow = link();
    slow.rounds(times(4, 4_000));
    slow.wait(300_000);
    expect(slow.rounds(times(12, 80))).toEqual([...times(11, 0).map(() => true), false]);

    const losing = link();
    losing.rounds(times(12, 0).flatMap(() => [60, 400]));
    losing.wait(300_000);
    expect(losing.rounds(times(24, 60))).toEqual([...times(23, 0).map(() => true), false]);
  });

  it("judges a link that only streams by its activity reports", () => {
    const reports = (delays: ReadonlyArray<number>) => {
      const { reply, wait } = link();
      return delays.map((delay) => {
        wait(75_000 + delay);
        return reply(delay);
      });
    };
    expect(reports(times(4, 1_500)).at(-1)).toEqual(true);
    // Four stalls in twenty minutes, each alone.
    expect(reports(times(4, 0).flatMap(() => [80, 80, 80, 1_200]))).not.toContain(true);
  });

  it("counts a request given up on once it is late, and learns nothing from an earlier one", () => {
    const giveUps = (waited: number) => {
      const { giveUp, rounds, wait } = link();
      return {
        rounds,
        giveUp: (count: number) =>
          times(count, waited).map((delay) => {
            wait(75_000);
            return giveUp(delay);
          }),
      };
    };
    expect(giveUps(15_000).giveUp(4).at(-1)).toEqual(true);

    const early = giveUps(900);
    early.rounds(times(4, 1_500));
    expect(early.giveUp(12).at(-1)).toEqual(true);
  });

  it("ignores what a suspension held up and the first round trip after it", () => {
    const { rounds, reply, resume, wait } = link();
    const openings = times(8, 0).flatMap(() => {
      wait(30_000);
      // This reply reached the app just before the news that it had resumed.
      const early = reply(30_000);
      wait(10);
      resume();
      const spanning = reply(30_000);
      wait(2_000);
      const first = reply(2_000);
      // Sent beside the first one, and held up by the same slow start.
      wait(1_000);
      return [early, spanning, first, reply(2_500)];
    });
    expect(openings).not.toContain(true);
    expect(rounds(times(4, 1_500)).at(-1)).toEqual(true);
  });

  it("judges an SSH forward, but not a server on this device", () => {
    const target = { environmentId: EnvironmentId.make("env"), label: "Host", connectionId: "c" };
    const httpBaseUrl = "http://127.0.0.1:3773";
    const bearer = new BearerConnectionTarget(target);
    expect(crossesNetwork({ target: new SshConnectionTarget(target), httpBaseUrl })).toEqual(true);
    expect(crossesNetwork({ target: bearer, httpBaseUrl })).toEqual(false);
    expect(crossesNetwork({ target: bearer, httpBaseUrl: "http://192.168.1.2:3773" })).toEqual(
      true,
    );
  });
});
