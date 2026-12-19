// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-console -- The standalone admin CLI reads batch files and requests its ticket before opening the Effect RPC client.
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";
import {
  AgentSessionHistoryBackfill,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

const { values } = NodeUtil.parseArgs({
  options: {
    origin: { type: "string" },
    "token-file": { type: "string" },
    input: { type: "string" },
    apply: { type: "boolean" },
  },
});
if (!values.origin || !values["token-file"] || !values.input) {
  throw new Error(
    "Usage: node apps/server/scripts/backfill-thread-history.ts --origin URL --token-file PATH --input BATCH.json [--apply]",
  );
}

const origin = new URL(values.origin);
if (
  origin.protocol !== "https:" &&
  (origin.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname))
) {
  throw new Error("Use HTTPS or a loopback HTTP connection.");
}
const request = Schema.decodeUnknownSync(AgentSessionHistoryBackfill)({
  ...JSON.parse(NodeFS.readFileSync(values.input, "utf8")),
  dryRun: !values.apply,
});
const token = NodeFS.readFileSync(values["token-file"], "utf8").trim();
const ticketResponse = await fetch(new URL("/api/auth/websocket-ticket", origin), {
  method: "POST",
  headers: {
    Authorization: `Bearer ${token}`,
    [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION),
  },
});
if (!ticketResponse.ok) {
  throw new Error(`T3 refused the WebSocket ticket (${ticketResponse.status}).`);
}
const { ticket } = Schema.decodeUnknownSync(Schema.Struct({ ticket: Schema.String }))(
  await ticketResponse.json(),
);
const socketUrl = new URL("/ws", origin);
socketUrl.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
socketUrl.searchParams.set("orchestrationProtocol", String(ORCHESTRATION_PROTOCOL_VERSION));
socketUrl.searchParams.set("wsTicket", ticket);
const protocol = RpcClient.layerProtocolSocket().pipe(
  Layer.provide(Socket.layerWebSocket(socketUrl.toString())),
  Layer.provide(Socket.layerWebSocketConstructorGlobal),
  Layer.provide(RpcSerialization.layerJson),
);

const result = await Effect.runPromise(
  Effect.gen(function* () {
    const client = yield* RpcClient.make(WsRpcGroup);
    return yield* client[WS_METHODS.agentSessionsBackfillHistory](request);
  }).pipe(Effect.scoped, Effect.provide(protocol)),
);
console.log(JSON.stringify(result));
