import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ChatTabAction } from "@t3tools/client-runtime/open-chats";
import { chatTabStatus } from "@t3tools/client-runtime/state/thread-status";
import { workspaceTabId, type WorkspaceThread } from "@t3tools/client-runtime/workspace-layout";
import { useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { environmentThreadShells } from "../../state/threads";
import { pressIntent } from "../../lib/pressDestinations";

const actionId = (action: ChatTabAction): string =>
  action.kind === "move"
    ? `move:${action.step}`
    : action.kind === "to-pane"
      ? `to-pane:${action.paneId}`
      : action.kind === "split"
        ? `split:${action.edge}`
        : action.kind;

/**
 * The chats of a pane on a tablet, as tabs with their thread's status. A press shows one, and a long press, or the accessibility actions, move, keep or close it.
 */
export function ChatTabsRow(props: {
  /** `kept` is false for a chat opened as a preview, which the next thread opened replaces. */
  readonly tabs: ReadonlyArray<{ readonly thread: WorkspaceThread; readonly kept: boolean }>;
  readonly shown: WorkspaceThread;
  readonly actionsOf: (thread: WorkspaceThread) => ReadonlyArray<ChatTabAction>;
  readonly onShow: (thread: WorkspaceThread) => void;
  readonly onAction: (thread: WorkspaceThread, action: ChatTabAction) => void;
}) {
  const shownId = workspaceTabId(props.shown);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} className="py-1">
      <View className="flex-row items-center gap-1.5 px-1">
        {props.tabs.map((tab) => (
          <ChatTab
            key={workspaceTabId(tab.thread)}
            thread={tab.thread}
            shown={workspaceTabId(tab.thread) === shownId}
            preview={!tab.kept}
            actionsOf={props.actionsOf}
            onShow={props.onShow}
            onAction={props.onAction}
          />
        ))}
      </View>
    </ScrollView>
  );
}

function ChatTab(props: {
  readonly thread: WorkspaceThread;
  readonly shown: boolean;
  readonly preview: boolean;
  readonly actionsOf: (thread: WorkspaceThread) => ReadonlyArray<ChatTabAction>;
  readonly onShow: (thread: WorkspaceThread) => void;
  readonly onAction: (thread: WorkspaceThread, action: ChatTabAction) => void;
}) {
  const gt = useGT();
  const { thread } = props;
  const shell = useAtomValue(
    environmentThreadShells.quietThreadShellAtom(
      scopeThreadRef(thread.environmentId, thread.threadId),
    ),
  );
  const title = shell?.title || gt`Untitled thread`;
  const status = shell === null ? null : chatTabStatus(shell);
  const statusLabel =
    status === "attention"
      ? gt`Needs you`
      : status === "working"
        ? gt`Working`
        : status === "unread"
          ? gt`Unread`
          : null;
  const label = (action: ChatTabAction): string => {
    switch (action.kind) {
      case "keep":
        return gt`Keep open`;
      case "move":
        return action.step < 0 ? gt`Move left` : gt`Move right`;
      case "to-pane":
        return gt`Move to pane ${{ number: action.number }}`;
      case "split":
        return action.edge === "right" ? gt`Split right` : gt`Split down`;
      case "close":
        return gt`Close`;
      case "close-others":
        return gt`Close others`;
    }
  };
  const actions = props.actionsOf(thread);
  const run = (id: string) => {
    const action = actions.find((candidate) => actionId(candidate) === id);
    if (action !== undefined) props.onAction(thread, action);
  };
  return (
    <Menu
      shouldOpenOnLongPress
      title={title}
      actions={actions.map((action) => ({
        id: actionId(action),
        title: label(action),
        ...(action.kind === "close" || action.kind === "close-others"
          ? { attributes: { destructive: true } }
          : {}),
      }))}
      onPressAction={({ nativeEvent }) => run(nativeEvent.event)}
    >
      <Pressable
        accessibilityRole="tab"
        accessibilityState={{ selected: props.shown }}
        accessibilityLabel={[title, props.preview ? gt`Preview` : null, statusLabel]
          .filter((part) => part !== null)
          .join(", ")}
        accessibilityActions={actions.map((action) => ({
          name: actionId(action),
          label: label(action),
        }))}
        onAccessibilityAction={(event) => run(event.nativeEvent.actionName)}
        className={cn(
          "max-w-52 flex-row items-center gap-1.5 rounded-lg px-2.5 py-1.5",
          props.shown && "bg-subtle",
        )}
        onPress={() => {
          // Mod with Shift moves the tab into a split of its own.
          const split =
            pressIntent() === "beside"
              ? actions.find((action) => action.kind === "split" && action.edge === "right")
              : undefined;
          if (split) props.onAction(thread, split);
          else if (!props.shown) props.onShow(thread);
        }}
      >
        {status === null ? null : (
          <View
            className={cn(
              "h-1.5 w-1.5 shrink-0 rounded-full",
              status === "attention"
                ? "bg-warning-foreground"
                : status === "working"
                  ? "bg-adaptive-indigo-600-300"
                  : "bg-foreground",
            )}
          />
        )}
        <Text
          className={cn(
            "shrink text-[13px]",
            props.shown ? "text-foreground" : "text-foreground-muted",
            // A preview is in italics, as VS Code writes it.
            props.preview ? "italic" : props.shown && "font-medium",
          )}
          numberOfLines={1}
        >
          {title}
        </Text>
      </Pressable>
    </Menu>
  );
}
