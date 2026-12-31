import { getMessages, msg } from "gt-react-native";
import { Alert, type AlertButton } from "react-native";

import type { ConfirmDialogRequest, TextInputDialogRequest } from "./Dialog.types";
import { askedOverShownThread } from "./questionThread";

export type { ConfirmDialogRequest, TextInputDialogRequest } from "./Dialog.types";

export function alert(...args: Parameters<typeof Alert.alert>): void {
  Alert.alert(...args);
}

/** iOS shows each alert after the one on screen by itself. */
export const alertWhenFree = alert;

/**
 * Android closes a question here once its thread is not on screen. An iOS alert cannot be closed
 * from JS, so an answer given over another thread counts as cancelling instead.
 */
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
