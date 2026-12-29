import { getMessages, msg } from "gt-react-native";
import { Alert, type AlertButton } from "react-native";

import { shownThreadKey } from "../../lib/rootNavigation";
import type { ConfirmDialogRequest, TextInputDialogRequest } from "./Dialog.types";

export type { ConfirmDialogRequest, TextInputDialogRequest } from "./Dialog.types";

export function alert(...args: Parameters<typeof Alert.alert>): void {
  Alert.alert(...args);
}

/** iOS shows each alert after the one on screen by itself. */
export const alertWhenFree = alert;

/**
 * An alert cannot be closed from JS, so it can outlast the thread it asks about. An answer given
 * over another thread counts as cancelling.
 */
function askedOverShownThread(): () => boolean {
  const over = shownThreadKey();
  return () => shownThreadKey() === over;
}

/** Android closes a question whose thread is gone here. */
export function closeQuestionOfLeftThread(): void {}

export async function choose(title: string, choices: readonly AlertButton[]): Promise<void> {
  const isCurrent = askedOverShownThread();
  const m = await getMessages();
  Alert.alert(title, undefined, [
    ...choices.map((choice) => ({
      ...choice,
      onPress: () => {
        if (isCurrent()) choice.onPress?.();
      },
    })),
    { text: m(msg("Cancel")), style: "cancel" },
  ]);
}

export async function confirm(request: ConfirmDialogRequest): Promise<void> {
  const isCurrent = askedOverShownThread();
  const m = await getMessages();
  Alert.alert(request.title, request.message, [
    { text: request.cancelText ?? m(msg("Cancel")), style: "cancel", onPress: request.onCancel },
    {
      text: request.confirmText,
      style: request.destructive ? "destructive" : "default",
      onPress: () => (isCurrent() ? request.onConfirm() : request.onCancel?.()),
    },
  ]);
}

export async function prompt(request: TextInputDialogRequest): Promise<void> {
  const isCurrent = askedOverShownThread();
  const m = await getMessages();
  Alert.prompt(
    request.title,
    request.message,
    [
      { text: request.cancelText ?? m(msg("Cancel")), style: "cancel", onPress: request.onCancel },
      {
        text: request.confirmText,
        onPress: (value) => (isCurrent() ? request.onConfirm(value ?? "") : request.onCancel?.()),
      },
    ],
    "plain-text",
    request.initialValue,
  );
}

export function Host() {
  return null;
}
