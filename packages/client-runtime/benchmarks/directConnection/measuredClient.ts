import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Scheduler from "effect/Scheduler";
import * as Socket from "effect/socket/Socket";

import type { Link } from "../../../../apps/server/testkit/topology/Link.ts";
import type { LinkCounts } from "../../../../apps/server/testkit/topology/WireCounter.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
} from "../../src/connection/catalog.ts";
import * as ConnectionLayer from "../../src/connection/layer.ts";
import { BearerConnectionTarget } from "../../src/connection/model.ts";
import * as ClientCapabilities from "../../src/platform/capabilities.ts";
import { makeBackgroundActivity } from "../../src/rpc/backgroundActivity.ts";
import * as RpcHttp from "../../src/rpc/http.ts";
import { createProjectFaviconUrlAtomFamily } from "../../src/state/assets.ts";
import { createAuthEnvironmentAtoms } from "../../src/state/auth.ts";
import * as BoundedThreadSnapshotHttp from "../../src/state/boundedThreadSnapshotHttp.ts";
import * as ClientState from "../../src/state/clientState.ts";
import { createEnvironmentCatalogAtoms } from "../../src/state/connections.ts";
import { createLowDataModeAtom, startLowDataMode } from "../../src/state/lowData.ts";
import { createOlderSettledThreadAtoms } from "../../src/state/olderSettledThreads.ts";
import { createOrchestrationEnvironmentAtoms } from "../../src/state/orchestration.ts";
import { createPeerLinkEnvironmentAtoms } from "../../src/state/peerLinks.ts";
import {
  createPendingRequestAtoms,
  startPendingRequestLoader,
} from "../../src/state/pendingRequests.ts";
import { createEnvironmentPresentationAtoms } from "../../src/state/presentation.ts";
import { createPreviewEnvironmentAtoms } from "../../src/state/preview.ts";
import { createProjectEnvironmentAtoms } from "../../src/state/projectCommands.ts";
import { createEnvironmentProjectAtoms } from "../../src/state/projectEntities.ts";
import * as PullRequestDiffLoader from "../../src/state/pullRequestDiffHttp.ts";
import { createServerEnvironmentAtoms } from "../../src/state/server.ts";
import { createEnvironmentSessionAtoms } from "../../src/state/session.ts";
import { createEnvironmentShellAtoms } from "../../src/state/shell.ts";
import * as ShellSnapshotLoader from "../../src/state/shellSnapshotHttp.ts";
import { createSourceControlEnvironmentAtoms } from "../../src/state/sourceControl.ts";
import { createTerminalEnvironmentAtoms } from "../../src/state/terminal.ts";
import { createThreadEnvironmentAtoms } from "../../src/state/threadCommands.ts";
import { createEnvironmentThreadDetailAtoms } from "../../src/state/threadDetail.ts";
import { createThreadFamilyAtoms } from "../../src/state/threadFamilies.ts";
import * as ThreadHistoryController from "../../src/state/threadHistoryController.ts";
import { createEnvironmentThreadStateAtoms } from "../../src/state/threads.ts";
import { createThreadPageSaverAtom } from "../../src/state/threadPageSaver.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "../../src/state/threadState.ts";
import { createEnvironmentThreadShellAtoms } from "../../src/state/threadShell.ts";
import { createVcsEnvironmentAtoms } from "../../src/state/vcs.ts";
import { createVcsStatusRevalidationAtomFamily } from "../../src/state/vcsStatusRevalidation.ts";
import { makeFakePlatform, makeInMemoryStorage } from "../../testkit/FakePlatform.ts";
import { makeFakeDpopSigner, makeFakeRelay, TEST_RELAY_URL } from "../../testkit/FakeRelay.ts";
import type { FirstScreen } from "./firstScreens.ts";
import { makeRequestLog, type LoggedRequest } from "./requestLog.ts";

/** A machine the client has saved, reached through a link of its own. */
export interface SavedEnvironment {
  readonly name: string;
  readonly environmentId: EnvironmentId;
  readonly link: Link;
  readonly token: string;
}

export interface OpenThread {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly cwd: string;
}

