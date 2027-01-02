// A standalone script with no Effect runtime: it drives the built app and prints progress.
// oxlint-disable effecttsgo/node-builtin-import

// Drags chats, tabs and whole panes between three windows of the built desktop app, with the input of the operating system: out of the main window, from one extra window to another, and back. Each has to arrive as it left, with its draft, history, scroll position, shell or page. Then closes a window, moves tabs by command, and starts the app again. A drag between native windows is the system's, so no test of a page alone can see it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { ElectronApplication, Locator, Page } from "playwright-core";

import {
  expectEqual,
  sleep,
  startSmokeRun,
  STEP_TIMEOUT_MS,
  THREAD_TITLE,
  until,
} from "./lib/desktop-smoke.ts";

/** The folder of the project in the fixture database. */
const WORKSPACE = "/tmp/t3-launch-check-workspace";
const DRAFT = "a draft that changes window";
/** The caret is inside the draft, where no browser puts it by itself. */
const CARET_FROM_END = 5;
const PAGE = `<!doctype html><title>Movable page</title>
<body style="height: 3000px; background: #fde68a; font: 16px sans-serif">
<input id="name" aria-label="Name" style="margin: 40px 20px">
<script>window.marker = Math.random();</script>`;

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
    /** Presses at the first point, moves and lets go at the second: `<command> x1 y1 x2 y2`. */
    drag: { type: "string" },
  },
});
const run = startSmokeRun("smoke-desktop-windows", values);
const { check, screenshot } = run;
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

interface Point {
  readonly x: number;
  readonly y: number;
}

/** Drags with the system's own pointer, in screen coordinates. */
async function dragPointer(from: Point, to: Point): Promise<void> {
  const points = [from.x, from.y, to.x, to.y].map((value) => String(Math.round(value)));
  if (values.drag !== undefined) {
    const [command = "", ...args] = values.drag.split(" ");
    await execFile(command, [...args, ...points]);
    return;
  }
  const at = (x: number, y: number) => ["mousemove", String(Math.round(x)), String(Math.round(y))];
  const steps = Array.from({ length: 25 }, (_, step) => {
    const done = (step + 1) / 25;
    return [
      ...at(from.x + (to.x - from.x) * done, from.y + (to.y - from.y) * done),
      "sleep",
      "0.03",
    ];
  });
  await execFile("xdotool", [
    ...at(from.x, from.y),
    "sleep",
    "0.15",
    "mousedown",
    "1",
    "sleep",
    "0.15",
    // A drag ends at once if the pointer leaves the window while the drag still starts.
    ...at(from.x + 5, from.y),
    "sleep",
    "0.3",
    ...steps.flat(),
    // The window under the pointer hears of the drag some moves after the pointer is there.
    ...[1, 2, 3].flatMap((step) => [...at(to.x + step, to.y), "sleep", "0.1"]),
    "mouseup",
    "1",
  ]);
}

/** Where a window's page is on the screen. */
const contentOf = async (app: ElectronApplication, page: Page) =>
  (await app.browserWindow(page)).evaluate((window) => window.getContentBounds());

async function screenPoint(
  app: ElectronApplication,
  target: Locator,
  share: Point = { x: 0.5, y: 0.5 },
): Promise<Point> {
  const box = await target.boundingBox({ timeout: 10_000 });
  if (box === null) throw new Error("The element is not on screen.");
  const window = await contentOf(app, target.page());
  return { x: window.x + box.x + box.width * share.x, y: window.y + box.y + box.height * share.y };
}

/** A place on the screen, by shares of what a display has free. */
const placeOn = (
  area: Electron.Rectangle,
  left: number,
  top: number,
  right: number,
  bottom: number,
) => ({
  x: Math.round(area.x + area.width * left),
  y: Math.round(area.y + area.height * top),
  width: Math.round(area.width * (right - left)),
  height: Math.round(area.height * (bottom - top)),
});
const setBounds = async (app: ElectronApplication, page: Page, bounds: Electron.Rectangle) =>
  (await app.browserWindow(page)).evaluate((window, next) => window.setBounds(next), bounds);

const MARK = "__smokeMark";
/** Marks an element by a property of the element itself, which another one in its place does not have. */
const mark = (target: Locator, name: string) =>
  target.evaluate(
    (element, [key, value]) => void Object.assign(element, { [key!]: value }),
    [MARK, name],
  );
