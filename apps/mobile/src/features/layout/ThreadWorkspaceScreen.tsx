import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import { HeaderHeightContext } from "@react-navigation/elements";
import { useNavigation, useNavigationState, useRoute } from "@react-navigation/native";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  canReopenOpenChatTab,
  type ChatTabAction,
  chatTabActions,
  closeOpenChatTab,
  keepOpenChat,
  nextOpenChat,
  openChatBeside,
  openChatsAtom,
  openOpenChatTab,
  reopenOpenChatTab,
  runChatTabAction,
  showOpenChatTab,
  showOpenChats,
  touchedChatAtom,
} from "@t3tools/client-runtime/open-chats";
import {
  type ChatPane,
  type PaneEdge,
  workspaceTabId,
  type WorkspaceThread,
} from "@t3tools/client-runtime/workspace-layout";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { type ReactNode, use, useEffect, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadShells } from "../../state/threads";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { CommandPalette } from "../keyboard/CommandPalette";
import {
  type HardwareKeyboardCommand,
  useHardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands";
import { ThreadRouteScreen, type ThreadRouteScreenRouteProps } from "../threads/ThreadRouteScreen";
import { ThreadInspectorNavigationContext } from "../threads/thread-inspector-navigation";
import { ThreadPreviewRoute } from "../threads/thread-preview-route";
import {
  useWorkspaceContentWidth,
  useWorkspaceSettledContentWidth,
  WorkspaceContentWidthContext,
  WorkspaceSettledContentWidthContext,
} from "./workspace-content-width";
import { workspaceRoutesOf } from "./workspace-overlay-routes";
import { useAdaptiveWorkspaceLayout } from "./adaptive-workspace-context";
import { ChatTabsRow } from "./ChatTabsRow";
import { useSelectWorkspaceDetail } from "./workspace/useSelectWorkspaceDetail";

const PANE_COMMANDS = [
  "splitPane",
  "openTab",
  "reopenChat",
  "nextPane",
  "previousPane",
  "closePane",
] as const satisfies ReadonlyArray<HardwareKeyboardCommand>;
const NO_COMMANDS: ReadonlyArray<HardwareKeyboardCommand> = [];

// The route's chat stays the first child, so going to the chat beside it moves no native view.
const DIRECTIONS = {
  right: "flex-row",
  left: "flex-row-reverse",
  bottom: "flex-col",
  top: "flex-col-reverse",
} as const satisfies Record<PaneEdge, string>;
const DIVIDERS = {
  right: "border-l",
  left: "border-r",
  bottom: "border-t",
  top: "border-b",
} as const satisfies Record<PaneEdge, string>;

const firstParam = (value: string | ReadonlyArray<string> | undefined) =>
  typeof value === "string" ? value : value?.[0];

/** A `Thread` route: its chat, and on a screen with room for two the one open beside it. */
export function ThreadWorkspaceScreen({ route }: ThreadRouteScreenRouteProps) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const width = useWorkspaceContentWidth();
  const settledWidth = useWorkspaceSettledContentWidth();
  const { usesSplitView } = useAdaptiveWorkspaceLayout().layout;
  const routeKey = useRoute().key;
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const isTopPage = useNavigationState(
    (state) =>
      workspaceRoutesOf(state.routes.slice(0, state.index + 1)).workspace.at(-1)?.key === routeKey,
  );
  const shown = tabActive && isTopPage;
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Where a picked thread opens: at an edge of the route's chat, or as a tab of its pane.
  const [pickingAt, setPickingAt] = useState<PaneEdge | "tab" | null>(null);

  const savedChats = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences) ? preferences.value.openChats : undefined,
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const [current, setOpen] = useAtom(openChatsAtom);
  const open = current.layout === undefined ? { layout: savedChats, focus: undefined } : current;
  const setTouched = useAtomSet(touchedChatAtom);
  const environmentId = firstParam(route.params?.environmentId);
  const threadId = firstParam(route.params?.threadId);
  const linked =
    environmentId && threadId && !route.params?.draft
      ? scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId))
      : null;
  const chats = linked && shown ? showOpenChats(open, linked, size) : null;

  const nextOpen = chats?.open;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the chats this route shows for the next one, and for the next launch
  useEffect(() => {
    if (nextOpen === undefined || nextOpen === current) return;
    setOpen(nextOpen);
  }, [current, nextOpen, setOpen]);
  const savedLayout = chats !== null && chats.hasOthers ? nextOpen?.layout : undefined;
  const isShowing = chats !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- as above, in the saved preferences
  useEffect(() => {
    if (isShowing && savedLayout !== savedChats) savePreferences({ openChats: savedLayout });
  }, [isShowing, savePreferences, savedChats, savedLayout]);
  const linkedKey = linked && scopedThreadKey(linked);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a chat the route goes to is the one commands act on
  useEffect(() => {
    setTouched(null);
    return () => setTouched(null);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each chat the route goes to starts as the touched one.
    linkedKey,
    setTouched,
  ]);

  const goTo = (thread: WorkspaceThread) =>
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(thread.environmentId),
        threadId: String(thread.threadId),
      },
    });
  const closeChat = (thread: WorkspaceThread) => {
    if (chats === null) return;
    const closed = closeOpenChatTab(chats.open, thread);
    setOpen(closed.open);
    if (closed.next) goTo(closed.next);
  };
  const pick = (place: PaneEdge | "tab") => {
    if (chats !== null && (place === "tab" || chats.canOpenPane)) setPickingAt(place);
  };
  const reopenChat = () => {
    if (chats === null) return false;
    const { open: reopenedOpen, reopened } = reopenOpenChatTab(chats.open);
    if (reopened === undefined) return false;
    setOpen(reopenedOpen);
    goTo(reopened);
    return true;
  };
  const runTabAction = (thread: WorkspaceThread, action: ChatTabAction) => {
    if (chats === null) return;
    const ran = runChatTabAction(chats.open, thread, action);
    setOpen(ran.open);
    if (ran.next) goTo(ran.next);
  };
  const showTab = (thread: WorkspaceThread) => {
    if (chats !== null) setOpen(showOpenChatTab(chats.open, thread));
  };
  // A tablet with its list open beside the chat can lack the room for two chats, and has its tabs.
  const showsTabs = usesSplitView || (chats?.roomAt.length ?? 0) > 0;
  /** The chats of a pane as tabs, on a tablet where it has several. */
  const tabsOf = (
    pane: ChatPane | undefined,
    shownThread: WorkspaceThread,
    onShow: (thread: WorkspaceThread) => void,
  ) =>
    chats === null || pane === undefined || !showsTabs || pane.chats.length < 2 ? undefined : (
      <ChatTabsRow
        tabs={pane.chats.map(({ data }) => ({
          thread: { environmentId: data.environmentId, threadId: data.threadId },
          kept: data.kept === true,
        }))}
        shown={shownThread}
        actionsOf={(thread) => chatTabActions(chats, thread)}
        onShow={onShow}
        onAction={runTabAction}
      />
    );
  const routePaneId = chats?.open.focus?.paneId;
  const runCommand = (command: HardwareKeyboardCommand) => {
    if (chats === null || routePaneId === undefined || linked === null) return false;
    if (command === "splitPane") pick("right");
    else if (command === "openTab") pick("tab");
    else if (command === "reopenChat") return reopenChat();
    else if (command === "closePane") closeChat(linked);
    else {
      const next = nextOpenChat(chats.open, command === "nextPane" ? 1 : -1);
      if (next === undefined) return false;
      goTo(next);
    }
    return true;
  };
  useHardwareKeyboardCommand(shown && linked ? PANE_COMMANDS : NO_COMMANDS, runCommand);

  const openItems: AppBarMenuItem[] = [];
  if (chats !== null) {
    openItems.push({
      id: "open-tab",
      title: gt`Open in new tab…`,
      icon: "plus",
      onPress: () => pick("tab"),
    });
  }
  if (chats !== null && canReopenOpenChatTab(chats.open)) {
    openItems.push({
      id: "reopen-chat",
      title: gt`Reopen closed chat`,
      icon: "arrow.uturn.backward",
      onPress: reopenChat,
    });
  }
  if (chats?.canOpenPane) {
    if (chats.roomAt.length === 0) {
      openItems.push({
        id: "open-chat",
        title: gt`Open another chat…`,
        icon: "square.split.2x1",
        onPress: () => pick("right"),
      });
    }
    if (chats.roomAt.includes("right")) {
      openItems.push({
        id: "split-right",
        title: gt`Split right…`,
        icon: "square.split.2x1",
        onPress: () => pick("right"),
      });
    }
    if (chats.roomAt.includes("bottom")) {
      openItems.push({
        id: "split-down",
        title: gt`Split down…`,
        icon: "arrow.down",
        onPress: () => pick("bottom"),
      });
    }
  }
  const isSplit = chats !== null && chats.hasOthers;
  const routeTabId = linked && workspaceTabId(linked);
  const splitMenu: AppBarMenu | undefined =
    isSplit && linked !== null
      ? {
          title: gt`Open chats`,
          icon: "square.split.2x1",
          items: [
            // A group for each pane, with the chats it has as tabs.
            ...chats.chats.map(({ id, chats: tabs }) => ({
              id: `pane:${id}`,
              inline: true,
              items: tabs.map((tab) => ({
                id: `chat:${tab.id}`,
                title: chatTitle(tab.data) ?? gt`Untitled thread`,
                selected: tab.id === routeTabId,
                onPress: () => goTo(tab.data),
              })),
            })),
            ...openItems,
            {
              id: "close-chat",
              title: gt`Close this chat`,
              icon: "xmark",
              onPress: () => closeChat(linked),
            },
            {
              id: "close-other-chats",
              title: gt`Close other chats`,
              icon: "xmark.circle",
              onPress: () => setOpen(keepOpenChat(chats.open, linked)),
            },
          ],
        }
      : undefined;

  const beside = chats?.beside;
  const isStacked = beside?.edge === "top" || beside?.edge === "bottom";
  // Side by side, each feed and composer measures its own column instead of the whole workspace.
  const measuresItself = beside !== undefined && !isStacked;
  return (
    <View
      className={`flex-1 ${DIRECTIONS[beside?.edge ?? "right"]}`}
      onLayout={({ nativeEvent: { layout } }) =>
        setSize({ width: layout.width, height: layout.height })
      }
    >
      <WorkspaceContentWidthContext value={measuresItself ? null : width}>
        <WorkspaceSettledContentWidthContext value={measuresItself ? null : settledWidth}>
          <View
            className={beside ? "flex-1 overflow-hidden" : "flex-1"}
            onTouchStart={() => setTouched(null)}
          >
            <ThreadRouteScreen
              route={route}
              chatTabs={
                linked === null
                  ? undefined
                  : tabsOf(
                      chats?.chats.find(({ id }) => id === routePaneId),
                      linked,
                      goTo,
                    )
              }
              splitMenu={splitMenu}
              splitItems={isSplit ? undefined : openItems}
            />
          </View>
          {beside?.pane.tab ? (
            <ChatBeside
              key={beside.pane.tab.id}
              thread={beside.pane.tab.data}
              edge={beside.edge}
              chatTabs={tabsOf(beside.pane, beside.pane.tab.data, showTab)}
              onGoTo={goTo}
              onClose={closeChat}
            />
          ) : null}
        </WorkspaceSettledContentWidthContext>
      </WorkspaceContentWidthContext>
      {pickingAt !== null && chats !== null ? (
        <CommandPalette
          beside={{
            chats: chats.chats,
            onSelect: (thread) => {
              if (pickingAt === "tab") {
                setOpen(openOpenChatTab(chats.open, thread));
                goTo(thread);
                return;
              }
              setOpen(openChatBeside(chats.open, thread, pickingAt));
              if (chats.roomAt.length === 0) goTo(thread);
            },
          }}
          onClose={() => setPickingAt(null)}
        />
      ) : null}
    </View>
  );
}

