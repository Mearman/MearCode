import Storage from "expo-sqlite/kv-store";
import { createAgentOutputs } from "@t3tools/client-runtime/state/agent-outputs";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";

const storageKey = "mearcode.agent-output-states";

export const agentOutputs = createAgentOutputs({
  registry: appAtomRegistry,
  runtime: connectionAtomRuntime,
  threads: environmentThreadShells.threadShellsAtom,
  config: serverEnvironment.configValueAtom,
  loadStates: () => Storage.getItem(storageKey),
  saveStates: (states) => Storage.setItem(storageKey, states),
});