const readMark = (target: Locator) =>
  target.evaluate((element, key) => Reflect.get(element, key) as unknown, MARK, { timeout: 2_000 });

/** The pages of the extra windows, oldest first. */
const extraPages = (app: ElectronApplication, main: Page): ReadonlyArray<Page> =>
  app.windows().filter((page) => page !== main && !page.isClosed() && page.url() === "about:blank");

const isWindowOfTabs = async (page: Page): Promise<boolean> =>
  (await page
    .locator("[data-workspace-window]")
    .count()
    .catch(() => 0)) > 0;

async function windowsOfTabs(app: ElectronApplication, main: Page): Promise<ReadonlyArray<Page>> {
  const pages: Page[] = [];
  for (const page of extraPages(app, main)) if (await isWindowOfTabs(page)) pages.push(page);
  return pages;
}

const composer = (page: Page) => page.locator('[data-testid="composer-editor"]').first();
const firstPane = (page: Page) =>
  page
    .locator(
      '[data-workspace-window] [data-tabset-id^="chat"], [data-workspace-window] [data-tabset-id^="tabs"]',
    )
    .first();
const chatTab = (page: Page, title: string) =>
  page.locator("[data-chat-tab]", { hasText: title }).first();
/** What a chat is dragged by: its tab, or the grip of a pane where it is alone. */
async function chatHandle(page: Page, title: string): Promise<Locator> {
  const tab = chatTab(page, title);
  return (await tab.count()) > 0
    ? tab
    : page.locator("[data-chat-header] [data-pane-grip]").first();
}
const surfaceTab = (page: Page, name: RegExp) =>
  page
    .locator("[data-right-panel-tabbar] [data-active-tab]:not([data-chat-tab])", { hasText: name })
    .first();
/** What the tabs of a window show, each in an element that moves with its tab. */
const TAB_CONTENTS = '[data-tabs-place] > [data-workspace-content="tab"]';
/** Marks what the tab shows that was opened last, which has no mark yet or took over the last one's. */
const markContent = (page: Page, key: string) =>
  page.evaluate(
    ([selector, name, value]) => {
      const shown = [...document.querySelectorAll(selector!)].filter((element) =>
        [...element.querySelectorAll("*")].some((part) => part.clientHeight > 50),
      );
      const opened = shown.find((element) => !Reflect.has(element, name!)) ?? shown.at(-1);
      if (opened === undefined) return false;
      Object.assign(opened, { [name!]: value });
      return true;
    },
    [TAB_CONTENTS, MARK, key],
  );
const hasMarkedContent = (page: Page, key: string) =>
  page.evaluate(
    ([selector, name, value]) =>
      [...document.querySelectorAll(selector!)].some(
        (element) =>
          Reflect.get(element, name!) === value &&
          [...element.querySelectorAll("*")].some((part) => part.clientHeight > 50),
      ),
    [TAB_CONTENTS, MARK, key],
  );

/** Opens a tab of the panel, from the empty panel or from the menu of its tabs. */
async function openSurface(page: Page, name: RegExp): Promise<void> {
  const add = page.getByRole("button", { name: "Add panel surface" }).first();
  if (!(await add.isVisible().catch(() => false))) {
    const launcher = page.getByRole("button", { name }).first();
    if (!(await launcher.isVisible().catch(() => false))) {
      await page.getByRole("button", { name: "Toggle right panel" }).first().click();
    }
    await sleep(600);
    if (!(await add.isVisible().catch(() => false))) {
      await launcher.click({ timeout: 10_000 });
      return;
    }
  }
  await add.click();
  await page.getByRole("menuitem", { name }).first().click({ timeout: 10_000 });
}

const server = NodeHttp.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html" });
  response.end(PAGE);
});
await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
const address = server.address();
if (address === null || typeof address === "string") throw new Error("No page port.");
const origin = `http://localhost:${address.port}`;

/** The browser tab's page, and the native window it is in. */
const readGuest = (app: ElectronApplication) =>
  app.evaluate(async ({ webContents, BrowserWindow }, pageOrigin) => {
    const guest = webContents
      .getAllWebContents()
      .find(
        (contents) => contents.getType() === "webview" && contents.getURL().startsWith(pageOrigin),
      );
    const host = guest?.hostWebContents;
    if (!guest || !host) return null;
    return {
      id: guest.id,
      window: BrowserWindow.fromWebContents(host)?.id ?? null,
      page: (await guest.executeJavaScript(
        `({ marker, name: document.getElementById("name").value, y: scrollY, length: history.length })`,
      )) as unknown,
    };
  }, origin);

