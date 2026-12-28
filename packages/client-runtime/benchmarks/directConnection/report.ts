import type {
  DirectionCounts,
  LinkCounts,
} from "../../../../apps/server/testkit/topology/WireCounter.ts";
import type { Milestone } from "./measuredClient.ts";
import type { LoggedRequest } from "./requestLog.ts";

const MILESTONES = {
  firstList: "First machine's list",
  everyList: "Every machine's list",
  openThread: "Open thread",
  waitingRequest: "First waiting request",
} as const;
export type MilestoneName = keyof typeof MILESTONES;

export interface MeasuredConnect {
  readonly client: string;
  readonly openEnvironment: string;
  readonly waitingEnvironment: string;
  readonly shown: Readonly<Record<MilestoneName, Milestone>>;
}

/** What a client's start costs that does not depend on timing, so a change of it is a decision. */
export interface ConnectBudget {
  /** WebSockets to one machine. How many connections carry its HTTP requests depends on timing. */
  readonly connections: number;
  /** The round in which each thing is asked for: see `LoggedRequest.round`. */
  readonly rounds: {
    readonly list: number;
    readonly openThread: number;
    readonly waitingRequest: number;
  };
  /** What the open thread's machine is asked first, in order. */
  readonly aheadOfOpenThread: ReadonlyArray<string>;
}

const SHELL = "orchestration.subscribeShell";
const THREAD = "orchestration.subscribeThread";
const PENDING_REQUESTS = "orchestration.getPendingRequests";

const roundOf = (requests: ReadonlyArray<LoggedRequest>, environment: string, name: string) => {
  const asked = requests.find(
    (request) => request.environment === environment && request.name === name,
  );
  if (asked === undefined) throw new Error(`${environment} was never asked for ${name}`);
  return asked.round;
};

/** The part of a measured start that the budget holds: what is sent whatever the link's timing. */
export const countsOf = ({
  openEnvironment,
  waitingEnvironment,
  shown,
}: MeasuredConnect): ConnectBudget => {
  const openRequests = shown.openThread.requests.filter(
    ({ environment, hedge }) => environment === openEnvironment && !hedge,
  );
  return {
    connections: Math.max(
      ...Object.values(shown).flatMap(({ requests, counts }) =>
        [...counts.keys()].map(
          (machine) =>
            requests.filter(
              ({ environment, name }) => environment === machine && name === "WebSocket",
            ).length,
        ),
      ),
    ),
    rounds: {
      list: Math.max(
        ...[...shown.everyList.counts.keys()].map((environment) =>
          roundOf(shown.everyList.requests, environment, SHELL),
        ),
      ),
      openThread: roundOf(shown.openThread.requests, openEnvironment, THREAD),
      waitingRequest: roundOf(shown.waitingRequest.requests, waitingEnvironment, PENDING_REQUESTS),
    },
    aheadOfOpenThread: openRequests
      .slice(
        0,
        openRequests.findIndex(({ name }) => name === THREAD),
      )
      .map(({ name }) => name),
  };
};

const count = (value: number) => value.toLocaleString("en-US");
const total = (counts: ReadonlyArray<LinkCounts>, read: (counts: LinkCounts) => number) =>
  counts.reduce((sum, link) => sum + read(link), 0);
const bytes = ({ wireBytes, resentBytes }: DirectionCounts) => wireBytes + resentBytes;

export const formatConnect = (connect: MeasuredConnect): string => {
  const { rounds } = countsOf(connect);
  const roundAt: Record<MilestoneName, number> = {
    firstList: rounds.list,
    everyList: rounds.list,
    openThread: rounds.openThread,
    waitingRequest: rounds.waitingRequest,
  };
  const names = Object.keys(MILESTONES) as ReadonlyArray<MilestoneName>;
  const last = names
    .map((name) => connect.shown[name])
    .reduce((left, right) => (right.requests.length > left.requests.length ? right : left));
  return [
    `### ${connect.client}`,
    "",
    "| Until | Rounds | TCP connections | Requests | Round trips | Bytes received | Bytes sent |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...names.map((name) => {
      const { requests, counts } = connect.shown[name];
      const links = [...counts.values()];
      return `| ${[
        MILESTONES[name],
        roundAt[name],
        total(links, ({ connections }) => connections),
        requests.length,
        total(links, ({ roundTrips }) => roundTrips),
        count(total(links, ({ toClient }) => bytes(toClient))),
        count(total(links, ({ toServer }) => bytes(toServer))),
      ].join(" | ")} |`;
    }),
    "",
    "<details><summary>Requests in order</summary>",
    "",
    "| # | Machine | Round | Request | Answer, decoded bytes |",
    "| ---: | --- | ---: | --- | ---: |",
    ...last.requests.map(
      ({ environment, round, name, hedge, answered, answerBytes }, index) =>
        `| ${index + 1} | ${environment} | ${round} | \`${name}\`${hedge ? " (second attempt)" : ""} | ${answered ? count(answerBytes) : ""} |`,
    ),
    "",
    "</details>",
    "",
  ].join("\n");
};

const tally = (requests: ReadonlyArray<LoggedRequest>) => {
  const times = new Map<string, number>();
  for (const { name } of requests) times.set(name, (times.get(name) ?? 0) + 1);
  return [...times].map(([name, asked]) => `${asked} \`${name}\``).join(", ") || "none";
};

/** What passed on each link between two readings. */
export const formatIdle = (input: {
  readonly client: string;
  readonly minutes: number;
  readonly before: Milestone;
  readonly after: Milestone;
}): string =>
  [
    `### ${input.client}, idle for ${input.minutes} minutes`,
    "",
    "| Machine | Bytes received | Bytes sent | Messages received | Messages sent |",
    "| --- | ---: | ---: | ---: | ---: |",
    ...[...input.after.counts].map(([environment, after]) => {
      const before = input.before.counts.get(environment);
      if (before === undefined) throw new Error(`${environment} was not measured before`);
      const during = (read: (counts: LinkCounts) => number) => count(read(after) - read(before));
      return `| ${[
        environment,
        during(({ toClient }) => bytes(toClient)),
        during(({ toServer }) => bytes(toServer)),
        during(({ toClient }) => toClient.frames),
        during(({ toServer }) => toServer.frames),
      ].join(" | ")} |`;
    }),
    "",
    `Requests meanwhile: ${tally(input.after.requests.slice(input.before.requests.length))}.`,
    "",
  ].join("\n");
