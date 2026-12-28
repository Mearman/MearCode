import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  sendUnreadableSettingChoice,
  unreadableThreadNotice,
  type UnreadableSettingChoice,
} from "@t3tools/client-runtime/state/unreadable-thread";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";
import { useThreadPicks } from "../modelPicker/ModelPicker.tsx";

/** apps/mobile's UnreadableThreadCard: a way to set each setting that could not be read again. */
export function UnreadableThreadCard(props: { readonly thread: EnvironmentThreadShell }) {
  const { thread } = props;
  if (thread.unreadableFields === undefined) return null;
  return (
    <UnreadableThreadCardContent
      thread={thread}
      threadRef={{ environmentId: thread.environmentId, threadId: thread.id }}
    />
  );
}

function UnreadableThreadCardContent(props: {
  readonly thread: EnvironmentThreadShell;
  readonly threadRef: ScopedThreadRef;
}) {
  const { thread, threadRef } = props;
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const picks = useThreadPicks(threadRef);
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const [saving, setSaving] = useState(false);
  const notice = unreadableThreadNotice(thread, picks.selection, picks.config?.providers ?? [], m);
  if (notice === null) return null;
  const choose = async (choice: UnreadableSettingChoice) => {
    if (choice.type === "project") {
      navigation.push("ThreadWorkspace", { ...threadRef, mode: "project" });
      return;
    }
    setSaving(true);
    const result = await sendUnreadableSettingChoice(
      appAtomRegistry,
      threadEnvironment,
      threadRef,
      choice,
    );
    setSaving(false);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    alert(
      mNow(msg("Could not save the setting")),
      failure instanceof Error
        ? (thrownErrorMessage(failure, mNow) ?? failure.message)
        : mNow(msg("Try again.")),
    );
  };
  return (
    <View
      layout={{ gap: 8, padding: 12, borderWidth: 1 }}
      style={{
        background: theme.warningBackground,
        borderColor: theme.warningBorder,
        cornerRadius: 12,
      }}
    >
      <Text fontSize={14} fontWeight="bold" color={theme.warningForeground}>
        {notice.title}
      </Text>
      <Text fontSize={14} color={theme.warningForeground}>
        {notice.detail}
      </Text>
      {canOperate
        ? notice.choices.map((choice) => (
            <Button
              key={choice.label}
              label={choice.label}
              compact
              disabled={saving}
              onPress={() => void choose(choice)}
            />
          ))
        : null}
    </View>
  );
}
