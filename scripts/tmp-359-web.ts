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
const toolbar = async (page: Page) => {
  const found: any[] = [];
  const items = page.locator("[data-composer-context-control]");
  for (let i = 0; i < (await items.count()); i++) {
    const item = items.nth(i);
    if (!(await item.isVisible())) continue;
    const entry: any = { text: (await item.innerText()).trim(), label: await item.getAttribute("aria-label"), tips: [] };
    for (const target of [item, item.locator("svg").first()]) {
      if ((await target.count()) === 0) continue;
      await page.mouse.move(5, 5); await sleep(300);
      await target.hover({ timeout: 3000, force: true }).catch(() => {}); await sleep(900);
      const tips = await page.locator('[data-slot="tooltip-popup"]').allInnerTexts();
      entry.tips.push(...tips);
    }
    await item.click({ button: "right", timeout: 3000, force: true }).catch(() => {}); await sleep(500);
    entry.menu = await page.getByRole("menuitem").allInnerTexts();
    await page.keyboard.press("Escape"); await sleep(200);
    found.push(entry);
  }
  await page.mouse.move(5, 5);
  return found;
};
const filePanel = (page: Page, ids: string[]) => page.evaluate(([env, ids]) => {
  const key = "t3code:right-panel-state:v2";
  const saved = JSON.parse(localStorage.getItem(key) ?? '{"state":{"byThreadKey":{},"threadPanelVisibilityByThreadKey":{}},"version":17}');
  for (const id of ids as string[]) saved.state.byThreadKey[`${env}:${id}`] = { isOpen: true, activeSurfaceId: "file:README.md", surfaces: [{ id: "file:README.md", kind: "file", relativePath: "README.md", revealLine: null, revealRequestId: 0 }] };
  localStorage.setItem(key, JSON.stringify(saved));
}, [environmentId, ids] as const);
const previousWorktree = async (page: Page, phase: string, expected: string) =>
  section(`${phase} previous worktree`, page, async () => {
    await open(page, T.rootControl, /First question/);
    await page.keyboard.press("Control+k"); await sleep(1200);
    await page.keyboard.type("New thread in acme-app"); await sleep(1500);
    await cap(page, `${phase}-palette`);
    await page.getByRole("option", { name: /New thread in\s+.?acme-app/ }).first().click(); await sleep(3500);
    await cap(page, `${phase}-draft`);
    const control = page.locator('[data-composer-shortcut~="composer.workspace"]').first();
    await control.click(); await sleep(1000);
    const seen = await cap(page, `${phase}-draft-workspace-menu`);
    const line = seen.split("\n").filter((l) => /worktree/i.test(l));
    check(`${phase}: Previous worktree offers ${expected}`, line.some((l) => l.includes(expected)) && !STANDIN.test(seen), line);
    await page.keyboard.press("Escape");
  });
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

