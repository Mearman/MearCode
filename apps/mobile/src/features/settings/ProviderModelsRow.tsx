import type { ProviderInstanceDescription } from "@t3tools/client-runtime/provider-instance-settings";
import { providerModelLists, shownModelsLabel } from "@t3tools/client-runtime/provider-models";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";

import { ListRow } from "../../components/ui/ListRow";
import { SettingsSection } from "./components/SettingsSection";
import type { SettingsTarget } from "./settings-environment-filter";
import { pushSettingsPage } from "./settings-navigation";

/** Opens a provider's models from its page, saying how many the model picker shows. */
export function ProviderModelsRow(props: {
  readonly environment: SettingsTarget;
  readonly description: ProviderInstanceDescription;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** The project that the provider's page was opened for, null for the machine's settings. */
  readonly projectId: ProjectId | null | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { environment, description, providers, projectId } = props;
  if (description.definition === undefined) return null;
  const lists = providerModelLists({
    description,
    providers,
    settings: environment.serverConfig.settings,
    writes: [],
  });
  return (
    <SettingsSection>
      <ListRow
        label={gt`Models`}
        detail={m(shownModelsLabel(lists))}
        onPress={() =>
          pushSettingsPage(navigation, "SettingsProviderModels", {
            environmentId: environment.environmentId,
            instanceId: description.row.instanceId,
            ...(projectId === undefined ? {} : { projectId }),
          })
        }
      />
    </SettingsSection>
  );
}
