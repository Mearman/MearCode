import { createAgentOutputs } from "@t3tools/client-runtime/state/agent-outputs";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { t3Platform } from "../platform/native.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";
import { environmentThreadShells } from "./threads.ts";

const storageFile = "agent-output-states.json";

export const agentOutputs = createAgentOutputs({
  registry: appAtomRegistry,
  runtime: connectionAtomRuntime,
  threads: environmentThreadShells.threadShellsAtom,
  config: serverEnvironment.configValueAtom,
  loadStates: async () => t3Platform().readCacheFileSync(storageFile),
  saveStates: (states) => t3Platform().writeCacheFile(storageFile, states),
});
