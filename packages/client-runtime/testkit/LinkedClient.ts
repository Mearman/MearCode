import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import type * as Socket from "effect/socket/Socket";

import { BearerConnectionCredential, BearerConnectionProfile } from "../src/connection/catalog.ts";
import * as ConnectionLayer from "../src/connection/layer.ts";
import { BearerConnectionTarget } from "../src/connection/model.ts";
import * as RpcHttp from "../src/rpc/http.ts";
import * as BoundedThreadSnapshotHttp from "../src/state/boundedThreadSnapshotHttp.ts";
import * as ClientState from "../src/state/clientState.ts";
import * as PullRequestDiffLoader from "../src/state/pullRequestDiffHttp.ts";
import * as ShellSnapshotLoader from "../src/state/shellSnapshotHttp.ts";
import * as ThreadHistoryController from "../src/state/threadHistoryController.ts";
import { makeFakePlatform, makeInMemoryStorage } from "./FakePlatform.ts";
import { makeFakeDpopSigner, makeFakeRelay, TEST_RELAY_URL } from "./FakeRelay.ts";

/** A server the client has saved. */
export interface SavedServer {
  readonly name: string;
  readonly environmentId: EnvironmentId;
  /** Where the client reaches it, over HTTP and WebSocket alike. */
  readonly url: string;
  readonly token: string;
}

/** An empty device with `servers` saved, whose requests all go through `fetch` and `layerSocket`. */
export const makeLinkedPlatform = Effect.fn("ClientTestkit.makeLinkedPlatform")(function* (input: {
  readonly servers: ReadonlyArray<SavedServer>;
  readonly fetch: typeof globalThis.fetch;
  readonly layerSocket: Layer.Layer<Socket.WebSocketConstructor>;
}) {
  const { servers, fetch, layerSocket } = input;
  const storage = makeInMemoryStorage();
  for (const { name: label, environmentId, url, token } of servers) {
    const connectionId = `bearer:${environmentId}`;
    storage.targetsByEnv.set(environmentId, [
      new BearerConnectionTarget({ environmentId, label, connectionId }),
    ]);
    storage.profiles.set(
      connectionId,
      new BearerConnectionProfile({
        connectionId,
        environmentId,
        label,
        httpBaseUrl: url,
        wsBaseUrl: url.replace("http:", "ws:"),
      }),
    );
    storage.credentials.set(connectionId, new BearerConnectionCredential({ token }));
  }
  const platform = yield* makeFakePlatform({ storage });
  const relay = yield* makeFakeRelay(TEST_RELAY_URL);
  const layerHttp = RpcHttp.layerRemoteHttpClient(fetch);
  const layer = Layer.mergeAll(
    platform.makeLayer(),
    layerHttp,
    Layer.succeed(FetchHttpClient.Fetch, fetch),
    layerSocket,
    relay.layerClient.pipe(
      Layer.provideMerge(makeFakeDpopSigner().layer),
      Layer.provide(layerHttp),
    ),
  );
  return { platform, layer };
});

/** The runtime every app builds on its platform. */
export const layerClientRuntime = (
  connection: Parameters<typeof ConnectionLayer.layerWithOptions>[0],
) =>
  ClientState.layer().pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ShellSnapshotLoader.layer,
        BoundedThreadSnapshotHttp.layer,
        ThreadHistoryController.layer,
        PullRequestDiffLoader.layer,
        SecureRandom.layerWebCrypto,
      ),
    ),
    Layer.provideMerge(ConnectionLayer.layerWithOptions(connection)),
  );
