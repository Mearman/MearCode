import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  interruptThreadTurn,
  startThreadTurn,
  updateThreadMetadata,
} from "../../../packages/client-runtime/src/operations/commands.ts";
import {
  first,
  makeSyncingClient,
  showThread,
  type SyncingClient,
} from "../testkit/topology/SyncingClient.ts";
import * as Topology from "../testkit/topology/Topology.ts";

const REPLAY = ProviderInstanceId.make("devReplay");
/** One short reply for each turn. */
const SHORT_TURNS = "multi-turn";
/** Commands and text that go on for minutes, so a turn ends only when it is stopped. */
const LONG_TURN = "bench-stream";

const projectId = ProjectId.make("project");
const threadId = ThreadId.make("thread");
const Descriptor = Schema.Struct({ environmentId: EnvironmentId });

const setUp = Effect.fnUntraced(function* (
  model: string,
  options: Topology.EnvironmentOptions = {},
) {
  const { environments, link } = yield* Topology.make({ desktop: options });
  const { desktop } = environments;
  const { environmentId } = yield* HttpClient.get(
    `${desktop.origin}/.well-known/t3/environment`,
  ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Descriptor)));
  // One session for every client, made first, so that a backup has it too.
  const { api, headers } = yield* desktop.client({});
  const token = headers.authorization.replace("Bearer ", "");
  yield* api.projects.mutate({
    headers,
    payload: {
      type: "project.create",
      commandId: CommandId.make("create-project"),
      projectId,
      title: "Project",
      workspaceRoot: desktop.workspace,
    },
  });

  /** A client on an empty device, with a link of its own. */
  const connect = Effect.gen(function* () {
    const own = yield* link(desktop);
    const client = yield* makeSyncingClient({ environmentId, link: own, token, threadId });
    return { ...client, link: own };
  });

  const settings = {
    modelSelection: { instanceId: REPLAY, model },
    runtimeMode: "full-access",
    interactionMode: "default",
  } as const;
  const send = (client: SyncingClient, text: string) =>
    client.run(
      startThreadTurn({
        threadId,
        commandId: CommandId.make(`send-${text}`),
        message: { messageId: MessageId.make(text), role: "user", text, attachments: [] },
        waitForSession: true,
        ...settings,
      }),
    );
  /** Creates the thread with its first message. */
  const start = Effect.fnUntraced(function* (client: SyncingClient, text: string) {
    // Until its first probe finishes, the replay agent offers only a placeholder model.
    yield* client.untilConfig(`the replay agent to offer ${model}`, ({ providers }) =>
      providers.some(
        ({ instanceId, models }) =>
          instanceId === REPLAY && models.some(({ slug }) => slug === model),
      ),
    );
    yield* client.run(
      startThreadTurn({
        threadId,
        commandId: CommandId.make(`send-${text}`),
        message: { messageId: MessageId.make(text), role: "user", text, attachments: [] },
        ...settings,
        bootstrap: {
          createThread: {
            projectId,
            title: "Thread",
            ...settings,
            branch: null,
            worktreePath: null,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
      }),
    );
  });
  /** Sends a message and returns once its turn has completed. */
  const takeTurn = Effect.fnUntraced(function* (client: SyncingClient, text: string) {
    yield* send(client, text);
    yield* client.untilThread(`the turn of "${text}" to complete`, ({ messages, runs }) =>
      runs.some(
        ({ id, status }) =>
          status === "completed" &&
          messages.some((said) => said.runId === id && said.text === text),
      ),
    );
  });
  return { desktop, connect, start, takeTurn };
});

const statuses = ({ runs }: OrchestrationV2ThreadProjection) => runs.map(({ status }) => status);
const itemIds = ({ turnItems }: OrchestrationV2ThreadProjection) => turnItems.map(({ id }) => id);
const userTexts = ({ messages }: OrchestrationV2ThreadProjection) =>
  messages.filter(({ role }) => role === "user").map(({ text }) => text);
const shownThread = (client: SyncingClient) =>
  Effect.map(SubscriptionRef.get(client.thread), ({ data }) => Option.getOrThrow(data));