const facts = async (page: Page) => ({ resume: await count(page, /^Resume thread/), sendNow: await count(page, /Send now/) });
const modes = (id: string) => { const p = payload(id); return { runtimeMode: p.runtimeMode, interactionMode: p.interactionMode }; };
const runsOf = (id: string) => db((d) => (d.prepare("SELECT payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ?").all(id) as any[]).map((r) => { const v = JSON.parse(r.payload_json); return `${v.status}${v.queueHeld ? " held" : ""}`; }));
await startServer(port);
const first = await context();
const page = await pair(first);
await run("intact", page);
for (const key of ["rootControl", "wtControl", "folderQueue", "wtDamaged"]) await section(`intact workspace ${key}`, page, async () => { await open(page, T[key]!, /First question/); console.log("WORKSPACE intact", key, JSON.stringify(await toolbar(page))); });
await previousWorktree(page, "intact", "lost-worktree");
await section("intact file preview", page, async () => {
  await filePanel(page, [T.wtControl, T.wtDamaged]);
  for (const key of ["wtControl", "wtDamaged"]) {
    await open(page, T[key]!, /First question/); await sleep(2500); await cap(page, `intact-file-${key}`);
    const b = button(page, /Open file in preferred editor/).first();
    check(`intact: the file preview's editor button is enabled on ${key}`, (await b.count()) > 0 && (await b.isEnabled()), await b.count());
  }
});
const stale = await first.newPage();
await section("open the page that stays", stale, () => open(stale, T.staleQueue, /First question/));
await stopServer();
db((d) => {
  const set = (id: string, f: string) => d.prepare("UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, ?, 7) WHERE thread_id = ?").run(`$.${f}`, id);
  for (const id of [T.folderQueue, T.staleQueue, T.wtDamaged, T.scratchFolder]) set(id, "worktreePath");
  set(T.scratchTools, "toolOverrides"); set(T.modeDamaged, "runtimeMode"); set(T.modeDamaged, "interactionMode");
  d.prepare("UPDATE orchestration_v2_projection_threads SET runtime_mode='unknown', interaction_mode='unknown' WHERE thread_id = ?").run(T.modeDamaged);
  d.prepare("UPDATE projection_projects SET workspace_root = ' ' WHERE project_id = ?").run(P.lost);
  // The scripted agent says that it cannot resume its own session, which hides Resume on a stopped run. This says nothing about it.
  for (const id of [T.modeControl, T.modeDamaged]) {
    const n = d.prepare("UPDATE orchestration_v2_projection_provider_sessions SET payload_json = json_remove(payload_json, '$.capabilities.turns.supportsNativeResume') WHERE thread_id = ?1 OR provider_session_id IN (SELECT json_extract(payload_json, '$.providerSessionId') FROM orchestration_v2_projection_provider_threads WHERE json_extract(payload_json, '$.appThreadId') = ?1 OR json_extract(payload_json, '$.threadId') = ?1)").run(id).changes;
    console.log("SESSIONS", n);
  }
}, false);
await startServer(port);
const s = await shell(port);
for (const p of s.projects) console.log("PROJECT", JSON.stringify([p.title, p.workspaceRoot, p.unreadableFields]));
for (const t of s.threads) console.log("THREAD", JSON.stringify([t.title, t.unreadableFields, t.worktreePath, t.branch]));
await section("stale page", stale, async () => {
  await sleep(6000);
  await cap(stale, "stale-before-press");
  console.log("INFO stale before", JSON.stringify(await facts(stale)));
  await button(stale, /^Resume thread/).first().click({ timeout: 8000 }); await sleep(4000);
  const seen = await cap(stale, "stale-after-press");
  check("stale page: the refusal names no internal field", /cannot be read/i.test(seen) && !/worktreePath|unreadableFields/.test(seen), seen.split("\n").filter((l) => /cannot be read|settings|resume/i.test(l)));
  check("stale page: nothing ran", runsOf(T.staleQueue).filter((r) => r === "queued held").length === 2, runsOf(T.staleQueue));
});
const second = await context();
const fresh = await pair(second);
await run("damaged", fresh);
for (const key of ["rootControl", "wtControl", "folderQueue", "wtDamaged"]) await section(`damaged workspace ${key}`, fresh, async () => {
  await open(fresh, T[key]!, /First question/);
  const found = await toolbar(fresh); const text = JSON.stringify(found);
  console.log("WORKSPACE damaged", key, text);
  check(`damaged: no stand-in in the workspace control of ${key}`, found.length > 0 && !STANDIN.test(text));
  if (key === "folderQueue" || key === "wtDamaged") check(`damaged: ${key} says Worktree and has no path to copy`, /Worktree/.test(text) && !/Copy full path/.test(text));
});
await previousWorktree(fresh, "damaged", "real-worktree");
await section("damaged file preview", fresh, async () => {
  await filePanel(fresh, [T.wtControl, T.wtDamaged]);
  for (const key of ["wtControl", "wtDamaged"]) {
    await open(fresh, T[key]!, /First question/); await sleep(2500); await cap(fresh, `damaged-file-${key}`);
    const b = button(fresh, /Open file in preferred editor/).first();
    const n = await b.count(); const enabled = n > 0 && (await b.isEnabled());
    check(`damaged: the file preview's editor button on ${key} is ${key === "wtControl" ? "enabled" : "disabled"}`, n > 0 && enabled === (key === "wtControl"), { n, enabled });
  }
  await fresh.evaluate(() => localStorage.removeItem("t3code:right-panel-state:v2"));
});
await section("message refused, then repaired", fresh, async () => {
  await open(fresh, T.folderQueue, /First question/);
  const before = await facts(fresh);
  check("folder unreadable: no Resume and no Send now", before.resume === 0 && before.sendNow === 0, before);
  const box = fresh.locator('[contenteditable="true"]').last();
  await box.click(); await fresh.keyboard.type("A message to a thread that cannot run"); await sleep(500);
  await fresh.keyboard.press("Enter"); await sleep(4000);
  const seen = await cap(fresh, "refused-message");
  check("folder unreadable: the message is refused in plain words", /The message was not sent\. Set the thread's settings again first\./.test(seen));
  await button(fresh, /^Use the project folder$/).click(); await sleep(4000);
  const after = await cap(fresh, "repaired-folder");
  check("repair: the notice and the refusal go away", !/Some settings of this thread cannot be read|The message was not sent/.test(after));
  check("repair: the folder is stored", payload(T.folderQueue).worktreePath === null, payload(T.folderQueue).worktreePath);
  await box.click(); await fresh.keyboard.press("Control+a"); await fresh.keyboard.press("Backspace"); await sleep(800);
  const now = await facts(fresh);
  await cap(fresh, "repaired-folder-empty-composer");
  check("repair: Resume and Send now are back, and the queue is still held", now.resume === 1 && now.sendNow > 0 && runsOf(T.folderQueue).filter((r) => r === "queued held").length === 2, { now, runs: runsOf(T.folderQueue) });
  await button(fresh, /^Resume thread/).click(); await sleep(9000);
  await cap(fresh, "resumed-queue");
  check("Resume runs the held messages", !runsOf(T.folderQueue).some((r) => /queued|failed/.test(r)), runsOf(T.folderQueue));
});
await section("stale page after a repair elsewhere", stale, async () => {
  await open(fresh, T.staleQueue, /First question/);
  await button(fresh, /^Use the project folder$/).click(); await sleep(4000);
  const seen = await cap(stale, "stale-after-repair");
  check("the refusal of Resume goes away once the settings are set", !/cannot be read/i.test(seen), seen.split("\n").filter((l) => /cannot be read/i.test(l)));
});
for (const key of ["modeControl", "modeDamaged"]) await section(`resume ${key}`, fresh, async () => {
  await open(fresh, T[key]!, /First question/);
  await cap(fresh, `resume-${key}-before`);
  const before = await facts(fresh);
  check(`${key}: Resume is offered on the stopped run`, before.resume === 1, { before, stored: modes(T[key]!) });
  await button(fresh, /^Resume thread/).click({ timeout: 8000 }); await sleep(8000);
  const seen = await cap(fresh, `resume-${key}-after`);
  const stored = modes(T[key]!);
  check(`${key}: the modes are readable after the press, and no notice is left`, typeof stored.runtimeMode === "string" && typeof stored.interactionMode === "string" && !/Some settings of this thread cannot be read/.test(seen), { stored, runs: runsOf(T[key]!) });
});
await section("lost project takes a new folder", fresh, async () => {
  await open(fresh, T.lostThread, /First question/);
  const box = fresh.locator('[contenteditable="true"]').last();
  await box.click(); await fresh.keyboard.type("Say hello [[eval:reply]]"); await fresh.keyboard.press("Enter"); await sleep(7000);
  const failed = await cap(fresh, "lost-project-message");
  check("lost project: the folder is called missing", /Workspace folder missing/.test(failed));
  check("lost project: the warning shows no path", !STANDIN.test(failed), failed.split("\n").filter((l) => STANDIN.test(l)));
  await button(fresh, /^Change project folder$/).click(); await sleep(2500);
  await cap(fresh, "lost-project-picker");
  await fresh.keyboard.press("Control+a"); await fresh.keyboard.type(`${BASE}/workspace/found-again`); await sleep(2500);
  await cap(fresh, "lost-project-picker-typed");
  await fresh.keyboard.press("Control+Enter"); await sleep(4000);
  await cap(fresh, "lost-project-changed");
  const p = (await shell(port)).projects.find((x: any) => x.id === P.lost);
  check("lost project: the new folder is stored", /found-again$/.test(p.workspaceRoot) && !p.unreadableFields, p);
});
FS.writeFileSync(Path.join(OUT, "results.json"), JSON.stringify(results, null, 2));
await browser.close();
await stopServer();
process.exit(0);
