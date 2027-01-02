// A standalone script with no Effect runtime: it drives the built app and prints progress.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers, effecttsgo/global-date

// Opens a browser tab in the built desktop app, moves its thread to a window of its own and back, and uses what a browser tab offers in each place: automation, annotation, find, screenshots, recording, picture in picture, passkeys, and the app's own menus and toasts over the page. A browser tab is a native view, so none of this can be seen from the app's page alone.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type * as Electron from "electron";
import { _electron, type ElectronApplication, type Page } from "playwright-core";

const FIXTURE_DB = NodePath.join(import.meta.dirname, "fixtures/desktop-launch/statev2.sqlite");
const THREAD_TITLE = "Release launch check";
const STEP_TIMEOUT_MS = 60_000;
/** For what a person waits on with a hand on the mouse: a page that returns from behind a menu. */
const PROMPT_TIMEOUT_MS = 1_500;
const PAGE = `<!doctype html>
<title>Movable page</title>
<style>body { margin: 0; height: 3000px; background: #f00; font: 16px sans-serif }</style>
<input id="name" aria-label="Name" style="margin: 120px 20px 0">
<p>needle one, needle two</p>
<script>
  window.marker = Math.random();
  const tick = document.createElement("div");
  tick.style.cssText = "position: fixed; right: 0; bottom: 0; width: 80px; height: 40px";
  document.body.append(tick);
  let hue = 0;
  setInterval(() => { tick.style.background = "hsl(" + (hue = (hue + 37) % 360) + " 100% 50%)"; }, 50);
</script>`;

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
  },
});
const { executable, app: appDirectory } = values;
if (!executable || !appDirectory) {
  throw new Error(
    "Usage: smoke-desktop-browser.ts --executable <electron> --app <dir> [--artifacts-dir <dir>]",
  );
}
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-browser-check");
NodeFS.mkdirSync(artifactsDir, { recursive: true });

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-browser-"));
const t3Home = NodePath.join(home, "t3");
NodeFS.mkdirSync(NodePath.join(t3Home, "userdata"), { recursive: true });
NodeFS.copyFileSync(FIXTURE_DB, NodePath.join(t3Home, "userdata/statev2.sqlite"));

const READ_TIMEOUT_MS = 3_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<Value>(
  what: string,
  read: () => Promise<Value | null | undefined | false>,
  timeoutMs = 15_000,
): Promise<Value> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      // A page whose process is gone never answers.
      const value = await Promise.race([read(), sleep(READ_TIMEOUT_MS).then(() => null)]);
      if (value !== null && value !== undefined && value !== false) return value;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw new Error(
    `Timed out waiting for ${what}.${last instanceof Error ? ` ${last.message}` : ""}`,
  );
}

/** Reads the browser tab's page and the native view that holds it, as the main process has them. */
const readTab = (app: ElectronApplication, origin: string) =>
  app.evaluate(async ({ webContents, BrowserWindow }, pageOrigin) => {
    const guest = webContents
      .getAllWebContents()
      .find(
        (contents) =>
          contents.getType() === "webview" &&
          !contents.isCrashed() &&
          contents.getURL().startsWith(pageOrigin),
      );
    const host = guest?.hostWebContents;
    if (!guest || !host) return null;
    const window = BrowserWindow.fromWebContents(host);
    const view = window?.contentView.children.find(
      (child) => "webContents" in child && child.webContents === host,
    );
    return {
      id: guest.id,
      window: window?.id ?? null,
      /** Null while the view is out of sight. */
      bounds: view?.getBounds() ?? null,
      debugger: guest.debugger.isAttached(),
      page: (await guest.executeJavaScript(
        `({ marker, name: document.getElementById("name").value, y: scrollY, url: location.search, length: history.length })`,
      )) as {
        readonly marker: number;
        readonly name: string;
        readonly y: number;
        readonly url: string;
        readonly length: number;
      },
    };
  }, origin);

const inPage = (app: ElectronApplication, origin: string, code: string) =>
  app.evaluate(
    async ({ webContents }, { pageOrigin, script }) =>
      (await webContents
        .getAllWebContents()
        .find(
          (contents) =>
            contents.getType() === "webview" && contents.getURL().startsWith(pageOrigin),
        )
        ?.executeJavaScript(script, true)) as unknown,
    { pageOrigin: origin, script: code },
  );