const byId = Order.mapInput(Order.String, ({ id }: { readonly id: string }) => id);
const encodeProjection = Schema.encodeSync(OrchestrationV2ThreadProjection);
/** An entry that only one of two clients has. */
interface Unshared {
  readonly in: "shown" | "sent";
  readonly entry: "message" | "node";
  readonly kind: string;
  readonly status: string;
}
/** The entries of `rows` that `others` lacks. */
const missingFrom = <Row extends { readonly id: string }>(
  others: ReadonlyArray<Row>,
  rows: ReadonlyArray<Row>,
) => {
  const ids = new Set(others.map(({ id }) => id));
  return rows.filter(({ id }) => !ids.has(id));
};
/**
 * Fails unless `shown` is what `sent` is, but for exactly `unshared` in the run `cutOff`. Events add rows as they come and a snapshot sorts them, so nodes and items may be in another order. The order on screen is that of `visibleTurnItems`.
 */
const assertSameThread = (
  shown: OrchestrationV2ThreadProjection,
  sent: OrchestrationV2ThreadProjection,
  { cutOff, unshared }: { readonly cutOff?: RunId; readonly unshared: ReadonlyArray<Unshared> },
) => {
  const [one, other] = [encodeProjection(shown), encodeProjection(sent)];
  const found: Array<Unshared> = [];
  const shared = (side: Unshared["in"], from: typeof one, against: typeof one) => {
    const nodes = missingFrom(against.nodes, from.nodes).filter(({ runId }) => runId === cutOff);
    const messages = missingFrom(against.messages, from.messages).filter(
      ({ runId }) => runId === cutOff,
    );
    found.push(
      ...nodes.map(({ kind, status }) => ({ in: side, entry: "node" as const, kind, status })),
      ...messages.map(({ role, streaming }) => ({
        in: side,
        entry: "message" as const,
        kind: role,
        status: streaming ? "streaming" : "finished",
      })),
    );
    return {
      ...from,
      messages: from.messages.filter((message) => !messages.includes(message)),
      nodes: from.nodes.filter((node) => !nodes.includes(node)).toSorted(byId),
      turnItems: from.turnItems.toSorted(byId),
    };
  };
  assert.deepStrictEqual(shared("shown", one, other), shared("sent", other, one));
  assert.deepStrictEqual(found, unshared);
  for (const rows of [one.messages, one.nodes, one.turnItems, one.runs]) {
    const ids = rows.map(({ id }) => id);
    assert.strictEqual(new Set(ids).size, ids.length);
  }
};
const encodeShell = Schema.encodeSync(OrchestrationV2ShellSnapshot);
const encodeList = (snapshot: OrchestrationV2ShellSnapshot) => {
  // This says when the server cut the list a client started from, not what is in it.
  const { olderSettled: _, ...encoded } = encodeShell(snapshot);
  return encoded;
};

/** The first states of two clients that are both live at one place in the log and that `matches`. */
const atOneSequence = <A>(
  awaited: string,
  left: SubscriptionRef.SubscriptionRef<A>,
  right: SubscriptionRef.SubscriptionRef<A>,
  read: (state: A) => { readonly live: boolean; readonly sequence: number | undefined },
  matches: (state: A) => boolean,
  show: (state: A) => string,
) =>
  first(
    awaited,
    Stream.zipLatest(SubscriptionRef.changes(left), SubscriptionRef.changes(right)),
    (pair) => {
      const [one, other] = pair.map(read);
      return one!.live && other!.live && one!.sequence === other!.sequence && pair.every(matches);
    },
    (pair) => pair.map(show).join(" and "),
  );

/**
 * Fails unless each of `clients` shows exactly what a client that starts from nothing is sent, in the thread and in the list, with each entry once. `differences` is that of `assertSameThread`.
 */
const assertInStep = Effect.fnUntraced(function* (
  clients: ReadonlyArray<SyncingClient>,
  fresh: SyncingClient,
  driver: SyncingClient,
  differences: Parameters<typeof assertSameThread>[2] = { unshared: [] },
) {
  yield* fresh.untilThread("the fresh client to have the thread", () => true);
  // Every client is sent this, so all of them come to the same place in the log. Work that ends after its turn may still be written later.
  const title = "Compared";
  yield* driver.run(updateThreadMetadata({ threadId, title }));
  for (const client of clients) {
    const [shown, sent] = yield* atOneSequence(
      "both clients to have the same place of the thread",
      client.thread,
      fresh.thread,
      ({ status, sequence }) => ({ live: status === "live", sequence }),
      ({ data }) => Option.exists(data, ({ thread }) => thread.title === title),
      showThread,
    );
    assertSameThread(Option.getOrThrow(shown.data), Option.getOrThrow(sent.data), differences);
    const [shownList, sentList] = yield* atOneSequence(
      "both clients to have the same place of the list",
      client.list,
      fresh.list,
      ({ status, snapshot }) => ({
        live: status === "live",
        sequence: Option.getOrUndefined(snapshot)?.snapshotSequence,
      }),
      ({ snapshot }) =>
        Option.exists(snapshot, ({ threads }) => threads.some((listed) => listed.title === title)),
      ({ status, snapshot }) => `${status} at ${Option.getOrUndefined(snapshot)?.snapshotSequence}`,
    );
    assert.deepStrictEqual(
      encodeList(Option.getOrThrow(shownList.snapshot)),
      encodeList(Option.getOrThrow(sentList.snapshot)),
    );
  }
});

