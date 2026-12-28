import * as NodeNet from "node:net";

import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import { makeWireCounter, type Direction, type LinkCounts } from "./WireCounter.ts";

const LOOPBACK = "127.0.0.1";
/** The payload of one TCP segment on Ethernet: what one lost packet costs. */
const SEGMENT_BYTES = 1_448;
/** How much a sender may have under way on one connection before it has to wait. */
const WINDOW_BYTES = 1024 * 1024;

class LinkListenError extends Schema.TaggedError<LinkListenError>()("LinkListenError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "The link could not listen on this computer.";
  }
}

export interface LinkConditions {
  /** How long bytes take in one direction. A new connection first costs one round trip of it. */
  readonly delay?: Duration.Input;
  /**
   * Share of segments lost, from 0 to 1. TCP hides a loss, so it shows as bytes sent again and one
   * more round trip. Which segments are lost follows from the bytes sent and not from chance.
   */
  readonly loss?: number;
  /** What all connections of the link share, for each direction. */
  readonly bytesPerSecond?: number;
}

export interface Hold {
  /** Settles once bytes that this hold keeps back have reached the link. */
  readonly arrived: Effect.Effect<void>;
  /** Lets through what was kept back, in order. */
  readonly release: Effect.Effect<void>;
}

/**
 * Stands between the two ends of every connection: sees what is about to be delivered and returns
 * what is delivered instead. TCP decides where the bytes are split, and a changed length has to
 * agree with the HTTP or WebSocket headers around it.
 */
export type Middle = (passing: {
  readonly direction: Direction;
  readonly bytes: Uint8Array;
}) => Uint8Array;

export interface Link {
  /** Where a client reaches the server through this link. It stays the same for the link's life. */
  readonly url: string;
  readonly counts: Effect.Effect<LinkCounts>;
  /** Replaces the conditions, for bytes that arrive from now on. */
  readonly setConditions: (conditions: LinkConditions) => Effect.Effect<void>;
  /** Keeps bytes back while connections stay open, as when packets are lost without an answer. */
  readonly hold: (...directions: ReadonlyArray<Direction>) => Effect.Effect<Hold>;
  /** Resets every connection, what is under way included, and each new one until `heal`. */
  readonly cut: Effect.Effect<void>;
  readonly heal: Effect.Effect<void>;
  readonly setMiddle: (middle: Middle | undefined) => Effect.Effect<void>;
}

type Passing =
  | {
      readonly _tag: "Bytes";
      readonly bytes: Uint8Array;
      readonly resent: number;
      readonly deliverAt: number;
    }
  | { readonly _tag: "End" };

interface Held {
  readonly directions: ReadonlyArray<Direction>;
  readonly arrived: Deferred.Deferred<void>;
  readonly released: Deferred.Deferred<void>;
}

/**
 * A proxy on this computer in front of the port `target` names, asked for on each connection.
 * With `target` undefined the link is a route that takes a connection and never answers.
 */
