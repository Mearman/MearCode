import { useAtomValue } from "@effect/atom-react";
import { shownRunStop } from "@t3tools/client-runtime/state/thread-execution";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";
import { confirm } from "../../ui/uikit.ts";
import { forceStopThread } from "./forceStopThread.ts";
import { RecoveryAction } from "./RecoveryAction.tsx";

/** Above the composer: a Stop the agent has not answered, with Force stop as the way out. */
export function RunStopCard({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const theme = useTheme();
  const m = useMessages();
  const threadRef = { environmentId: thread.environmentId, threadId: thread.id };
  const stop = shownRunStop(
    useAtomValue(environmentThreadDetails.runStopAtom(threadRef)),
    thread.pendingBackgroundTasks,
  );
  const config = useAtomValue(serverEnvironment.configValueAtom(thread.environmentId));
  const permitted = useAtomValue(
    orchestrationEnvironment.forceStopThread.permissionAtom(thread.environmentId),
  );
  const [stopping, setStopping] = useState(false);
  if (stop?.state !== "unresponsive") return null;
  const { runId } = stop;
  const forceStop = async () => {
    const confirmed = await confirm({
      title: m(msg("Force stop the agent?")),
      message: m(
        msg(
          "It has not answered Stop. Force stop ends the turn and kills the agent's processes, unless other working threads share them.",
        ),
      ),
      confirmText: m(msg("Force stop")),
      destructive: true,
    });
    if (!confirmed) return;
    setStopping(true);
    await forceStopThread(threadRef, runId);
    setStopping(false);
  };
  return (
    <View
      layout={{ paddingTop: 12, paddingLeft: 12, paddingRight: 12, borderWidth: 1 }}
      style={{
        background: theme.screen,
        borderColor: colorWithAlpha(theme.warningForeground, 0x40 / 255),
        cornerRadius: 12,
      }}
    >
      <Text
        fontSize={14}
        fontWeight="medium"
        color={theme.warningForeground}
        layout={{ paddingBottom: 12 }}
      >
        {m(msg("Not responding to Stop"))}
      </Text>
      {permitted && config?.environment.capabilities.threadForceStop === true ? (
        <View layout={{ flexDirection: "row", marginTop: -12 }}>
          <RecoveryAction
            label={stopping ? m(msg("Force stopping...")) : m(msg("Force stop"))}
            disabled={stopping}
            onPress={() => void forceStop()}
          />
        </View>
      ) : null}
    </View>
  );
}
