import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { useThreadPopoutStore } from "../threadPopoutStore";
import { ThreadPopoutHost } from "./ThreadPopoutHost";

vi.mock(import("./chat/LinkedThreadPane"), () => ({
  LinkedThread: ((props: { surface: { title: string | null } }) => (
    <p>Read of {props.surface.title}</p>
  )) as never,
}));

it("draws a linked thread's read in its window and keeps the window without a shell", async () => {
  const threadRef = {
    environmentId: EnvironmentId.make("away"),
    threadId: ThreadId.make("there"),
  };
  const chat = document.body.appendChild(document.createElement("div"));
  const popups = document.body.appendChild(document.createElement("div"));
  // closeThreadPopout closes the window it was given, which here is the page under test.
  using close = vi.spyOn(window, "close").mockImplementation(() => {});
  useThreadPopoutStore.setState({
    popouts: [
      {
        key: "away:there",
        name: "popout",
        threadRef,
        linked: {
          viaEnvironmentId: EnvironmentId.make("here"),
          ...threadRef,
          label: "Away",
          title: "Far thread",
        },
        window,
        chat,
        popups,
        ChatView: (() => <p>Live chat</p>) as never,
        stopMirroringStyles: () => {},
      },
    ],
  });
  using stack = new DisposableStack();
  stack.defer(() => {
    useThreadPopoutStore.setState({ popouts: [] });
    chat.remove();
    popups.remove();
  });
  await using _screen = await render(<ThreadPopoutHost />);
  await expect.poll(() => chat.textContent).toContain("Read of Far thread");
  expect(close).not.toHaveBeenCalled();
});
