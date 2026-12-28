import { chromium, type Page } from "playwright-core";
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
import { BASE, ROOT, SEED, pairingUrl, pending, runLine, sleep, startServer, state, stopServer, until } from "./tmp-202-lib.ts";
const { port, environmentId, threads: T, projects: _P } = JSON.parse(FS.readFileSync(SEED, "utf8"));
const OUT = Path.join(ROOT, process.env.OUTNAME!); FS.rmSync(OUT, { recursive: true, force: true }); FS.mkdirSync(OUT, { recursive: true });
const before = process.env.OUTNAME!.endsWith("web-before");
FS.rmSync(BASE, { recursive: true, force: true });
FS.cpSync(`${BASE}.seed`, BASE, { recursive: true, verbatimSymlinks: true });
const origin = `http://127.0.0.1:${port}`;
const results: any[] = [];
const check = (name: string, ok: boolean, detail: unknown = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name} | ${typeof detail === "string" ? detail : JSON.stringify(detail)}`); };
let n = 0;
const cap = async (p: Page, name: string) => { const f = Path.join(OUT, `${String(++n).padStart(2, "0")}-${name}`); await p.screenshot({ path: `${f}.png` }); const text = await p.locator("body").ariaSnapshot(); FS.writeFileSync(`${f}.txt`, text); return text; };
const desktop = process.env.DESKTOP !== undefined;
let electron: CP.ChildProcess | undefined;
const launchDesktop = async () => {
  electron = CP.spawn(process.env.DESKTOP!, [Path.resolve("apps/desktop"), "--no-sandbox", "--remote-debugging-port=0", "--lang=en-US"], { stdio: ["ignore", "inherit", "pipe"], env: { ...process.env, XDG_CONFIG_HOME: Path.join(ROOT, "xdg/config"), XDG_DATA_HOME: Path.join(ROOT, "xdg/data"), T3CODE_HOME: BASE, T3CODE_TELEMETRY_ENABLED: "false", T3CODE_DISABLE_AUTO_UPDATE: "true" } });
  const log = FS.createWriteStream(Path.join(OUT, "electron.log"));
  const endpoint = await new Promise<string>((done, fail) => { let seen = ""; const timer = setTimeout(() => fail(new Error("DevTools did not open")), 90000); electron!.stderr!.on("data", (chunk) => { log.write(chunk); seen += chunk; const found = /DevTools listening on (ws:\/\/\S+)/.exec(seen); if (found) { clearTimeout(timer); done(found[1]!); } }); electron!.once("exit", (code) => fail(new Error(`The app left with ${code}`))); });
  return chromium.connectOverCDP(endpoint, { timeout: 60000 });
};
const browser = desktop ? await launchDesktop() : await chromium.launch({ headless: true, executablePath: process.env.CHROME!, args: ["--lang=en-US"] });
const context = desktop ? browser.contexts()[0]! : await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "en-US" });
const page = desktop ? (context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 60000 }))) : await context.newPage(); page.on("pageerror", (e) => console.log("PAGEERROR", String(e).slice(0, 300)));
const section = async (name: string, body: () => Promise<void>) => {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  console.log(`##### ${name}`);
  try { await body(); } catch (e) { check(`${name}: ran to its end`, false, String(e).slice(0, 400)); await cap(page, `error-${name.replace(/\W+/g, "-")}`).catch(() => ""); }
};
// The desktop app keeps its route in the hash and loads no page for a new one.
const go = async (route: string) => { if (!desktop) return void (await page.goto(`${origin}${route}`)); await page.evaluate((next) => { location.hash = `#${next}`; }, route); await sleep(1000); };
const route = () => { const at = new URL(page.url()); return desktop ? new URL(at.hash.slice(1) || "/", "http://desktop") : at; };
const open = async (id: string) => { await go(`/${environmentId}/${id}`); await page.locator('[contenteditable="true"]:visible, button[aria-label="Expand composer"]:visible, :text("Which option should I use"):visible').last().waitFor({ timeout: 45000 }); await page.waitForFunction(() => !/is reconnecting|Saved copy/.test(document.body.innerText), undefined, { timeout: 45000 }); await sleep(2000); };
const btn = (name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
if (desktop) { await page.locator("[data-thread-item]").first().waitFor({ timeout: 120000 }); console.log("DESKTOP", page.url()); await sleep(3000); } else { await startServer(port);
await page.goto(pairingUrl(port)); await page.waitForURL((u) => !u.pathname.startsWith("/pair"), { timeout: 60000 }).catch(() => {}); await sleep(3000); }
const same = (a: string[], b: string[]) => a.join() === b.join();
const pick = async () => { await page.getByText("First", { exact: true }).last().click(); await sleep(800); /* One choice is sent by picking it. */ };
const asked = async (id: string, runs: string[], requests: string[]) => { const ok = await until(() => same(runLine(id), runs) && same(pending(id), requests)); await sleep(2500); return ok; };
for (const [key, id] of Object.entries(T)) console.log("RESTARTED", key, JSON.stringify(state(id as string)));
await section("approval", async () => {
  const ok = await asked(T.approval, ["cancelled", "running"], ["approval pending live"]);
  await open(T.approval); await cap(page, "approval-asked-again");
  check("approval: the turn continued and asks again, once", ok && (await btn("Approve").count()) === 1, state(T.approval));
  await btn("Approve").click({ timeout: 8000 }); const done = await until(() => same(runLine(T.approval), ["cancelled", "completed"])); await sleep(1500); await cap(page, "approval-done");
  check("approval: approving the new request finishes the turn", done, state(T.approval)); });
await section("question", async () => {
  const ok = await asked(T.question, ["cancelled"], ["question pending message"]);
  await open(T.question); const seen = await cap(page, "question-kept");
  check("question: open once, and nothing runs", ok && /Which option should I use/.test(seen), state(T.question));
  check("question: no Resume while it is open", (await btn("Resume thread").count()) === 0);
  await pick(); const done = await until(() => same(runLine(T.question), ["cancelled", "completed"]) && pending(T.question).length === 0); await sleep(1500); await cap(page, "question-answered");
  check("question: the answer starts one run that finishes", done, state(T.question)); });
await section("both", async () => {
  const ok = await asked(T.both, ["cancelled", "running"], ["approval pending live", "question pending message"]);
  await open(T.both); await cap(page, "both-asked-again");
  check("both: the turn continued, asks for the approval, and the question is open once", ok, state(T.both));
  await btn("Approve").click({ timeout: 8000 }); const done = await until(() => same(runLine(T.both), ["cancelled", "completed"])); await sleep(2500); await cap(page, "both-approved");
  check("both: the question stays open after the turn", done && same(pending(T.both), ["question pending message"]), state(T.both));
  await pick(); const answered = await until(() => same(runLine(T.both), ["cancelled", "completed", "completed"]) && pending(T.both).length === 0); await sleep(1500); await cap(page, "both-answered");
  check("both: the answer then runs once", answered, state(T.both)); });
await section("continuing off", async () => {
  await open(T.offApproval); const seen = await cap(page, "off-approval");
  check("off: nothing continued, the thread says it was cut and offers Resume", same(runLine(T.offApproval), ["cancelled"]) && /server (shut down|restarted)/i.test(seen) && (await btn("Resume thread").count()) === 1, state(T.offApproval));
  await btn("Resume thread").click({ timeout: 8000 }); const again = await until(() => same(runLine(T.offApproval), ["cancelled", "running"]) && same(pending(T.offApproval), ["approval pending live"])); await sleep(2500); await cap(page, "off-resumed");
  check("off: Resume goes on with the turn, which asks again", again && (await btn("Resume thread").count()) === 0, state(T.offApproval));
  await btn("Approve").click({ timeout: 8000 }); check("off: approving it finishes the turn", await until(() => same(runLine(T.offApproval), ["cancelled", "completed"])), state(T.offApproval)); });
await section("continuing off, question", async () => {
  await open(T.offQuestion); const seen = await cap(page, "off-question");
  check("off: the question stays open, without Resume beside it", same(pending(T.offQuestion), ["question pending message"]) && /Which option should I use/.test(seen) && (await btn("Resume thread").count()) === 0, state(T.offQuestion)); });
FS.writeFileSync(Path.join(OUT, "results.json"), JSON.stringify(results, null, 2));
if (electron) { const left = new Promise((done) => electron!.once("exit", done)); electron.kill("SIGTERM"); await Promise.race([left, sleep(10000)]); electron.kill("SIGKILL"); await Promise.race([browser.close().catch(() => {}), sleep(5000)]); } else { await browser.close(); await stopServer(); } console.log(`${results.filter((r) => r.ok).length} passed, ${results.filter((r) => !r.ok).length} failed`); process.exit(0);
