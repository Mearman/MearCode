// Temporary, not for merge: the web and desktop half of the client checks.
import { chromium, type Page } from "playwright-core";
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
import { ROOT, Server, check, finish, off, on, sleep, until } from "./env.ts";

const OUT = Path.join(ROOT, "out/web"); FS.mkdirSync(OUT, { recursive: true });
const wanted = (name: string) => new RegExp(process.env.ONLY || ".").test(name);
const desktop = process.env.DESKTOP; const KIND = desktop ? "desktop" : "web"; const DIST = Path.resolve("apps/web/dist");
let step = 0; let page: Page;
const cap = async (target: Page, name: string) => { const file = Path.join(OUT, `${String(++step).padStart(2, "0")}-${name}`); await target.screenshot({ path: `${file}.png` }); FS.writeFileSync(`${file}.txt`, await target.locator("body").ariaSnapshot().catch(String)); };
const section = async (name: string, body: () => Promise<void>) => {
  if (!wanted(name)) return; console.log(`\n##### ${name}`); off("fail-dispatch", "hold-thread", "hold-byid", "hold-list", "fail-byid", "fail-list", "no-cards");
  try { await body(); } catch (error) { check(`${name}: ran to its end`, false, String(error).slice(0, 600)); await cap(page, `error-${name.replace(/\W+/g, "-").slice(0, 40)}`).catch(() => {}); }
};
const A = await new Server("a").create();
const base = (server: Server) => `http://127.0.0.1:${server.proxyPort}`;
const browser = desktop ? null : await chromium.launch({ headless: true, executablePath: process.env.CHROME!, args: ["--lang=en-US"] });
const client = async (server = A) => {
  const made = await (await browser!.newContext({ viewport: { width: 1280, height: 860 }, locale: "en-US" })).newPage();
  made.on("pageerror", (error) => console.log("PAGEERROR", String(error).slice(0, 300)));
  await made.goto(server.pairingUrl(base(server))); await made.waitForURL((url) => !url.pathname.startsWith("/pair"), { timeout: 60_000 }).catch(() => {}); await sleep(3000); return made;
};
const addMachine = async (target: Page, server: Server, origin: string) => {
  if (origin) await target.goto(`${origin}/settings/connections`);
  await target.getByRole("button", { name: "Add environment", exact: true }).click();
  const dialog = target.getByRole("dialog", { name: "Add Environment", exact: true });
  await dialog.getByPlaceholder("backend.example.com").fill(base(server)); await dialog.getByPlaceholder("PAIRCODE").fill(server.pairingUrl(base(server)).split("=").at(-1)!);
  await dialog.getByRole("button", { name: "Add environment", exact: true }).click(); await dialog.waitFor({ state: "hidden" });
  await target.getByRole("dialog", { name: "Settings", exact: true }).getByRole("button", { name: "Close", exact: true }).click(); await sleep(2500);
};
let electron: CP.ChildProcess | null = null;
if (desktop) {
  const home = Path.join(ROOT, "desktop-home"); FS.mkdirSync(home, { recursive: true });
  electron = CP.spawn(desktop, [Path.resolve("apps/desktop"), "--no-sandbox", "--remote-debugging-port=0", "--lang=en-US"], { stdio: ["ignore", "inherit", "pipe"], env: { ...process.env, XDG_CONFIG_HOME: Path.join(ROOT, "xdg/config"), XDG_DATA_HOME: Path.join(ROOT, "xdg/data"), T3CODE_HOME: home, T3CODE_DISABLE_AUTO_UPDATE: "true" } });
  const address = await new Promise<string>((resolve) => { let text = ""; electron!.stderr!.on("data", (data) => { text += data; const found = /ws:\/\/\S+/.exec(text); if (found) resolve(found[0]); }); });
  const over = await chromium.connectOverCDP(address); await until(() => over.contexts()[0]!.pages().some((entry) => /^(t3|http|app)/.test(entry.url())), 120_000);
  page = over.contexts()[0]!.pages().find((entry) => /^(t3|http|app)/.test(entry.url()))!; await sleep(15_000); console.log("DESKTOP", page.url().replace(/\/\/[^/]+/, "//")); await cap(page, "desktop-first");
} else page = await client();
/** A browser with nothing saved: a connected client may already have read a thread as its turns ended. */
const anew = async () => { if (!desktop) page = await client(); };
const open = async (target: Page, id: string, server = A, query = "") => { if (desktop) { const row = target.locator("li[data-thread-item]", { hasText: titles.get(id)! }); if (!(await until(async () => (await row.count()) > 0, 8000))) { await target.getByRole("button", { name: /^Working/ }).first().click(); await sleep(1500); } await row.locator("[data-sidebar-row]").first().dispatchEvent("click"); } else await target.goto(`${base(A)}/${server.environmentId}/${id}${query}`); await sleep(2000); };
const titles = new Map<string, string>();
const launch = async (title: string, text: string, more = {}, server = A) => { const id = await server.launch(title, text, more); titles.set(id, title); return id; };
const btn = (name: string | RegExp, target = page) => target.getByRole("button", { name, exact: typeof name === "string" });
const text = (target = page) => target.locator("body").innerText();
const sees = (match: RegExp, ms = 30_000, target = page) => until(async () => match.test(await text(target)), ms);
const boxOf = async (mark: string) => { const all = page.getByText(mark).filter({ visible: true }); const count = await all.count(); const box = count ? await all.last().boundingBox() : null; return { count, bottom: box && Math.round(box.y + box.height) }; };
const main = () => page.locator("[data-message-role]");
const LOADING = /(Loading|Syncing) messages/; const RETRY = /Couldn't load work\. Click to retry\./;
const pendingOf = async (id: string, server = A) => (await server.view(id)).runtimeRequests.filter((entry: any) => entry.status === "pending");
const asked = (id: string, server = A, count = 1) => until(async () => { const view = await server.view(id); return view.runtimeRequests.filter((r: any) => r.status === "pending").length + view.turnItems.filter((item: any) => /^(secret|link)_request$/.test(item.type) && item.status === "waiting").length >= count; }, 60_000);
const outcome = async (id: string) => { await until(async () => /RESULT /.test((await A.view(id)).messages.at(-1)?.text ?? ""), 30_000); return (await A.view(id)).messages.at(-1)?.text.slice(0, 200) as string; };

