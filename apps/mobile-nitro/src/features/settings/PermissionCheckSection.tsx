import { useAtomValue } from "@effect/atom-react";
import { permissionCheckRows } from "@t3tools/client-runtime/state/permission-check";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { permissionCheck } from "../../state/permissionCheck.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import { ActionRow } from "./controls.tsx";

/** Lists what this device and every machine need and cannot use, and checks again on request. */
export function PermissionCheckSection() {
  const theme = useTheme();
  const m = useMessages();
  const state = useAtomValue(permissionCheck.stateAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const rows = permissionCheckRows(state, presentations, useNowMinuteMs(), m);
  return (
    <GroupedSection
      separated
      title={m(msg("Permission check"))}
      footer={m(
        msg(
          "Lists the permissions and folders T3 Code needs and cannot use, on this device and on every connected machine, and how to fix each.",
        ),
      )}
    >
      {rows.map((row) => (
        <View
          key={row.key}
          layout={{
            gap: 8,
            paddingLeft: 18,
            paddingRight: 18,
            paddingTop: 14,
            paddingBottom: 14,
          }}
        >
          <Text fontSize={17} color={theme.foreground} numberOfLines={0}>
            {row.label}
          </Text>
          {row.notices.map((notice) => (
            <View key={notice.key} layout={{ gap: 2 }}>
              <Text fontSize={14} color={theme.warningForeground} numberOfLines={0}>
                {notice.title}
              </Text>
              {notice.fix === null ? null : (
                <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
                  {notice.fix}
                </Text>
              )}
              {notice.detail === null ? null : (
                <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                  {notice.detail}
                </Text>
              )}
            </View>
          ))}
          {row.status === null ? null : (
            <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
              {row.status}
            </Text>
          )}
        </View>
      ))}
      {state.device === null ||
      state.device === "failed" ||
      state.device.denied.length === 0 ? null : (
        <ActionRow
          key="open-settings"
          icon="gearshape"
          title={m(msg("Open Settings"))}
          onPress={() => t3Platform().openAppSettings()}
        />
      )}
      <ActionRow
        key="check"
        icon="checkmark.circle"
        title={m(msg("Check now"))}
        busyTitle={m(msg("Checking…"))}
        busy={state.running}
        spinner
        onPress={() => void permissionCheck.run(appAtomRegistry)}
      />
    </GroupedSection>
  );
}
