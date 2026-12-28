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
    startOver: () => quality.startOver(),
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

/** A link with a share of its replies later than the rest. */
const unsteady =
  (base: Delay, share: number, extra: Delay): Delay =>
  (random) =>
    base(random) + (random() < share ? extra(random) : 0);

/** A 50 to 70 ms link that loses this share of packets each way, resent as TCP does. */
const lossy =
  (loss: number): Delay =>
  (random) => {
    let delay = between(50, 70)(random);
    for (let direction = 0; direction < 2; direction += 1) {
      for (let resend = 250; random() < loss; resend *= 2) delay += resend;
    }
    return delay;
  };

function shareSlow(delay: Delay) {
  const random = seededRandom();
  const seen = link().rounds(Array.from({ length: 8_000 }, () => delay(random)));
  return seen.filter(Boolean).length / seen.length;
}

describe("link quality", () => {
  // A wrong label on a healthy link is worse than a missing one, so none of these may ever show.
  it.each([
    [
      "LTE whose radio wakes up for most replies",
      unsteady(between(60, 100), 0.7, between(200, 260)),
    ],
    ["Wi-Fi with a quarter 170 to 300 ms later", unsteady(() => 20, 0.25, between(170, 300))],
    ["a 2 ms LAN with a fifth at 160 ms", unsteady(between(1, 2), 0.2, () => 158)],
    ["replies anywhere from 20 to 600 ms", between(20, 600)],
    ["a steady 900 ms", between(850, 950)],
    ["5% loss", lossy(0.05)],
    ["10% loss", lossy(0.1)],
  ])("never shows %s as slow", (_name, delay) => {
    expect(shareSlow(delay)).toEqual(0);
  });

  it.each([
    ["a steady 1.2 s", between(1_100, 1_300)],
    ["0.9 to 1.5 s", between(900, 1_500)],
    ["a delay that wavers around one second", between(950, 1_050)],
    ["stalls in two replies of five", unsteady(() => 60, 0.4, between(1_500, 3_000))],
    ["50% loss", lossy(0.5)],
  ])("shows %s as slow", (_name, delay) => {
    expect(shareSlow(delay)).toBeGreaterThan(0.9);
  });

  it("shows four late rounds of twelve, and clears after twelve in time", () => {
    const { rounds } = link();
    const spread = [1_000, ...times(4, 999), 1_000, ...times(4, 999), 1_000, 1_000];
    expect(rounds(spread)).toEqual([...times(11, 0).map(() => false), true]);
    expect(rounds(times(12, 999))).toEqual([...times(11, 0).map(() => true), false]);

    const wider = [1_000, ...times(4, 999), 1_000, ...times(5, 999), 1_000, 1_000];
    expect(link().rounds(wider)).not.toContain(true);
  });

  it("does not flap when the delay moves to and fro across the limit", () => {
    const seen = link().rounds(times(10, 0).flatMap(() => [...times(6, 1_010), ...times(6, 990)]));
    const changes = seen.filter((slow, index) => slow !== (seen[index - 1] ?? false));
    expect(changes).toEqual([true]);
  });

  it("counts replies within ten seconds as one round, by its slowest", () => {
    const burst = (every: number, count: number) => {
      const { reply, wait } = link();
      return times(count, every).map((millis) => {
        wait(millis);
        return reply(4_000);
      });
    };
    expect(burst(1_000, 30)).not.toContain(true);
    expect(burst(1_000, 31).at(-1)).toEqual(true);

    const { reply, wait } = link();
    const seen = times(4, 0).map(() => {
      wait(ROUND_MS);
      reply(1_500);
      wait(100);
      return reply(50);
    });
    expect(seen.at(-1)).toEqual(true);
  });

  it("judges a link that only streams by its activity reports", () => {
    const reports = (delays: ReadonlyArray<number>) => {
      const { reply, wait } = link();
      return delays.map((delay) => {
        wait(75_000 + delay);
        return reply(delay);
      });
    };
    // A report that is given up on ends 15 seconds after it was due.
    expect(reports(times(4, 15_000)).at(-1)).toEqual(true);
    // Four stalls in twenty minutes, each alone.
    expect(reports(times(4, 0).flatMap(() => [80, 80, 80, 1_200]))).not.toContain(true);
  });

  it("forgets everything after a long gap or when started over, the label too", () => {
    for (const interrupt of [
      ({ wait }: ReturnType<typeof link>) => wait(141_000),
      ({ startOver }: ReturnType<typeof link>) => startOver(),
    ]) {
      const slow = link();
      expect(slow.rounds(times(4, 4_000)).at(-1)).toEqual(true);
      interrupt(slow);
      expect(slow.rounds([80])).toEqual([false]);

      const almost = link();
      almost.rounds(times(3, 4_000));
      interrupt(almost);
      expect(almost.rounds(times(4, 4_000))).toEqual([false, false, false, true]);
    }
    const { startOver, rounds, wait } = link();
    rounds(times(4, 4_000));
    wait(139_000);
    expect(rounds([80])).toEqual([true]);
    expect(startOver()).toEqual(false);
  });

  it("never shows a healthy link on a phone that is opened briefly, again and again", () => {
    for (const away of [30_000, 200_000]) {
      const { reply, rounds, startOver, wait } = link();
      const seen = times(20, 0).flatMap(() => {
        wait(away);
        // A reply that the suspension held up can reach the app before the news of the resume.
        const early = reply(away);
        startOver();
        const spanning = reply(away);
        wait(2_000);
        return [early, spanning, reply(2_000), ...rounds([80])];
      });
      expect(seen).not.toContain(true);
    }
  });

  it("counts a request given up on once it is late, and learns nothing from an earlier one", () => {
    const { giveUp, rounds, wait } = link();
    const giveUps = (count: number, waited: number) =>
      times(count, waited).map((delay) => {
        wait(75_000);
        return giveUp(delay);
      });
    expect(giveUps(4, 1_000)).toEqual([false, false, false, true]);
    expect(giveUps(12, 999)).not.toContain(false);
    expect(rounds(times(12, 80)).at(-1)).toEqual(false);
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
