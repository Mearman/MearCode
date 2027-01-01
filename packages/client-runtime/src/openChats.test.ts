import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import {
  closeOpenChat,
  NO_OPEN_CHATS,
  nextOpenChat,
  openChatBeside,
  type OpenChats,
  showOpenChats,
} from "./openChats.ts";
import type { PaneEdge } from "./workspaceLayout.ts";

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
  expect(nextOpenChat(shown.open, 1)?.tab?.data.threadId).toBe("b");
  const switched = show(shown.open, "b", PHONE);
  expect(switched.names).toEqual(["a", "b"]);
  expect(nextOpenChat(switched.open, 1)?.tab?.data.threadId).toBe("a");
  expect(nextOpenChat(show(NO_OPEN_CHATS, "a").open, 1)).toBeUndefined();
});

it("opens a thread from the list in the place of the chat the route named", () => {
  const shown = show(show(pair("right"), "a").open, "c");
  expect(shown.names).toEqual(["c", "b"]);
  expect(showOpenChats(shown.open, chat("c"), TABLET).open).toBe(shown.open);
});

it("goes to the chat beside the one that closes, and does not open that one again", () => {
  const { open } = show(pair("right"), "b");
  const closed = closeOpenChat(open, open.focus!.paneId);
  expect(closed.next).toMatchObject(chat("a"));
  // The route still names b until the app has gone to a.
  expect(show(closed.open, "b").names).toEqual(["a"]);
  expect(show(closed.open, "a").names).toEqual(["a"]);

  const other = closeOpenChat(show(pair("right"), "a").open, "chat:2");
  expect(other.next).toBeUndefined();
  expect(show(other.open, "a").names).toEqual(["a"]);
  expect(closeOpenChat(other.open, "chat").open).toBe(other.open);
});