/** What had happened when something first showed. */
export interface Milestone {
  readonly requests: ReadonlyArray<LoggedRequest>;
  readonly counts: ReadonlyMap<string, LinkCounts>;
}

const makeRuntime = Effect.fn("DirectConnection.makeRuntime")(function* (input: {
  readonly screen: FirstScreen;
  readonly environments: ReadonlyArray<SavedEnvironment>;
  readonly slowAnswer?: Parameters<typeof makeRequestLog>[0]["slowAnswer"];
  readonly withoutThreadPaging?: boolean;
}) {
  const { screen, environments, slowAnswer, withoutThreadPaging = false } = input;
  const log = makeRequestLog({
    environmentsByOrigin: new Map(environments.map(({ name, link }) => [link.url, name])),
    browser: screen.browser,
    slowAnswer,
    withoutThreadPaging,
  });
  const storage = makeInMemoryStorage();
  for (const { name: label, environmentId, link, token } of environments) {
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
        httpBaseUrl: link.url,
        wsBaseUrl: link.url.replace("http:", "ws:"),
      }),
    );
    storage.credentials.set(connectionId, new BearerConnectionCredential({ token }));
  }
  const platform = yield* makeFakePlatform({ storage });
  const relay = yield* makeFakeRelay(TEST_RELAY_URL);
  const activity = makeBackgroundActivity({
    clientKind: "mobile",
    clientId: Effect.succeed("measured-client"),
    appState: platform.appState,
  });
  const layerHttp = RpcHttp.layerRemoteHttpClient(log.fetch);
  const layerPlatform = Layer.mergeAll(
    platform.makeLayer(),
    layerHttp,
    Layer.succeed(FetchHttpClient.Fetch, log.fetch),
    Layer.succeed(
      Socket.WebSocketConstructor,
      (url, options) =>
        // `ws` has the methods and events the client uses, and not the rest of the DOM type.
        log.openSocket(
          url,
          typeof options === "object" && "headers" in options ? options.headers : undefined,
        ) as unknown as globalThis.WebSocket,
    ),
    relay.layerClient.pipe(
      Layer.provideMerge(makeFakeDpopSigner("measured").layer),
      Layer.provide(layerHttp),
    ),
    activity.layerObserver,
    Layer.succeed(ClientCapabilities.TimelineHistoryGaps, screen.historyGaps),
    Layer.succeed(Clock.Clock, yield* Clock.Clock),
    Layer.succeed(Scheduler.Scheduler, yield* Scheduler.Scheduler),
  );
  const layer = activity.layerReporter.pipe(
    Layer.provideMerge(ClientState.layer()),
    Layer.provideMerge(
      Layer.mergeAll(
        ShellSnapshotLoader.layer,
        BoundedThreadSnapshotHttp.layer,
        ThreadHistoryController.layer,
        PullRequestDiffLoader.layer,
        SecureRandom.layerWebCrypto,
      ),
    ),
    Layer.provideMerge(ConnectionLayer.layerWithOptions(screen.connection)),
    Layer.provideMerge(layerPlatform),
  );
  return { log, runtime: Atom.runtime(layer) };
});

type ClientRuntime = Effect.Success<ReturnType<typeof makeRuntime>>["runtime"];

