/** Which way bytes travel on a link. */
export type Direction = "toServer" | "toClient";

export interface DirectionCounts {
  /** Every byte that arrived, HTTP heads and frame headers included, so after compression. */
  readonly wireBytes: number;
  /** Bytes sent a second time because simulated loss dropped them. Not part of `wireBytes`. */
  readonly resentBytes: number;
  /** WebSocket data frames. A message sent in fragments has several. */
  readonly frames: number;
  /** WebSocket ping, pong and close frames. */
  readonly controlFrames: number;
}

export interface LinkCounts {
  /** TCP connections the client opened while the link was not cut. */
  readonly connections: number;
  /** Those of `connections` that have ended, whichever side ended them. */
  readonly closed: number;
  /**
   * One for each connection that reached the server, and one each time the server answers what the
   * client sent since its last answer. Connections used side by side are added up.
   */
  readonly roundTrips: number;
  readonly toServer: DirectionCounts;
  readonly toClient: DirectionCounts;
}

const FIRST_CONTROL_OPCODE = 8;

/** Counts the WebSocket frames of one direction from their headers, however TCP splits them. */
const makeFrameReader = (onFrame: (control: boolean) => void) => {
  let header: Array<number> = [];
  let payloadLeft = 0;
  return (bytes: Uint8Array) => {
    let at = 0;
    while (at < bytes.length) {
      if (payloadLeft > 0) {
        const skipped = Math.min(payloadLeft, bytes.length - at);
        payloadLeft -= skipped;
        at += skipped;
        continue;
      }
      header.push(bytes[at]!);
      at += 1;
      if (header.length < 2) continue;
      const length = header[1]! & 0x7f;
      const lengthBytes = length === 126 ? 2 : length === 127 ? 8 : 0;
      const maskBytes = (header[1]! & 0x80) === 0 ? 0 : 4;
      if (header.length < 2 + lengthBytes + maskBytes) continue;
      payloadLeft =
        lengthBytes === 0
          ? length
          : header.slice(2, 2 + lengthBytes).reduce((total, byte) => total * 256 + byte, 0);
      onFrame((header[0]! & 0x0f) >= FIRST_CONTROL_OPCODE);
      header = [];
    }
  };
};

const UPGRADED = "HTTP/1.1 101 ";
const HEAD_END = "\r\n\r\n";

const noCounts = () => ({ wireBytes: 0, resentBytes: 0, frames: 0, controlFrames: 0 });

/** The running totals of one link. */
export const makeWireCounter = () => {
  const totals = {
    connections: 0,
    closed: 0,
    roundTrips: 0,
    toServer: noCounts(),
    toClient: noCounts(),
  };
  return {
    counts: (): LinkCounts => ({
      ...totals,
      toServer: { ...totals.toServer },
      toClient: { ...totals.toClient },
    }),
    opened: () => {
      totals.connections += 1;
    },
    closed: () => {
      totals.closed += 1;
    },
    reachedServer: () => {
      totals.roundTrips += 1;
    },
    resent: (direction: Direction, bytes: number) => {
      totals[direction].resentBytes += bytes;
    },
    /** Counts what passes on one connection, in the order each side receives it. */
    connection: () => {
      const frameReader = (direction: Direction) =>
        makeFrameReader((control) => {
          totals[direction][control ? "controlFrames" : "frames"] += 1;
        });
      let frames: Record<Direction, (bytes: Uint8Array) => void> | undefined;
      let unanswered = false;
      let answerHead: string | undefined;

      const readAnswerHead = (bytes: Uint8Array) => {
        if (answerHead === undefined) return;
        // latin1 keeps one character per byte, so a string index is a byte index.
        answerHead += Buffer.from(bytes).toString("latin1");
        const probe = answerHead.slice(0, UPGRADED.length);
        if (probe !== UPGRADED.slice(0, probe.length)) {
          answerHead = undefined;
          return;
        }
        const end = answerHead.indexOf(HEAD_END);
        if (end === -1) return;
        const firstFrames = Buffer.from(answerHead.slice(end + HEAD_END.length), "latin1");
        answerHead = undefined;
        frames = { toServer: frameReader("toServer"), toClient: frameReader("toClient") };
        frames.toClient(firstFrames);
      };

      return (direction: Direction, bytes: Uint8Array) => {
        totals[direction].wireBytes += bytes.length;
        if (direction === "toServer") {
          unanswered = true;
          if (frames === undefined) answerHead = "";
          else frames.toServer(bytes);
          return;
        }
        if (unanswered) {
          unanswered = false;
          totals.roundTrips += 1;
        }
        if (frames === undefined) readAnswerHead(bytes);
        else frames.toClient(bytes);
      };
    },
  };
};

export type WireCounter = ReturnType<typeof makeWireCounter>;
