// oxlint-disable effecttsgo/global-timers -- The network is asked about from an atom, outside an Effect runtime.
import { createLowDataModeAtom, startLowDataMode } from "@t3tools/client-runtime/state/low-data";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { lowDataModeAtom } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";

/** The Network Information API, which only some browsers have. */
interface NetworkInformationLike extends EventTarget {
  readonly type?: string;
  readonly saveData?: boolean;
}

// The desktop app has no event for a network that starts or stops being metered.
const DESKTOP_RECHECK_MS = 5 * 60_000;

/** Mobile data counts as metered, as it does for the phone's own system. */
export function browserMetered(
  connection: Pick<NetworkInformationLike, "type" | "saveData"> | undefined,
): boolean | null {
  if (connection?.saveData === true || connection?.type === "cellular") return true;
  return connection?.type === undefined || connection.type === "unknown" ? null : false;
}

/** Whether the connection is metered, or null where the system does not say. */
export const meteredAtom = Atom.make((get): boolean | null => {
  const { connection } = navigator as Navigator & { readonly connection?: NetworkInformationLike };
  const ask = window.desktopBridge?.getNetworkMetered;
  if (ask === undefined) {
    const update = () => get.setSelf(browserMetered(connection));
    connection?.addEventListener("change", update);
    get.addFinalizer(() => connection?.removeEventListener("change", update));
    return browserMetered(connection);
  }
  let latest = 0;
  const update = () => {
    const asked = (latest += 1);
    ask().then(
      (metered) => {
        if (asked === latest) get.setSelf(metered);
      },
      () => undefined,
    );
  };
  update();
  const timer = setInterval(update, DESKTOP_RECHECK_MS);
  window.addEventListener("online", update);
  get.addFinalizer(() => {
    latest = -1;
    clearInterval(timer);
    window.removeEventListener("online", update);
  });
  return null;
}).pipe(Atom.withLabel("web-network-metered"));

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
