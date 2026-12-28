import { blockedPathNotices } from "@t3tools/client-runtime/connection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";

/** What a connected machine cannot read or reach, each with its fix. */
export function BlockedPathNotices(props: {
  readonly hostLabel: string;
  readonly serverConfig: ServerConfig | null;
}) {
  const m = useMessages();
  const nowMs = useNowMinuteMs(props.serverConfig?.blockedPaths !== undefined);
  return blockedPathNotices(props.hostLabel, props.serverConfig, nowMs, m).map((notice) => (
    <View key={notice.key} className="mt-1 gap-0.5">
      <Text className="text-xs text-warning-foreground">{notice.title}</Text>
      {notice.fix === null ? null : <Text className="text-xs text-foreground">{notice.fix}</Text>}
      <Text className="text-xs text-foreground-muted">{notice.detail}</Text>
    </View>
  ));
}
