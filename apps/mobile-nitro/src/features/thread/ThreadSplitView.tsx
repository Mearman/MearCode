import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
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
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { isPresentedRoute } from "../../navigation/routePresentations.ts";
import { useIsSplitExpanded } from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import type { HeaderMenu, MenuItem } from "../../ui/NavigationBar.tsx";
import { Pressable, useTouchStart } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { openCommandPalette } from "../keyboard/CommandPalette.tsx";
import {
  type HardwareKeyboardCommand,
  useHardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands.ts";
import { ThreadPaneWidthContext, useThreadScreenBounds } from "./embedWidth.ts";
import { ChatTabsRow } from "./ChatTabsRow.tsx";
import { ThreadScreen } from "./ThreadScreen.tsx";

const DIVIDER_WIDTH = 1;

const PANE_COMMANDS = [
  "splitPane",
  "openTab",
  "reopenChat",
  "nextPane",
  "previousPane",
  "closePane",
] as const satisfies ReadonlyArray<HardwareKeyboardCommand>;

// The route's chat stays the first child, so the chat beside it can change without moving it.
const DIRECTIONS = {
  right: "row",
  left: "row-reverse",
  bottom: "column",
  top: "column-reverse",
} as const satisfies Record<PaneEdge, string>;

const threadOfTab = ({ environmentId, threadId }: WorkspaceThread): WorkspaceThread => ({
  environmentId,
  threadId,
});

/** Whether a route is the page on screen, also while a sheet lies over it. */
function useIsTopPage(routeKey: string): boolean {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  return useSyncExternalStore(
    (onChange) => navigation.addListener("state", onChange),
    () => {
      const { routes, index } = navigation.getState();
      const pages = routes.slice(0, index + 1).filter(({ name }) => !isPresentedRoute(name));
      return pages.at(-1)?.key === routeKey;
    },
  );
}

/** A `Thread` route: its chat, and on a screen with room for two the one open beside it. */
export function ThreadSplitView() {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const route = useRoute();
  const params = route.params as DetailRoutes["Thread"];
  const linked = scopeThreadRef(params.environmentId, params.threadId);
  const isTopPage = useIsTopPage(route.key);
  const { width, height, safeLeft, safeRight } = useThreadScreenBounds();
  const available = width - safeLeft - safeRight;
  const splitExpanded = useIsSplitExpanded();

  const savedChats = useAtomValue(preferencesAtom, (preferences) => preferences.openChats);
  const [current, setOpen] = useAtom(openChatsAtom);
  const setTouched = useAtomSet(touchedChatAtom);
  const open =
    current.layout === undefined ? { layout: savedChats ?? undefined, focus: undefined } : current;
  const chats = isTopPage ? showOpenChats(open, linked, { width: available, height }) : null;

  const nextOpen = chats?.open;
  useEffect(() => {
    if (nextOpen !== undefined && nextOpen !== current) setOpen(nextOpen);
  }, [current, nextOpen, setOpen]);
  const savedLayout = chats !== null && chats.hasOthers ? (nextOpen?.layout ?? null) : null;
  const isShowing = chats !== null;
  useEffect(() => {
    if (isShowing && savedLayout !== savedChats) void savePreferences({ openChats: savedLayout });
  }, [isShowing, savedChats, savedLayout]);
  const linkedKey = scopedThreadKey(linked);
  useEffect(() => {
    setTouched(null);
    return () => setTouched(null);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each chat the route goes to starts as the touched one.
    linkedKey,
    setTouched,
  ]);

  const touchRoute = useTouchStart(() => setTouched(null));
  const goTo = (thread: WorkspaceThread) =>
    navigation.replace("Thread", {
      ...scopeThreadRef(thread.environmentId, thread.threadId),
      title: chatTitle(thread) ?? m(msg("Untitled thread")),
      subtitle: "",
    });
  const closeChat = (thread: WorkspaceThread) => {
    if (chats === null) return;
    const closed = closeOpenChatTab(chats.open, thread);
    setOpen(closed.open);
    if (closed.next) goTo(closed.next);
  };
  const showTab = (thread: WorkspaceThread) => {
    if (chats !== null) setOpen(showOpenChatTab(chats.open, thread));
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
  // A tablet with its list open beside the chat can lack the room for two chats, and has its tabs.
  const showsTabs = splitExpanded || (chats?.roomAt.length ?? 0) > 0;
  /** The chats of a pane as tabs, on a tablet where it has several. */
  const tabsOf = (pane: ChatPane | undefined, shownThread: WorkspaceThread, onShow: typeof goTo) =>
    chats === null || pane === undefined || !showsTabs || pane.chats.length < 2 ? undefined : (
      <ChatTabsRow
        tabs={pane.chats.map(({ data }) => ({
          thread: threadOfTab(data),
          kept: data.kept === true,
        }))}
        shown={shownThread}
        actionsOf={(thread) => chatTabActions(chats, thread)}
        onShow={onShow}
        onAction={runTabAction}
      />
    );
  /** Picks a thread for a new pane at an edge of the route's chat, or a new tab of its pane. */
  const pick = (place: PaneEdge | "tab") => {
    if (chats === null || (place !== "tab" && !chats.canOpenPane)) return;
    openCommandPalette({
      placeholder: place === "tab" ? m(msg("Open in new tab")) : m(msg("Open another chat")),
      chats: chats.chats,
      onSelect: (thread) => {
        if (place === "tab") {
          setOpen(openOpenChatTab(chats.open, thread));
          goTo(thread);
          return;
        }
        setOpen(openChatBeside(chats.open, thread, place));
        if (chats.roomAt.length === 0) goTo(thread);
      },
    });
  };
  const routePaneId = chats?.open.focus?.paneId;
  useHardwareKeyboardCommand(PANE_COMMANDS, (command) => {
    if (chats === null || routePaneId === undefined) return false;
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
  });

  const openItems: MenuItem[] = [];
  if (chats !== null) {
    openItems.push({
      id: "open-tab",
      title: m(msg("Open in new tab…")),
      icon: "plus",
      onPress: () => pick("tab"),
    });
  }
  if (chats !== null && canReopenOpenChatTab(chats.open)) {
    openItems.push({
      id: "reopen-chat",
      title: m(msg("Reopen closed chat")),
      icon: "arrow.uturn.backward",
      onPress: reopenChat,
    });
  }
  if (chats?.canOpenPane) {
    if (chats.roomAt.length === 0) {
      openItems.push({
        id: "open-chat",
        title: m(msg("Open another chat…")),
        icon: "square.split.2x1",
        onPress: () => pick("right"),
      });
    }
    if (chats.roomAt.includes("right")) {
      openItems.push({
        id: "split-right",
        title: m(msg("Split right…")),
        icon: "square.split.2x1",
        onPress: () => pick("right"),
      });
    }
    if (chats.roomAt.includes("bottom")) {
      openItems.push({
        id: "split-down",
        title: m(msg("Split down…")),
        icon: "arrow.down",
        onPress: () => pick("bottom"),
      });
    }
  }
  const isSplit = chats !== null && chats.hasOthers;
  const routeTabId = workspaceTabId(linked);
  const splitMenu: HeaderMenu | undefined = isSplit
    ? {
        id: "open-chats",
        title: m(msg("Open chats")),
        icon: "square.split.2x1",
        items: [
          // Every chat, those waiting as tabs of a pane included, with its pane where there are several.
          ...chats.chats.flatMap(({ chats: tabs }, index) =>
            tabs.map((tab) => ({
              id: `chat:${tab.id}`,
              title: chatTitle(tab.data) ?? m(msg("Untitled thread")),
              icon: "bubble.left",
              ...(chats.chats.length > 1 ? { subtitle: m(msg`Pane ${{ index: index + 1 }}`) } : {}),
              selected: tab.id === routeTabId,
              onPress: () => {
                if (tab.id !== routeTabId) goTo(tab.data);
              },
            })),
          ),
          ...openItems,
          {
            id: "close-chat",
            title: m(msg("Close this chat")),
            icon: "xmark",
            onPress: () => closeChat(linked),
          },
          {
            id: "close-other-chats",
            title: m(msg("Close other chats")),
            icon: "xmark.circle",
            onPress: () => setOpen(keepOpenChat(chats.open, linked)),
          },
        ],
      }
    : undefined;

  const beside = chats?.beside;
  const isStacked = beside?.edge === "top" || beside?.edge === "bottom";
  const paneWidth = beside !== undefined && !isStacked ? (available - DIVIDER_WIDTH) / 2 : null;
  return (
    <ThreadPaneWidthContext.Provider value={paneWidth}>
      <View
        layout={{
          flex: 1,
          flexDirection: DIRECTIONS[beside?.edge ?? "right"],
          gap: beside ? DIVIDER_WIDTH : 0,
          marginLeft: paneWidth === null ? 0 : safeLeft,
          marginRight: paneWidth === null ? 0 : safeRight,
        }}
        style={{ background: beside ? theme.border : theme.screen }}
      >
        <View
          layout={{ flex: 1, overflow: beside ? "hidden" : "visible" }}
          gestureRecognizers={touchRoute}
        >
          <ThreadScreen
            key={scopedThreadKey(linked)}
            chatTabs={tabsOf(
              chats?.chats.find(({ id }) => id === routePaneId),
              linked,
              goTo,
            )}
            {...(splitMenu ? { splitMenu } : { splitItems: openItems })}
            {...(paneWidth === null ? {} : { headerWidth: available })}
          />
        </View>
        {beside?.pane.tab ? (
          <View
            key={beside.pane.tab.id}
            layout={{ flex: 1, overflow: "hidden" }}
            style={{ background: theme.screen }}
          >
            <ChatBeside
              thread={threadOfTab(beside.pane.tab.data)}
              clearsHeader={beside.edge !== "bottom"}
              chatTabs={tabsOf(beside.pane, beside.pane.tab.data, showTab)}
              onGoTo={goTo}
              onClose={closeChat}
            />
          </View>
        ) : null}
      </View>
    </ThreadPaneWidthContext.Provider>
  );
}

/** Read as the menu is built, which each change of chats does. */
const chatTitle = ({ environmentId, threadId }: WorkspaceThread): string | undefined =>
  appAtomRegistry.get(
    environmentThreadShells.quietThreadShellAtom(scopeThreadRef(environmentId, threadId)),
  )?.title || undefined;

function ChatBeside({
  thread,
  clearsHeader,
  chatTabs,
  onGoTo,
  onClose,
}: {
  readonly thread: WorkspaceThread;
  /** The route's header lies over the top of the screen, and over this chat unless it is the lower one. */
  readonly clearsHeader: boolean;
  /** The chats of its pane as tabs, where it has several. */
  readonly chatTabs: ReactNode;
  readonly onGoTo: (thread: WorkspaceThread) => void;
  readonly onClose: (thread: WorkspaceThread) => void;
}) {
  const m = useMessages();
  const setTouched = useAtomSet(touchedChatAtom);
  const touched = useTouchStart(() => setTouched(thread));
  const threadRef = scopeThreadRef(thread.environmentId, thread.threadId);
  const shell = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const connected =
    useAtomValue(environmentPresentations.connectionPhaseAtom(threadRef.environmentId)) ===
    "connected";
  const unavailable =
    shell === null ? connected : shell.archivedAt !== null || shell.deletedAt !== null;
  const title = unavailable
    ? m(msg("Thread unavailable"))
    : shell?.title || m(msg("Untitled thread"));
  return (
    <View layout={{ flex: 1 }} gestureRecognizers={touched}>
      <ChatBesideHeader
        clearsHeader={clearsHeader}
        title={title}
        onGoTo={unavailable ? undefined : () => onGoTo(thread)}
        onClose={() => onClose(thread)}
      />
      {unavailable ? null : (
        <ThreadScreen splitPeer={{ ...threadRef, title, subtitle: "" }} chatTabs={chatTabs} />
      )}
    </View>
  );
}

function ChatBesideHeader(props: {
  readonly clearsHeader: boolean;
  readonly title: string;
  readonly onGoTo: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { top } = useSafeArea("top");
  const button = { width: 44, height: 44, alignItems: "center", justifyContent: "center" } as const;
  return (
    <View
      layout={{
        paddingTop: props.clearsHeader ? top : 0,
        paddingLeft: 16,
        flexDirection: "row",
        alignItems: "center",
      }}
    >
      <Text
        fontSize={15}
        fontWeight="medium"
        color={theme.foreground}
        numberOfLines={1}
        layout={{ flex: 1 }}
      >
        {props.title}
      </Text>
      {props.onGoTo ? (
        <Pressable
          layout={button}
          accessibilityTitle={m(msg("Open in main view"))}
          onPress={props.onGoTo}
        >
          <Icon name="arrow.up.left.and.arrow.down.right" color={theme.icon} size={17} />
        </Pressable>
      ) : null}
      <Pressable
        layout={button}
        accessibilityTitle={m(msg("Close this chat"))}
        onPress={props.onClose}
      >
        <Icon name="xmark" color={theme.icon} size={17} />
      </Pressable>
    </View>
  );
}
