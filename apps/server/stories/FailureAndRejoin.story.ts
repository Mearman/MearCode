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
import { makeSyncingClient, type SyncingClient } from "../testkit/topology/SyncingClient.ts";
import * as Topology from "../testkit/topology/Topology.ts";

const REPLAY = ProviderInstanceId.make("devReplay");
/** One short reply for each turn. */
const SHORT_TURNS = "multi-turn";
/** Commands and text that go on for minutes, so a turn ends only when it is stopped. */
const LONG_TURN = "bench-stream";

const projectId = ProjectId.make("project");
const threadId = ThreadId.make("thread");
const Descriptor = Schema.Struct({ environmentId: EnvironmentId });

const setUp = Effect.fnUntraced(function* (model: string) {
  const { environments, link } = yield* Topology.make({ desktop: {} });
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
    yield* client.untilConfig(({ providers }) =>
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
    yield* client.untilThread(({ messages, runs }) =>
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
type EncodedNode = ReturnType<typeof encodeProjection>["nodes"][number];
/**
 * Fails unless `shown` is what `sent` is. Events add rows as they come and a snapshot sorts them, so messages, nodes and items may be in another order. The order on screen is that of `visibleTurnItems`.
 *
 * `cutOff` is a run that ended with its server, whose last steps can differ in two ways that no client shows:
 * - The server does not record the node of a reply it is still streaming, and a snapshot makes that node from the item that recovery cancelled. No event ever has it, so `shown` may lack the node of a cancelled reply that it has.
 * - The server can write the node of a tool call and lose power before it writes the item. Recovery then cancels a node that no item points at. An event has it and a snapshot does not, so `shown` may have it as an extra.
 */
const assertSameThread = (
  shown: OrchestrationV2ThreadProjection,
  sent: OrchestrationV2ThreadProjection,
  cutOff?: RunId,
) => {
  const [one, other] = [shown, sent].map((projection) => {
    const { messages, nodes, turnItems, ...encoded } = encodeProjection(projection);
    return {
      ...encoded,
      messages: messages.toSorted(byId),
      nodes: nodes.toSorted(byId),
      turnItems: turnItems.toSorted(byId),
    };
  });
  const shownNodes = new Set(one!.nodes.map(({ id }) => id));
  const sentNodes = new Set(other!.nodes.map(({ id }) => id));
  const cancelledReplies = new Set(
    one!.turnItems.flatMap(({ type, status, nodeId }) =>
      type === "assistant_message" && status === "cancelled" ? [nodeId] : [],
    ),
  );
  const withItem = new Set(one!.turnItems.map(({ nodeId }) => nodeId));
  const cancelledInCutOff = ({ runId, status }: EncodedNode) =>
    runId === cutOff && status === "cancelled";
  const lackedReply = (node: EncodedNode) =>
    cancelledInCutOff(node) &&
    node.kind === "assistant_message" &&
    !shownNodes.has(node.id) &&
    cancelledReplies.has(node.id);
  const extraToolCall = (node: EncodedNode) =>
    cancelledInCutOff(node) &&
    node.kind === "tool_call" &&
    !sentNodes.has(node.id) &&
    !withItem.has(node.id);
  assert.deepStrictEqual(
    { ...one!, nodes: one!.nodes.filter((node) => !extraToolCall(node)) },
    { ...other!, nodes: other!.nodes.filter((node) => !lackedReply(node)) },
  );
  for (const rows of [one!.messages, one!.nodes, one!.turnItems, one!.runs]) {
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
  left: SubscriptionRef.SubscriptionRef<A>,
  right: SubscriptionRef.SubscriptionRef<A>,
  read: (state: A) => { readonly live: boolean; readonly sequence: number | undefined },
  matches: (state: A) => boolean,
) =>
  Stream.zipLatest(SubscriptionRef.changes(left), SubscriptionRef.changes(right)).pipe(
    Stream.filter((pair) => {
      const [one, other] = pair.map(read);
      return one!.live && other!.live && one!.sequence === other!.sequence && pair.every(matches);
    }),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

/**
 * Fails unless each of `clients` shows exactly what a client that starts from nothing is sent, in the thread and in the list, with each entry once. `cutOff` is that of `assertSameThread`.
 */
const assertInStep = Effect.fnUntraced(function* (
  clients: ReadonlyArray<SyncingClient>,
  fresh: SyncingClient,
  driver: SyncingClient,
  cutOff?: RunId,
) {
  yield* fresh.untilThread(() => true);
  // Every client is sent this, so all of them come to the same place in the log. Work that ends after its turn may still be written later.
  const title = "Compared";
  yield* driver.run(updateThreadMetadata({ threadId, title }));
  for (const client of clients) {
    const [shown, sent] = yield* atOneSequence(
      client.thread,
      fresh.thread,
      ({ status, sequence }) => ({ live: status === "live", sequence }),
      ({ data }) => Option.exists(data, ({ thread }) => thread.title === title),
    );
    assertSameThread(Option.getOrThrow(shown.data), Option.getOrThrow(sent.data), cutOff);
    const [shownList, sentList] = yield* atOneSequence(
      client.list,
      fresh.list,
      ({ status, snapshot }) => ({
        live: status === "live",
        sequence: Option.getOrUndefined(snapshot)?.snapshotSequence,
      }),
      ({ snapshot }) =>
        Option.exists(snapshot, ({ threads }) => threads.some((listed) => listed.title === title)),
    );
    assert.deepStrictEqual(
      encodeList(Option.getOrThrow(shownList.snapshot)),
      encodeList(Option.getOrThrow(sentList.snapshot)),
    );
  }
});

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
      yield* client.untilThread(({ turnItems }) => turnItems.length >= 3);
      yield* client.link.cut;
      yield* client.untilDisconnected;
      const cutAt = yield* shownThread(client);
      const ahead = yield* driver.untilThread(
        ({ turnItems }) => turnItems.length >= cutAt.turnItems.length + 3,
      );
      assert.deepStrictEqual(itemIds(yield* shownThread(client)), itemIds(cutAt));
      const cursor = (yield* SubscriptionRef.get(client.thread)).sequence;

      yield* client.link.heal;
      yield* client.networkReturned;
      const rejoined = yield* client.untilThread(
        ({ turnItems }) => turnItems.length >= ahead.turnItems.length,
      );
      assert.deepStrictEqual(statuses(rejoined), ["running"]);
      const resumed = client.subscriptions.at(-1)!;
      assert.isAtLeast(resumed.afterSequence!, cursor);
      assert.isDefined(resumed.eventLogId);
      assert.notInclude(resumed.received, "snapshot");

      yield* driver.run(interruptThreadTurn({ threadId }));
      yield* client.untilThread((shown) => !statuses(shown).includes("running"));
      yield* assertInStep([client], yield* connect, driver);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live.skipIf(isWindows)("keeps what a server had written when it lost power in a turn", () =>
    Effect.gen(function* () {
      const { desktop, connect, start } = yield* setUp(LONG_TURN);
      const driver = yield* connect;
      const client = yield* connect;
      yield* start(driver, "first");
      yield* client.untilThread(({ turnItems }) => turnItems.length >= 3);
      const answers = yield* client.link.hold("toClient");
      const requests = yield* client.link.hold("toServer");
      const heard = yield* shownThread(client);
      const written = yield* driver.untilThread(
        ({ turnItems }) => turnItems.length >= heard.turnItems.length + 2,
      );
      yield* desktop.kill;
      // Nothing closed its connection, so only the missing answers tell the client.
      yield* client.untilDisconnected;
      const missed = yield* shownThread(client);
      assert.isBelow(missed.turnItems.length, written.turnItems.length);

      yield* desktop.start;
      // What was under way when the power went never arrives.
      yield* client.link.cut;
      yield* answers.release;
      yield* requests.release;
      yield* client.link.heal;
      yield* client.networkReturned;

      const after = yield* connect;
      const continued = yield* client.untilThread((shown) => statuses(shown).at(-1) === "running");
      assert.deepStrictEqual(statuses(continued), ["cancelled", "running"]);
      assert.includeMembers(itemIds(continued), itemIds(written));
      yield* after.untilThread(({ turnItems }) => turnItems.length > written.turnItems.length);
      yield* after.run(interruptThreadTurn({ threadId }));
      yield* client.untilThread((shown) => !statuses(shown).includes("running"));
      yield* assertInStep([client], yield* connect, after, continued.runs[0]!.id);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live.skipIf(isWindows)("drops what a restored database never had", () =>
    Effect.gen(function* () {
      const { desktop, connect, start, takeTurn } = yield* setUp(SHORT_TURNS);
      const early = yield* connect;
      const client = yield* connect;
      yield* start(client, "kept");
      for (const each of [early, client]) {
        yield* each.untilThread((shown) => statuses(shown).join() === "completed");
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
        yield* each.untilThread((shown) => userTexts(shown).includes("new two"));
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
