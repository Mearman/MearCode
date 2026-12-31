import { MessageId } from "@t3tools/contracts/baseSchemas";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { useProvisionalRowHold } from "./useProvisionalRowHold";

const reply = MessageId.make("reply");
type HoldInput = Parameters<typeof useProvisionalRowHold>[0];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Each step of a hold waits for the frame after the render before it. */
async function settleFrames() {
  for (let frame = 0; frame < 8; frame += 1) {
    await act(async () => vi.advanceTimersByTimeAsync(20));
  }
}

/** A thread on a 600 point viewport whose rows have these heights, driven as the feed drives it. */
function openThread(initial: Partial<HoldInput> = {}) {
  const sizes: Record<string, number> = { [reply]: 100 };
  const lengths = { header: 50, footer: 0, insets: 0 };
  let rows: ReadonlyArray<{ readonly id: string }> = [{ id: reply }];
  const scrollToKey = vi.fn(async () => {});
  const list = {
    scrollToKey,
    getState: () => ({
      indexByKey: (key: string) => {
        const index = rows.findIndex((row) => row.id === key);
        return index < 0 ? undefined : index;
      },
      sizeAtIndex: (index: number) => sizes[rows[index]!.id]!,
      positionAtIndex: (index: number) =>
        rows.slice(0, index).reduce((sum, row) => sum + sizes[row.id]!, 0),
      scrollLength: 600,
    }),
  };
  let input: HoldInput = {
    listRef: { current: list },
    threadKey: "thread",
    provisionalId: reply,
    rows,
    opensAtEnd: true,
    restsAtEnd: true,
    cardOpen: false,
    readLengths: () => lengths,
    ...initial,
  };
  let hold!: ReturnType<typeof useProvisionalRowHold>;
  function Probe(props: HoldInput) {
    hold = useProvisionalRowHold(props);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = async (next: Partial<HoldInput>) => {
    input = { ...input, ...next };
    await act(async () => root.render(<Probe {...input} />));
  };
  return {
    scrollToKey,
    hold: () => hold,
    render,
    /** Shows the provisional row for long enough to be read. */
    read: async () => {
      await render({});
      hold.measured();
      await act(async () => vi.advanceTimersByTimeAsync(500));
    },
    /** Replaces it with the loaded rows, laid out with this footer. */
    load: async (
      heights: Record<string, number>,
      options: { readonly footer?: number } & Partial<HoldInput> = {},
    ) => {
      const { footer = 0, ...rest } = options;
      rows = Object.keys(heights).map((id) => ({ id }));
      Object.assign(sizes, heights);
      lengths.footer = footer;
      await render({ provisionalId: null, rows, ...rest });
      await settleFrames();
    },
    [Symbol.asyncDispose]: async () => {
      await act(async () => root.unmount());
    },
  };
}

it.each([
  ["tool calls", { earlier: 900, reply: 100, tools: 60 }, 0],
  ["a Settled line in the footer", { earlier: 900, reply: 100 }, 44],
])("puts the message back where it was read when %s load below it", async (_, heights, footer) => {
  await using thread = openThread();
  await thread.read();
  await thread.load(heights, { footer });
  expect(thread.scrollToKey).toHaveBeenLastCalledWith(
    expect.objectContaining({ key: reply, viewPosition: 1, viewOffset: -0 }),
  );
  expect(thread.hold().space).toBe(0);
  expect(thread.hold().moving).toBe(false);
});

it("leaves the list at its end when nothing loads below the message, or it was not read", async () => {
  await using same = openThread();
  await same.read();
  await same.load({ earlier: 900, reply: 100 });
  expect(same.scrollToKey).not.toHaveBeenCalled();

  await using quick = openThread();
  await quick.render({});
  await quick.load({ earlier: 900, reply: 100, tools: 60 });
  expect(quick.scrollToKey).not.toHaveBeenCalled();
});

it("leaves the list at its end while a card waits on the person", async () => {
  await using thread = openThread({ cardOpen: true });
  await thread.read();
  await thread.load({ earlier: 900, reply: 100, secret: 240 });
  expect(thread.scrollToKey).not.toHaveBeenCalled();
});

it("leaves a thread that opens at the last user message to that", async () => {
  await using thread = openThread();
  await thread.read();
  // The feed's first render with the loaded rows has not worked out where to open yet.
  await thread.load({ prompt: 900, reply: 100, tools: 60 }, { opensAtEnd: undefined });
  expect(thread.scrollToKey).not.toHaveBeenCalled();
  await thread.render({ opensAtEnd: false });
  await settleFrames();
  expect(thread.scrollToKey).not.toHaveBeenCalled();
});

it("adds only the height a short thread is missing, until the list is at its end again", async () => {
  await using thread = openThread();
  await thread.read();
  // 50 of header and 220 of rows on 600: 330 is what the list padded, and 120 loaded below.
  await thread.load({ reply: 100, tools: 120 });
  expect(thread.hold().space).toBe(330 + 120);
  await thread.render({ restsAtEnd: false });
  expect(thread.hold().space).toBe(450);
  await thread.render({ restsAtEnd: true });
  expect(thread.hold().space).toBe(0);
});
