import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useNavigation } from "@react-navigation/native";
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
import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";

/** Tells why a thread cannot run when settings could not be read, with a way to set each again. */
export function UnreadableThreadCard(props: {
  /** With the model that the composer shows. */
  readonly thread: EnvironmentThreadShell;
  readonly providers: ReadonlyArray<ServerProvider>;
}) {
  const { thread } = props;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const [saving, setSaving] = useState(false);
  const notice = unreadableThreadNotice(thread, thread.modelSelection, props.providers, m);
  if (notice === null) return null;
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  const choose = async (choice: UnreadableSettingChoice) => {
    if (choice.type === "project") {
      navigation.navigate("ThreadWorkspace", { ...ref, mode: "project" });
      return;
    }
    setSaving(true);
    const result = await sendUnreadableSettingChoice(
      appAtomRegistry,
      threadEnvironment,
      ref,
      choice,
    );
    setSaving(false);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    Dialog.alert(
      gt`Could not save the setting`,
      failure instanceof Error
        ? (thrownErrorMessage(failure, m) ?? failure.message)
        : gt`Try again.`,
    );
  };
  return (
    <View className="mx-3 mb-2 gap-2 rounded-xl border border-warning-border bg-warning p-3">
      <Text accessibilityRole="alert" className="text-sm font-t3-bold text-warning-foreground">
        {notice.title}
      </Text>
      <Text className="text-sm text-warning-foreground">{notice.detail}</Text>
      {canOperate
        ? notice.choices.map((choice) => (
            <Button
              key={choice.label}
              label={choice.label}
              size="compact"
              disabled={saving}
              onPress={() => void choose(choice)}
            />
          ))
        : null}
    </View>
  );
}
