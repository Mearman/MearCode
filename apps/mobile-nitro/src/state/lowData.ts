import { createLowDataModeAtom, startLowDataMode } from "@t3tools/client-runtime/state/low-data";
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

/** Whether the connection is metered, or null where the system does not say. */
export const meteredAtom = Atom.make((get): boolean | null => {
  const update = () => get.setSelf(networkMetered(currentNetworkPath()));
  get.addFinalizer(onNetworkPathChange(update));
  get.addFinalizer(onAppStateChange(update));
  return networkMetered(currentNetworkPath());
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