/** Ends the page's process, and waits for the tab to show the same address in a new one. */
async function crashAndRecover(app: ElectronApplication, origin: string): Promise<void> {
  const held = await until("the page to crash", () => readTab(app, origin));
  await app.evaluate(
    ({ webContents }, id) => webContents.fromId(id)?.forcefullyCrashRenderer(),
    held.id,
  );
  try {
    await until(
      `a new page at ${held.page.url}`,
      async () => {
        const tab = await readTab(app, origin);
        return tab && tab.id !== held.id && tab.page.url === held.page.url && tab.bounds;
      },
      30_000,
    );
  } catch (error) {
    const guests = await app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .filter((contents) => contents.getType() === "webview")
        .map((contents) => ({
          id: contents.id,
          url: contents.getURL(),
          crashed: contents.isCrashed(),
        })),
    );
    throw new Error(
      `${error instanceof Error ? error.message : error} Crashed ${held.id}, now ${NodeUtil.inspect(guests)}`,
      { cause: error },
    );
  }
}

/** What the screen shows, for the pictures a person reviews. */
async function screenshot(app: ElectronApplication, name: string): Promise<void> {
  const png = await app.evaluate(async ({ desktopCapturer, screen }) => {
    const { width, height } = screen.getPrimaryDisplay().size;
    const [source] = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width, height },
    });
    return source?.thumbnail.toPNG().toString("base64") ?? null;
  });
  if (png) NodeFS.writeFileSync(NodePath.join(artifactsDir, `${name}.png`), png, "base64");
}

let app: ElectronApplication | undefined;
const results: Array<{ readonly name: string; readonly error: string | null }> = [];
async function check(name: string, run: () => Promise<void>): Promise<void> {
  let error: string | null = null;
  try {
    await run();
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
    if (app) await screenshot(app, `failed-${results.length}`).catch(() => {});
  }
  results.push({ name, error });
  console.log(`${error === null ? "PASS" : "FAIL"} ${name}${error === null ? "" : `: ${error}`}`);
}

function expectEqual(actual: unknown, expected: unknown, what: string): void {
  if (!NodeUtil.isDeepStrictEqual(actual, expected)) {
    throw new Error(`${what}: ${NodeUtil.inspect(actual)}, not ${NodeUtil.inspect(expected)}`);
  }
}

/** What has the keyboard, and the element with focus in the window's own page and in the tab's. */
const readKeyboard = (app: ElectronApplication, origin: string, windowId: number) =>
  app.evaluate(
    async ({ webContents, BrowserWindow }, { pageOrigin, id }) => {
      const window = BrowserWindow.fromId(id);
      const guest = webContents
        .getAllWebContents()
        .find(
          (contents) =>
            contents.getType() === "webview" && contents.getURL().startsWith(pageOrigin),
        );
      return {
        // Electron reports a page as focused while a control of the view around it is.
        holder: window?.webContents.isFocused()
          ? "app"
          : !guest?.hostWebContents?.isFocused()
            ? "other"
            : guest.focusedFrame === null
              ? "controls"
              : "page",
        page: (await guest?.executeJavaScript(`document.activeElement?.id || null`)) as
          | string
          | null,
      };
    },
    { pageOrigin: origin, id: windowId },
  );

async function expectKeyboard(
  app: ElectronApplication,
  origin: string,
  windowId: number,
  holder: string,
  timeoutMs?: number,
) {
  let last: unknown;
  try {
    return await until(
      `the keyboard to be in the ${holder}`,
      async () => {
        const keyboard = await readKeyboard(app, origin, windowId);
        last = keyboard;
        return keyboard.holder === holder ? keyboard : null;
      },
      timeoutMs,
    );
  } catch (error) {
    throw new Error(`No keyboard in the ${holder}: ${NodeUtil.inspect(last)}`, { cause: error });
  }
}

/** Presses a key as the operating system would, in the window's own page or in the tab's. */
const press = (
  app: ElectronApplication,
  origin: string,
  windowId: number,
  where: "app" | "page",
  modifiers: Array<"shift"> = [],
) =>
  app.evaluate(
    ({ webContents, BrowserWindow }, input) => {
      const target =
        input.where === "app"
          ? BrowserWindow.fromId(input.id)?.webContents
          : webContents
              .getAllWebContents()
              .find(
                (contents) =>
                  contents.getType() === "webview" && contents.getURL().startsWith(input.origin),
              );
      for (const type of ["keyDown", "keyUp"] as const) {
        target?.sendInputEvent({ type, keyCode: "Tab", modifiers: input.modifiers });
      }
    },
    { origin, id: windowId, where, modifiers },
  );

