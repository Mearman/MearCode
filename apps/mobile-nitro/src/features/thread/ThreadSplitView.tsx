import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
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
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { isPresentedRoute } from "../../navigation/routePresentations.ts";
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
import { ThreadScreen } from "./ThreadScreen.tsx";

const DIVIDER_WIDTH = 1;

const PANE_COMMANDS = [
  "splitPane",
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
  const savedLayout = chats !== null && chats.chats.length > 1 ? (nextOpen?.layout ?? null) : null;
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
  const closeChat = (paneId: string) => {
    if (chats === null) return;
    const closed = closeOpenChat(chats.open, paneId);
    setOpen(closed.open);
    if (closed.next) goTo(closed.next);
  };
  const pick = (edge: PaneEdge) => {
    if (!chats?.canOpenMore) return;
    openCommandPalette({
      placeholder: m(msg("Open another chat")),
      chats: chats.chats,
      onSelect: (thread) => {
        setOpen(openChatBeside(chats.open, thread, edge));
        if (chats.roomAt.length === 0) goTo(thread);
      },
    });
  };
  const routePaneId = chats?.open.focus?.paneId;
  useHardwareKeyboardCommand(PANE_COMMANDS, (command) => {
    if (chats === null || routePaneId === undefined) return false;
    if (command === "splitPane") pick("right");
    else if (command === "closePane") closeChat(routePaneId);
    else {
      const next = nextOpenChat(chats.open, command === "nextPane" ? 1 : -1)?.tab?.data;
      if (next === undefined) return false;
      goTo(next);
    }
    return true;
  });

  const openItems: MenuItem[] = [];
  if (chats?.canOpenMore) {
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
  const isSplit = chats !== null && chats.chats.length > 1;
  const splitMenu: HeaderMenu | undefined =
    isSplit && routePaneId !== undefined
      ? {
          id: "open-chats",
          title: m(msg("Open chats")),
          icon: "square.split.2x1",
          items: [
            ...chats.chats.flatMap(({ id, tab }) =>
              tab === undefined
                ? []
                : [
                    {
                      id: `chat:${id}`,
                      title: chatTitle(tab.data) ?? m(msg("Untitled thread")),
                      icon: "bubble.left",
                      selected: id === routePaneId,
                      onPress: () => {
                        if (id !== routePaneId) goTo(tab.data);
                      },
                    },
                  ],
            ),
            ...openItems,
            {
              id: "close-chat",
              title: m(msg("Close this chat")),
              icon: "xmark",
              onPress: () => closeChat(routePaneId),
            },
            {
              id: "close-other-chats",
              title: m(msg("Close other chats")),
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
              pane={beside.pane}
              thread={beside.pane.tab.data}
              clearsHeader={beside.edge !== "bottom"}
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
  pane,
  thread,
  clearsHeader,
  onGoTo,
  onClose,
}: {
  readonly pane: ChatPane;
  readonly thread: WorkspaceThread;
  /** The route's header lies over the top of the screen, and over this chat unless it is the lower one. */
  readonly clearsHeader: boolean;
  readonly onGoTo: (thread: WorkspaceThread) => void;
  readonly onClose: (paneId: string) => void;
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
        onClose={() => onClose(pane.id)}
      />
      {unavailable ? null : <ThreadScreen splitPeer={{ ...threadRef, title, subtitle: "" }} />}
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
      <Pressable layout={button} accessibilityTitle={m(msg("Close pane"))} onPress={props.onClose}>
        <Icon name="xmark" color={theme.icon} size={17} />
      </Pressable>
    </View>
  );
}