/** Read as the menu is built, which each change of chats does. */
function chatTitle({ environmentId, threadId }: WorkspaceThread): string | undefined {
  return (
    appAtomRegistry.get(
      environmentThreadShells.quietThreadShellAtom(scopeThreadRef(environmentId, threadId)),
    )?.title || undefined
  );
}

function ChatBeside({
  thread,
  edge,
  chatTabs,
  onGoTo,
  onClose,
}: {
  readonly thread: WorkspaceThread;
  readonly edge: PaneEdge;
  /** The chats of its pane as tabs, where it has several. */
  readonly chatTabs: ReactNode;
  readonly onGoTo: (thread: WorkspaceThread) => void;
  readonly onClose: (thread: WorkspaceThread) => void;
}) {
  const navigation = useNavigation();
  const overlap = useBarOverlap();
  const insets = useSafeAreaInsets();
  const setTouched = useAtomSet(touchedChatAtom);
  // The route's header lies over the top of the screen, and over this chat unless it is the lower one.
  const clearsHeader = edge !== "bottom";
  return (
    <View
      className={`flex-1 overflow-hidden border-border bg-screen android:bg-header ${DIVIDERS[edge]}`}
      style={{ paddingTop: clearsHeader ? Math.max(overlap, insets.top) : 0 }}
      onTouchStart={() => setTouched(thread)}
    >
      <HeaderHeightContext value={0}>
        <ThreadInspectorNavigationContext
          value={(inspector) => navigation.setParams({ inspector })}
        >
          <ThreadPreviewRoute environmentId={thread.environmentId} threadId={thread.threadId}>
            {(route) => (
              <ThreadRouteScreen
                route={route}
                chatTabs={chatTabs}
                inspectorPresentation={{
                  onOpenMain: () => onGoTo(thread),
                  onClose: () => onClose(thread),
                }}
              />
            )}
          </ThreadPreviewRoute>
        </ThreadInspectorNavigationContext>
      </HeaderHeightContext>
    </View>
  );
}
