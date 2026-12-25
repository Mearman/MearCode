/**
 * The messages a stock peer reads from a server: what each is made of, by the exports of
 * `@t3tools/contracts`, so that the same definition builds it from either side's contracts.
 */
import type * as Schema from "effect/Schema";

export interface Root {
  readonly name: string;
  /** The module of `packages/contracts/src` that exports the schemas. */
  readonly module: string;
  readonly exports: ReadonlyArray<string>;
  /** Puts the exports together as the RPC or HTTP group does; the single export when absent. */
  readonly compose?: (schema: typeof Schema, exports: ReadonlyArray<Schema.Top>) => Schema.Top;
}

const single = (name: string, module: string, exported: string): Root => ({
  name,
  module,
  exports: [exported],
});

export const ROOTS: ReadonlyArray<Root> = [
  single("descriptor", "environment", "ExecutionEnvironmentDescriptor"),
  single("config", "server", "ServerConfig"),
  single("compact config", "server", "CompactServerConfig"),
  single("config stream", "server", "ServerConfigStreamEvent"),
  single("shell snapshot", "orchestrationV2", "OrchestrationV2ShellHttpSnapshot"),
  single("shell stream", "orchestrationV2", "OrchestrationV2ShellStreamItem"),
  single("thread snapshot", "orchestrationV2", "OrchestrationV2ThreadBoundedSnapshot"),
  single("thread history", "orchestrationV2", "OrchestrationV2ThreadHistoryPage"),
  single("thread stream", "orchestrationV2", "OrchestrationV2ThreadStreamItem"),
  {
    name: "peer link list",
    module: "peerLink",
    exports: ["PeerLinkSummary"],
    compose: (schema, [summary]) => schema.Struct({ links: schema.Array(summary!) }),
  },
  single("peer link removal", "peerLink", "PeerLinkRemoveResult"),
  single("peer link pairing", "peerLink", "PeerLinkClientPairingResult"),
  single("peer link error", "peerLink", "PeerLinkError"),
  single("peer thread error", "peerLink", "PeerLinkThreadReadError"),
  single("peer request error", "peerLink", "PeerLinkRequestError"),
  single("authorization error", "auth", "EnvironmentAuthorizationError"),
  single("HTTP error", "environmentHttp", "EnvironmentHttpCommonError"),
];