/** The view lies over the slot that the window's page keeps for it. */
async function expectOverSlot(
  app: ElectronApplication,
  origin: string,
  view: Page,
  timeoutMs?: number,
) {
  const read = async () => {
    const box = await view.locator("[data-browser-surface-slot]").first().boundingBox();
    const zoom = await app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getZoomFactor() ?? 1,
    );
    return {
      bounds: (await readTab(app, origin))?.bounds,
      slot: box && {
        x: box.x * zoom,
        y: box.y * zoom,
        width: box.width * zoom,
        height: box.height * zoom,
      },
    };
  };
  try {
    await until(
      "the page to lie over its slot",
      async () => {
        const { bounds, slot } = await read();
        if (!bounds || !slot || slot.width < 50) return false;
        return (
          Math.abs(bounds.x - slot.x) <= 2 &&
          Math.abs(bounds.y - slot.y) <= 2 &&
          Math.abs(bounds.width - slot.width) <= 2 &&
          Math.abs(bounds.height - slot.height) <= 2
        );
      },
      timeoutMs,
    );
  } catch (error) {
    const floating = await view.evaluate(() =>
      [...document.body.querySelectorAll('[data-slot$="-popup"], [data-slot$="-backdrop"]')].map(
        (element) => `${element.getAttribute("data-slot")}: ${element.textContent}`,
      ),
    );
    throw new Error(
      `${error instanceof Error ? error.message : error} ${NodeUtil.inspect({ ...(await read()), floating })}`,
      { cause: error },
    );
  }
}

/** Gives the keyboard to the window that shows the tab, as a person using it would. */
async function bringForward(app: ElectronApplication, origin: string): Promise<number> {
  const windowId = (await readTab(app, origin))?.window;
  if (typeof windowId !== "number") throw new Error("The page is in no window.");
  await app.evaluate(({ BrowserWindow }, id) => {
    BrowserWindow.fromId(id)?.focus();
    BrowserWindow.fromId(id)?.webContents.focus();
  }, windowId);
  await until("the window to have the keyboard", () =>
    app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.isFocused(), windowId),
  );
  return windowId;
}

