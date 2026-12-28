import { providerInstanceFailureText } from "@t3tools/client-runtime/provider-instance-settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** Saves to one environment and says why when the save fails, for controls with no place of their own for it. */
export function useSaveEnvironmentSettings() {
  const gt = useGT();
  const m = useMessages();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);

  return async (environmentId: EnvironmentId, patch: ServerSettingsPatch) => {
    const result = await updateSettings({ environmentId, input: { patch } });
    if (result._tag === "Failure") {
      const error = providerInstanceFailureText(result, m);
      if (error !== null) Dialog.alert(gt`Could not save settings`, error);
    }
    return result;
  };
}
