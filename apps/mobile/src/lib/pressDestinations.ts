import { type OpenIntent, resolvePressIntent } from "@t3tools/client-runtime/activation";
import { chatDestination, type OpenChats, openChatsAtom } from "@t3tools/client-runtime/open-chats";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Platform } from "react-native";

import { pressModifiers } from "../native/pressModifiers";
import { appAtomRegistry } from "../state/atom-registry";

/**
 * Where the press being handled asks to open. Read it before awaiting anything: the modifiers
 * belong to the touch and do not outlive it.
 */
export const pressIntent = (): OpenIntent =>
  resolvePressIntent(pressModifiers(), Platform.OS === "ios" ? "ios" : "android");

const openChats = {
  get: () => appAtomRegistry.get(openChatsAtom),
  set: (open: OpenChats) => appAtomRegistry.set(openChatsAtom, open),
};

/** A thread: `show` is what a plain tap on this item already does. */
export const threadDestination = (
  thread: { readonly environmentId: string; readonly threadId: string },
  show: () => void,
) =>
  chatDestination(
    openChats,
    {
      environmentId: EnvironmentId.make(thread.environmentId),
      threadId: ThreadId.make(thread.threadId),
    },
    show,
  );