/** What a browser tab offers, used in the window that shows it. */
async function useTab(app: ElectronApplication, origin: string, view: Page, where: string) {
  const button = (name: string | RegExp) => view.getByRole("button", { name }).first();

  await check(`${where}: the page lies over its slot`, () => expectOverSlot(app, origin, view));

  await check(`${where}: automation reaches the page`, async () => {
    const title = await app.evaluate(async ({ webContents }, pageOrigin) => {
      const guest = webContents
        .getAllWebContents()
        .find(
          (contents) =>
            contents.getType() === "webview" && contents.getURL().startsWith(pageOrigin),
        );
      const answer = (await guest?.debugger.sendCommand("Runtime.evaluate", {
        expression: "document.title",
        returnByValue: true,
      })) as { readonly result?: { readonly value?: unknown } } | undefined;
      return answer?.result?.value;
    }, origin);
    expectEqual(title, "Movable page", "the title automation reads");
  });

  await check(`${where}: a menu over the page shows, and the page comes back`, async () => {
    await button("Preview menu").click();
    await view.getByRole("menuitem", { name: "Find on page" }).waitFor();
    await until(
      "the page to step aside",
      async () => (await readTab(app, origin))?.bounds === null,
    );
    await view.locator("[data-browser-surface-slot] img").waitFor();
    await screenshot(app, `${where}-menu`);
    await view.keyboard.press("Escape");
    await expectOverSlot(app, origin, view, PROMPT_TIMEOUT_MS);
  });

  await check(`${where}: find counts matches and keeps its bar over the page`, async () => {
    const windowId = await bringForward(app, origin);
    await button("Preview menu").click();
    await view.getByRole("menuitem", { name: "Find on page" }).click();
    await expectKeyboard(app, origin, windowId, "controls", PROMPT_TIMEOUT_MS);
    const stage = await until("the find bar", async () => {
      for (const page of app.windows()) {
        if ((await page.getByRole("searchbox", { name: "Find in page" }).count()) > 0) return page;
      }
      return null;
    });
    const field = stage.getByRole("searchbox", { name: "Find in page" });
    await expectOverSlot(app, origin, view);
    await field.fill("needle");
    await stage.getByText("1/2").waitFor({ timeout: 10_000 });
    await screenshot(app, `${where}-find`);
    await field.press("Escape");
    await field.waitFor({ state: "detached" });
    await expectKeyboard(app, origin, windowId, "page");
  });

  await check(
    `${where}: Tab goes into the page and out of it, and an agent's press does not`,
    async () => {
      const windowId = await bringForward(app, origin);
      const expectHolder = (holder: string) => expectKeyboard(app, origin, windowId, holder);
      await button("Preview menu").focus();
      await press(app, origin, windowId, "app");
      expectEqual((await expectHolder("page")).page, "name", "the first stop in the page");
      await press(app, origin, windowId, "page");
      await expectHolder("app");

      const composer = view.locator('[contenteditable="true"]').first();
      await composer.focus();
      await app.evaluate(async ({ webContents }, pageOrigin) => {
        const guest = webContents
          .getAllWebContents()
          .find(
            (contents) =>
              contents.getType() === "webview" && contents.getURL().startsWith(pageOrigin),
          );
        for (const type of ["mousePressed", "mouseReleased"]) {
          await guest?.debugger.sendCommand("Input.dispatchMouseEvent", {
            type,
            x: 200,
            y: 300,
            button: "left",
            clickCount: 1,
          });
        }
      }, origin);
      await sleep(500);
      await expectHolder("app");
      const kept = await composer.evaluate(
        (element) => element.ownerDocument.activeElement === element,
      );
      if (!kept) throw new Error("The agent's press took focus from the composer.");
    },
  );

  await check(`${where}: the page follows the app's zoom`, async () => {
    const zoom = (level: number) =>
      app.evaluate(
        ({ Menu }, wanted) => {
          const find = (items: readonly Electron.MenuItem[]): Electron.MenuItem | undefined =>
            items.find(({ label }) => label === wanted) ??
            items.map((item) => find(item.submenu?.items ?? [])).find((item) => item !== undefined);
          find(Menu.getApplicationMenu()?.items ?? [])?.click();
        },
        level > 0 ? "Zoom In" : "Actual Size",
      );
    await zoom(1);
    await until("the app to zoom", () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.webContents.getZoomLevel() > 0),
      ),
    );
    await expectOverSlot(app, origin, view);
    await screenshot(app, `${where}-zoomed`);
    await zoom(0);
    await expectOverSlot(app, origin, view);
  });

  await check(`${where}: the device toolbar sizes the page`, async () => {
    await button("Preview menu").click();
    await view.getByRole("menuitem", { name: "Show device toolbar" }).click();
    await until("a page of a device's size", async () => {
      const width = await inPage(app, origin, "innerWidth");
      const slot = await view.locator("[data-browser-surface-slot]").first().boundingBox();
      return typeof width === "number" && slot !== null && Math.abs(width - slot.width) > 5;
    });
    await sleep(500);
    await screenshot(app, `${where}-device`);
    await button("Preview menu").click();
    await view.getByRole("menuitem", { name: "Hide device toolbar" }).click();
    await expectOverSlot(app, origin, view);
  });

  await check(`${where}: annotation starts in the page and ends`, async () => {
    await button("Annotate preview").click();
    await button("Cancel annotation").waitFor();
    await sleep(500);
    await screenshot(app, `${where}-annotate`);
    await button("Cancel annotation").click();
    await button("Annotate preview").waitFor();
  });

  await check(`${where}: a screenshot is saved, and its toast shows over the page`, async () => {
    // The page had the keyboard when the other window came forward, and has it again after.
    const windowId = await bringForward(app, origin);
    await app.evaluate(
      async ({ webContents, BrowserWindow }, { pageOrigin, id }) => {
        webContents
          .getAllWebContents()
          .find(
            (contents) =>
              contents.getType() === "webview" && contents.getURL().startsWith(pageOrigin),
          )
          ?.hostWebContents?.focus();
        const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
        await settle();
        for (const other of BrowserWindow.getAllWindows()) if (other.id !== id) other.focus();
        await settle();
        BrowserWindow.fromId(id)?.focus();
        await settle();
      },
      { pageOrigin: origin, id: windowId },
    );
    await button("Capture screenshot").dispatchEvent("click");
    const toast = await until("the toast", async () => {
      for (const page of app.windows()) {
        const found = page.locator('[data-slot="toast-close"]');
        if ((await found.count()) > 0) return { page, close: found.first() };
      }
      return null;
    });
    // The page and the toast are both in sight, each in a view of its own.
    await expectOverSlot(app, origin, view);
    await sleep(700);
    await screenshot(app, `${where}-toast`);
    if (toast.page === view) throw new Error("The toast is drawn under the page.");
    const toastWindow = await app.evaluate(async ({ webContents, BrowserWindow }) => {
      for (const contents of webContents.getAllWebContents()) {
        if (contents.getType() === "webview") continue;
        const shown = (await contents.executeJavaScript(
          `document.querySelector('[data-slot="toast-close"]') !== null`,
        )) as boolean;
        if (shown) return BrowserWindow.fromWebContents(contents)?.id;
      }
      return undefined;
    });
    expectEqual(toastWindow, windowId, "the window with the toast");
    await toast.close.dispatchEvent("click");
    await toast.close.waitFor({ state: "detached" });
  });

  await check(`${where}: a page's own full screen stays in its slot`, async () => {
    await inPage(
      app,
      origin,
      `document.body.requestFullscreen().then(() => document.fullscreenElement !== null)`,
    );
    await sleep(700);
    const full = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.isFullScreen()),
    );
    const inside = await inPage(app, origin, "document.fullscreenElement !== null");
    expectEqual({ full, inside }, { full: false, inside: true }, "what is full screen");
    await expectOverSlot(app, origin, view);
    await inPage(app, origin, "document.exitFullscreen().then(() => null)");
  });

  await check(`${where}: a recording is made of the page`, async () => {
    await button("Capture screenshot").click({ modifiers: ["Shift"] });
    await button("Stop recording").waitFor({ timeout: 20_000 });
    await sleep(1_500);
    await button("Stop recording").click();
    await button("Capture screenshot").waitFor({ timeout: 30_000 });
    let lastSeen: unknown = "no file";
    // The file is still being written for a moment after the button changes back.
    await until("a recording that shows the page change", async () => {
      const [newest] = NodeFS.readdirSync(t3Home, { recursive: true, encoding: "utf8" })
        .filter((name) => /\.(?:webm|mp4)$/u.test(name))
        .map((name) => NodePath.join(t3Home, name))
        .toSorted((left, right) => NodeFS.statSync(right).mtimeMs - NodeFS.statSync(left).mtimeMs);
      if (newest === undefined) return null;
      const type = newest.endsWith(".mp4") ? "video/mp4" : "video/webm";
      const source = `data:${type};base64,${NodeFS.readFileSync(newest).toString("base64")}`;
      // The corner of the test page changes colour all the time, so the recording of it has to.
      const colours = await inPage(
        app,
        origin,
        `(async () => {
        const video = Object.assign(document.createElement("video"), { muted: true, src: ${JSON.stringify(source)} });
        await video.play();
        const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        const seen = new Set();
        for (let sample = 0; sample < 10; sample++) {
          await new Promise((resolve) => setTimeout(resolve, 80));
          canvas.drawImage(video, video.videoWidth - 40, video.videoHeight - 20, 1, 1, 0, 0, 1, 1);
          seen.add(canvas.getImageData(0, 0, 1, 1).data.join());
        }
        return seen.size;
      })().catch(String)`,
      );
      lastSeen = colours;
      return typeof colours === "number" && colours >= 3;
    }).catch((error: unknown) => {
      throw new Error(`The recording shows ${String(lastSeen)}.`, { cause: error });
    });
  });

  await check(`${where}: picture in picture shows frames`, async () => {
    await button("Preview menu").click();
    await view.getByRole("menuitem", { name: "Open separate preview window" }).click();
    await until("picture in picture frames", () =>
      app.evaluate(async ({ BrowserWindow }) => {
        const player = BrowserWindow.getAllWindows().find((window) => window.isAlwaysOnTop());
        return (await player?.webContents.executeJavaScript(
          `[...document.images].some((image) => image.naturalWidth > 100)`,
        )) as boolean | undefined;
      }),
    );
    await button("Preview menu").click();
    await view.getByRole("menuitem", { name: "Close separate preview window" }).click();
    await until("picture in picture to close", () =>
      app.evaluate(
        ({ BrowserWindow }) =>
          !BrowserWindow.getAllWindows().some((window) => window.isAlwaysOnTop()),
      ),
    );
    await expectOverSlot(app, origin, view);
  });
}