NodeFS.rmSync(WORKSPACE, { recursive: true, force: true });
NodeFS.mkdirSync(NodePath.join(WORKSPACE, "src"), { recursive: true });
NodeFS.writeFileSync(
  NodePath.join(WORKSPACE, "src/index.ts"),
  Array.from({ length: 200 }, (_, line) => `export const line${line} = ${line};`).join("\n"),
);
for (const args of [
  ["init", "-q"],
  ["add", "."],
  ["-c", "user.name=Smoke", "-c", "user.email=smoke@example.com", "commit", "-qm", "start"],
]) {
  await execFile("git", ["-C", WORKSPACE, ...args]);
}
NodeFS.appendFileSync(NodePath.join(WORKSPACE, "src/index.ts"), "\nexport const changed = true;\n");

try {
  const first = await run.launch();
  let { app, window: main } = first;
  const thread = (page: Page) => page.locator("li[data-thread-item]", { hasText: THREAD_TITLE });
  await thread(main).waitFor({ timeout: STEP_TIMEOUT_MS });
  const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  const SECOND_BOUNDS = placeOn(area, 0.53, 0, 0.99, 0.47);
  const THIRD_BOUNDS = placeOn(area, 0.53, 0.51, 0.99, 0.98);
  await setBounds(app, main, placeOn(area, 0, 0, 0.52, 0.7));

  // Two chats as tabs of one pane: the thread, and a new one with a draft.
  await thread(main).click({ button: "middle" });
  await composer(main).waitFor({ timeout: STEP_TIMEOUT_MS });
  await main.getByRole("button", { name: "New thread" }).first().click();
  await until(
    "the new thread's tab",
    async () => (await main.locator("[data-chat-tab]").count()) === 2,
  );
  await composer(main).click();
  await main.keyboard.type(DRAFT, { delay: 10 });
  await mark(composer(main), "draft");
  for (let step = 0; step < CARET_FROM_END; step++) await main.keyboard.press("ArrowLeft");
  await screenshot("1-before");

  const expectDraft = async (page: Page) => {
    await until("the draft's editor", async () => (await readMark(composer(page))) === "draft");
    expectEqual((await composer(page).textContent())?.trim(), DRAFT, "the draft");
    await until("the draft's caret", () =>
      composer(page).evaluate((editor, offset) => {
        const selection = editor.ownerDocument.getSelection();
        return (
          selection !== null &&
          editor.contains(editor.ownerDocument.activeElement) &&
          editor.contains(selection.focusNode) &&
          selection.focusOffset === offset
        );
      }, DRAFT.length - CARET_FROM_END),
    );
  };
  const expectWindows = (count: number) =>
    until(`${count} extra windows`, async () => {
      const pages = await windowsOfTabs(app, main);
      return pages.length === count ? pages : null;
    });

  let second!: Page;
  await check("a chat dragged out of every window opens one of its own", async () => {
    const from = await screenPoint(app, chatTab(main, "New thread"));
    const to = { x: SECOND_BOUNDS.x + 300, y: SECOND_BOUNDS.y + 200 };
    await dragPointer(from, to);
    [second] = (await expectWindows(1)) as [Page];
    await expectDraft(second);
    const { x, y, width, height } = await contentOf(app, second);
    const isAtPointer = to.x >= x && to.x <= x + width && to.y >= y && to.y <= y + height;
    expectEqual(isAtPointer, true, "whether the window is at the pointer");
    await setBounds(app, second, SECOND_BOUNDS);
    await sleep(700);
    await screenshot("2-chat-in-its-own-window");
  });
  if (!second) throw new Error("There is no second window to go on with.");

  // Each kind of tab: to a window that has no chat of it, to a third window, and back.
  let third: Page | undefined;
  const dragTab = async (
    name: RegExp,
    from: Page,
    to: Page,
    share: Point = { x: 0.93, y: 0.5 },
  ) => {
    // A tab that is shown is in sight, also in a strip with more of them than it has room for.
    await surfaceTab(from, name).click();
    await sleep(400);
    await dragPointer(
      await screenPoint(app, surfaceTab(from, name)),
      await screenPoint(app, firstPane(to), share),
    );
    await surfaceTab(to, name).waitFor({ timeout: 15_000 });
    await until(
      "the tab to leave its window",
      async () => from.isClosed() || (await surfaceTab(from, name).count()) === 0,
    );
  };
  const roundTrip = async (
    label: string,
    name: RegExp,
    inEach: (page: Page, where: string) => Promise<void>,
  ) => {
    await check(`${label}: main window to an extra one`, async () => {
      await surfaceTab(main, name).waitFor({ timeout: 20_000 });
      await inEach(main, "the main window");
      await dragTab(name, main, second);
      await inEach(second, "the second window");
      await sleep(400);
      await screenshot(`3-${label.replaceAll(" ", "-")}-in-second-window`);
    });
    await check(`${label}: one extra window to another`, async () => {
      if (third === undefined || third.isClosed()) {
        const before = new Set(await windowsOfTabs(app, main));
        await dragPointer(await screenPoint(app, surfaceTab(second, name)), {
          x: THIRD_BOUNDS.x + 300,
          y: THIRD_BOUNDS.y + 300,
        });
        await expectWindows(2);
        third = (await windowsOfTabs(app, main)).find((page) => !before.has(page));
        if (third === undefined) throw new Error("No third window.");
        await setBounds(app, third, THIRD_BOUNDS);
        await sleep(500);
      } else await dragTab(name, second, third);
      await surfaceTab(third, name).waitFor({ timeout: 15_000 });
      await inEach(third, "the third window");
      await screenshot(`4-${label.replaceAll(" ", "-")}-in-third-window`);
    });
    await check(`${label}: extra window to the main one`, async () => {
      await dragTab(name, third!, main);
      await inEach(main, "the main window");
    });
  };
  /** Checks that what a tab shows is the same element in each window. */
  const keepsContent = (key: string) => {
    let isMarked = false;
    return async (page: Page, where: string) => {
      if (!isMarked) {
        await sleep(1_000);
        await until("the tab's content", () => markContent(page, key));
        isMarked = true;
      }
      await until(`what the tab shows in ${where}`, () => hasMarkedContent(page, key));
    };
  };

  await openSurface(main, /^Files/u);
  await roundTrip("files tab", /^Files/u, keepsContent("files"));
  await openSurface(main, /^Diff/u);
  await roundTrip("diff tab", /^Diff|^Changes/u, keepsContent("diff"));

  await openSurface(main, /^Terminal/u);
  let typed = 0;
  const TERMINAL = /Terminal|sh$|^~|workspace/u;
  await roundTrip("terminal tab", TERMINAL, async (page, where) => {
    const canvas = page.locator("canvas").first();
    await canvas.waitFor({ timeout: 20_000 });
    if (typed === 0) await mark(canvas, "terminal");
    expectEqual(await readMark(canvas), "terminal", `the terminal's canvas in ${where}`);
    typed += 1;
    const file = NodePath.join(WORKSPACE, `typed-${typed}`);
    await sleep(typed === 1 ? 2_500 : 500);
    await canvas.click();
    await page.keyboard.type(`echo 1 > ${file.replaceAll("\\", "/")}\n`, { delay: 15 });
    await until(`the shell to hear keys in ${where}`, async () => NodeFS.existsSync(file));
  });

  await openSurface(main, /^Browser/u);
  const field = main.getByRole("textbox", { name: "Search or enter URL" });
  await field.fill(`${origin}/?first`);
  await field.press("Enter");
  await until("the page to load", async () => (await readGuest(app)) !== null, 30_000);
  await app.evaluate(async ({ webContents }, pageOrigin) => {
    await webContents
      .getAllWebContents()
      .find((contents) => contents.getURL().startsWith(pageOrigin))
      ?.executeJavaScript(
        `document.getElementById("name").value = "typed"; scrollTo(0, 300); history.pushState({}, "", "?second"); null`,
      );
  }, origin);
  let guest: Awaited<ReturnType<typeof readGuest>> = null;
  await roundTrip("browser tab", /Movable page/u, async (page, where) => {
    const windowId = await (await app.browserWindow(page)).evaluate((window) => window.id);
    const now = await until(`the page in ${where}`, async () => {
      const read = await readGuest(app);
      return read?.window === windowId ? read : null;
    });
    guest ??= now;
    expectEqual([now.id, now.page], [guest.id, guest.page], `the page in ${where}`);
  });

  await check("a chat: one extra window to another, and back to the main one", async () => {
    // A tab keeps the third window open for it.
    await dragTab(/^Files/u, main, second);
    await dragPointer(await screenPoint(app, surfaceTab(second, /^Files/u)), {
      x: THIRD_BOUNDS.x + 300,
      y: THIRD_BOUNDS.y + 300,
    });
    await until("a third window", async () => (await windowsOfTabs(app, main)).length === 2);
    third = (await windowsOfTabs(app, main)).find((page) => page !== second)!;
    await setBounds(app, third, THIRD_BOUNDS);
    await sleep(500);
    await dragPointer(
      await screenPoint(app, await chatHandle(second, "New thread")),
      await screenPoint(app, firstPane(third), { x: 0.5, y: 0.5 }),
    );
    await expectDraft(third);
    await until("the empty window to close", async () => second.isClosed());
    await screenshot("5-chat-in-third-window");
    await dragPointer(
      await screenPoint(app, await chatHandle(third, "New thread")),
      await screenPoint(app, firstPane(main), { x: 0.5, y: 0.6 }),
    );
    await expectDraft(main);
  });
  await check("the draft's history came along", async () => {
    await composer(main).click();
    await main.keyboard.press("ControlOrMeta+z");
    await until(
      "the draft to be undone",
      async () => (await composer(main).textContent()) !== DRAFT,
    );
    await main.keyboard.press("ControlOrMeta+a");
    await main.keyboard.type(DRAFT, { delay: 10 });
  });

  const dragPane = async (from: Page, to: Page, share: number) => {
    await dragPointer(
      await screenPoint(app, from.locator("[data-pane-grip]").first()),
      await screenPoint(app, firstPane(to), { x: share, y: 0.5 }),
    );
    await chatTab(to, THREAD_TITLE).waitFor({ timeout: 15_000 });
    await chatTab(to, "New thread").waitFor({ timeout: 15_000 });
    await sleep(500);
  };
  await check("a whole pane is dragged by its grip, to an extra window and back", async () => {
    await dragPane(main, third!, 0.06);
    await screenshot("6-pane-in-third-window");
    await dragPane(third!, main, 0.5);
    // The files tab belongs to a chat of the pane, and goes home with it.
    await expectWindows(0);
  });

  const command = async (title: string) => {
    await main.bringToFront();
    await main.keyboard.press("ControlOrMeta+k");
    const palette = main.locator(
      '[data-slot="command-dialog-popup"], [data-slot="command-overlay-popup"]',
    );
    await palette.locator("input").first().fill(title);
    await main.getByRole("option", { name: title }).first().click({ timeout: 10_000 });
  };
  await check("a command moves a pane, and closing its window returns the tabs", async () => {
    await command("Move pane to a new window");
    [third] = (await expectWindows(1)) as [Page];
    await chatTab(third, THREAD_TITLE).waitFor({ timeout: 15_000 });
    await chatTab(third, "New thread").waitFor({ timeout: 15_000 });
    await (await app.browserWindow(third)).evaluate((window) => window.close());
    await until("the window to close", async () => (await windowsOfTabs(app, main)).length === 0);
    await chatTab(main, THREAD_TITLE).waitFor({ timeout: 15_000 });
    await chatTab(main, "New thread").waitFor({ timeout: 15_000 });
    await screenshot("7-tabs-returned");
  });
  await check("a command moves a tab to a new window", async () => {
    await chatTab(main, "New thread").click();
    await until("the draft", async () => (await composer(main).textContent())?.trim() === DRAFT);
    await command("Move tab to a new window");
    [second] = (await expectWindows(1)) as [Page];
    await until("the draft", async () => (await composer(second).textContent())?.trim() === DRAFT);
  });

  await check("the windows open again with the app, on a display that is there", async () => {
    await setBounds(app, second, placeOn(area, 0.55, 0.1, 0.95, 0.6));
    await sleep(1_000);
    const before = await contentOf(app, second);
    await app.close();
    ({ app, window: main } = await run.launch());
    second = await until(
      "the window to open again",
      async () => (await windowsOfTabs(app, main))[0],
      STEP_TIMEOUT_MS,
    );
    await until(
      "the draft",
      async () => (await composer(second).textContent())?.trim() === DRAFT,
      STEP_TIMEOUT_MS,
    );
    expectEqual(await contentOf(app, second), before, "the window's bounds");
    await sleep(700);
    await screenshot("8-after-restart");
  });
} catch (error) {
  await run.fail(error);
} finally {
  await run.finish("desktop window");
  server.close();
}
