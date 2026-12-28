// Temporary, not for merge: answers waiting requests in the web client while no thread can sync.
import { chromium, type Page } from "playwright-core";
import * as FS from "node:fs";
import * as Path from "node:path";
import { ROOT, SECRET, check, finish, held, itemOf, off, on, secretCardFields, sleep, until, withServer } from "./tmp-175-env.ts";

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

  await section("question", async () => {
    const id = await server.launch("Question", "question"); await open(page, id);
    const shown = await seen(() => option(page, "First").count()); await cap(page, "question");
    check("question: shows before the thread synced", shown && held(), await loading(page));
    await option(page, "First").first().click();
    const said = await server.outcome(id); await cap(page, "question-answered");
    check("question: the answer reaches the agent before the thread synced", /First/.test(said) && held(), said);
    check("question: the card has gone", await until(async () => (await option(page, "First").count()) === 0));
  });
  await section("cut approval", async () => {
    on("hold-byid");
    const id = await server.launch("Cut approval", "approval-long"); await open(page, id);
    const shown = await seen(() => btn(page, "Decline").count()); await cap(page, "approval-cut");
    const more = btn(page, "More approval options"); const extra: string[] = [];
    if (await more.count()) { await more.click(); await sleep(500); extra.push(...(await page.getByRole("menuitem").allInnerTexts())); await cap(page, "approval-cut-menu"); await page.keyboard.press("Escape"); }
    const whole = await text(page);
    check("cut approval: offers only decline or cancel, and says it loads", shown && held() && (await btn(page, "Approve").count()) === 0 && extra.every((label) => /^Cancel/.test(label.trim())) && /Loading…/.test(whole) && !/TAIL-OF-THE-TEXT/.test(whole), { ...(await loading(page)), extra });
    off("hold-byid");
    const ready = await seen(() => btn(page, "Approve").count()); await cap(page, "approval-whole");
    check("cut approval: once loaded it offers Approve and shows the end of the command", ready && held() && /TAIL-OF-THE-TEXT/.test(await text(page)), await loading(page));
    await btn(page, "Approve").click(); const said = await server.outcome(id);
    check("cut approval: approving it then reaches the agent", /"optionId":"allow"/.test(said) && held(), said);
  });
  await section("retry line, one request", async () => {
    on("fail-byid");
    const id = await server.launch("Lost approval", "approval-long"); await open(page, id);
    const shown = await seen(() => retry(page).count(), 90_000); await cap(page, "retry-approval");
    check("retry: a cut approval that cannot load shows the line and still only declines", shown && held() && (await btn(page, "Decline").count()) === 1 && (await btn(page, "Approve").count()) === 0, await loading(page));
    off("fail-byid"); await retry(page).first().click();
    const ready = await seen(() => btn(page, "Approve").count()); await cap(page, "retry-approval-loaded");
    check("retry: pressing it loads the approval and the line goes", ready && held() && (await retry(page).count()) === 0);
    await btn(page, "Decline").click(); const said = await server.outcome(id);
    check("retry: declining reaches the agent", /"optionId":"reject"/.test(said), said);
  });
  await section("retry line, all requests", async () => {
    on("fail-list");
    const id = await server.launch("Lost question", "question"); await open(page, id);
    const shown = await seen(() => retry(page).count(), 90_000); await cap(page, "retry-list");
    check("retry: a question that cannot load shows the line", shown && held() && (await option(page, "First").count()) === 0, await loading(page));
    off("fail-list"); await retry(page).first().click();
    const ready = await seen(() => option(page, "First").count()); await cap(page, "retry-list-loaded");
    check("retry: pressing it shows the question and the line goes", ready && held() && (await retry(page).count()) === 0);
    await option(page, "First").first().click(); check("retry: the question can then be answered", /First/.test(await server.outcome(id)));
  });
  await section("secret card", async () => {
    const id = await server.launch("Secret card", "secret");
    const fields = await secretCardFields(server, id);
    check("secret card: the read has the prompt and no value", fields.label === "Check token" && fields.reason === "Needed for the check." && !Object.keys(fields).some((key) => /value|ref$/i.test(key)), fields);
    await open(page, id);
    const shown = await seen(() => card(page, "secret_request").count()); await cap(page, "secret");
    check("secret card: shows once before the thread synced", shown && held() && (await card(page, "secret_request").count()) === 1 && /Needed for the check\./.test(await text(page)), await loading(page));
    await card(page, "secret_request").locator("input").first().fill(SECRET); await btn(page, "Save securely").click();
    const said = await server.outcome(id); await cap(page, "secret-saved");
    check("secret card: saving it reaches the agent before the thread synced", /"status":"saved"/.test(said) && held(), said);
    check("secret card: the card has gone and the value is nowhere in the thread", (await until(async () => (await card(page, "secret_request").locator("input").count()) === 0)) && !JSON.stringify(await server.view(id)).includes(SECRET));
  });
  await section("link card", async () => {
    const id = await server.launch("Link card", "link"); await open(page, id);
    const shown = await seen(() => card(page, "link_request").count()); await cap(page, "link");
    check("link card: shows once before the thread synced", shown && held() && (await card(page, "link_request").count()) === 1 && /To run the build there\./.test(await text(page)), await loading(page));
    await btn(page, "Choose machine…").click(); await sleep(1500); await cap(page, "link-dialog");
    check("link card: its dialog opens", (await page.getByRole("dialog").count()) === 1); await page.keyboard.press("Escape"); await sleep(800);
    await card(page, "link_request").getByRole("button", { name: "Decline", exact: true }).click();
    const done = await until(async () => (await itemOf(server, id, "link_request")).status !== "waiting"); const item = await itemOf(server, id, "link_request");
    check("link card: declining is recorded before the thread synced, and the card goes", done && held() && (await until(async () => (await card(page, "link_request").getByRole("button").count()) === 0)), { status: item.status, link: item.linkStatus });
  });
  await section("two requests, two clients", async () => {
    const id = await server.launch("Two requests", "both"); const other = await client("second");
    await open(page, id); await open(other, id);
    const both = async (target: Page) => (await seen(() => option(target, "First").count())) && (await seen(() => card(target, "secret_request").count()));
    const shown = (await both(page)) && (await both(other)); await cap(page, "both"); await cap(other, "both-second");
    check("two requests: both clients show the question and the secret card", shown && held(), await loading(page));
    await option(other, "Second").first().click();
    const gone = await until(async () => (await option(page, "First").count()) === 0); await cap(page, "both-one-left");
    check("two clients: the question answered in one leaves the other, which has not synced, and the secret card stays", gone && held() && (await card(page, "secret_request").count()) === 1, await loading(page));
    await btn(other, "Decline").click();
    check("two clients: a declined secret card leaves the other too", (await until(async () => (await card(page, "secret_request").locator("input").count()) === 0)) && held());
    const said = await server.outcome(id); check("two clients: the agent got both answers", /Second/.test(said) && /declined/.test(said), said);
    await other.context().close();
  });
  await section("cut question", async () => {
    on("hold-byid");
    const id = await server.launch("Cut question", "question-long"); await open(page, id);
    const shown = await seen(() => option(page, "First").count()); await cap(page, "question-cut"); const before = await text(page);
    check("cut question: says it loads", shown && held() && /Loading…/.test(before) && !/TAIL-OF-THE-TEXT/.test(before), await loading(page));
    off("hold-byid"); const ready = await until(async () => /TAIL-OF-THE-TEXT/.test(await text(page))); await cap(page, "question-whole");
    check("cut question: then shows all of it", ready && held() && !/Loading…/.test(await text(page)));
    await option(page, "First").first().click(); check("cut question: is answered", /First/.test(await server.outcome(id)));
  });
  await section("approval beside running tools", async () => {
    const id = await server.launch("Busy approval", "approval-busy"); await sleep(4000); await open(page, id);
    const shown = await seen(() => btn(page, "Approve").count()); await cap(page, "approval-busy");
    check("busy approval: shows while tool calls go on", shown && held(), { calls: (await server.view(id)).turnItems.length });
    await btn(page, "Approve").click(); check("busy approval: approving reaches the agent", /"optionId":"allow"/.test(await server.outcome(id)));
  });
  await section("once the thread syncs", async () => {
    const id = await server.launch("Synced later", "both"); await open(page, id);
    const shown = await seen(() => card(page, "secret_request").count()); off("hold-thread");
    const synced = await until(async () => !/Loading messages/.test(await text(page)) && /Go\. \[\[chk:both\]\]/.test(await page.locator("body").innerText()), 60_000); await sleep(2000); await cap(page, "synced");
    check("sync: each request shows once after the thread arrives", shown && synced && (await card(page, "secret_request").count()) === 1 && (await option(page, "First").count()) === 1, { synced, secret: await card(page, "secret_request").count(), option: await option(page, "First").count() });
  });
  off("hold-thread");
  await browser.close();
});
finish(OUT);
