import {
  createLowDataModeAtom,
  type Metered,
  startLowDataMode,
} from "@t3tools/client-runtime/state/low-data";
import type { NetworkPath } from "app-t3platform";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import {
  currentNetworkPath,
  onAppStateChange,
  onNetworkPathChange,
} from "../platform/deviceSignals.ts";
import { environmentPresentations } from "./environments.ts";
import { preferencesAtom, preferencesLoadedAtom } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";

/**
 * Mobile data counts as metered. The system knows more, such as that a Wi-Fi network is a
 * hotspot, but the app reads only the kind of network.
 */
const networkMetered = ({ status, kind }: NetworkPath): boolean | null =>
  status === "unknown" ? null : kind === "cellular";

// The system names the network right after launch. One that never does must not hold work back.
const FIRST_PATH_LIMIT_MS = 2_000;

export const meteredAtom = Atom.make((get): Metered => {
  const update = () => get.setSelf(networkMetered(currentNetworkPath()));
  get.addFinalizer(onNetworkPathChange(update));
  get.addFinalizer(onAppStateChange(update));
  const metered = networkMetered(currentNetworkPath());
  if (metered !== null) return metered;
  const timer = setTimeout(update, FIRST_PATH_LIMIT_MS);
  get.addFinalizer(() => clearTimeout(timer));
  return "asking";
}).pipe(Atom.withLabel("nitro:network-metered"));

const lowDataModeAtom = Atom.make((get) =>
  get(preferencesLoadedAtom) ? get(preferencesAtom).lowDataMode : null,
);

/** Call before anything mounts what waits in low-data mode. */
export const installLowDataMode = () =>
  startLowDataMode(
    appAtomRegistry,
    createLowDataModeAtom({
      runtime: connectionAtomRuntime,
      modeAtom: lowDataModeAtom,
      meteredAtom,
      presentationsAtom: environmentPresentations.presentationsAtom,
    }),
  );