export const makeLink = Effect.fn("Topology.makeLink")(function* (
  target: Effect.Effect<number> | undefined,
): Effect.fn.Return<Link, LinkListenError, Scope.Scope> {
  const clock = yield* Clock.Clock;
  const counter = makeWireCounter();
  const holds = new Set<Held>();
  const resets = new Set<Deferred.Deferred<void>>();
  const lanes = {
    toServer: { freeAt: 0, lostSegments: 0 },
    toClient: { freeAt: 0, lostSegments: 0 },
  };
  let conditions: LinkConditions = {};
  let middle: Middle | undefined;
  let isCut = false;

  const heldBy = (direction: Direction) =>
    [...holds].find((held) => held.directions.includes(direction));

  const delayMillis = () => Duration.toMillis(conditions.delay ?? 0);

  /** Takes a place for `size` bytes in the direction's queue, starting no sooner than `from`. */
  const schedule = (direction: Direction, size: number, from: number) => {
    const { loss = 0, bytesPerSecond = Infinity } = conditions;
    const lane = lanes[direction];
    const owed = lane.lostSegments + (size / SEGMENT_BYTES) * loss;
    const lost = Math.floor(owed);
    lane.lostSegments = owed - lost;
    const resent = lost * SEGMENT_BYTES;
    lane.freeAt = Math.max(lane.freeAt, from) + ((size + resent) / bytesPerSecond) * 1_000;
    const oneWay = delayMillis();
    return { resent, deliverAt: lane.freeAt + oneWay + (lost > 0 ? 2 * oneWay : 0) };
  };

  const receive = (
    from: NodeNet.Socket,
    direction: Direction,
    passing: Queue.Queue<Passing>,
    openFrom: number,
  ) => {
    let underWay = 0;
    from.on("data", (bytes) => {
      underWay += bytes.length;
      if (underWay > WINDOW_BYTES) from.pause();
      Queue.offerUnsafe(passing, {
        _tag: "Bytes",
        bytes,
        ...schedule(direction, bytes.length, Math.max(clock.currentTimeMillisUnsafe(), openFrom)),
      });
      const held = heldBy(direction);
      if (held !== undefined) Deferred.doneUnsafe(held.arrived, Effect.void);
    });
    from.on("end", () => Queue.offerUnsafe(passing, { _tag: "End" }));
    return (size: number) => {
      underWay -= size;
      if (underWay <= WINDOW_BYTES) from.resume();
    };
  };

  const passHolds = Effect.fnUntraced(function* (direction: Direction, passing: Passing) {
    let held = heldBy(direction);
    while (held !== undefined) {
      if (passing._tag === "Bytes") yield* Deferred.succeed(held.arrived, undefined);
      yield* Deferred.await(held.released);
      held = heldBy(direction);
    }
  });

  /** The next bytes of a direction, once their time has come and nothing holds them. */
  const nextToDeliver = Effect.fnUntraced(function* (
    direction: Direction,
    queue: Queue.Queue<Passing>,
  ) {
    const passing = yield* Queue.take(queue);
    if (passing._tag === "Bytes") {
      const wait = passing.deliverAt - clock.currentTimeMillisUnsafe();
      if (wait > 0) yield* Effect.sleep(wait);
    }
    yield* passHolds(direction, passing);
    return passing;
  });

  const connectTo = (port: number, reset: Deferred.Deferred<void>) =>
    Effect.callback<NodeNet.Socket>((resume) => {
      const server = NodeNet.connect({ host: LOOPBACK, port, allowHalfOpen: true });
      server.once("connect", () => resume(Effect.succeed(server)));
      server.on("error", () => Deferred.doneUnsafe(reset, Effect.void));
      return Effect.sync(() => server.destroy());
    });

  const carry = Effect.fnUntraced(function* (client: NodeNet.Socket) {
    const reset = yield* Deferred.make<void>();
    client.on("error", () => Deferred.doneUnsafe(reset, Effect.void));
    if (client.destroyed) return;
    if (isCut) {
      client.resetAndDestroy();
      return;
    }
    resets.add(reset);
    counter.opened();
    const count = counter.connection();
    const toServer = yield* Queue.unbounded<Passing>();
    const toClient = yield* Queue.unbounded<Passing>();
    const openFrom = clock.currentTimeMillisUnsafe() + 2 * delayMillis();
    const clientRead = receive(client, "toServer", toServer, openFrom);
    let server: NodeNet.Socket | undefined;
    let serverRead: ((size: number) => void) | undefined;

    const deliver = (
      direction: Direction,
      passing: Extract<Passing, { _tag: "Bytes" }>,
      to: NodeNet.Socket | undefined,
      wasRead: ((size: number) => void) | undefined,
    ) => {
      const bytes =
        middle === undefined ? passing.bytes : middle({ direction, bytes: passing.bytes });
      counter.resent(direction, passing.resent);
      count(direction, bytes);
      if (to === undefined) wasRead?.(passing.bytes.length);
      else to.write(bytes, () => wasRead?.(passing.bytes.length));
    };

    const carryToServer = Effect.gen(function* () {
      while (true) {
        const passing = yield* nextToDeliver("toServer", toServer);
        if (passing._tag === "End") {
          if (server === undefined) Queue.offerUnsafe(toClient, passing);
          else server.end();
          return;
        }
        if (server === undefined && target !== undefined) {
          server = yield* connectTo(yield* target, reset);
          counter.reachedServer();
          serverRead = receive(server, "toClient", toClient, 0);
        }
        deliver("toServer", passing, server, clientRead);
      }
    });
    const carryToClient = Effect.gen(function* () {
      while (true) {
        const passing = yield* nextToDeliver("toClient", toClient);
        if (passing._tag === "End") {
          yield* Effect.callback<void>((resume) => {
            client.end(() => resume(Effect.void));
          });
          return;
        }
        deliver("toClient", passing, client, serverRead);
      }
    });

    yield* Effect.all([carryToServer, carryToClient], {
      concurrency: "unbounded",
      discard: true,
    }).pipe(
      Effect.raceFirst(Deferred.await(reset)),
      Effect.ensuring(
        Effect.sync(() => {
          resets.delete(reset);
          counter.closed();
          // A reset after an ordinary end would discard bytes the client has yet to read.
          const wasReset = Deferred.isDoneUnsafe(reset);
          for (const socket of [client, server]) {
            if (wasReset) socket?.resetAndDestroy();
            else socket?.destroy();
          }
        }),
      ),
    );
  });

  const accepted = yield* Queue.unbounded<NodeNet.Socket>();
  const listener = NodeNet.createServer({ allowHalfOpen: true }, (client) => {
    // Until its carrier starts, an error would have no listener and end the test process.
    client.on("error", () => {});
    Queue.offerUnsafe(accepted, client);
  });
  const port = yield* Effect.acquireRelease(
    Effect.callback<number, LinkListenError>((resume) => {
      listener.once("error", (cause) => resume(Effect.fail(new LinkListenError({ cause }))));
      listener.listen(0, LOOPBACK, () => {
        const address = listener.address();
        resume(
          address === null || typeof address === "string"
            ? Effect.die("a link listens on a TCP port")
            : Effect.succeed(address.port),
        );
      });
    }),
    () => Effect.sync(() => listener.close()),
  );
  yield* Queue.take(accepted).pipe(
    Effect.flatMap((client) => Effect.forkScoped(carry(client))),
    Effect.forever,
    Effect.forkScoped,
  );

  return {
    url: `http://${LOOPBACK}:${port}`,
    counts: Effect.sync(counter.counts),
    setConditions: (next) =>
      Effect.sync(() => {
        conditions = next;
      }),
    hold: (...directions) =>
      Effect.sync(() => {
        const held: Held = {
          directions,
          arrived: Deferred.makeUnsafe(),
          released: Deferred.makeUnsafe(),
        };
        holds.add(held);
        return {
          arrived: Deferred.await(held.arrived),
          release: Effect.suspend(() => {
            holds.delete(held);
            return Effect.asVoid(Deferred.succeed(held.released, undefined));
          }),
        };
      }),
    cut: Effect.suspend(() => {
      isCut = true;
      return Effect.forEach(resets, (reset) => Deferred.succeed(reset, undefined), {
        discard: true,
      });
    }),
    heal: Effect.sync(() => {
      isCut = false;
    }),
    setMiddle: (next) =>
      Effect.sync(() => {
        middle = next;
      }),
  };
});
