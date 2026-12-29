import * as Schema from "effect/Schema";

/**
 * How a client reached the server. An SSH tunnel looks like a client on the server's own machine,
 * so only the client can say it used one. Old clients omit this; old servers ignore it. It names
 * no device and is not telemetry, so it is sent at every telemetry level.
 */
export const SOCKET_ROUTE_QUERY_PARAM = "route";

export const SocketRoute = Schema.Literals(["direct", "ssh", "relay"]);
export type SocketRoute = typeof SocketRoute.Type;
export const isSocketRoute = Schema.is(SocketRoute);
