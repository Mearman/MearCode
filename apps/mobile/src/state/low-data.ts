import { createLowDataModeAtom, startLowDataMode } from "@t3tools/client-runtime/state/low-data";
import type { NetworkState } from "expo-network";
import * as Atom from "effect/reactivity/Atom";

import { mobileNetworkState } from "../connection/platform";
import { connectionAtomRuntime } from "../connection/runtime";
import { subscribeAppActive } from "../lib/appState";
import { appAtomRegistry } from "./atom-registry";
import { lowDataModeAtom } from "./preferences";
import { environmentPresentations } from "./presentation";

/**
 * Mobile data counts as metered. The system knows more, such as that a Wi-Fi network is a
 * hotspot, but the app reads only the kind of network.
 */
export function networkMetered(state: Pick<NetworkState, "type">): boolean | null {
  switch (state.type as string | undefined) {
    case "CELLULAR":
      return true;
    case undefined:
    case "UNKNOWN":
      return null;
    default:
      return false;
  }
}

/** Whether the connection is metered, or null where the system does not say. */
export const meteredAtom = Atom.make((get): boolean | null => {
  const update = (state: NetworkState) => get.setSelf(networkMetered(state));
  const read = () => {
    mobileNetworkState.readNetworkState().then(update, () => undefined);
  };
  get.addFinalizer(mobileNetworkState.subscribeState(update));
  get.addFinalizer(subscribeAppActive(read));
  read();
  return null;
}).pipe(Atom.withLabel("mobile-network-metered"));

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
