import { chromium, type BrowserContext, type Page } from "playwright-core";
import * as FS from "node:fs";
import * as Path from "node:path";
import { BASE, OUT, SEED, ROOT, db, pairingUrl, payload, shell, sleep, startServer, stopServer } from "./tmp-359-lib.ts";
const seeded = JSON.parse(FS.readFileSync(SEED, "utf8"));
const { port, environmentId, threads: T, projects: P } = seeded;
const origin = `http://127.0.0.1:${port}`;
FS.rmSync(BASE, { recursive: true, force: true });
FS.cpSync(`${BASE}.seed`, BASE, { recursive: true, verbatimSymlinks: true });
const results: any[] = [];
const check = (name: string, ok: boolean, detail: unknown = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name} | ${typeof detail === "string" ? detail : JSON.stringify(detail)}`); };
const section = async (name: string, page: Page, body: () => Promise<void>) => {
  console.log(`##### ${name}`);
  try { await body(); } catch (e) { check(`${name}: ran to its end`, false, String(e).slice(0, 500)); await cap(page, `error-${name}`).catch(() => {}); }
};
let n = 0;
const cap = async (page: Page, name: string) => {
  const f = Path.join(OUT, `${String(++n).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`);
  await page.screenshot({ path: `${f}.png` });
  const text = await page.locator("body").ariaSnapshot();
  FS.writeFileSync(`${f}.txt`, text);
  return text;
};
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME!, args: ["--lang=en-US"] });
const context = async (storage?: any) => {
  const c = await browser.newContext({ viewport: { width: 1680, height: 1000 }, locale: "en-US", ...(storage ? { storageState: storage } : {}) });
  await c.addInitScript(() => {});
  return c;
};
const pair = async (c: BrowserContext) => {
  const page = await c.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR", String(e).slice(0, 200)));
  await page.goto(pairingUrl(port));
  await page.waitForURL((u) => !u.pathname.startsWith("/pair"), { timeout: 60000 }).catch(() => {});
  await sleep(4000);
  return page;
};
const open = async (page: Page, id: string, text: RegExp) => {
  await page.goto(`${origin}/${environmentId}/${id}`);
  await page.getByText(text).first().waitFor({ timeout: 45000 });
  await sleep(2500);
};
const button = (page: Page, name: RegExp) => page.getByRole("button", { name });
const count = (page: Page, name: RegExp) => button(page, name).count();
const editor = async (page: Page) => page.locator("[data-open-favorite-editor]").evaluateAll((els) => els.map((e: any) => ({ label: e.getAttribute("aria-label") ?? e.textContent, disabled: e.disabled === true || e.getAttribute("aria-disabled") === "true" })));
const STANDIN = /unreadable-folder|\/dev\/null/;
const menuOf = async (page: Page, title: string) => {
  await page.getByText(title, { exact: true }).first().click({ button: "right" });
  await sleep(700);
  const items = await page.getByRole("menuitem").allInnerTexts();
  return items;
};
const run = async (phase: "intact" | "damaged", page: Page) => {
  const damaged = phase === "damaged";
  await section(`${phase} project list`, page, async () => {
    await page.goto(origin); await sleep(4000);
    const seen = await cap(page, `${phase}-home`);
    for (const p of ["acme-app", "lost-folder", "beside-app"]) check(`${phase}: ${p} is in the project list`, seen.includes(p));
    check(`${phase}: no stand-in path on the home page`, !STANDIN.test(seen));
  });
  for (const [key, title] of [["rootControl", "Root thread, intact"], ["folderQueue", "Folder unreadable, held queue"], ["wtControl", "Worktree thread, intact"], ["wtDamaged", "Worktree thread, folder unreadable"], ["modeControl", "Stopped run, intact"], ["modeDamaged", "Stopped run, modes unreadable"], ["lostThread", "Thread in the lost project"]] as const)
    await section(`${phase} ${key}`, page, async () => {
      await open(page, T[key]!, /First question/);
      const seen = await cap(page, `${phase}-${key}`);
      console.log("INFO", key, JSON.stringify({ resume: await count(page, /^Resume thread/), sendNow: await count(page, /Send now/), notice: /Some settings of this thread cannot be read/.test(seen), editors: await editor(page), standIn: STANDIN.test(seen) }));
    });
  for (const [key, title] of [["scratchControl", "No project, intact"], ["scratchFolder", "No project, folder unreadable"], ["scratchTools", "No project, tools unreadable"]] as const)
    await section(`${phase} menu ${key}`, page, async () => {
      await open(page, T[key]!, /First question/);
      const items = await menuOf(page, title);
      await cap(page, `${phase}-menu-${key}`);
      const has = items.some((i) => /Turn into project/.test(i));
      check(`${phase}: "Turn into project" ${damaged && key !== "scratchControl" ? "hidden" : "offered"} on ${key}`, items.length > 0 && has === !(damaged && key !== "scratchControl"), items);
      await page.keyboard.press("Escape");
    });
};
await startServer(port);
const first = await context();
const page = await pair(first);
await run("intact", page);
FS.writeFileSync(Path.join(ROOT, "storage.json"), JSON.stringify(await first.storageState()));
// Left open across the restart, so it holds the state from before the damage.
const stale = await first.newPage();
await open(stale, T.staleQueue, /First question/);
await stopServer();
db((d) => {
  const set = (id: string, f: string) => d.prepare("UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, ?, 7) WHERE thread_id = ?").run(`$.${f}`, id);
  for (const id of [T.folderQueue, T.staleQueue, T.wtDamaged, T.scratchFolder]) set(id, "worktreePath");
  set(T.scratchTools, "toolOverrides"); set(T.modeDamaged, "runtimeMode"); set(T.modeDamaged, "interactionMode");
  d.prepare("UPDATE orchestration_v2_projection_threads SET runtime_mode='unknown', interaction_mode='unknown' WHERE thread_id = ?").run(T.modeDamaged);
  d.prepare("UPDATE projection_projects SET workspace_root = ' ' WHERE project_id = ?").run(P.lost);
}, false);
await startServer(port);
const s = await shell(port);
console.log("SHELL", JSON.stringify({ projects: s.projects.map((p: any) => [p.title, p.workspaceRoot, p.unreadableFields]), threads: s.threads.map((t: any) => [t.title, t.unreadableFields, t.worktreePath]) }));
await section("stale page", stale, async () => {
  await sleep(8000);
  await cap(stale, "stale-before-press");
  const resume = button(stale, /^Resume thread/);
  check("stale page still offers Resume", (await resume.count()) > 0);
  await resume.first().click(); await sleep(4000);
  const seen = await cap(stale, "stale-after-press");
  check("stale page: refusal in plain words, no field name", /cannot be read/i.test(seen) && !/worktreePath|unreadableFields/.test(seen), seen.split("\n").filter((l) => /cannot be read|settings/i.test(l)));
});
await stale.close();
const second = await context();
const fresh = await pair(second);
await run("damaged", fresh);
FS.writeFileSync(Path.join(OUT, "results.json"), JSON.stringify(results, null, 2));
await browser.close();
await stopServer();
process.exit(0);
