import type { ProviderInstanceDescription } from "@t3tools/client-runtime/provider-instance-settings";
import { providerModelLists, shownModelsLabel } from "@t3tools/client-runtime/provider-models";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";

import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { MatrixListRow } from "./EnvironmentMatrix.tsx";
import type { SettingsTarget } from "./EnvironmentPicker.tsx";

/** Opens a provider's models from its page, saying how many the model picker shows. */
export function ProviderModelsRow(props: {
  readonly environment: SettingsTarget;
  readonly description: ProviderInstanceDescription;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** The project that the provider's page was opened for, null for the machine's settings. */
  readonly projectId: ProjectId | null | undefined;
}) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { environment, description, providers, projectId } = props;
  if (description.definition === undefined) return null;
  const lists = providerModelLists({
    description,
    providers,
    settings: environment.serverConfig.settings,
    writes: [],
  });
  return (
    <GroupedSection>
      <MatrixListRow
        title={m(msg("Models"))}
        value={m(shownModelsLabel(lists))}
        chevron
        onPress={() =>
          navigation.push("ProviderModels", {
            environmentId: environment.environmentId,
            instanceId: description.row.instanceId,
            ...(projectId === undefined ? {} : { projectId }),
          })
        }
      />
    </GroupedSection>
  );
}
