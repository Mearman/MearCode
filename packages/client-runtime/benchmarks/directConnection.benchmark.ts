// What a client's start costs over a direct connection, counted in requests, round trips and bytes.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Writes the optional report in Node.
import * as NodeFS from "node:fs";

import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import type { LinkConditions } from "../../../apps/server/testkit/topology/Link.ts";
import { layerServices } from "../../../apps/server/testkit/topology/node.ts";
import {
  clockOf,
  makeSkippableTime,
  TIME_SKIP,
} from "../../../apps/server/testkit/topology/skippableTime.ts";
import { syncNow } from "../src/state/lowData.ts";
import * as Topology from "../../../apps/server/testkit/topology/Topology.ts";
import {
  type AppReads,
  MOBILE_NITRO_READS,
  MOBILE_READS,
  WEB_READS,
} from "./directConnection/firstScreenReads.ts";
import * as FirstScreens from "./directConnection/firstScreens.ts";
import { startMeasuredClient } from "./directConnection/measuredClient.ts";
import { type LoggedRequest, SILENT_SUBSCRIPTION } from "./directConnection/requestLog.ts";
import {
  type ConnectBudget,
  countsOf,
  formatConnect,
  formatIdle,
  type MeasuredConnect,
} from "./directConnection/report.ts";
import { seed } from "./directConnection/seed.ts";

/** A phone on a mobile network. */
const MOBILE_NETWORK: LinkConditions = { delay: "50 millis", bytesPerSecond: 1_000_000 };
/** A desktop on a link that is slow and loses one segment in ten. */
const POOR_LINK: LinkConditions = { delay: "100 millis", bytesPerSecond: 64_000, loss: 0.1 };

/** Longer than the client waits before it asks a second time, and shorter than it waits in all. */
const SLOW_MILLIS = 3_000;
/** With a slow preflight, the second attempt is the first to send the request itself. */
const SLOW_ANSWERS = [
  "POST /api/auth/websocket-ticket/rpc",
  "OPTIONS /api/auth/websocket-ticket/rpc",
];

/** Sent for the connection, the list, the open thread and the waiting requests on every client. */
const CORE_REQUESTS = new Set([
  "WebSocket",
  "orchestration.getPendingRequests",
  "orchestration.subscribeShell",
  "orchestration.subscribeThread",
  "server.reportClientActivity",
  "subscribeServerConfig",
]);
/** Whether a screen asked for it: HTTP requests, whose names hold a path, serve the connection. */
const isScreenRpc = (name: string) => !name.includes("/") && !CORE_REQUESTS.has(name);
/** Whether it fetches a page of a thread, which saving ahead does and opening one does not. */
const isThreadPage = (name: string) => name.startsWith("GET /api/orchestration/threads/");

/**
 * Exact, so that a saving is recorded like a cost: change these with the code that moves them.
 */
const CLIENTS: ReadonlyArray<{
  readonly name: string;
  readonly screen: FirstScreens.FirstScreen;
  readonly reads: AppReads;
  readonly conditions: LinkConditions;
  readonly budget: ConnectBudget;
}> = [
  {
    name: "Desktop, poor link",
    screen: FirstScreens.WEB,
    reads: WEB_READS,
    conditions: POOR_LINK,
    budget: {
      connections: 1,
      rounds: { list: 5, openThread: 5, waitingRequest: 6 },
      aheadOfOpenThread: [
        "GET /.well-known/t3/environment",
        "OPTIONS /api/auth/websocket-ticket/rpc",
        "POST /api/auth/websocket-ticket/rpc",
        "WebSocket",
      ],
    },
  },
  {
    name: "Phone, mobile network",
    screen: FirstScreens.MOBILE,
    reads: MOBILE_READS,
    conditions: MOBILE_NETWORK,
    budget: {
      connections: 1,
      rounds: { list: 4, openThread: 4, waitingRequest: 5 },
      aheadOfOpenThread: [
        "GET /.well-known/t3/environment",
        "POST /api/auth/websocket-ticket/rpc",
        "WebSocket",
      ],
    },
  },
  {
    name: "Nitro phone, mobile network",
    screen: FirstScreens.MOBILE_NITRO,
    reads: MOBILE_NITRO_READS,
    conditions: MOBILE_NETWORK,
    budget: {
      connections: 1,
      rounds: { list: 3, openThread: 3, waitingRequest: 4 },
      aheadOfOpenThread: ["GET /.well-known/t3/environment", "WebSocket"],
    },
  },
];

/** Five minutes. */
const IDLE_SKIPS = 30;
/** Shorter than a client waits for any answer, which takes real time to arrive. */
const CLIENT_STEP = 1_000;
const REPORT_PATH = process.env.T3CODE_DIRECT_CONNECTION_REPORT_PATH;

