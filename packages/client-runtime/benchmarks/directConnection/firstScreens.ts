import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";

import { offersLinkedEnvironments } from "../../src/linkRequest.ts";
import type { ConnectionLayerOptions } from "../../src/connection/layer.ts";
import type { EnvironmentAtoms } from "./measuredClient.ts";

/**
 * What a client has open once it starts on a thread. Each entry names an atom its first screen
 * mounts; the atom decides what is asked for and when. Update these with the apps.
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
    thread: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly cwd: string;
    },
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

const everyEnvironment: FirstScreen["everyEnvironment"] = (atoms, environmentId) => [
  atoms.shell.stateAtom(environmentId),
  atoms.server.configValueAtom(environmentId),
  atoms.session.sessionStateAtom(environmentId),
  atoms.auth.accessChanges({ environmentId, input: null }),
  atoms.olderSettled.shelfAtom([{ scope: { environmentId, projectIds: null }, pages: 0 }]),
  // Every client reads clones once it holds the machine's config.
  Atom.make((get) =>
    get(atoms.server.configValueAtom(environmentId)) === null
      ? null
      : get(atoms.sourceControl.projectClones({ environmentId, input: {} })),
  ),
];

const openThread: FirstScreen["openThread"] = (atoms, { environmentId, threadId, cwd }) => {
  const configAtom = atoms.server.configValueAtom(environmentId);
  const latestRunAtom = Atom.make((get) =>
    Option.exists(
      AsyncResult.getOrElse(get(atoms.shell.stateAtom(environmentId)), () => null)?.snapshot ??
        Option.none(),
      (shell) => shell.threads.some((thread) => thread.id === threadId),
    ),
  );
  return [
    atoms.vcs.status({ environmentId, input: { cwd } }),
    atoms.terminal.metadata({ environmentId, input: null }),
    atoms.preview.list({ environmentId, input: { threadId } }),
    atoms.preview.events({ environmentId, input: {} }),
    Atom.make((get) =>
      offersLinkedEnvironments(get(configAtom))
        ? get(atoms.peerLinks.names({ environmentId, input: {} }))
        : null,
    ),
    Atom.make((get) =>
      get(configAtom)?.settings.promptSuggestionsEnabled === true && get(latestRunAtom)
        ? get(atoms.orchestration.v2.promptSuggestion({ environmentId, input: { threadId } }))
        : null,
    ),
  ];
};

/** `apps/web`, which `apps/desktop` shows. */
export const WEB: FirstScreen = {
  connection: {
    ...SHARED_CONNECTION_OPTIONS,
    keybindingsOverridesOnly: true,
    environmentThemes: (target) => target._tag === "PrimaryConnectionTarget",
  },
  browser: true,
  historyGaps: true,
  everyEnvironment,
  openThread,
};

/** `apps/mobile`. */
export const MOBILE: FirstScreen = {
  connection: { ...SHARED_CONNECTION_OPTIONS, omitKeybindings: true },
  browser: false,
  historyGaps: true,
  everyEnvironment,
  openThread: (atoms, thread) => [
    ...openThread(atoms, thread),
    atoms.sourceControl.discovery({ environmentId: thread.environmentId, input: {} }),
    atoms.vcs.listRefs({
      environmentId: thread.environmentId,
      input: { cwd: thread.cwd, limit: 100 },
    }),
  ],
};

/** `apps/mobile-nitro`. */
export const MOBILE_NITRO: FirstScreen = {
  connection: {
    ...SHARED_CONNECTION_OPTIONS,
    omitKeybindings: true,
    directWebSocketHeaders: true,
  },
  browser: false,
  historyGaps: false,
  everyEnvironment,
  openThread,
};