/** Fails unless the client's last subscription went on from `cursor` or later, without a snapshot. */
const assertResumed = (client: SyncingClient, cursor: number) => {
  const resumed = client.subscriptions.at(-1)!;
  assert.isAtLeast(resumed.afterSequence!, cursor);
  assert.isDefined(resumed.eventLogId);
  assert.notInclude(resumed.received, "snapshot");
};

/**
 * Where the power can go in a reply or a tool call. `until` is an SQL query that has rows only while a step is written that far. The server writes the parts of a step one after the other. Recovery ends what was written, a client that comes back is sent that as events, and a snapshot goes by the items. So each leaves the client `unshared`, which nobody sees: what is on screen comes from the items, and both have the same.
 */
const POWER_LOSSES = [
  {
    where: "in a reply",
    // The server does not record the node of a reply it is still streaming, and a snapshot makes it from the item.
    until: `SELECT turn_item_id FROM orchestration_v2_projection_turn_items AS item
      WHERE type = 'assistant_message' AND status = 'running' AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_nodes WHERE node_id = item.node_id
      )`,
    unshared: [{ in: "sent", entry: "node", kind: "assistant_message", status: "cancelled" }],
  },
  {
    where: "between the message of a reply and its item",
    until: `SELECT message_id FROM orchestration_v2_projection_messages AS message
      WHERE role = 'assistant' AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items
        WHERE type = 'assistant_message'
          AND json_extract(payload_json, '$.messageId') = message.message_id
      )`,
    unshared: [{ in: "shown", entry: "message", kind: "assistant", status: "finished" }],
  },
  {
    where: "between the node of a tool call and its item",
    until: `SELECT node_id FROM orchestration_v2_projection_nodes AS node
      WHERE kind = 'tool_call' AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items WHERE node_id = node.node_id
      )`,
    unshared: [{ in: "shown", entry: "node", kind: "tool_call", status: "cancelled" }],
  },
] as const;

// A topology's servers need signals that Windows does not have.
const isWindows = HostProcess.Platform.defaultValue() === "win32";
const layer = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer);

