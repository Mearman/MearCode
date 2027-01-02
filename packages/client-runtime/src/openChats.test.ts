import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import * as Option from "effect/Option";

import savedBeforeChatTabs from "../test/fixtures/layout-before-chat-tabs.json" with { type: "json" };

import {
  canReopenOpenChatTab,
  chatDestination,
  chatTabActions,
  closeChatOf,
  closeOpenChatTab,
  NO_OPEN_CHATS,
  nextOpenChat,
  openChatBeside,
  openChatWithIntent,
  type OpenChats,
  keepOpenChat,
  openOpenChatTab,
  reopenOpenChatTab,
  runChatTabAction,
  showOpenChatTab,
  showOpenChats,
} from "./openChats.ts";
import { decodeWorkspaceLayout, openChatTab, type PaneEdge } from "./workspaceLayout.ts";

const chat = (name: string) => ({
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make(name),
});
const TABLET = { width: 900, height: 1000 };
const PHONE = { width: 390, height: 800 };
const show = (open: OpenChats, name: string, size = TABLET) => {
  const shown = showOpenChats(open, chat(name), size);
  return {
    ...shown,
    names: shown.chats.map(({ tab }) => tab?.data.threadId),
    besideName: shown.beside && [shown.beside.pane.tab?.data.threadId, shown.beside.edge],
  };
};
const pair = (edge: PaneEdge) => openChatBeside(show(NO_OPEN_CHATS, "a").open, chat("b"), edge);

it("draws the other chat on the side it was opened at, whichever of the two the route names", () => {
  expect(show(NO_OPEN_CHATS, "a").besideName).toBeUndefined();
  expect(show(pair("right"), "a").besideName).toEqual(["b", "right"]);
  expect(show(pair("right"), "b").besideName).toEqual(["a", "left"]);
  expect(show(pair("bottom"), "a").besideName).toEqual(["b", "bottom"]);
  // Too low to stack, so they go side by side.
  expect(show(pair("bottom"), "b", { width: 900, height: 400 }).besideName).toEqual(["a", "left"]);
});

it("has a phone show one chat and switch between them", () => {
  const open = pair("right");
  const shown = show(open, "a", PHONE);
  expect(shown).toMatchObject({ names: ["a", "b"], besideName: undefined, roomAt: [] });
  expect(nextOpenChat(shown.open, 1)?.threadId).toBe("b");
  const switched = show(shown.open, "b", PHONE);
  expect(switched.names).toEqual(["a", "b"]);
  expect(nextOpenChat(switched.open, 1)?.threadId).toBe("a");
  expect(nextOpenChat(show(NO_OPEN_CHATS, "a").open, 1)).toBeUndefined();
});

it("opens a thread from the list in the place of the chat the route named", () => {
  const shown = show(show(pair("right"), "a").open, "c");
  expect(shown.names).toEqual(["c", "b"]);
  expect(showOpenChats(shown.open, chat("c"), TABLET).open).toBe(shown.open);
});

it("goes to the chat beside the one that closes, and does not open that one again", () => {
  const { open } = show(pair("right"), "b");
  const closed = closeOpenChatTab(open, chat("b"));
  expect(closed.next).toMatchObject(chat("a"));
  // The route still names b until the app has gone to a.
  expect(show(closed.open, "b").names).toEqual(["a"]);
  expect(show(closed.open, "a").names).toEqual(["a"]);

  const other = closeOpenChatTab(show(pair("right"), "a").open, chat("b"));
  expect(other.next).toBeUndefined();
  expect(show(other.open, "a").names).toEqual(["a"]);
  expect(closeOpenChatTab(other.open, chat("a")).open).toBe(other.open);
});