/** The atoms each app builds in its `state` folder. */
const makeEnvironmentAtoms = (runtime: ClientRuntime) => {
  const catalog = createEnvironmentCatalogAtoms(runtime);
  const shell = createEnvironmentShellAtoms(runtime);
  const session = createEnvironmentSessionAtoms(runtime);
  const server = createServerEnvironmentAtoms(runtime, {
    initialConfigValueAtom: session.initialConfigValueAtom,
    omitRefreshedProviders: true,
  });
  const presentations = createEnvironmentPresentationAtoms({
    catalogValueAtom: catalog.catalogValueAtom,
    stateAtom: catalog.stateAtom,
    serverConfigValueAtom: server.configValueAtom,
  });
  const families = createThreadFamilyAtoms(runtime, shell.stateAtom);
  const threadCommands = createThreadEnvironmentAtoms(
    runtime,
    families.snapshotAtom,
    shell.commandHistoryAtom,
  );
  const threads = createEnvironmentThreadStateAtoms(runtime);
  const threadShells = createEnvironmentThreadShellAtoms({
    catalogValueAtom: catalog.catalogValueAtom,
    connectionPhaseAtom: presentations.connectionPhaseAtom,
    snapshotAtom: threadCommands.snapshotAtom,
    shellStateAtom: shell.stateValueAtom,
    threadFamilyAtom: families.familyAtom,
    hiddenThreadTagsAtom: server.hiddenThreadTagsAtom,
    threadGroupsEnabledAtom: server.threadGroupsEnabledAtom,
  });
  const { projectAtom } = createEnvironmentProjectAtoms({
    catalogValueAtom: catalog.catalogValueAtom,
    snapshotAtom: threadCommands.snapshotAtom,
    serverConfigValueAtom: server.configValueAtom,
  });
  const vcs = createVcsEnvironmentAtoms(runtime);
  const refreshing = new Set<Deferred.Deferred<void>>();
  return {
    shell,
    session,
    server,
    presentations,
    threads,
    threadCommands,
    threadShells,
    olderSettled: createOlderSettledThreadAtoms(runtime, shell.stateAtom),
    pendingRequests: createPendingRequestAtoms({
      runtime,
      threadShellAtom: threadShells.threadShellAtom,
      detail: createEnvironmentThreadDetailAtoms(threads.stateAtom),
    }),
    auth: createAuthEnvironmentAtoms(runtime),
    orchestration: createOrchestrationEnvironmentAtoms(runtime),
    peerLinks: createPeerLinkEnvironmentAtoms(runtime),
    preview: createPreviewEnvironmentAtoms(runtime),
    projects: createProjectEnvironmentAtoms(runtime, { projectAtom }),
    projectFaviconUrl: createProjectFaviconUrlAtomFamily({ runtime }),
    sourceControl: createSourceControlEnvironmentAtoms(runtime),
    terminal: createTerminalEnvironmentAtoms(runtime),
    vcs,
    vcsStatusRevalidation: createVcsStatusRevalidationAtomFamily({
      refreshStatus: {
        ...vcs.refreshStatus,
        run: (...args: Parameters<typeof vcs.refreshStatus.run>) =>
          Effect.suspend(() => {
            const settled = Deferred.makeUnsafe<void>();
            refreshing.add(settled);
            return vcs.refreshStatus
              .run(...args)
              .pipe(Effect.ensuring(Deferred.succeed(settled, undefined)));
          }),
      },
      makeInput: (cwd) => ({ cwd, omitResult: true }),
      connected: (environmentId) =>
        Atom.make((get) => get(presentations.connectionPhaseAtom(environmentId)) === "connected"),
    }),
    /** Settles once each status refresh has. One cut short writes to the disposed registry. */
    refreshed: Effect.suspend(() => Effect.forEach(refreshing, Deferred.await, { discard: true })),
  };
};

export type EnvironmentAtoms = ReturnType<typeof makeEnvironmentAtoms>;

/**
 * Starts the real client runtime on an empty device with `environments` saved, opens what
 * `screen` opens, and notes the wire each time something the person looks for first shows.
 */
