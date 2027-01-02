import "~/index.css";

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";

vi.hoisted(() => {
  const answering = <T extends object>(known: T): T =>
    new Proxy(known, {
      get: (target, key) => (key in target ? Reflect.get(target, key) : () => undefined),
    });
  Object.assign(window, { desktopBridge: answering({ getWindowZoomFactor: () => 1 }) });
});

import { AlertDialog, AlertDialogPopup } from "../components/ui/alert-dialog";
import { CommandDialog, CommandDialogPopup } from "../components/ui/command";
import { Dialog, DialogPopup } from "../components/ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../components/ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { RightPanelSheet } from "../components/RightPanelSheet";
import { endTabDrag, moveTabDrag } from "../components/workspace/tabDrag";
import { act, render } from "../../test/render";
import { stageBridge, stageFrame } from "../../test/stageBridge";
import { BrowserSurfaceSlot } from "./BrowserSurfaceSlot";
import { useBrowserSurfaceStore } from "./browserSurfaceStore";
import { openStage } from "./stage";

Object.assign(window.desktopBridge!, { stages: stageBridge });

const TAB = "tab";
const presentation = () => useBrowserSurfaceStore.getState().byTabId[TAB];

it("shows a page above the sheet that holds its slot, with the app's controls over the page", async () => {
  const onFind = vi.fn();
  const onClose = vi.fn();
  const stage = (await openStage())!;
  useBrowserSurfaceStore.getState().setStage(TAB, stage);
  await using _screen = await render(
    <RightPanelSheet open animationDurationMs={0} onClose={onClose}>
      <BrowserSurfaceSlot tabId={TAB} visible className="h-40 w-40">
        <button type="button" className="pointer-events-auto" onClick={onFind}>
          Find in page
        </button>
      </BrowserSurfaceSlot>
    </RightPanelSheet>,
  );
  const sheet = document.querySelector('[data-slot="sheet-viewport"]')!;
  expect(presentation()?.zIndex).toBeGreaterThan(Number(getComputedStyle(sheet).zIndex));
  // The sheet itself is not something over the page.
  expect(presentation()).toMatchObject({ visible: true, covered: false });

  const control = stageFrame(stage.name)!.contentDocument!.querySelector("button")!;
  expect(control.textContent).toBe("Find in page");
  await act(async () => control.click());
  expect(onFind).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
  useBrowserSurfaceStore.getState().setStage(TAB, null);
  stage.close();
});

const box = { width: 300, height: 200, padding: 20 } as const;
const floating: ReadonlyArray<readonly [name: string, render: (open: boolean) => ReactNode]> = [
  [
    "a dialog",
    (open) => (
      <Dialog open={open}>
        <DialogPopup>Dialog</DialogPopup>
      </Dialog>
    ),
  ],
  [
    "an alert",
    (open) => (
      <AlertDialog open={open}>
        <AlertDialogPopup>Alert</AlertDialogPopup>
      </AlertDialog>
    ),
  ],
  [
    "the command palette",
    (open) => (
      <CommandDialog open={open}>
        <CommandDialogPopup>Palette</CommandDialogPopup>
      </CommandDialog>
    ),
  ],
  [
    "a menu",
    (open) => (
      <Menu open={open}>
        <MenuTrigger>Open</MenuTrigger>
        <MenuPopup>
          <MenuItem style={box}>Item</MenuItem>
        </MenuPopup>
      </Menu>
    ),
  ],
  [
    "a popover",
    (open) => (
      <Popover open={open}>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverPopup>
          <div style={box}>Popover</div>
        </PopoverPopup>
      </Popover>
    ),
  ],
  [
    "a select",
    (open) => (
      <Select open={open}>
        <SelectTrigger>Open</SelectTrigger>
        <SelectPopup>
          <SelectItem value="one" style={box}>
            One
          </SelectItem>
        </SelectPopup>
      </Select>
    ),
  ],
  [
    "a tooltip",
    (open) => (
      <Tooltip open={open}>
        <TooltipTrigger>Open</TooltipTrigger>
        <TooltipPopup>
          <div style={box}>Tooltip</div>
        </TooltipPopup>
      </Tooltip>
    ),
  ],
];

// A native view hides what the page draws under it, so a popup this misses opens out of sight.
it.each(floating)(
  "steps aside for %s over the page, and comes back after it",
  async (_name, float) => {
    const view = (open: boolean) => (
      <>
        <div style={{ position: "fixed", left: 8, top: 8 }}>{float(open)}</div>
        <BrowserSurfaceSlot tabId={TAB} visible className="fixed inset-x-0 top-12 bottom-0" />
      </>
    );
    await using screen = await render(view(false));
    await vi.waitFor(() => expect(presentation()).toMatchObject({ visible: true, covered: false }));
    await screen.rerender(view(true));
    await vi.waitFor(() => expect(presentation()?.covered).toBe(true));
    await screen.rerender(view(false));
    await vi.waitFor(() => expect(presentation()?.covered).toBe(false));
  },
);

it("stays for a popup beside the page", async () => {
  const covered: boolean[] = [];
  using _watch = {
    [Symbol.dispose]: useBrowserSurfaceStore.subscribe((state) =>
      covered.push(state.byTabId[TAB]?.covered ?? false),
    ),
  };
  await using _screen = await render(
    <>
      <div style={{ position: "fixed", left: 8, top: 8 }}>{floating[3]![1](true)}</div>
      <BrowserSurfaceSlot tabId={TAB} visible className="fixed right-0 bottom-0 h-20 w-40" />
    </>,
  );
  await vi.waitFor(() => expect(document.querySelector('[data-slot="menu-popup"]')).not.toBeNull());
  await vi.waitFor(() => expect(presentation()?.visible).toBe(true));
  expect(covered).not.toContain(true);
});

// A page that stays would take the pointer, and the tab could not be dropped where the page is.
it("steps aside in every window while a tab is dragged in any", async () => {
  const popout = document.createElement("iframe");
  popout.style.cssText = "position: fixed; border: 0; width: 200px; height: 200px";
  document.body.append(popout);
  using _popout = { [Symbol.dispose]: () => popout.remove() };
  const popoutDocument = popout.contentDocument!;
  const root = popoutDocument.createElement("div");
  root.dataset["appRoot"] = "";
  popoutDocument.body.append(root);
  // A pop-out has the app's styles.
  for (const sheet of document.head.querySelectorAll("style, link[rel=stylesheet]")) {
    popoutDocument.head.append(sheet.cloneNode(true));
  }
  const thread = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("thread"));
  const isCovered = () =>
    [TAB, "popped-out"].map((tab) => useBrowserSurfaceStore.getState().byTabId[tab]?.covered);
  await using _screen = await render(
    <>
      <BrowserSurfaceSlot tabId={TAB} visible className="fixed right-0 bottom-0 h-20 w-40" />
      {createPortal(<BrowserSurfaceSlot tabId="popped-out" visible className="h-20 w-40" />, root)}
    </>,
  );
  for (const from of [document, popoutDocument]) {
    await vi.waitFor(() => expect(isCovered()).toEqual([false, false]));
    await act(async () =>
      moveTabDrag(
        from,
        { x: 5, y: 5 },
        { title: "Tab", count: 1, moved: { kind: "chat", threadRef: thread } },
      ),
    );
    await vi.waitFor(() => expect(isCovered()).toEqual([true, true]));
    await act(async () => endTabDrag());
  }
  await vi.waitFor(() => expect(isCovered()).toEqual([false, false]));
});
