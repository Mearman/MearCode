import {
  AuthAccessWriteScope,
  type AuthEnvironmentScope,
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthTerminalReadScope,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";
import { htmlRenderTheme } from "@t3tools/shared/htmlRender";
import { T3_CODE_DARK_THEME_COLORS } from "@t3tools/shared/themePalettes";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";

import { offersLinkedEnvironments } from "../../src/linkRequest.ts";
import type { ConnectionLayerOptions } from "../../src/connection/layer.ts";
import type { EnvironmentAtoms } from "./measuredClient.ts";

interface ShownThread {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly cwd: string;
}

/**
 * What a client has open once it starts on a thread. Each entry names an atom its first screen
 * mounts, behind the condition the app mounts it on; the atom decides what is asked for and when.
 * `firstScreenReads.ts` names the app source of each entry, and is checked against it.
 */
export interface FirstScreen {
  /** The options its `connection/runtime.ts` gives the connection layer. */
  readonly connection: ConnectionLayerOptions;
  /** A page on another origin: the browser asks before it sends headers of its own. */
  readonly browser: boolean;
  /** Whether its timeline draws a gap, which lets a cold open ask for less. */
  readonly historyGaps: boolean;
  /** Mounted for every machine by the thread list and the coordinators at the app's root. */
  readonly everyEnvironment: (
    atoms: EnvironmentAtoms,
    environmentId: EnvironmentId,
  ) => ReadonlyArray<Atom.Atom<unknown>>;
  /** Mounted by the open thread's screen for its own machine, the thread itself aside. */
  readonly openThread: (
    atoms: EnvironmentAtoms,
    thread: ShownThread,
  ) => ReadonlyArray<Atom.Atom<unknown>>;
}

const SHARED_CONNECTION_OPTIONS = {
  sparseSettings: true,
  usageLimitSources: true,
  hostPressure: true,
  usageLimitsCommand: true,
  providerCatalogsOnDemand: true,
  providerCatalogDigests: true,
  providerStatusDeltas: true,
  modelCapabilityProfiles: true,
  pingInterval: "10 seconds",
} satisfies ConnectionLayerOptions;

/** Mounts `atom` once `ready` holds. */
const when = (ready: Atom.Atom<boolean>, atom: Atom.Atom<unknown>) =>
  Atom.make((get) => (get(ready) ? get(atom) : null));

/** The apps' `useEnvironmentScope`: false until the machine has said what the session may do. */
const mayUse = (
  atoms: EnvironmentAtoms,
  environmentId: EnvironmentId,
  scope: AuthEnvironmentScope,
) =>
  Atom.make((get) => {
    const result = get(atoms.session.sessionStateAtom(environmentId));
    const session = AsyncResult.getOrElse(result, () => null);
    return result._tag !== "Failure" && session !== null && sessionGrantsScope(session, scope);
  });

const connected = (atoms: EnvironmentAtoms, environmentId: EnvironmentId) =>
  Atom.make((get) => get(atoms.presentations.connectionPhaseAtom(environmentId)) === "connected");

const shellSnapshot = (atoms: EnvironmentAtoms, environmentId: EnvironmentId) =>
  Atom.make((get) =>
    Option.getOrUndefined(get(atoms.shell.stateValueAtom(environmentId)).snapshot),
  );

/** The screens take the thread's folder and agent from its row and its project's. */
const listedThread = (atoms: EnvironmentAtoms, { environmentId, threadId }: ShownThread) => {
  const snapshotAtom = shellSnapshot(atoms, environmentId);
  return Atom.make((get) => get(snapshotAtom)?.threads.find((thread) => thread.id === threadId));
};

const everyEnvironment: FirstScreen["everyEnvironment"] = (atoms, environmentId) => {
  const configAtom = atoms.server.configValueAtom(environmentId);
  const managesAtom = mayUse(atoms, environmentId, AuthAccessWriteScope);
  const snapshotAtom = shellSnapshot(atoms, environmentId);
  return [
    atoms.shell.stateAtom(environmentId),
    configAtom,
    atoms.session.sessionStateAtom(environmentId),
    atoms.olderSettled.shelfAtom([{ scope: { environmentId, projectIds: null }, pages: 0 }]),
    when(
      Atom.make((get) => get(configAtom) !== null && get(managesAtom)),
      atoms.auth.accessChanges({ environmentId, input: null }),
    ),
    Atom.make((get) =>
      (get(snapshotAtom)?.projects ?? []).map(({ workspaceRoot, faviconPath }) =>
        get(atoms.projectFaviconUrl({ environmentId, cwd: workspaceRoot, faviconPath })),
      ),
    ),
  ];
};

/** Web reads clones for its toasts, `apps/mobile` to ask for a cloned project's icon again. */
const projectClones: FirstScreen["everyEnvironment"] = (atoms, environmentId) => [
  when(
    Atom.make((get) => get(atoms.server.configValueAtom(environmentId)) !== null),
    atoms.sourceControl.projectClones({ environmentId, input: {} }),
  ),
];

const terminals = (atoms: EnvironmentAtoms, environmentId: EnvironmentId) =>
  when(
    mayUse(atoms, environmentId, AuthTerminalReadScope),
    atoms.terminal.metadata({ environmentId, input: null }),
  );

/** Each row of web's thread list shows whether its terminals run something. The phones' do not. */
const listedTerminals: FirstScreen["everyEnvironment"] = (atoms, environmentId) => {
  const snapshotAtom = shellSnapshot(atoms, environmentId);
  return [
    when(
      Atom.make((get) => (get(snapshotAtom)?.threads.length ?? 0) > 0),
      terminals(atoms, environmentId),
    ),
  ];
};

const openThread: FirstScreen["openThread"] = (atoms, thread) => {
  const { environmentId, threadId, cwd } = thread;
  const configAtom = atoms.server.configValueAtom(environmentId);
  const threadAtom = listedThread(atoms, thread);
  return [
    when(
      Atom.make((get) => get(threadAtom) !== undefined),
      atoms.vcs.status({ environmentId, input: { cwd } }),
    ),
    terminals(atoms, environmentId),
    when(
      Atom.make(
        (get) =>
          get(configAtom)?.settings.promptSuggestionsEnabled === true &&
          (get(threadAtom)?.latestRunId ?? null) !== null,
      ),
      atoms.orchestration.v2.promptSuggestion({ environmentId, input: { threadId } }),
    ),
  ];
};

/** What `apps/web` and `apps/mobile` share beyond `apps/mobile-nitro`. */
const linksAndTheme: FirstScreen["openThread"] = (atoms, { environmentId, threadId }) => {
  const configAtom = atoms.server.configValueAtom(environmentId);
  return [
    when(
      Atom.make((get) => offersLinkedEnvironments(get(configAtom))),
      atoms.peerLinks.names({ environmentId, input: {} }),
    ),
    when(
      Atom.make((get) => get(configAtom)?.environment.capabilities.htmlPreviewTheme === true),
      atoms.preview.htmlPreviewTheme(
        { environmentId, threadId },
        htmlRenderTheme(T3_CODE_DARK_THEME_COLORS, "dark"),
      ),
    ),
  ];
};

const servesBrowser = (atoms: EnvironmentAtoms, environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(atoms.server.configValueAtom(environmentId))?.environment.capabilities.serverBrowser ===
      true,
  );

const browserTabs = (
  atoms: EnvironmentAtoms,
  { environmentId, threadId }: ShownThread,
  ready: Atom.Atom<boolean>,
) => [
  when(ready, atoms.preview.list({ environmentId, input: { threadId } })),
  when(ready, atoms.preview.events({ environmentId, input: {} })),
];

/** The phones' terminal menu lists the open thread's local servers where they can be stopped. */
const stoppableServers: FirstScreen["openThread"] = (atoms, thread) => {
  const { environmentId } = thread;
  const threadAtom = listedThread(atoms, thread);
  const mayReadAtom = mayUse(atoms, environmentId, AuthOrchestrationReadScope);
  const configAtom = atoms.server.configValueAtom(environmentId);
  return [
    when(
      Atom.make(
        (get) =>
          get(threadAtom) !== undefined &&
          get(mayReadAtom) &&
          get(configAtom)?.environment.capabilities.localServerStop === true,
      ),
      atoms.preview.discoveredServers({ environmentId, input: {} }),
    ),
  ];
};

/** The phones read the open thread's checkout again once per connection. */
const refreshedStatus: FirstScreen["openThread"] = (atoms, thread) => {
  const threadAtom = listedThread(atoms, thread);
  return [
    when(
      Atom.make((get) => get(threadAtom) !== undefined),
      atoms.vcsStatusRevalidation({ environmentId: thread.environmentId, cwd: thread.cwd }),
    ),
  ];
};

/** The thread's details on web read the project's own file for its scripts. */
const projectFile: FirstScreen["openThread"] = (atoms, thread) => {
  const { environmentId, cwd } = thread;
  const threadAtom = listedThread(atoms, thread);
  const mayReadAtom = mayUse(atoms, environmentId, AuthFilesystemReadScope);
  return [
    when(
      Atom.make((get) => get(threadAtom) !== undefined && get(mayReadAtom)),
      atoms.projects.readFile({
        environmentId,
        input: { cwd, relativePath: T3_PROJECT_FILE_NAME, allowMissing: true },
      }),
    ),
  ];
};

/** `apps/web`, which `apps/desktop` shows, in a window wide enough for the thread's details. */
export const WEB: FirstScreen = {
  connection: {
    ...SHARED_CONNECTION_OPTIONS,
    keybindingsOverridesOnly: true,
    environmentThemes: (target) => target._tag === "PrimaryConnectionTarget",
  },
  browser: true,
  historyGaps: true,
  everyEnvironment: (atoms, environmentId) => [
    ...everyEnvironment(atoms, environmentId),
    ...projectClones(atoms, environmentId),
    ...listedTerminals(atoms, environmentId),
  ],
  openThread: (atoms, thread) => {
    const { environmentId, cwd } = thread;
    const threadAtom = listedThread(atoms, thread);
    const listedAtom = Atom.make((get) => get(threadAtom) !== undefined);
    const mayPreviewAtom = mayUse(atoms, environmentId, AuthPreviewOperateScope);
    const servesBrowserAtom = servesBrowser(atoms, environmentId);
    return [
      ...openThread(atoms, thread),
      ...linksAndTheme(atoms, thread),
      ...projectFile(atoms, thread),
      ...browserTabs(
        atoms,
        thread,
        Atom.make((get) => get(mayPreviewAtom) && get(servesBrowserAtom)),
      ),
      when(listedAtom, atoms.preview.discoveredServers({ environmentId, input: {} })),
      when(listedAtom, atoms.server.scheduledTasksLive({ environmentId, input: {} })),
      Atom.make((get) => {
        const instanceId = get(threadAtom)?.modelSelection.instanceId;
        const offered = get(atoms.server.configValueAtom(environmentId))?.providers.some(
          (provider) => provider.instanceId === instanceId,
        );
        return instanceId !== undefined && offered === true
          ? get(
              atoms.server.providerRuntimeModeLimits({ environmentId, input: { instanceId, cwd } }),
            )
          : null;
      }),
    ];
  },
};

/** `apps/mobile`. */
export const MOBILE: FirstScreen = {
  connection: { ...SHARED_CONNECTION_OPTIONS, omitKeybindings: true },
  browser: false,
  historyGaps: true,
  everyEnvironment: (atoms, environmentId) => [
    ...everyEnvironment(atoms, environmentId),
    ...projectClones(atoms, environmentId),
  ],
  openThread: (atoms, thread) => {
    const { environmentId, cwd } = thread;
    const threadAtom = listedThread(atoms, thread);
    const listedAtom = Atom.make((get) => get(threadAtom) !== undefined);
    return [
      ...openThread(atoms, thread),
      ...linksAndTheme(atoms, thread),
      ...browserTabs(atoms, thread, servesBrowser(atoms, environmentId)),
      ...stoppableServers(atoms, thread),
      ...refreshedStatus(atoms, thread),
      when(listedAtom, atoms.sourceControl.discovery({ environmentId, input: {} })),
      when(listedAtom, atoms.vcs.listRefs({ environmentId, input: { cwd, limit: 100 } })),
    ];
  },
};

/** `apps/mobile-nitro` on iOS, which also gives Shortcuts the scheduled tasks. */
export const MOBILE_NITRO: FirstScreen = {
  connection: {
    ...SHARED_CONNECTION_OPTIONS,
    omitKeybindings: true,
    directWebSocketHeaders: true,
  },
  browser: false,
  historyGaps: false,
  everyEnvironment: (atoms, environmentId) => {
    const connectedAtom = connected(atoms, environmentId);
    return [
      ...everyEnvironment(atoms, environmentId),
      when(connectedAtom, atoms.server.homeWidgetsLive({ environmentId, input: {} })),
      when(connectedAtom, atoms.server.scheduledTasksLive({ environmentId, input: {} })),
    ];
  },
  openThread: (atoms, thread) => [
    ...openThread(atoms, thread),
    ...browserTabs(atoms, thread, servesBrowser(atoms, thread.environmentId)),
    ...stoppableServers(atoms, thread),
    ...refreshedStatus(atoms, thread),
  ],
};