export const startMeasuredClient = Effect.fn("DirectConnection.startMeasuredClient")(
  function* (input: {
    readonly screen: FirstScreen;
    readonly environments: ReadonlyArray<SavedEnvironment>;
    readonly openThread?: OpenThread;
    /** Passed to `makeRequestLog`. */
    readonly slowAnswer?: Parameters<typeof makeRequestLog>[0]["slowAnswer"];
    /** Turns the flag off in each description, which a client reads as a server without it. */
    readonly withoutThreadPaging?: boolean;
    /** Runs with low-data mode on, and with saving threads ahead on, which the mode holds back. */
    readonly lowData?: boolean;
  }) {
    const { screen, environments, openThread, lowData = false } = input;
    const { log, runtime } = yield* makeRuntime(input);
    const atoms = makeEnvironmentAtoms(runtime);
    const registry = yield* Effect.acquireRelease(
      Effect.sync(() => AtomRegistry.make()),
      (made) => Effect.sync(() => made.dispose()),
    );
    const services = yield* Effect.context<never>();
    const wire = (): Milestone => ({
      requests: log.requests(),
      counts: new Map(
        environments.map(({ name, link }) => [name, Effect.runSyncWith(services)(link.counts)]),
      ),
    });
    /** Settles with the wire as it was in the moment `shows` first held for the atom. */
    const whenShown = <A>(atom: Atom.Atom<A>, shows: (value: A) => boolean) =>
      Effect.callback<Milestone>((resume) => {
        let settled = false;
        const release = registry.subscribe(
          atom,
          (value) => {
            if (settled || !shows(value)) return;
            settled = true;
            resume(Effect.succeed(wire()));
          },
          { immediate: true },
        );
        return Effect.sync(release);
      });
    const shellOf = (environmentId: EnvironmentId) =>
      Atom.make((get): OrchestrationV2ShellSnapshot | undefined =>
        Option.getOrUndefined(get(atoms.shell.stateValueAtom(environmentId)).snapshot),
      );
    const waitingAtom = Atom.make((get): ReadonlyArray<ScopedThreadRef> =>
      get(atoms.threadShells.threadShellsAtom).flatMap((thread) => {
        const ref = { environmentId: thread.environmentId, threadId: thread.id };
        const shown = get(atoms.pendingRequests.waitingRequestsAtom(ref));
        return shown !== null && shown.approvals.length + shown.userInputs.length > 0 ? [ref] : [];
      }),
    );

    const release = [
      ...(lowData
        ? [
            startLowDataMode(
              registry,
              createLowDataModeAtom({
                runtime,
                modeAtom: Atom.make("on" as const),
                meteredAtom: Atom.make(null),
                presentationsAtom: atoms.presentations.presentationsAtom,
              }),
            ),
            registry.mount(
              createThreadPageSaverAtom({
                runtime,
                threadsAtom: atoms.threadShells.liveNavigationThreadShellsAtom,
                allThreadsAtom: atoms.threadShells.threadShellsAtom,
                aheadAtom: Atom.make(true),
                shellStatusAtom: atoms.shell.statusAtom,
                requestLoadingAtom: atoms.pendingRequests.readingAtom,
                unsentThreadsAtom: atoms.threadCommands.storedThreadKeysAtom,
              }),
            ),
          ]
        : []),
      startPendingRequestLoader({
        registry,
        threadsAtom: atoms.threadShells.threadShellsAtom,
        readAtom: atoms.pendingRequests.pendingReadAtom,
      }),
      ...environments.flatMap(({ environmentId }) =>
        screen.everyEnvironment(atoms, environmentId).map((atom) => registry.mount(atom)),
      ),
      ...(openThread === undefined
        ? []
        : [
            atoms.threads.stateAtom(openThread.environmentId, openThread.threadId),
            ...screen.openThread(atoms, openThread),
          ]
      ).map((atom) => registry.mount(atom)),
    ];
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const stop of release) stop();
      }),
    );

    return {
      atoms,
      registry,
      log,
      wire,
      whenShown,
      shown: {
        openThread:
          openThread === undefined
            ? Effect.die("No thread is open.")
            : whenShown(
                atoms.threads.stateAtom(openThread.environmentId, openThread.threadId),
                (state) =>
                  Option.isSome(
                    AsyncResult.getOrElse(state, () => EMPTY_ENVIRONMENT_THREAD_STATE).data,
                  ),
              ),
        waitingRequest: whenShown(waitingAtom, (waiting) => waiting.length > 0),
        firstList: whenShown(
          Atom.make((get) =>
            environments.some(({ environmentId }) => get(shellOf(environmentId)) !== undefined),
          ),
          Boolean,
        ),
        everyList: whenShown(
          Atom.make((get) =>
            environments.every(({ environmentId }) => get(shellOf(environmentId)) !== undefined),
          ),
          Boolean,
        ),
      },
    };
  },
);
