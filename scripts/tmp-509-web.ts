// Temporary, not for merge: answers waiting requests in the web client while no thread can sync.
import { chromium, type Page } from "playwright-core";
import * as FS from "node:fs";
import * as Path from "node:path";
import { ROOT, SECRET, check, finish, held, itemOf, off, on, secretCardFields, sleep, until, withServer } from "./tmp-509-env.ts";

const OUT = Path.join(ROOT, "out/web");
FS.mkdirSync(OUT, { recursive: true });
let step = 0;
const cap = async (page: Page, name: string) => {
  const file = Path.join(OUT, `${String(++step).padStart(2, "0")}-${name}`);
  await page.screenshot({ path: `${file}.png` });
  FS.writeFileSync(`${file}.txt`, await page.locator("body").ariaSnapshot());
};
await withServer(async (server) => {
  const origin = `http://127.0.0.1:${server.port}`;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME!, args: ["--lang=en-US"] });
  const client = async (name: string) => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "en-US" })).newPage();
    page.on("pageerror", (error) => console.log(`PAGEERROR ${name}`, String(error).slice(0, 300)));
    await page.goto(await server.pairingUrl());
    await page.waitForURL((url) => !url.pathname.startsWith("/pair"), { timeout: 60_000 }).catch(() => {});
    await sleep(3000);
    return page;
  };
  const page = await client("first");
  const open = async (target: Page, id: string) => { await target.goto(`${origin}/${server.environmentId}/${id}`); await sleep(1500); };
  const btn = (target: Page, name: string) => target.getByRole("button", { name, exact: true });
  const option = (target: Page, name: string) => target.locator("button[aria-pressed]").filter({ hasText: name });
  const card = (target: Page, type: string) => target.locator(`[data-v2-item-type="${type}"]`);
  const retry = (target: Page) => target.getByText("Couldn't load work. Click to retry.");
  const text = (target: Page) => target.locator("body").innerText();
  const seen = async (what: () => Promise<number>, ms = 40_000) => until(async () => (await what()) > 0, ms);
  const loading = async (target: Page) => ({ held: held(), says: /Loading messages/.test(await text(target)) });
  const section = async (name: string, body: () => Promise<void>) => {
    if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
    console.log(`##### ${name}`);
    off("hold-byid", "hold-list", "fail-byid", "fail-list"); on("hold-thread");
    try { await body(); } catch (error) { check(`${name}: ran to its end`, false, String(error).slice(0, 500)); await cap(page, `error-${name.replace(/\W+/g, "-")}`).catch(() => {}); }
  };


  // Whether a press on each control of the card would land on it, so nothing covers it.
  const uncovered = (type: string) => card(page, type).evaluate((element) => [...element.querySelectorAll("input, button")].every((control) => {
    const box = control.getBoundingClientRect(); const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit !== null && element.contains(hit);
  })).catch((error) => String(error));
  for (const [name, script] of [["short thread", "secret"], ["long thread", "secret-long"], ["with a question", "both"], ["link card", "link"]] as const) await section(name, async () => {
    const type = script === "link" ? "link_request" : "secret_request"; const id = await server.launch(name, script); await open(page, id);
    const shown = await seen(() => card(page, type).count()); await sleep(1500); await cap(page, `${name.replace(/\W+/g, "-")}-before-sync`);
    const before = await uncovered(type); check(`${name}: the card is in view before the sync`, shown && before === true && held(), { before });
    off("hold-thread");
    const synced = await until(async () => !/Loading messages/.test(await text(page)), 60_000); await sleep(4000); await cap(page, `${name.replace(/\W+/g, "-")}-after-sync`);
    const after = await uncovered(type); check(`${name}: the card is still in view after it, once`, synced && after === true && (await card(page, type).count()) === 1, { synced, after });
  });
  await section("setting on", async () => {
    off("hold-thread"); await page.goto(`${origin}/settings/chat`);
    await page.getByRole("switch", { name: "Open threads at your last message" }).click(); await sleep(1500);
    on("hold-thread"); const id = await server.launch("setting on", "secret-long"); await open(page, id);
    const shown = await seen(() => card(page, "secret_request").count()); await sleep(1500); await cap(page, "setting-on-before-sync");
    const before = await uncovered("secret_request"); check("setting on: the card is in view before the sync", shown && before === true && held(), { before });
    off("hold-thread");
    const synced = await until(async () => !/Loading messages/.test(await text(page)), 60_000); await sleep(4000); await cap(page, "setting-on-after-sync");
    const after = await uncovered("secret_request"); check("setting on: the card is still in view after it, once", synced && after === true && (await card(page, "secret_request").count()) === 1, { synced, after });
    // The same thread opened again, synced from the start.
    await page.goto(`${origin}/settings/chat`); await sleep(1000); await open(page, id); await sleep(5000); await cap(page, "setting-on-opened-synced");
    const again = await uncovered("secret_request"); check("setting on: opened again after syncing, the card is in view", again === true, { again });
  });
  off("hold-thread");
  await browser.close();
});
finish(OUT);