it("keeps chats as tabs of the route's pane, goes through them all, and closes them", () => {
  const withTab = openOpenChatTab(show(pair("right"), "a").open, chat("c"));
  // The route goes to the tab that opened, which its pane shows, and the pane beside stays.
  const shown = show(withTab, "c");
  expect(shown.names).toEqual(["c", "b"]);
  expect(shown.besideName).toEqual(["b", "right"]);
  expect(shown.hasOthers).toBe(true);
  expect(shown.chats[0]?.chats.map(({ data }) => data.threadId)).toEqual(["a", "c"]);
  // Going round every chat comes back to the same layout, which showing again leaves as it is.
  const around = [1, 1, 1].reduce(
    (open) => show(open, nextOpenChat(open, 1)!.threadId).open,
    shown.open,
  );
  expect(around).toStrictEqual(shown.open);
  expect(show(around, "c").open).toBe(around);
  expect(nextOpenChat(shown.open, 1)?.threadId).toBe("b");
  expect(nextOpenChat(shown.open, -1)?.threadId).toBe("a");
  // The route's chat closes to the one its pane showed before.
  const closed = closeOpenChatTab(shown.open, chat("c"));
  expect(closed.next).toMatchObject(chat("a"));
  expect(show(closed.open, "c").names).toEqual(["a", "b"]);
  // A chat waiting as a tab closes where it is, and the route stays.
  const back = show(shown.open, "a");
  expect(back.names).toEqual(["a", "b"]);
  expect(closeOpenChatTab(back.open, chat("c")).next).toBeUndefined();
  expect(show(closeChatOf(back.open, chat("c")), "a").hasOthers).toBe(true);
  expect(show(closeChatOf(back.open, chat("c")), "a").chats[0]?.chats).toHaveLength(1);
  // A tab of the pane beside shows there, and the route stays where it is.
  const besideTab = openChatTab(back.open.layout!, "chat:2", chat("d"))!;
  const shownBeside = show(showOpenChatTab({ ...back.open, layout: besideTab }, chat("b")), "a");
  expect(shownBeside.besideName).toEqual(["b", "right"]);
  expect(show(keepOpenChat(back.open, chat("c")), "c")).toMatchObject({
    names: ["c"],
    hasOthers: false,
  });
});

const threeTabs = () => {
  const withTabs = [chat("c"), chat("d")].reduce(
    (open, thread) => show(openOpenChatTab(open, thread), thread.threadId).open,
    show(pair("right"), "a").open,
  );
  return show(withTabs, "d");
};
const tabNames = (open: OpenChats, index = 0) =>
  show(open, "d").chats[index]?.chats.map(({ data }) => data.threadId);

it("opens any number of chats as tabs, and limits only the panes", () => {
  const many = ["c", "d", "e", "f", "g", "h", "i"].reduce(
    (open, name) => show(openOpenChatTab(open, chat(name)), name).open,
    show(pair("right"), "a").open,
  );
  const shown = show(many, "i");
  expect(shown.chats[0]?.chats).toHaveLength(8);
  expect(shown.canOpenPane).toBe(true);
});

it("reopens a closed chat tab where it was, and then the one before", () => {
  const { open } = threeTabs();
  expect(tabNames(open)).toEqual(["a", "c", "d"]);
  expect(canReopenOpenChatTab(open)).toBe(false);
  const closedC = closeOpenChatTab(open, chat("c")).open;
  const closedBoth = closeOpenChatTab(show(closedC, "d").open, chat("a")).open;
  expect(tabNames(closedBoth)).toEqual(["d"]);
  const first = reopenOpenChatTab(show(closedBoth, "d").open);
  expect(first.reopened).toMatchObject(chat("a"));
  expect(tabNames(first.open)).toEqual(["a", "d"]);
  const second = reopenOpenChatTab(show(first.open, "a").open);
  expect(second.reopened).toMatchObject(chat("c"));
  expect(tabNames(second.open)).toEqual(["a", "c", "d"]);
  expect(canReopenOpenChatTab(second.open)).toBe(false);
  // A thread that is gone cannot open again.
  expect(canReopenOpenChatTab(closeChatOf(closedC, chat("c")))).toBe(false);
});