describe("a client that comes back", () => {
  it.live.skipIf(isWindows)("rejoins a turn that went on while its link was cut", () =>
    Effect.gen(function* () {
      const { connect, start } = yield* setUp(LONG_TURN);
      const driver = yield* connect;
      const client = yield* connect;
      yield* start(driver, "first");
      yield* client.untilThread("the turn to begin", ({ turnItems }) => turnItems.length >= 3);
      yield* client.link.cut;
      yield* client.untilDisconnected;
      const cutAt = yield* shownThread(client);
      const ahead = yield* driver.untilThread(
        "the turn to go on without the client",
        ({ turnItems }) => turnItems.length >= cutAt.turnItems.length + 3,
      );
      assert.deepStrictEqual(itemIds(yield* shownThread(client)), itemIds(cutAt));
      const cursor = (yield* SubscriptionRef.get(client.thread)).sequence;

      yield* client.link.heal;
      yield* client.networkReturned;
      const rejoined = yield* client.untilThread(
        "what the client missed",
        ({ turnItems }) => turnItems.length >= ahead.turnItems.length,
      );
      assert.deepStrictEqual(statuses(rejoined), ["running"]);
      assertResumed(client, cursor);

      yield* driver.run(interruptThreadTurn({ threadId }));
      yield* client.untilThread("the turn to end", (shown) => !statuses(shown).includes("running"));
      yield* assertInStep([client], yield* connect, driver);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  for (const { where, until, unshared } of POWER_LOSSES) {
    it.live.skipIf(isWindows)(`keeps what a server had written when it lost power ${where}`, () =>
      Effect.gen(function* () {
        const { desktop, connect, start } = yield* setUp(LONG_TURN, {
          separateProviderCommits: true,
        });
        const driver = yield* connect;
        const client = yield* connect;
        yield* start(driver, "first");
        yield* client.untilThread("the turn to begin", ({ turnItems }) => turnItems.length >= 3);
        const answers = yield* client.link.hold("toClient");
        const requests = yield* client.link.hold("toServer");
        const losePower = yield* desktop.exposeToPowerLoss;
        const heard = yield* shownThread(client);
        // Replies and tool calls take turns, so the last of each has something before it that the client did not hear.
        yield* driver.untilThread(
          "the turn to go on without the client",
          ({ turnItems }) => turnItems.length >= heard.turnItems.length + 3,
        );
        const rows = yield* losePower({
          until,
          read: "SELECT turn_item_id FROM orchestration_v2_projection_turn_items",
        });
        const kept = rows.map(({ turn_item_id }) => String(turn_item_id));
        // Nothing closed its connection, so only the missing answers tell the client.
        yield* client.untilDisconnected;
        const cursor = (yield* SubscriptionRef.get(client.thread)).sequence;
        assert.notIncludeMembers(itemIds(yield* shownThread(client)), kept);

        yield* desktop.start;
        // What was under way when the power went never arrives.
        yield* client.link.cut;
        yield* answers.release;
        yield* requests.release;
        yield* client.link.heal;
        yield* client.networkReturned;

        const continued = yield* client.untilThread(
          "the server to go on after its restart",
          (shown) => statuses(shown).at(-1) === "running",
        );
        assert.deepStrictEqual(statuses(continued), ["cancelled", "running"]);
        assertResumed(client, cursor);
        assert.includeMembers(itemIds(continued), kept);

        const after = yield* connect;
        yield* after.untilThread(
          "the turn to go on",
          (shown) => shown.runs.at(-1)!.status === "running",
        );
        yield* after.run(interruptThreadTurn({ threadId }));
        yield* client.untilThread(
          "the turn to end",
          (shown) => !statuses(shown).includes("running"),
        );
        yield* assertInStep([client], yield* connect, after, {
          cutOff: continued.runs[0]!.id,
          unshared,
        });
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  }

  it.live.skipIf(isWindows)("drops what a restored database never had", () =>
    Effect.gen(function* () {
      const { desktop, connect, start, takeTurn } = yield* setUp(SHORT_TURNS);
      const early = yield* connect;
      const client = yield* connect;
      yield* start(client, "kept");
      for (const each of [early, client]) {
        yield* each.untilThread(
          "the first turn to complete",
          (shown) => statuses(shown).join() === "completed",
        );
      }
      yield* early.link.cut;
      yield* early.untilDisconnected;

      yield* desktop.stop;
      const backup = yield* desktop.backUpDatabase;
      yield* desktop.start;
      yield* client.networkReturned;
      yield* takeTurn(client, "lost");
      const lostSubscription = client.subscriptions.at(-1)!;
      yield* client.link.cut;
      yield* client.untilDisconnected;

      yield* desktop.stop;
      yield* desktop.restoreDatabase(backup);
      yield* desktop.start;
      const after = yield* connect;
      yield* takeTurn(after, "new one");
      yield* takeTurn(after, "new two");
      // Only the log's id now shows that the client's cursor is from another history.
      const cursor = (yield* SubscriptionRef.get(client.thread)).sequence;
      assert.isAbove((yield* SubscriptionRef.get(after.thread)).sequence, cursor);

      for (const each of [client, early]) {
        yield* each.link.heal;
        yield* each.networkReturned;
        yield* each.untilThread("the messages after the restore", (shown) =>
          userTexts(shown).includes("new two"),
        );
      }
      yield* assertInStep([client, early], yield* connect, after);
      assert.deepStrictEqual(userTexts(yield* shownThread(client)), ["kept", "new one", "new two"]);

      const refused = client.subscriptions.at(-1)!;
      assert.isAtLeast(refused.afterSequence!, cursor);
      assert.isDefined(refused.eventLogId);
      assert.notStrictEqual(refused.eventLogId, lostSubscription.eventLogId);
      assert.strictEqual(refused.received[0], "snapshot");

      // A limit: this cursor is from before the backup, so the server cannot tell this client that its history went back. The client's outbox has to work around that.
      const accepted = early.subscriptions.at(-1)!;
      assert.isDefined(accepted.afterSequence);
      assert.isDefined(accepted.eventLogId);
      assert.notInclude(accepted.received, "snapshot");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