function publish(sections: ReadonlyArray<string>): void {
  const report = `${sections.join("\n")}\n`;
  // oxlint-disable-next-line effecttsgo/global-console -- Benchmark output prints directly to test stdout.
  console.log(report);
  if (REPORT_PATH) NodeFS.appendFileSync(REPORT_PATH, report);
}

/** Holds the thread the client opens. */
const OPEN_MACHINE = "desktop";
/** Holds a thread that waits for an answer. */
const WAITING_MACHINE = "server";

/** Three machines, each with a thread to list. */
const seededTopology = Effect.gen(function* () {
  const { environments, link } = yield* Topology.make({
    laptop: { skippableTime: true },
    desktop: { skippableTime: true },
    server: { skippableTime: true },
  });
  const seeded = yield* Effect.all(
    [
      seed(environments.laptop, [
        { id: "finished-1", recording: "multi-turn", turns: 1 },
        { id: "finished-2", recording: "multi-turn", turns: 1 },
      ]),
      seed(environments.desktop, [
        { id: "open", recording: "bench-heavy", turns: 3 },
        { id: "finished-3", recording: "multi-turn", turns: 1 },
      ]),
      seed(environments.server, [{ id: "waiting", recording: "approval", turns: 1 }]),
    ],
    { concurrency: "unbounded" },
  );
  const openThread = {
    environmentId: seeded[1].environmentId,
    threadId: ThreadId.make("open"),
    cwd: environments.desktop.workspace,
  };
  /** Connects a fresh client, each machine over a new link. */
  const connect = Effect.fnUntraced(function* (
    conditions: LinkConditions,
    options: Pick<
      Parameters<typeof startMeasuredClient>[0],
      "screen" | "slowAnswer" | "withoutThreadPaging" | "lowData"
    >,
  ) {
    const saved = yield* Effect.forEach(seeded, ({ environment, ...rest }) =>
      Effect.gen(function* () {
        const toEnvironment = yield* link(environment);
        yield* toEnvironment.setConditions(conditions);
        return { ...rest, link: toEnvironment };
      }),
    );
    const client = yield* startMeasuredClient({ ...options, environments: saved, openThread });
    const shown = yield* Effect.all(client.shown, { concurrency: "unbounded" }).pipe(
      Effect.timeoutOrElse({
        duration: "60 seconds",
        orElse: () =>
          Effect.die(
            `Something never showed. Asked for: ${JSON.stringify(client.log.requests(), null, 1)}`,
          ),
      }),
    );
    return { client, shown };
  });
  return { environments, connect };
});