if (desktop) await section("339 desktop", async () => {
  await btn("Start without an agent").click({ timeout: 60_000 }); await sleep(5000); await cap(page, "desktop-started");
  await page.evaluate(() => { location.hash = "#/settings/connections"; }); await sleep(2500); await cap(page, "desktop-settings"); await addMachine(page, A, "");
});
await section(`339 waiting requests ${KIND}`, async () => {
  if (desktop) on("hold-thread");
  const question = await launch("A question waits", "Go. [[chk:question]]", { wait: false }); const approval = await launch("An approval waits", "Go. [[chk:approval-long]]", { wait: false, mode: "approval-required" }); const secret = await launch("A secret waits", "Go. [[chk:secret]]", { wait: false }); const link = await launch("A link waits", "Go. [[chk:link]]", { wait: false });
  for (const id of [question, approval, secret, link]) await asked(id); on("hold-thread"); await anew();
  if (process.env.SHOTS_ONLY || desktop) {
    for (const [id, name, card] of [[question, "question", /Which option should I use/], [approval, "approval", /Decline/], [secret, "secret", /Check token/], [link, "link", /To run the build there/]] as const) {
      await open(page, id); const shown = await sees(card, 25_000); const now = await text(); await cap(page, `339-${name}`);
      check(`339 ${KIND}: the ${name} card shows before the thread has synced`, shown && LOADING.test(now), { shown, loading: LOADING.test(now) });
      if (!shown) continue;
      if (name === "question") { await page.locator("button[aria-pressed]").filter({ hasText: "First" }).first().click(); check(`339 ${KIND}: answering the question reaches the agent`, /First/.test(await outcome(id)), await outcome(id)); }
      if (name === "approval") { await until(async () => (await btn("Approve").count()) > 0); await btn("Approve").click(); check(`339 ${KIND}: approving reaches the agent`, /allow/.test(await outcome(id)), await outcome(id)); }
      if (name === "secret") { await page.locator('input[type="password"]').first().fill("made-up-value"); await btn("Save securely").first().click(); const told = await outcome(id); check(`339 ${KIND}: saving the secret reaches the agent`, /saved/.test(told) && !/made-up-value/.test(JSON.stringify(await A.view(id))), told); }
      if (name === "link") { await btn("Decline").last().click(); check(`339 ${KIND}: declining the link is recorded`, await until(async () => (await A.view(id)).turnItems.find((item: any) => item.type === "link_request").status !== "waiting", 20_000)); }
    }
  }
});
if (!desktop && !process.env.SHOTS_ONLY) {
await section("339 the rest", async () => {
  // An approval whose card the first read does not have yet.
  const bare = await launch("Approval without its card", "Go. [[chk:approval-long]]", { wait: false, mode: "approval-required" }); await asked(bare); on("hold-thread", "no-cards", "hold-byid"); await anew(); await open(page, bare);
  const shown = await until(async () => (await btn("Decline").count()) > 0); await cap(page, "339-no-card"); const early = await btn("Approve").count(); off("no-cards", "hold-byid"); const filled = await until(async () => (await btn("Approve").count()) > 0, 30_000); await cap(page, "339-no-card-filled");
  check("339 web: an approval first seen without its text offers only decline or cancel, then fills in without a tap", shown && early === 0 && filled && /TAIL-OF-THE-TEXT/.test(await text()), { shown, early, filled });
  await A.interrupt(bare).catch(() => {});
  // A child thread whose approval cannot be listed.
  off("hold-thread"); const parent = await launch("The parent", "Go. [[chk:delegate]]", { wait: false, mode: "approval-required" });
  let child: any; await until(async () => { const answer = await (await fetch(`${A.origin}/api/orchestration/shell`, { headers: A.headers() })).json() as any; child = answer.threads.find((t: any) => t.title === "Build helper"); return child !== undefined && (await pendingOf(child.id)).length > 0; }, 60_000);
  if (!child) throw new Error(`No child: ${JSON.stringify((await A.view(parent)).messages.at(-1)?.text)?.slice(0, 300)}`);
  on("fail-list"); await anew(); await open(page, parent); await page.reload(); const line = await sees(RETRY, 90_000); await cap(page, "339-child-failed"); const named = /Build helper/.test(await text());
  check("339 web: with a child's listing made to fail the parent names the child and shows the retry line", line && named, { line, named });
  off("fail-list"); if (line) await btn(RETRY).first().click(); const loaded = await until(async () => (await btn("Approve").count()) > 0, 30_000); await cap(page, "339-child-loaded"); check("339 web: pressing it loads the child's approval and the line goes", loaded && !RETRY.test(await text()), { loaded }); await btn("Decline").first().click().catch(() => {});
  // A second request whose own read fails, beside a question that has loaded.
  on("hold-thread"); const pair = await launch("Two of them", "Go. [[chk:later]]", { wait: false }); await asked(pair); await anew(); await open(page, pair); await sees(/Which option should I use/); on("fail-byid", "fail-list"); A.letGo("later"); await asked(pair, A, 2); await sees(RETRY, 60_000); await sleep(8000); await cap(page, "339-question-stays"); check("339 web: a loaded question stays, with the retry line, when the read for a second request fails", /Which option should I use/.test(await text()) && RETRY.test(await text()), { question: /Which option should I use/.test(await text()), retry: RETRY.test(await text()) }); off("fail-byid", "fail-list", "hold-thread"); await A.interrupt(pair).catch(() => {});
});
await section("339 model picked before sync", async () => {
  const id = await launch("Answered on another model", "Go. [[chk:question]]", { wait: false }); await asked(id);
  // Only Muse asks without waiting. The stored question is written the way Muse's is, and outlives its turn.
  const TABLES = ["orchestration_v2_projection_runtime_requests", "orchestration_v2_projection_turn_items"];
  const kept = A.db((db) => TABLES.map((table) => db.prepare(`SELECT rowid, * FROM ${table} WHERE thread_id = ?`).all(id).filter((row: any) => table.endsWith("requests") || JSON.parse(row.payload_json).type === "user_input_request"))) as any[][];
  for (const row of kept[0]!) row.payload_json = JSON.stringify({ ...JSON.parse(row.payload_json), blocking: false, responseCapability: { type: "message" } });
  await A.interrupt(id).catch((error) => console.log("INTERRUPT", String(error).slice(0, 200))); await sleep(4000);
  A.db((db) => TABLES.forEach((table, index) => { for (const { rowid, ...row } of kept[index]!) { const names = Object.keys(row); db.prepare(`UPDATE ${table} SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE rowid = ?`).run(...names.map((name) => row[name]), rowid); } }));
  await sleep(1000); const left = await pendingOf(id); console.log("STILL OPEN", left.length, JSON.stringify(await A.runs(id)));
  if (left.length === 0) return check("339 web: a model picked before the thread syncs is the one the answer runs with", false, "could not be set up: the question ended with its turn, as only Muse leaves one open");
  const picker = async () => { await page.locator("button", { hasText: "eval/scripted" }).last().click(); await sleep(1500); };
  const locked = () => page.getByRole("button", { name: /^Second Bot is unavailable in this thread/ }).count();
  on("hold-thread"); await anew(); await open(page, id); await sees(/Which option should I use/); await picker(); const before = { loading: LOADING.test(await text()), locked: await locked() }; await cap(page, "339-picker-before-sync"); await page.keyboard.press("Escape");
  off("hold-thread"); await until(async () => !LOADING.test(await text())); await sleep(2000); await picker(); const after = { loading: LOADING.test(await text()), locked: await locked() }; await cap(page, "339-picker-after-sync");
  check("339 web: another provider can be picked before the thread syncs as it can after", before.loading && before.locked === 0 && after.locked === 0, { before, after });
  await page.getByRole("button", { name: "Second Bot", exact: true }).first().click(); await sleep(1200); await page.getByRole("option", { name: /Second Bot/ }).last().click(); await sleep(1500); await page.keyboard.press("Escape"); await cap(page, "339-other-provider-picked");
  on("hold-thread"); const cleared = await page.evaluate(async () => { let count = 0; for (const { name } of await indexedDB.databases()) await new Promise<void>((done) => { const request = indexedDB.open(name!); request.onsuccess = () => { const db = request.result; if (!db.objectStoreNames.contains("thread")) { db.close(); return done(); } const change = db.transaction("thread", "readwrite"); change.objectStore("thread").clear(); change.oncomplete = () => { count += 1; db.close(); done(); }; }; request.onerror = () => done(); }); return count; });
  await page.reload(); await sees(/Which option should I use/); await sleep(1500); const unsynced = LOADING.test(await text()); await cap(page, "339-picked-then-reloaded");
  await page.getByText("First", { exact: true }).last().click(); await sleep(800); if ((await A.view(id)).runs.length < 2) await btn(/^Submit/).last().click({ timeout: 5000 }).catch(() => {}); await until(async () => (await A.view(id)).runs.length > 1); await cap(page, "339-answered-on-other-provider");
  const runs = (await A.view(id)).runs.map((run: any) => [run.status, run.providerInstanceId, run.modelSelection]); check("339 web: an answer given before the thread syncs runs on the provider picked earlier", unsynced && runs.length > 1 && runs.at(-1)![1] === "evalbot_two", { cleared, unsynced, runs });
});
await section("339 stock server", async () => {
  const S = await new Server("stock", { program: [process.env.STOCK!] }).create(); const mine = await client(); const old = page; page = mine; await addMachine(page, S, base(A));
  const secret = await launch("An old secret card", "Go. [[chk:secret-old]]", { wait: false }, S); const mixed = await launch("A question and a later card", "Go. [[chk:mixed]]", { wait: false }, S); const link = await launch("A link card written past", "Go. [[chk:linked]]", {}, S);
  await sleep(9000); S.db((db) => { for (const table of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%runtime_requests'").all() as any[]) db.prepare(`UPDATE ${table.name} SET payload_json = json_set(payload_json, '$.blocking', json('false')) WHERE thread_id = ?`).run(mixed); });
  await S.turn(link, "Never mind, go on. [[eval:reply]]");
  for (const id of [secret, mixed, link]) { const view = await S.view(id); console.log("STOCK", titles.get(id), JSON.stringify(view.turnItems.filter((i: any) => /request/.test(i.type)).map((i: any) => [i.type, i.status])), view.turnItems.length); await S.holdSync(id); }
  await page.close(); page = await client(); await addMachine(page, S, base(A));
  await open(page, secret, S); const line = await sees(RETRY, 60_000); await cap(page, "339-stock-secret"); check("339 web, stock server: a secret card older than the newest page shows the retry line before sync", line, { loading: LOADING.test(await text()) });
  await open(page, mixed, S); const question = await sees(/Which option should I use/, 40_000); const both = await sees(RETRY, 20_000); await cap(page, "339-stock-mixed"); check("339 web, stock server: an open question shows beside the retry line for the later card", question && both, { question, both });
  await open(page, link, S); await sleep(15_000); await cap(page, "339-stock-link"); const now = await text(); check("339 web, stock server: a link card the person has written past shows nothing", !RETRY.test(now) && !/To run the build there/.test(now), { retry: RETRY.test(now), card: /To run the build there/.test(now) });
  page = old;
});
}
// ---------------------------------------------------------------- 300
await section(`300 queue line ${KIND}`, async () => {
  const LINE = /Position \d · [^\n]*/g;
  const queue = async (title: string, server: Server) => { const id = await launch(title, "First question. [[eval:reply]]", {}, server); await server.send(id, `Second question. [[eval:hold:${id.slice(0, 8)}]]`); await server.running(id); await server.send(id, "Add a test for the parser"); await server.send(id, "Then update the README"); await sleep(1500); return id; };
  const busy = await queue("Busy with a queue", A); await anew(); await open(page, busy); await sees(/Then update the README/); await sleep(2500); await cap(page, "300-active"); let lines = (await text()).match(LINE) ?? [];
  check(`300 ${KIND}: queued messages show their position and what they wait for`, lines.length === 2 && lines.every((line) => /Waiting for the current turn/.test(line)), lines);
  await A.interrupt(busy, { holdQueue: true }); await sees(/Held after Stop/, 20_000); await sleep(1500); await cap(page, "300-stopped"); lines = (await text()).match(LINE) ?? []; check(`300 ${KIND}: after Stop they say so`, lines.length > 0 && lines.every((line) => /Held after Stop/.test(line)), lines);
  const S = await new Server("stock-queue", { program: [process.env.STOCK!] }).create(); const plain = await queue("On a stock server", S);
  if (desktop) { await page.evaluate(() => { location.hash = "#/settings/connections"; }); await sleep(2500); await addMachine(page, S, ""); } else await addMachine(page, S, base(A));
  await open(page, plain, S); await sees(/Then update the README/); await sleep(2500); await cap(page, "300-stock"); const now = await text(); check(`300 ${KIND}: against stock T3 Code the queued messages show and nothing new is claimed`, /Then update the README/.test(now) && !/Position \d ·/.test(now), now.match(LINE) ?? []);
});
// ---------------------------------------------------------------- 405
if (!desktop) await section("405 provisional row", async () => {
  const make = async (title: string, mark: string, last = "[[eval:stream:200:0]]") => { const id = await launch(title, `OLDER-${mark} question [[eval:stream:200:0]]`); for (let n = 2; n < 5; n++) await A.turn(id, `Question ${n} [[eval:stream:200:0]]`); if (last) await A.turn(id, `Question 5 ${last}`); return id; };
  const place = async (name: string, id: string, mark: string) => {
    await A.holdThread(id); await anew(); await open(page, id); await sleep(3500); const held = await boxOf(mark); const loading = LOADING.test(await text()); await cap(page, `405-${name}-held`); await A.release(id); await until(async () => !LOADING.test(await text()), 30_000); await sleep(4000); const after = await boxOf(mark); await cap(page, `405-${name}-loaded`);
    if (process.env.SHOTS_ONLY) return console.log("BEFORE", name, JSON.stringify({ held, after, loading }));
    check(`405 web ${name}: the newest message shows while the thread loads, keeps its place and shows once`, held.count === 1 && after.count === 1 && Math.abs(after.bottom! - held.bottom!) <= 4, { held, after, loading });
  };
  const tail = async (id: string) => (await A.view(id)).messages.filter((m: any) => m.text.trim()).at(-1).text.trim().split(/\n+/).at(-1).slice(-60) as string;
  const plain = await make("A plain reply", "PLAIN"); await place("plain", plain, await tail(plain));
  if (process.env.SHOTS_ONLY) return;
  const tools = await make("Tool calls below", "TOOLS", ""); await A.send(tools, "MARK-TOOLS read all of it [[chk:reads]]"); await A.running(tools); await sleep(3000); await place("tool calls", tools, "MARK-TOOLS"); A.letGo("reads");
  const stream = await make("Reply being written", "FLOW", ""); await A.send(stream, "MARK-STREAM explain [[eval:stream:4000:100]]"); await A.running(stream); await sleep(5000); await place("streaming", stream, "MARK-STREAM"); await A.interrupt(stream).catch(() => {});
  const card = await make("A card below", "CARD", ""); await A.send(card, "MARK-CARD which one [[chk:question]]"); await asked(card); await place("card", card, "MARK-CARD");
  // A message still shown as sent, above the list's newer reply.
  await A.hold("any", "subscribeThread|/api/orchestration/threads/"); await page.goto(`${base(A)}/`); await sleep(4000); await page.getByRole("textbox").last().fill("SENT-ONCE say hello [[eval:stream:12:0]]"); await btn("Submit message").click(); await sleep(9000); const sent = await page.locator('[data-message-role="user"]').filter({ hasText: "SENT-ONCE" }).count(); await cap(page, "405-sent-held"); await A.release("any"); await sleep(6000); const loaded = await page.locator('[data-message-role="user"]').filter({ hasText: "SENT-ONCE" }).count(); await cap(page, "405-sent-loaded");
  check("405 web: a message still shown as sent is not repeated by the provisional row", sent === 1 && loaded === 1, { sent, loaded });
});
// ---------------------------------------------------------------- 419
if (!desktop) await section("419 load order", async () => {
  const id = await launch("Opened first", "OLDER-FIRST [[eval:stream:120:0]]"); await A.turn(id, "Newest of it [[eval:stream:60:0]]"); const own = await client(); const old = page; page = own; await page.goto("about:blank"); await launch("Second in the list", "Hi [[eval:reply]]");
  await A.link("delay?ms=1500"); const since = Date.now(); await page.goto(`${base(A)}/${A.environmentId}/${id}`, { waitUntil: "commit" }); const times: Record<string, number> = {};
  await until(async () => { const now = await text().catch(() => ""); if (/OLDER-FIRST/.test(now)) times.thread ??= Date.now() - since; if (/Second in the list/.test(now)) times.list ??= Date.now() - since; if (times.thread && !times.shot) { times.shot = 1; await cap(page, "419-thread-first"); } return times.thread !== undefined && times.list !== undefined; }, 90_000, 100); await cap(page, "419-list");
  const requests = A.requests(since).filter(({ what }) => /subscribeThread|subscribeShell|HTTP GET \/api\/orchestration/.test(what)).map(({ what, at }) => `${at - since}ms ${what.replace(id, "<thread>").slice(0, 90)}`);
  check("419 web: on a slow link the open thread is asked for before the list, shows, and the list fills in", times.thread !== undefined && times.list !== undefined && requests.findIndex((line) => /<thread>/.test(line)) <= requests.findIndex((line) => /[sS]hell/.test(line)), { times, requests: requests.slice(0, 6) }); await A.link("delay?ms=0"); page = old;
});
if (!desktop) await section("419 a machine that keeps its list back", async () => {
  const B = await new Server("b").create(); const own = await client(); const old = page; page = own; await B.hold("list", "subscribeShell|/api/orchestration/shell"); await addMachine(page, B, base(A));
  const visit = async (name: string, path: string, ready: () => Promise<boolean>) => { const since = Date.now(); await page.goto(`${base(A)}${path}`); const done = await until(ready, 45_000); const seconds = Math.round((Date.now() - since) / 100) / 10; await cap(page, `419-${name}`); const held = B.requests(since).filter((entry) => entry.held).length; check(`419 web: the ${name.replaceAll("-", " ")} goes on although a connected machine owes its list`, done && held > 0, { seconds, held, url: new URL(page.url()).pathname.replace(/[0-9a-f-]{36}/g, "<id>") }); };
  await visit("start-page", "/", async () => /\/draft\//.test(page.url()));
  await visit("pull-request-list", "/pull-requests", async () => { const now = await text(); return !/Loading pull requests|Loading…/.test(now) && /pull request/i.test(now); });
  await visit("prompt-link", `/new?prompt=${encodeURIComponent("Fix the build PROMPT-LINK")}&repo=${encodeURIComponent("example/acme-app")}`, async () => /PROMPT-LINK/.test(await page.getByRole("textbox").last().innerText().catch(() => "")));
  await B.release("list"); page = old;
  // Setup: a person who has not been through it, on a machine with nothing in it.
  const E = await new Server("empty", { bare: true }).create(); const fresh = await client(E); page = fresh; await sleep(4000); await cap(page, "419-setup-control"); const keys = await page.evaluate(() => Object.entries(localStorage).filter(([, value]) => /onboardingCompletedAt/.test(value)).map(([key, value]) => [key, /"onboardingCompletedAt":(null|"[^"]*"|\d+)/.exec(value)?.[1] ?? "absent"])); console.log("SETUP control", new URL(page.url()).pathname, JSON.stringify(keys));
  const linked = await client(E); page = linked; await B.hold("list", "subscribeShell|/api/orchestration/shell"); await addMachine(page, B, base(E)).catch((error) => console.log("SETUP add", String(error).slice(0, 200))); await page.evaluate(() => { for (const [key, value] of Object.entries(localStorage)) if (/onboardingCompletedAt/.test(value)) localStorage.setItem(key, value.replace(/"onboardingCompletedAt":("[^"]*"|\d+)/, '"onboardingCompletedAt":null')); }); const since = Date.now(); await page.goto(`${base(E)}/`); const went = await until(async () => (await text()).trim().length > 40, 45_000); const seconds = Math.round((Date.now() - since) / 100) / 10; await sleep(6000); await cap(page, "419-setup-held");
  const state = await page.evaluate(() => Object.values(localStorage).map((value) => /"onboardingCompletedAt":(null|"[^"]*"|\d+)/.exec(value)?.[1]).filter(Boolean)); check("419 web: first-run setup goes on without the silent machine and is not marked complete", went && !state.some((value) => value !== "null"), { seconds, state, path: new URL(page.url()).pathname.replace(/[0-9a-f-]{36}/g, "<id>") }); await B.release("list"); page = old;
});
// ---------------------------------------------------------------- 446
if (!desktop) await section("446 notices", async () => {
  const B = await new Server("b2").create(); const statuses = async (id: string) => (await A.view(id)).runs.map((r: any) => `${r.status}@${r.providerInstanceId}`);
  if (!process.env.SHOTS_ONLY) console.log("LINKED", await A.rpc("peerLinks.link", { url: B.origin, pairingCode: B.pairingUrl(B.origin).split("=").at(-1), access: "full-access" }).then((made) => made.environmentId === B.environmentId, (error) => String(error).slice(0, 300)));
  const own = await client(); const old = page; page = own; if (!process.env.SHOTS_ONLY) await addMachine(page, B, base(A));
  const start = (title: string, script: string) => launch(title, `Look at the parser. [[chk:${script}]]`, { wait: false });
  const quiet = await start("A quiet turn", "quiet"), command = await start("A long command", "long-command"), sw = await start("Switch it", "quiet"), move = await start("Move it", "quiet"), lost = await start("Fails after the Stop", "quiet"); await sleep(5000); A.put("hang-session"); const unstarted = await start("Never starts", "quiet");
  await until(async () => (await Promise.all([quiet, command, sw, move, lost, unstarted].map(async (id) => (await A.view(id)).runs.at(-1).liveness))).every(Boolean), 200_000);
  for (const [id, name, title, more] of [[quiet, "quiet", /The agent has been quiet since/, /Last seen: a reply/], [command, "long-command", /Still running: .*soak-test/, /Nothing else was reported since/], [unstarted, "not-started", /The agent has not started since/, /did not open a session|did not confirm/]] as const) { await open(page, id); const shown = await sees(title, 20_000); await cap(page, `446-${name}`); if (process.env.SHOTS_ONLY) continue; check(`446 web: the ${name} notice shows`, shown && more.test(await text()), (await text()).split("\n").filter((line) => /since|Last seen|session|Nothing else|Still/.test(line)).slice(0, 4)); }
  if (process.env.SHOTS_ONLY) { page = old; return; }
  const rows = (await page.locator("li[data-thread-item]").allInnerTexts()).map((row) => row.replace(/\n+/g, " | ").slice(0, 100)); check("446 web: the rows say Quiet and Not started", rows.some((row) => /Quiet/.test(row)) && rows.some((row) => /Not started/.test(row)) && !rows.some((row) => /long command.*(Quiet|Not started)/.test(row)), rows);
  await btn("Retry").click(); check("446 web: Retry stops the turn and starts it again", await until(async () => (await statuses(unstarted)).length === 2, 45_000), await statuses(unstarted)); A.take("hang-session");
  await open(page, sw); await btn("Switch provider").click(); await cap(page, "446-switch"); await page.getByRole("menuitem", { name: "Second Bot" }).click(); check("446 web: Switch provider goes on with the other one", await until(async () => /evalbot_two/.test((await statuses(sw)).at(-1)!), 45_000), await statuses(sw)); await cap(page, "446-switched");
  await open(page, move); await btn("Stop and move").click(); await sleep(3000); await cap(page, "446-move"); const before = (await statuses(move)).at(-1)!; const dialog = page.getByRole("dialog").last(); const told = /stopped once you choose/.test(await dialog.innerText()); const pick = dialog.getByRole("button", { name: /Machine B2/ }).or(dialog.getByRole("option", { name: /Machine B2/ })).or(dialog.getByRole("radio", { name: /Machine B2/ })); await pick.first().click(); await sleep(1500); await cap(page, "446-move-picked"); const go = dialog.getByRole("button", { name: /^(Move|Add project and move|Continue|Stop and move)/ }); if (await go.count()) await go.last().click(); const arrived = await until(async () => /Move it/.test(await (await fetch(`${B.origin}/api/orchestration/shell`, { headers: B.headers() })).text()), 60_000); await cap(page, "446-moved");
  check("446 web: Stop and move stops the turn only once a machine is picked, and the thread moves", told && before.startsWith("running") && arrived && !(await statuses(move)).at(-1)!.startsWith("running"), { told, before, arrived, after: await statuses(move) });
  await open(page, lost); await sees(/has been quiet since/); on("fail-dispatch"); await btn("Stop and continue").click(); const toast = await sees(/Could not continue the thread/, 45_000); await cap(page, "446-failed"); off("fail-dispatch"); check("446 web: a Retry that fails after the Stop says so", toast, await statuses(lost));
  page = old;
});
void main; void DIST; await browser?.close(); electron?.kill();
finish(OUT);
