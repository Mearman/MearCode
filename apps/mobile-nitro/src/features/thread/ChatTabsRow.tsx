import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ChatTabAction } from "@t3tools/client-runtime/open-chats";
import { chatTabStatus } from "@t3tools/client-runtime/state/thread-status";
import { workspaceTabId, type WorkspaceThread } from "@t3tools/client-runtime/workspace-layout";
import { msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { ContextMenu, type MenuEntry } from "../../ui/ContextMenu.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { pressIntent } from "../../lib/pressDestinations.ts";

const actionId = (action: ChatTabAction): string =>
  action.kind === "move"
    ? `move:${action.step}`
    : action.kind === "to-pane"
      ? `to-pane:${action.paneId}`
      : action.kind === "split"
        ? `split:${action.edge}`
        : action.kind;

/**
 * apps/mobile's ChatTabsRow: the chats of a pane on a tablet, as tabs with their thread's status. A press shows one, and a long press moves, keeps or closes it.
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
    <ScrollView
      showsHorizontalScrollIndicator={false}
      contentInsetAdjustmentBehavior="never"
      layout={{ flex: undefined, flexDirection: "row", height: 34 }}
    >
      <ScrollViewContent
        layout={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 4 }}
      >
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
      </ScrollViewContent>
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
  const theme = useTheme();
  const m = useMessages();
  const { environmentId, threadId } = props.thread;
  const thread = { environmentId, threadId };
  const shell = useAtomValue(
    environmentThreadShells.quietThreadShellAtom(scopeThreadRef(environmentId, threadId)),
  );
  const title = shell?.title || m(msg("Untitled thread"));
  const status = shell === null ? null : chatTabStatus(shell);
  const statusLabel =
    status === "attention"
      ? m(msg("Needs you"))
      : status === "working"
        ? m(msg("Working"))
        : status === "unread"
          ? m(msg("Unread"))
          : null;
  const label = (action: ChatTabAction): string => {
    switch (action.kind) {
      case "keep":
        return m(msg("Keep open"));
      case "move":
        return action.step < 0 ? m(msg("Move left")) : m(msg("Move right"));
      case "to-pane":
        return m(msg`Move to pane ${{ number: action.number }}`);
      case "split":
        return action.edge === "right" ? m(msg("Split right")) : m(msg("Split down"));
      case "close":
        return m(msg("Close"));
      case "close-others":
        return m(msg("Close others"));
    }
  };
  const menu = (): ReadonlyArray<MenuEntry> =>
    props.actionsOf(thread).map((action) => ({
      id: actionId(action),
      title: label(action),
      destructive: action.kind === "close" || action.kind === "close-others",
    }));
  return (
    <ContextMenu
      title={title}
      items={menu}
      onSelect={(id) => {
        const action = props.actionsOf(thread).find((candidate) => actionId(candidate) === id);
        if (action !== undefined) props.onAction(thread, action);
      }}
    >
      <Pressable
        accessibilityTitle={[title, props.preview ? m(msg("Preview")) : null, statusLabel]
          .filter((part) => part !== null)
          .join(", ")}
        onPress={() => {
          // Mod with Shift moves the tab into a split of its own.
          const split =
            pressIntent() === "beside"
              ? props
                  .actionsOf(thread)
                  .find((action) => action.kind === "split" && action.edge === "right")
              : undefined;
          if (split) props.onAction(thread, split);
          else if (!props.shown) props.onShow(thread);
        }}
        layout={{
          maxWidth: 200,
          height: 28,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingLeft: 10,
          paddingRight: 10,
        }}
        style={{ background: props.shown ? theme.secondaryFill : undefined, cornerRadius: 8 }}
      >
        {status === null ? null : (
          <View
            layout={{ width: 6, height: 6 }}
            style={{
              background:
                status === "attention"
                  ? theme.warningForeground
                  : status === "working"
                    ? theme.input
                    : theme.foreground,
              cornerRadius: 3,
            }}
          />
        )}
        <Text
          fontSize={13}
          fontWeight={props.shown ? "medium" : "regular"}
          color={props.shown ? theme.foreground : theme.muted}
          numberOfLines={1}
          layout={{ flexShrink: 1 }}
        >
          {title}
        </Text>
        {/* The other clients write a preview in italics, which this renderer does not have. */}
        {props.preview ? (
          <Text fontSize={11} color={theme.muted}>
            {m(msg("Preview"))}
          </Text>
        ) : null}
      </Pressable>
    </ContextMenu>
  );
}
