import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import { HeaderHeightContext } from "@react-navigation/elements";
import { useNavigation, useNavigationState, useRoute } from "@react-navigation/native";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  closeOpenChat,
  nextOpenChat,
  openChatBeside,
  openChatsAtom,
  showOpenChats,
  touchedChatAtom,
} from "@t3tools/client-runtime/open-chats";
import {
  type ChatPane,
  keepChatPane,
  type PaneEdge,
  type WorkspaceThread,
} from "@t3tools/client-runtime/workspace-layout";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { use, useEffect, useState } from "react";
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
import { useSelectWorkspaceDetail } from "./workspace/useSelectWorkspaceDetail";

const PANE_COMMANDS = [
  "splitPane",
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
  const routeKey = useRoute().key;
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const isTopPage = useNavigationState(
    (state) =>
      workspaceRoutesOf(state.routes.slice(0, state.index + 1)).workspace.at(-1)?.key === routeKey,
  );
  const shown = tabActive && isTopPage;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [pickingAt, setPickingAt] = useState<PaneEdge | null>(null);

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
  const savedLayout = chats !== null && chats.chats.length > 1 ? nextOpen?.layout : undefined;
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
  const closeChat = (paneId: string) => {
    if (chats === null) return;
    const closed = closeOpenChat(chats.open, paneId);
    setOpen(closed.open);
    if (closed.next) goTo(closed.next);
  };
  const pick = (edge: PaneEdge) => {
    if (chats?.canOpenMore) setPickingAt(edge);
  };
  const routePaneId = chats?.open.focus?.paneId;
  const runCommand = (command: HardwareKeyboardCommand) => {
    if (chats === null || routePaneId === undefined) return false;
    if (command === "splitPane") pick("right");
    else if (command === "closePane") closeChat(routePaneId);
    else {
      const next = nextOpenChat(chats.open, command === "nextPane" ? 1 : -1)?.tab?.data;
      if (next === undefined) return false;
      goTo(next);
    }
    return true;
  };
  useHardwareKeyboardCommand(shown && linked ? PANE_COMMANDS : NO_COMMANDS, runCommand);

  const openItems: AppBarMenuItem[] = [];
  if (chats?.canOpenMore) {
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
  const isSplit = chats !== null && chats.chats.length > 1;
  const splitMenu: AppBarMenu | undefined =
    isSplit && routePaneId !== undefined
      ? {
          title: gt`Open chats`,
          icon: "square.split.2x1",
          items: [
            {
              id: "open-chats",
              inline: true,
              items: chats.chats.flatMap(({ id, tab }) =>
                tab === undefined
                  ? []
                  : [
                      {
                        id: `chat:${id}`,
                        title: chatTitle(tab.data) ?? gt`Untitled thread`,
                        selected: id === routePaneId,
                        onPress: () => goTo(tab.data),
                      },
                    ],
              ),
            },
            ...openItems,
            {
              id: "close-chat",
              title: gt`Close this chat`,
              icon: "xmark",
              onPress: () => closeChat(routePaneId),
            },
            {
              id: "close-other-chats",
              title: gt`Close other chats`,
              icon: "xmark.circle",
              onPress: () => {
                const { layout } = chats.open;
                if (layout) setOpen({ ...chats.open, layout: keepChatPane(layout, routePaneId) });
              },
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
              splitMenu={splitMenu}
              splitItems={isSplit ? undefined : openItems}
            />
          </View>
          {beside?.pane.tab ? (
            <ChatBeside
              key={beside.pane.tab.id}
              pane={beside.pane}
              thread={beside.pane.tab.data}
              edge={beside.edge}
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
  pane,
  thread,
  edge,
  onGoTo,
  onClose,
}: {
  readonly pane: ChatPane;
  readonly thread: WorkspaceThread;
  readonly edge: PaneEdge;
  readonly onGoTo: (thread: WorkspaceThread) => void;
  readonly onClose: (paneId: string) => void;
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
                inspectorPresentation={{
                  onOpenMain: () => onGoTo(thread),
                  onClose: () => onClose(pane.id),
                }}
              />
            )}
          </ThreadPreviewRoute>
        </ThreadInspectorNavigationContext>
      </HeaderHeightContext>
    </View>
  );
}