const server = NodeHttp.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html" });
  response.end(PAGE);
});
await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
const address = server.address();
if (address === null || typeof address === "string") throw new Error("No page port.");
const origin = `http://localhost:${address.port}`;

interface DesktopSettingsBridge {
  getClientSettings: () => Promise<Record<string, unknown> | null>;
  setClientSettings: (settings: Record<string, unknown>) => Promise<void>;
}

let main: Page | undefined;
try {
  app = await _electron.launch({
    executablePath: executable,
    args: [NodePath.resolve(appDirectory), "--no-sandbox"],
    timeout: STEP_TIMEOUT_MS,
    env: {
      ...(process.env as Record<string, string>),
      XDG_CONFIG_HOME: NodePath.join(home, ".config"),
      XDG_DATA_HOME: NodePath.join(home, ".local/share"),
      T3CODE_HOME: t3Home,
      T3CODE_TELEMETRY_ENABLED: "false",
      T3CODE_DISABLE_AUTO_UPDATE: "true",
    },
  });
  const launched = app;
  const window = await until(
    "the app's window",
    async () => launched.windows().find((page) => page.url().includes("://app/")),
    STEP_TIMEOUT_MS,
  );
  main = window;
  const thread = window.locator("li[data-thread-item]", { hasText: THREAD_TITLE });
  await thread.waitFor({ timeout: STEP_TIMEOUT_MS });
  await window.evaluate(async () => {
    const { desktopBridge } = globalThis as unknown as { desktopBridge: DesktopSettingsBridge };
    const settings = (await desktopBridge.getClientSettings()) ?? {};
    await desktopBridge.setClientSettings({ ...settings, threadPopoutWindowsEnabled: true });
  });
  await window.reload();
  await thread.waitFor({ timeout: STEP_TIMEOUT_MS });
  await thread.click();

  await window.getByRole("button", { name: "Toggle right panel" }).click();
  await window
    .getByRole("button", { name: /^Browser/u })
    .first()
    .click();
  const field = window.getByRole("textbox", { name: "Search or enter URL" });
  await field.fill(`${origin}/?first`);
  await field.press("Enter");
  await until(
    "the page to load",
    async () => (await readTab(launched, origin))?.page.marker,
    30_000,
  );
  // Crashed at once, while the server may still be connecting to it and has not reported its address.
  await check("a page that crashes as it opens comes back at its address", () =>
    crashAndRecover(launched, origin),
  );
  await inPage(
    launched,
    origin,
    `document.getElementById("name").value = "typed"; scrollTo(0, 400); history.pushState({}, "", "?second"); null`,
  );
  const before = await until("the page's state", () => readTab(launched, origin));
  await useTab(launched, origin, window, "main");

  await check("the floating player shows the page over the chat, with its controls", async () => {
    await window.getByRole("button", { name: "Float preview over chat" }).click();
    await window.locator("[data-preview-mini-player]").waitFor();
    await expectOverSlot(launched, origin, window);
    await sleep(500);
    await screenshot(launched, "player");
    const controls = await until("the player's controls in the page's view", async () => {
      for (const page of launched.windows()) {
        if (page === window) continue;
        const close = page.getByRole("button", { name: "Close floating preview" });
        if ((await close.count()) > 0) return page;
      }
      return null;
    });
    await controls
      .getByRole("button", { name: "Open preview in right panel" })
      .dispatchEvent("click");
    await window.locator("[data-preview-mini-player]").waitFor({ state: "detached" });
    await expectOverSlot(launched, origin, window);
  });

  await window
    .getByRole("button", { name: "Capture screenshot" })
    .first()
    .click({ modifiers: ["Shift"] });
  await window.getByRole("button", { name: "Stop recording" }).first().waitFor({ timeout: 20_000 });
  const known = new Set(launched.windows());
  await check("the thread moves to a window of its own with its page alive", async () => {
    await inPage(launched, origin, "scrollTo(0, 400)");
    const held = await until("the page's state", () => readTab(launched, origin));
    await thread.click({ button: "right" });
    await window.getByRole("menuitem", { name: /^Pop out into window/u }).click();
    const after = await until(
      "the page in the other window",
      async () => {
        const tab = await readTab(launched, origin);
        return tab && tab.window !== before.window && tab.bounds ? tab : null;
      },
      30_000,
    );
    expectEqual(after.id, before.id, "the page's process");
    expectEqual(after.page, { ...held.page, marker: before.page.marker }, "what the page holds");
    expectEqual(after.debugger, before.debugger, "the debugger's attachment");
  });
  const popout = await until("the pop-out's page", async () => {
    for (const page of launched.windows()) {
      if (known.has(page) || page.isClosed()) continue;
      if ((await page.locator("[data-browser-surface-slot]").count()) > 0) return page;
    }
    return null;
  });
  await launched.evaluate(
    ({ BrowserWindow }, id) =>
      BrowserWindow.getAllWindows()
        .find((other) => other.id !== id)
        ?.focus(),
    before.window,
  );
  await check("a recording runs on through the move", async () => {
    await popout.getByRole("button", { name: "Stop recording" }).first().click();
    await popout
      .getByRole("button", { name: "Capture screenshot" })
      .first()
      .waitFor({ timeout: 30_000 });
  });
  await useTab(launched, origin, popout, "pop-out");

  await check("the page returns to the main window alive when the other closes", async () => {
    await inPage(launched, origin, "scrollTo(0, 400)");
    const held = await until("the page's state", () => readTab(launched, origin));
    await launched.evaluate(
      ({ BrowserWindow }, id) =>
        BrowserWindow.getAllWindows()
          .find((other) => other.id !== id)
          ?.close(),
      before.window,
    );
    const after = await until(
      "the page back in the main window",
      async () => {
        const tab = await readTab(launched, origin);
        return tab && tab.window === before.window && tab.bounds ? tab : null;
      },
      30_000,
    );
    expectEqual(after.id, before.id, "the page's process");
    expectEqual(after.page, { ...held.page, marker: before.page.marker }, "what the page holds");
  });
  await check("the page goes back in its history after the moves", async () => {
    await window.getByRole("group", { name: "Navigation" }).getByRole("button").first().click();
    await until("the earlier entry", async () => {
      const tab = await readTab(launched, origin);
      return tab?.page.url === "?first" && tab.page.marker === before.page.marker;
    });
  });
  await check("a passkey is made and used in the page", async () => {
    const made = await launched.evaluate(async ({ webContents }, pageOrigin) => {
      const guest = webContents
        .getAllWebContents()
        .find(
          (contents) =>
            contents.getType() === "webview" && contents.getURL().startsWith(pageOrigin),
        );
      if (!guest) return "no page";
      await guest.debugger.sendCommand("WebAuthn.enable");
      await guest.debugger.sendCommand("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });
      return (await guest.executeJavaScript(
        `navigator.credentials.create({ publicKey: { challenge: new Uint8Array(16), rp: { name: "x" }, user: { id: new Uint8Array(4), name: "u", displayName: "u" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { residentKey: "required" } } }).then((made) => navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16), allowCredentials: [{ type: "public-key", id: made.rawId }] } })).then((used) => used.type, String)`,
        true,
      )) as string;
    }, origin);
    expectEqual(made, "public-key", "the passkey");
  });
  await check("a tab whose page crashes stays open and loads its address again", async () => {
    await crashAndRecover(launched, origin);
    await expectOverSlot(launched, origin, window);
  });
  await check("the page ends with the app page that drew its view", async () => {
    const last = await until("the page", () => readTab(launched, origin));
    await window.reload();
    await thread.waitFor({ timeout: STEP_TIMEOUT_MS });
    await until("the old page to end", () =>
      launched.evaluate(
        ({ webContents }, id) =>
          !webContents.getAllWebContents().some((contents) => contents.id === id),
        last.id,
      ),
    );
  });
} catch (error) {
  results.push({
    name: "the check itself",
    error: error instanceof Error ? error.message : String(error),
  });
  console.error(error);
  await main?.screenshot({ path: NodePath.join(artifactsDir, "failure.png") }).catch(() => {});
} finally {
  const failed = results.filter(({ error }) => error !== null);
  console.log(
    `${results.length - failed.length} of ${results.length} desktop browser checks passed.`,
  );
  if (failed.length > 0) process.exitCode = 1;
  const appProcess = app?.process();
  await Promise.race([app?.close().catch(() => {}), sleep(10_000)]);
  if (appProcess && appProcess.exitCode === null) appProcess.kill("SIGKILL");
  server.close();
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