// Moving a server's time on needs signals that Windows does not have.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("a direct connection", () => {
  it.live("asks for the list, the open thread and the waiting request in the recorded rounds", () =>
    Effect.gen(function* () {
      const { environments, connect } = yield* seededTopology;
      const measure = Effect.fnUntraced(function* (
        { name, screen, conditions }: (typeof CLIENTS)[number],
        options: Pick<
          Parameters<typeof startMeasuredClient>[0],
          "slowAnswer" | "withoutThreadPaging"
        > = {},
      ) {
        const { client, shown } = yield* connect(conditions, {
          screen,
          ...options,
        });
        yield* client.atoms.refreshed;
        return {
          client: name,
          openEnvironment: OPEN_MACHINE,
          waitingEnvironment: WAITING_MACHINE,
          shown,
        } satisfies MeasuredConnect;
      }, Effect.scoped);

      const measured = yield* Effect.forEach(CLIENTS, (client) => measure(client));
      publish(measured.map(formatConnect));

      const askedWhenIdle = yield* Effect.gen(function* () {
        const time = makeSkippableTime();
        const idle = yield* Effect.forEach(
          [
            ...CLIENTS.map(({ name, screen }) => ({ name, screen, lowData: false })),
            ...CLIENTS.map(({ name, screen }) => ({
              name: `${name}, low-data mode`,
              screen,
              lowData: true,
            })),
          ],
          ({ name, screen, lowData }) =>
            connect({}, { screen, lowData }).pipe(
              Effect.provideService(Clock.Clock, clockOf(time)),
              Effect.map(({ client }) => ({ name, client })),
            ),
        );
        const skipTime = Effect.gen(function* () {
          yield* Effect.forEach(Object.values(environments), (server) => server.skipTime, {
            concurrency: "unbounded",
            discard: true,
          });
          for (let skipped = 0; skipped < Duration.toMillis(TIME_SKIP); skipped += CLIENT_STEP) {
            yield* Effect.promise(() => time.skip(CLIENT_STEP));
            yield* Effect.forEach(idle, ({ client }) => Effect.promise(client.log.answered), {
              discard: true,
            });
          }
        });
        yield* skipTime;
        const before = idle.map(({ client }) => client.wire());
        for (let skipped = 0; skipped < IDLE_SKIPS; skipped += 1) yield* skipTime;
        publish(
          idle.map(({ name, client }, index) =>
            formatIdle({
              client: name,
              minutes: Duration.toMinutes(Duration.times(TIME_SKIP, IDLE_SKIPS)),
              before: before[index]!,
              after: client.wire(),
            }),
          ),
        );
        const after = idle.map(({ client }) => client.wire());
        for (const { client } of idle.slice(CLIENTS.length)) syncNow(client.registry);
        yield* skipTime;
        const named = (requests: ReadonlyArray<LoggedRequest>) =>
          requests.map(({ environment, name }) => `${environment} ${name}`);
        return idle.map(({ client }, index) => {
          const connecting = before[index]!.requests;
          const waiting = after[index]!.requests;
          return {
            screen: named(connecting.filter(({ name }) => isScreenRpc(name))),
            pages: named(connecting.filter(({ name }) => isThreadPage(name))),
            meanwhile: named(waiting.slice(connecting.length)),
            afterSync: named(client.log.requests().slice(waiting.length)),
          };
        });
      }).pipe(Effect.scoped);

      const [desktop] = CLIENTS;
      const slowed = yield* Effect.forEach(SLOW_ANSWERS, (name) =>
        measure(
          { ...desktop!, name: `Desktop, slow ${name}` },
          { slowAnswer: { name, millis: SLOW_MILLIS } },
        ),
      );
      const older = yield* measure(
        { ...desktop!, name: "Desktop, older server" },
        { withoutThreadPaging: true },
      );
      publish([formatConnect(older)]);

      const inOrder = (requests: ReadonlyArray<string>) => [...new Set(requests)].toSorted();
      /** What the machines are asked for when an app mounts `reads`. */
      const sent = (reads: AppReads["firstScreen"]) =>
        inOrder(
          reads.flatMap(({ sends, everyMachine }) =>
            (everyMachine ? Object.keys(environments) : [OPEN_MACHINE]).map(
              (machine) => `${machine} ${sends}`,
            ),
          ),
        );
      for (const [index, { name, budget, reads }] of CLIENTS.entries()) {
        assert.deepStrictEqual(countsOf(measured[index]!), budget, name);
        // The reads are checked against the apps' sources, so the screens have to match them.
        assert.deepStrictEqual(
          inOrder(askedWhenIdle[index]!.screen),
          sent(reads.firstScreen),
          name,
        );

        const lowData = askedWhenIdle[CLIENTS.length + index]!;
        const waits = reads.firstScreen.filter((read) => read.waits !== undefined);
        const stays = reads.firstScreen.flatMap(({ everyMachine, ...read }) =>
          read.waits === undefined
            ? [{ ...read, ...(everyMachine === undefined ? {} : { everyMachine }) }]
            : read.openThreadNeedsIt === true
              ? [read]
              : [],
        );
        assert.deepStrictEqual(inOrder(lowData.screen), sent(stays), `${name}, low-data mode`);
        assert.deepStrictEqual(lowData.pages, [], `${name} saved threads ahead`);
        assert.deepStrictEqual(
          inOrder(lowData.meanwhile),
          Object.keys(environments)
            .map((machine) => `${machine} server.reportClientActivity`)
            .toSorted(),
          `${name}, idle in low-data mode`,
        );
        // Asked to sync, it loads all that waited: what the screen left out, and the pages.
        const synced = new Set(lowData.afterSync);
        assert.deepStrictEqual(
          sent(waits.filter(({ sends }) => sends !== SILENT_SUBSCRIPTION)).filter(
            (request) => !synced.has(request) && !lowData.screen.includes(request),
          ),
          [],
          `${name}, asked to sync`,
        );
        assert.isTrue(
          lowData.afterSync.some((request) =>
            isThreadPage(request.slice(request.indexOf(" ") + 1)),
          ),
          `${name} saved no thread when asked to sync`,
        );
      }

      for (const slow of slowed) {
        assert.isTrue(
          slow.shown.openThread.requests.some(({ hedge }) => hedge),
          `${slow.client}: the client did not ask again`,
        );
        assert.deepStrictEqual(countsOf(slow), desktop!.budget, slow.client);
      }

      // A server that does not name thread paging on its description is asked after its config, and
      // only the thread pays for that. The requests that go ahead of it then have to show here, or
      // the budgets above guard nothing.
      const { budget } = desktop!;
      assert.deepStrictEqual(countsOf(older), {
        ...budget,
        rounds: { ...budget.rounds, openThread: budget.rounds.list + 1 },
        aheadOfOpenThread: [
          ...budget.aheadOfOpenThread,
          "orchestration.subscribeShell",
          "subscribeServerConfig",
        ],
      });
    }).pipe(Effect.scoped, Effect.provide([layerServices, FetchHttpClient.layer])),
  );
});
