import { createAgentOutputs } from "@t3tools/client-runtime/state/agent-outputs";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";

const storageKey = "mearcode.agent-output-states";

export const agentOutputs = createAgentOutputs({
  registry: appAtomRegistry,
  runtime: connectionAtomRuntime,
  threads: environmentThreadShells.threadShellsAtom,
  config: serverEnvironment.configValueAtom,
  loadStates: async () => localStorage.getItem(storageKey),
  saveStates: async (states) => localStorage.setItem(storageKey, states),
});
