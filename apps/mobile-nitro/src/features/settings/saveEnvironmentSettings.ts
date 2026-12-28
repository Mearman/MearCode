import { providerInstanceFailureText } from "@t3tools/client-runtime/provider-instance-settings";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { alert } from "../../ui/uikit.ts";

/** Saves to one environment and says why when the save fails, for controls with no place of their own for it. */
export async function saveEnvironmentSettings(
  environmentId: EnvironmentId,
  patch: ServerSettingsPatch,
) {
  const result = await runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
    environmentId,
    input: { patch },
  });
  if (result._tag === "Failure") {
    const error = providerInstanceFailureText(result, m);
    if (error !== null) alert(m(msg("Could not save settings")), error);
  }
  return result;
}
