/**
 * Which live processes are the server of which launch record. The launch and disconnect scripts here
 * and the desktop app's own reader have to agree on every case.
 *
 * @module ssh/testing
 */

export interface OwnershipProcess {
  /** Undefined for the server of a released app. */
  readonly launchId?: string;
  /** Not the port and the home that the records have. */
  readonly elsewhere?: "port" | "home";
  /** A host wrapper can add an argument to the command that it passes on. */
  readonly extraArgument?: boolean;
  /** Named by its parent, another of the case's processes. */
  readonly below?: string;
}

export interface OwnershipCase {
  readonly name: string;
  /** The live processes by name. */
  readonly processes: Readonly<Record<string, OwnershipProcess>>;
  /** The managed records, in the order in which their PIDs were written. */
  readonly records: ReadonlyArray<{
    readonly key: string;
    /** One of the processes, or "gone". */
    readonly pid: string;
    readonly launchId?: string;
    /** What the record's server is, for the scripts. */
    readonly server: ReadonlyArray<string>;
  }>;
}

const ID_1 = "1700000000-1";
const ID_2 = "1700000000-2";
const ID_3 = "1700000000-3";

export const ownershipCases: ReadonlyArray<OwnershipCase> = [
  // The record has an ID, and a process with that ID lives.
  {
    name: "an ID: its own server",
    processes: { p: { launchId: ID_1 } },
    records: [{ key: "a", pid: "p", launchId: ID_1, server: ["p"] }],
  },
  {
    name: "an ID: its own server below a wrapper",
    processes: { wrapper: { launchId: ID_1 }, p: { launchId: ID_1, below: "wrapper" } },
    records: [{ key: "a", pid: "wrapper", launchId: ID_1, server: ["wrapper", "p"] }],
  },
  {
    name: "an ID: its own server, to which its wrapper passed another argument",
    processes: {
      wrapper: { launchId: ID_1 },
      p: { launchId: ID_1, extraArgument: true, below: "wrapper" },
    },
    records: [{ key: "a", pid: "wrapper", launchId: ID_1, server: ["wrapper", "p"] }],
  },
  {
    name: "an ID: its own server, whose wrapper is gone",
    processes: { p: { launchId: ID_1 } },
    records: [{ key: "a", pid: "gone", launchId: ID_1, server: ["p"] }],
  },
  {
    name: "an ID: its own server, whose wrapper's PID a server with another ID has",
    processes: { p: { launchId: ID_1 }, q: { launchId: ID_2 } },
    records: [
      { key: "a", pid: "q", launchId: ID_1, server: ["p"] },
      { key: "b", pid: "q", launchId: ID_2, server: ["q"] },
    ],
  },
  {
    name: "an ID: its own server, whose wrapper's PID a released app's server has",
    processes: { p: { launchId: ID_1 }, q: {} },
    records: [
      { key: "a", pid: "q", launchId: ID_1, server: ["p"] },
      { key: "b", pid: "q", server: ["q"] },
    ],
  },
  {
    name: "an ID: its own server, whose wrapper's PID an unrecorded server has",
    processes: { p: { launchId: ID_1 }, q: {} },
    records: [{ key: "a", pid: "q", launchId: ID_1, server: ["p"] }],
  },
  {
    name: "an ID: its own server, although a later record of a dead one names its PID",
    processes: { p: { launchId: ID_1 } },
    records: [
      { key: "a", pid: "p", launchId: ID_1, server: ["p"] },
      { key: "b", pid: "p", launchId: ID_2, server: [] },
    ],
  },
  // The record has an ID, and no process with that ID lives.
  {
    name: "an ID: nothing left",
    processes: {},
    records: [{ key: "a", pid: "gone", launchId: ID_1, server: [] }],
  },
  {
    name: "an ID: a server with another ID at its PID, on record elsewhere",
    processes: { p: { launchId: ID_2 } },
    records: [
      { key: "a", pid: "p", launchId: ID_1, server: [] },
      { key: "b", pid: "p", launchId: ID_2, server: ["p"] },
    ],
  },
  {
    name: "an ID: an unrecorded server with another ID at its PID",
    processes: { p: { launchId: ID_2 } },
    records: [{ key: "a", pid: "p", launchId: ID_1, server: [] }],
  },
  {
    name: "an ID: a server that a released app launched over the record, with the PID of the one before",
    processes: { p: {} },
    records: [{ key: "a", pid: "p", launchId: ID_1, server: ["p"] }],
  },
  {
    name: "an ID: the same, and the older record of a dead server names that PID too",
    processes: { p: {} },
    records: [
      { key: "old", pid: "p", server: [] },
      { key: "old-with-id", pid: "p", launchId: ID_3, server: [] },
      { key: "a", pid: "p", launchId: ID_1, server: ["p"] },
    ],
  },
  {
    name: "an ID: a released app's server of a later record at its PID",
    processes: { p: {} },
    records: [
      { key: "a", pid: "p", launchId: ID_1, server: [] },
      { key: "b", pid: "p", server: ["p"] },
    ],
  },
  {
    name: "an ID: a released app's server at its PID, below the wrapper of a later record",
    processes: { wrapper: {}, p: { below: "wrapper" } },
    records: [
      { key: "a", pid: "p", launchId: ID_1, server: [] },
      { key: "b", pid: "wrapper", server: ["wrapper", "p"] },
    ],
  },
  {
    name: "an ID: a server on another port at its PID",
    processes: { p: { elsewhere: "port" } },
    records: [{ key: "a", pid: "p", launchId: ID_1, server: [] }],
  },
  {
    name: "an ID: a server for another home at its PID",
    processes: { p: { elsewhere: "home" } },
    records: [{ key: "a", pid: "p", launchId: ID_1, server: [] }],
  },
  // The record has no ID: a released app wrote it, or a launch was cut short before it wrote one.
  {
    name: "no ID: nothing left",
    processes: {},
    records: [{ key: "a", pid: "gone", server: [] }],
  },
  {
    name: "no ID: a released app's server",
    processes: { p: {} },
    records: [{ key: "a", pid: "p", server: ["p"] }],
  },
  {
    name: "no ID: a released app's server with another argument",
    processes: { p: { extraArgument: true } },
    records: [{ key: "a", pid: "p", server: ["p"] }],
  },
  {
    name: "no ID: a released app's server below a wrapper",
    processes: { wrapper: {}, p: { below: "wrapper" } },
    records: [{ key: "a", pid: "wrapper", server: ["wrapper", "p"] }],
  },
  {
    name: "no ID: a released app's server of a later record at its PID",
    processes: { p: {} },
    records: [
      { key: "a", pid: "p", server: [] },
      { key: "b", pid: "p", server: ["p"] },
    ],
  },
  {
    name: "no ID: a released app's server at its PID, below the wrapper of a later record",
    processes: { wrapper: {}, p: { below: "wrapper" } },
    records: [
      { key: "a", pid: "p", server: [] },
      { key: "b", pid: "wrapper", server: ["wrapper", "p"] },
    ],
  },
  {
    name: "no ID: a wrapper at its PID, of a server that a later record names itself",
    processes: { wrapper: {}, p: { below: "wrapper" } },
    records: [
      { key: "a", pid: "wrapper", server: [] },
      { key: "b", pid: "p", server: ["p"] },
    ],
  },
  {
    name: "no ID: a server on another port at its PID",
    processes: { p: { elsewhere: "port" } },
    records: [{ key: "a", pid: "p", server: [] }],
  },
  {
    name: "no ID: a server for another home at its PID",
    processes: { p: { elsewhere: "home" } },
    records: [{ key: "a", pid: "p", server: [] }],
  },
  {
    name: "no ID: a server with an ID that no record has",
    processes: { wrapper: { launchId: ID_1 }, p: { launchId: ID_1, below: "wrapper" } },
    records: [{ key: "a", pid: "wrapper", server: ["wrapper", "p"] }],
  },
  {
    name: "no ID: a server with an ID that an earlier record has",
    processes: { p: { launchId: ID_1 } },
    records: [
      { key: "b", pid: "p", launchId: ID_1, server: ["p"] },
      { key: "a", pid: "p", server: [] },
    ],
  },
  {
    name: "no ID: a server with an ID at its PID, below the wrapper of a later launch cut short",
    processes: { wrapper: { launchId: ID_1 }, p: { launchId: ID_1, below: "wrapper" } },
    records: [
      { key: "a", pid: "p", server: [] },
      { key: "b", pid: "wrapper", server: ["wrapper", "p"] },
    ],
  },
  {
    name: "no ID: the same, and the wrapper passed another argument to the server",
    processes: {
      wrapper: { launchId: ID_1 },
      p: { launchId: ID_1, extraArgument: true, below: "wrapper" },
    },
    records: [
      { key: "a", pid: "p", server: [] },
      { key: "b", pid: "wrapper", server: ["wrapper", "p"] },
    ],
  },
  {
    name: "no ID: a released app's server below a wrapper that passed it another argument",
    processes: { wrapper: {}, p: { extraArgument: true, below: "wrapper" } },
    records: [
      { key: "a", pid: "p", server: [] },
      { key: "b", pid: "wrapper", server: ["wrapper", "p"] },
    ],
  },
  {
    name: "no ID: a server with an ID on another port at its PID",
    processes: { p: { launchId: ID_1, elsewhere: "port" } },
    records: [{ key: "a", pid: "p", server: [] }],
  },
];