it("offers the moves that change something, and closing never leaves the window empty", () => {
  const shown = threeTabs();
  const kinds = (name: string) =>
    chatTabActions(shown, chat(name)).map((action) =>
      action.kind === "move"
        ? `move${action.step}`
        : action.kind === "split"
          ? `split-${action.edge}`
          : action.kind === "to-pane"
            ? `to-${action.number}`
            : action.kind,
    );
  expect(kinds("a")).toEqual([
    "keep",
    "move1",
    "to-2",
    "split-right",
    "split-bottom",
    "close",
    "close-others",
  ]);
  expect(kinds("d")).toEqual([
    "move-1",
    "to-2",
    "split-right",
    "split-bottom",
    "close",
    "close-others",
  ]);
  expect(kinds("b")).toEqual(["keep", "to-1", "close"]);
  // A lone chat can still be kept, but never closed, moved or split from nothing.
  expect(chatTabActions(show(NO_OPEN_CHATS, "a"), chat("a"))).toEqual([{ kind: "keep" }]);

  const moved = runChatTabAction(shown.open, chat("d"), { kind: "move", step: -1 });
  expect(tabNames(moved.open)).toEqual(["a", "d", "c"]);
  // A chat moved into the route's pane is shown there, so the route goes to it.
  const toRoute = runChatTabAction(shown.open, chat("b"), {
    kind: "to-pane",
    paneId: shown.open.focus!.paneId,
    number: 1,
  });
  expect(toRoute.next).toMatchObject(chat("b"));
  expect(show(toRoute.open, "b").names).toEqual(["b"]);
  const split = runChatTabAction(shown.open, chat("c"), { kind: "split", edge: "bottom" });
  expect(show(split.open, "d").chats.map(({ chats }) => chats.length)).toEqual([2, 1, 1]);
  const others = runChatTabAction(shown.open, chat("c"), { kind: "close-others" });
  expect(others.next).toMatchObject(chat("c"));
  expect(show(others.open, "c").chats.map(({ chats }) => chats.length)).toEqual([1, 1]);
  expect(canReopenOpenChatTab(others.open)).toBe(true);
});

it("reads the chats a tablet saved before chat tabs, and opens a thread in the route's place", () => {
  const layout = Option.getOrThrow(decodeWorkspaceLayout(savedBeforeChatTabs.layout));
  const saved = show({ layout, focus: undefined }, "a");
  expect(saved).toMatchObject({ names: ["a", "b"], hasOthers: true });
  expect(saved.besideName?.[0]).toBe("b");
  // The chats it saved are previews, so a plain open replaces the route's as it did before.
  const opened = show(saved.open, "c");
  expect(opened.names).toEqual(["c", "b"]);
  expect(opened.chats[0]?.chats).toHaveLength(1);
  // A tab opens beside it.
  expect(show(openOpenChatTab(opened.open, chat("e")), "e").chats[0]?.chats).toHaveLength(2);
});

it("opens a thread behind the shown chat, and leaves one already open where it is", () => {
  const { open } = show(NO_OPEN_CHATS, "a");
  const behind = openChatWithIntent(open, chat("b"), "background");

  expect(behind.show).toBe(false);
  const shown = show(behind.open, "a");
  expect(shown.names).toEqual(["a"]);
  expect(shown.chats[0]?.chats.map(({ data }) => data.threadId)).toEqual(["a", "b"]);
  expect(openChatWithIntent(shown.open, chat("b"), "background")).toEqual({
    open: shown.open,
    show: false,
  });
});

it("opens a thread focused beside the shown chat", () => {
  const { open } = show(NO_OPEN_CHATS, "a");
  const beside = openChatWithIntent(open, chat("b"), "beside");

  expect(beside.show).toBe(true);
  expect(show(beside.open, "b").besideName).toEqual(["a", "left"]);
  expect(openChatWithIntent(NO_OPEN_CHATS, chat("b"), "background").show).toBe(true);
});

it("shows a thread for a destination only where it is to be focused", () => {
  let open = show(NO_OPEN_CHATS, "a").open;
  let shown = 0;
  const destination = chatDestination(
    { get: () => open, set: (next) => (open = next) },
    chat("b"),
    () => shown++,
  );

  destination("background");
  expect(shown).toBe(0);
  expect(show(open, "a").chats[0]?.chats).toHaveLength(2);
  destination("beside");
  expect(shown).toBe(1);
});
