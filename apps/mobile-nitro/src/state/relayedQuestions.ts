import { createRelayedQuestionsAtom } from "@t3tools/client-runtime/state/relayed-questions";

import { environmentCatalog, environmentPresentations } from "./environments.ts";
import { peerLinkEnvironment } from "./peerLinks.ts";
import {
  answeredHereAtom,
  childLoadFailedAtom,
  environmentThreadShells,
  threadEnvironment,
  waitingRequestsAtom,
} from "./threads.ts";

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
