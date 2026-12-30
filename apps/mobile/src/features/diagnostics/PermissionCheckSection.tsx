import { useAtomValue } from "@effect/atom-react";
import { permissionCheckRows } from "@t3tools/client-runtime/state/permission-check";
import { useGT, useMessages } from "gt-react-native";
import { Linking, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { useNowMinuteMs } from "../../lib/clock";
import { appAtomRegistry } from "../../state/atom-registry";
import { permissionCheck } from "../../state/permission-check";
import { environmentPresentations } from "../../state/presentation";
import { SettingsSection } from "../settings/components/SettingsSection";

/** Lists what this device and every machine need and cannot use, and checks again on request. */
export function PermissionCheckSection() {
  const gt = useGT();
  const m = useMessages();
  const state = useAtomValue(permissionCheck.stateAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const rows = permissionCheckRows(state, presentations, useNowMinuteMs(), m);
  return (
    <SettingsSection
      title={gt`Permission check`}
      footer={gt`Lists the permissions and folders T3 Code needs and cannot use, on this device and on every connected machine, and how to fix each.`}
    >
      {rows.map((row) => (
        <View
          key={row.key}
          accessibilityLiveRegion="polite"
          className="gap-2 border-b border-border px-4 py-3"
        >
          <Text className="font-t3-medium text-base text-foreground">{row.label}</Text>
          {row.notices.map((notice) => (
            <View key={notice.key} className="gap-0.5">
              <Text className="text-sm text-warning-foreground">{notice.title}</Text>
              {notice.fix === null ? null : (
                <Text className="text-sm text-foreground">{notice.fix}</Text>
              )}
              {notice.detail === null ? null : (
                <Text className="text-xs text-foreground-muted">{notice.detail}</Text>
              )}
            </View>
          ))}
          {row.status === null ? null : (
            <Text className="text-sm text-foreground-muted">{row.status}</Text>
          )}
        </View>
      ))}
      {state.device === null ||
      state.device === "failed" ||
      state.device.denied.length === 0 ? null : (
        <ListActionRow
          icon="gearshape"
          label={gt`Open Settings`}
          onPress={() => void Linking.openSettings()}
        />
      )}
      <ListActionRow
        icon="checkmark.circle"
        label={state.running ? gt`Checking…` : gt`Check now`}
        loading={state.running}
        onPress={() => void permissionCheck.run(appAtomRegistry)}
      />
    </SettingsSection>
  );
}
