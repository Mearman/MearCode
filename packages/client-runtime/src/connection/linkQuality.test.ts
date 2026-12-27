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

/** Round trips of a 50 to 70 ms link whose sender resends a lost packet as TCP does. */
function lossyDelays(count: number, loss: number) {
  let seed = 1;
  const random = () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32;
    return seed / 2 ** 32;
  };
  return Array.from({ length: count }, () => {
    let delay = 50 + 20 * random();
    // The ping and the pong can each be lost, more than once.
    for (let direction = 0; direction < 2; direction += 1) {
      for (let resend = 250; random() < loss; resend *= 2) delay += resend;
    }
    return delay;
  });
}

const shareSlow = (loss: number) => {
  const seen = link().rounds(lossyDelays(5_000, loss));
  return seen.filter(Boolean).length / seen.length;
};

describe("link quality", () => {
  it("is slow once high delay lasts, and recovers once the link has been quick for a while", () => {
    const { rounds } = link();
    expect(rounds(times(6, 80))).not.toContain(true);
    expect(rounds(times(4, 1_500))).toEqual([false, false, false, true]);
    expect(rounds(times(12, 80))).toEqual([...times(11, 0).map(() => true), false]);
  });

  it("is slow when a fifth of the packets are lost, and not when one in a hundred is", () => {
    expect(shareSlow(0.2)).toBeGreaterThan(0.9);
    expect(shareSlow(0.01)).toBeLessThan(0.02);
  });

  it("does not take a longer route for loss", () => {
    const { rounds } = link();
    expect(rounds([...times(18, 50), ...times(18, 400)])).not.toContain(true);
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

  it("neither adds up spikes that lie far apart nor clears on one reply after a pause", () => {
    const spikes = link();
    spikes.rounds(times(3, 4_000));
    spikes.wait(3_600_000);
    expect(spikes.rounds([4_000])).toEqual([false]);

    const slow = link();
    slow.rounds(times(4, 4_000));
    slow.wait(3_600_000);
    expect(slow.rounds([80])).toEqual([true]);
  });

  it("still judges a streaming link, where only activity reports are timed", () => {
    const { rounds, reply, wait } = link();
    const reports = (delays: ReadonlyArray<number>) =>
      delays.map((delay) => {
        wait(75_000);
        return reply(delay);
      });
    rounds(times(6, 80));
    expect(reports(times(4, 1_500)).at(-1)).toEqual(true);
    expect(reports(times(12, 80)).at(-1)).toEqual(false);
  });

  it("counts a request given up on as late, unless it was given up on early", () => {
    const giveUp = (waited: number) => {
      const { giveUp, wait } = link();
      return times(4, waited).map((delay) => {
        wait(75_000);
        return giveUp(delay);
      });
    };
    expect(giveUp(15_000).at(-1)).toEqual(true);
    expect(giveUp(300)).not.toContain(true);
  });

  it("ignores what a suspension held up and the first round trip after it", () => {
    const { rounds, reply, resume, wait } = link();
    const openings = Array.from({ length: 8 }, () => {
      wait(30_000);
      // This reply reached the app just before the news that it had resumed.
      const early = reply(30_000);
      wait(10);
      resume();
      const spanning = reply(30_000);
      wait(2_000);
      return [early, spanning, reply(2_000), ...rounds([80])];
    });
    expect(openings.flat()).not.toContain(true);
    expect(rounds(times(4, 1_500)).at(-1)).toEqual(true);
  });

  it("does not flap when the delay hovers around the limit", () => {
    const { rounds } = link();
    const hovering = Array.from({ length: 5 }, () => [
      ...times(18, 1_010),
      ...times(18, 990),
    ]).flat();
    const seen = rounds(hovering);
    const changes = seen.filter((slow, index) => slow !== (seen[index - 1] ?? false));
    expect(changes).toEqual([true]);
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
