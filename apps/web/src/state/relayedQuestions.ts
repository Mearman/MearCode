import { createRelayedQuestionsAtom } from "@t3tools/client-runtime/state/relayed-questions";

import { environmentCatalog } from "../connection/catalog";
import { peerLinkEnvironment } from "./peerLinks";
import { environmentPresentations } from "./presentation";
import {
  answeredHereAtom,
  childLoadFailedAtom,
  environmentThreadShells,
  threadEnvironment,
  waitingRequestsAtom,
} from "./threads";

// Not in `threads`, which `peerLinks` reads through other modules.
export const relayedQuestionsAtom = createRelayedQuestionsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionPhaseAtom: environmentPresentations.connectionPhaseAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
  threadShellAtom: environmentThreadShells.threadShellAtom,
  pendingRequestsAtom: waitingRequestsAtom,
  loadFailedAtom: childLoadFailedAtom,
  answeredAtom: answeredHereAtom,
  linkedThreadViewAtom: peerLinkEnvironment.threadView,
});
