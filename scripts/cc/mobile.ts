// Temporary, not for merge: the mobile half of the client checks.
import * as Path from "node:path";
import { ROOT, Server, check, finish, off, on, sleep, until } from "./env.ts";
import * as D from "./device.ts";

const { APP, ios, nodes, has, find, cap, waitFor, tap, tapAt, press, drag, openThread, setSwitch, settings, fresh } = D;
const APPNAME = `${APP}/${ios ? "iOS" : "Android"}`;
const seen = (match: RegExp, ms = 40_000) => until(async () => has(await nodes(), match), ms, 1200);
const gone = (match: RegExp, ms = 40_000) => until(async () => !has(await nodes(), match), ms, 1200);
const wanted = (name: string) => new RegExp(process.env.ONLY || ".").test(name);
const section = async (name: string, body: () => Promise<void>) => {
  if (!wanted(name)) return;
  console.log(`\n##### ${name}`);
  off("fail-dispatch", "hold-thread", "hold-byid", "hold-list", "fail-byid", "fail-list");
  try { await body(); } catch (error) { check(`${name}: ran to its end`, false, String(error).slice(0, 500)); await cap(`error-${name.replace(/\W+/g, "-").slice(0, 40)}`).catch(() => {}); }
};
const say = (list: D.Node[], match: RegExp) => list.filter((node) => match.test(node.label)).map((node) => node.label.slice(0, 120));
const LOADING = /Loading messages/; const BUSY = /Loading messages|Syncing messages/;
const onScreen = (node: D.Node | undefined, height: number) => node !== undefined && node.y >= 0 && node.y < height;

await D.boot(process.env.CHECK_DEVICE);
const A = await new Server("a").create();
console.log("SERVER ready");

/** Older messages say OLDER-<mark>, the newest reply ends in NEWEST-<mark>; both only on the server until the thread is opened. */
const thread = async (title: string, mark: string, turns = 5, size = "stream:200:0") => {
  const id = await A.launch(title, `OLDER-${mark} what does the parser do? [[eval:${size}]]`);
  for (let n = 2; n <= turns; n++) await A.turn(id, `Question ${n} of ${mark}. [[eval:${size}]]`);
  return id;
};

// ---------------------------------------------------------------- 492
const AHEAD = /^Save threads before you open them/;
await section("492 save ahead", async () => {
  const ids: Record<string, string> = {};
  for (const mark of ["KITE", "LAMP", "MOSS"]) ids[mark] = await thread(`Unopened ${mark}`, mark, 2);
  await fresh([A.pairingUrl]); await cap("492-paired");
  await settings("follow-ups"); if (!has(await nodes(), AHEAD)) await drag(0.75, 0.35);
  const page = await cap("492-setting"); const { width } = await D.size(); const toggle = D.switchOf(page, AHEAD); const row = find(page, AHEAD);
  check(`492 ${APPNAME}: the setting shows under Chat, is off at first and fits the screen`, toggle?.value === "0" && row !== undefined && row.x >= 0 && row.x + row.w <= width && toggle.x + toggle.w <= width, { toggle, row: row && [row.x, row.w], width });
  // Off: a cold start asks for no thread, and nothing older can be read with the machine off.
  D.stop(); let since = Date.now(); await D.launch(); await sleep(45_000);
  const offPages = Object.entries(ids).map(([mark, id]) => [mark, A.pages(id, since).length]);
  await A.link("cut"); await sleep(4000); await openThread(A.environmentId, ids.KITE!, "Unopened KITE"); await sleep(6000); const offline = await cap("492-off-offline");
  check(`492 ${APPNAME}: off, a cold start saves none`, offPages.every(([, n]) => n === 0) && !has(offline, /OLDER-KITE/), { offPages, shown: say(offline, /OLDER|saved copy/i) });
  await A.link("join"); D.stop(); await D.launch(); await sleep(10_000);
  // On.
  await settings("follow-ups"); await setSwitch(AHEAD, true); await cap("492-setting-on"); await sleep(3000);
  D.stop(); since = Date.now(); await D.launch();
  const saved = await until(() => ["LAMP", "MOSS"].every((mark) => A.pages(ids[mark]!, since).length > 0) || A.pages(ids.LAMP!).length > 0 && A.pages(ids.MOSS!).length > 0, 120_000); await sleep(10_000);
  const onPages = Object.entries(ids).map(([mark, id]) => [mark, A.pages(id).length]);
  D.stop(); await A.link("cut"); await D.launch(); await sleep(8000);
  await cap("492-on-offline-list");
  await openThread(A.environmentId, ids.LAMP!, "Unopened LAMP"); await sleep(6000);
  let list = await cap("492-on-offline-thread"); for (let n = 0; n < 6 && !has(list, /OLDER-LAMP/); n++) { await drag(0.35, 0.8); list = await nodes(); }
  const top = await cap("492-on-offline-older"); const labelled = say(top, /saved copy/i);
  check(`492 ${APPNAME}: on, a thread that was never opened can be read with its machine off`, saved && has(top, /OLDER-LAMP/), { onPages, shown: say(top, /OLDER/) });
  check(`492 ${APPNAME}: and it is marked as a saved copy`, labelled.length > 0, labelled);
  await A.link("join");
});
await section("492 update from the version before", async () => {
  if (!D.APPS.before) return check(`492 ${APPNAME}: copies from before the update are kept`, false, "no older build");
  const old = await thread("Kept from before", "OPAL", 2); const extra = await thread("New to the device", "PINE", 2);
  await fresh([A.pairingUrl], D.APPS.before);
  await openThread(A.environmentId, old, "Kept from before"); await seen(/OLDER-OPAL|Question 2 of OPAL/); await sleep(5000); await cap("492-before-opened");
  if (!ios) D.back(); await sleep(4000); D.home(); await sleep(4000); D.stop();
  D.install(D.APPS.now); await D.launch(); await sleep(15_000);
  const updated = Date.now() - 27_000;
  await settings("follow-ups"); await setSwitch(AHEAD, true); await sleep(3000); D.stop(); await D.launch();
  const fetched = await until(() => A.pages(extra, updated).length > 0, 120_000); await sleep(15_000);
  const pages = { kept: A.pages(old, updated).length, other: A.pages(extra, updated).length };
  D.stop(); await A.link("cut"); await D.launch(); await sleep(8000);
  await openThread(A.environmentId, old, "Kept from before"); await sleep(5000); let list = await nodes(); for (let n = 0; n < 6 && !has(list, /OLDER-OPAL/); n++) { await drag(0.35, 0.8); list = await nodes(); }
  await cap("492-kept-offline");
  check(`492 ${APPNAME}: a copy from before the update is kept and not fetched again when the setting is turned on`, fetched && pages.kept === 0 && has(list, /OLDER-OPAL/), pages);
  await A.link("join");
});

// ---------------------------------------------------------------- 405
/** Opens a thread with its detail held back, reads the message's place, lets the detail come and reads it again. */
const provisional = async (name: string, id: string, title: string, mark: RegExp, tolerance: number) => {
  // A connected app reads a thread as its turns end, so it is installed again with nothing saved.
  await A.holdThread(id);
  await fresh([A.pairingUrl]); await openThread(A.environmentId, id, title); await sleep(3500);
  const before = await cap(`405-${name}-held`); const one = find(before, mark);
  const status = say(before, LOADING);
  check(`405 ${APPNAME} ${name}: held back, the title, the state and the newest message are on screen`, has(before, new RegExp(`^${title}`)) && status.length > 0 && one !== undefined, { status, message: one && [one.x, one.y, one.w, one.h] });
  await A.release(id);
  if (/streaming/.test(name)) for (let n = 0; n < 12; n++) { D.shoot(`405-${name}-frame-${String(n).padStart(2, "0")}`); await sleep(250); }
  await gone(BUSY, 30_000); await sleep(5000);
  const after = await cap(`405-${name}-loaded`); const two = find(after, mark); const count = after.filter((node) => node.label === two?.label && node.type === two.type).length;
  const moved = one && two ? Math.round(two.y + two.h - (one.y + one.h)) : null;
  check(`405 ${APPNAME} ${name}: the message does not move when the detail loads, and shows once`, moved !== null && Math.abs(moved) <= tolerance && count === 1, { movedPx: moved, tolerance, count, scrollToEnd: has(after, /^Scroll to (bottom|end)$/i) });
  return { before, after, one, two };
};
const newestText = async (id: string) => { const { messages } = await A.view(id); const last = messages.filter((m: any) => m.text.trim()).at(-1); return last as { id: string; text: string; role: string }; };
const endOf = (text: string) => new RegExp(text.trim().split(/\n+/).at(-1)!.slice(-60).replace(/[^\w ]/g, "."));
await section("405 provisional row", async () => {
  const px = ios ? 2 : 8;
  const long = await thread("Long reply", "LONG", 4, "stream:400:0"); const message = await newestText(long);
  const first = await provisional("long", long, "Long reply", endOf(message.text), px);
  const labels = (list: D.Node[]) => ["Copy message link", "Copy message", "Quote message", "Fork"].map((label) => `${label}: ${list.some((node) => node.label.startsWith(label) && !(label === "Copy message" && node.label === "Copy message link"))}`);
  check(`405 ${APPNAME}: the provisional reply has the message link button and no copy or quote`, has(first.before, /^Copy message link$/) && !has(first.before, /^(Copy message|Quote message)$/), { held: labels(first.before), loaded: labels(first.after) });
  const small = await thread("Short thread", "TINY", 1, "stream:12:0");
  await provisional("short", small, "Short thread", endOf((await newestText(small)).text), px);
  const settled = await thread("Settled thread", "DONE", 4, "stream:200:0"); await A.command({ type: "thread.settle", threadId: settled });
  await provisional("settled", settled, "Settled thread", endOf((await newestText(settled)).text), px);
  // The scripted agent cannot attach to a reply, so the image it sent is written onto its last reply.
  const attach = await A.launch("With attachments", "Send me the chart. [[chk:attach]]", { wait: false }); await until(async () => { const v = await A.view(attach); return v.messages.at(-1)?.role === "assistant" && v.messages.some((m: any) => m.attachments?.length) && !v.runs.some((r: any) => /running|queued|starting/.test(r.status)); }, 90_000);
  const last = await newestText(attach); const image = (await A.view(attach)).messages.find((m: any) => m.attachments?.length)?.attachments;
  await A.stop();
  A.db((db) => { for (const table of ["messages", "turn_items"]) for (const row of db.prepare(`SELECT rowid, payload_json FROM orchestration_v2_projection_${table} WHERE thread_id = ?`).all(attach) as any[]) { const value = JSON.parse(row.payload_json); if ((table === "messages" ? value.id : value.messageId) !== last.id) continue; db.prepare(`UPDATE orchestration_v2_projection_${table} SET payload_json = ? WHERE rowid = ?`).run(JSON.stringify({ ...value, attachments: image }), row.rowid); console.log("ATTACHED", table); } });
  await A.start(); await sleep(3000);
  console.log("ATTACH", JSON.stringify((await A.view(attach)).messages.map((m: any) => [m.role, m.text.slice(0, 60), m.attachments?.length])));
  await provisional("attachments", attach, "With attachments", endOf(last.text), px);
});
await section("405 while the thread runs", async () => {
  const px = ios ? 2 : 8;
  const tools = await thread("Tool calls below", "TOOL", 4); await A.send(tools, "MARK-TOOLS read all of the files [[chk:reads]]"); await A.running(tools); await sleep(3000);
  await provisional("tool-calls", tools, "Tool calls below", /MARK-TOOLS/, px); A.letGo("reads");
  const stream = await thread("Reply being written", "FLOW", 4); await A.send(stream, "MARK-STREAM explain it all [[eval:stream:4000:120]]"); await A.running(stream); await sleep(6000);
  await provisional("streaming", stream, "Reply being written", /MARK-STREAM/, px); await A.interrupt(stream).catch(() => {});
  const card = await thread("Card below", "CARD", 4); await A.send(card, "MARK-CARD which one [[chk:question]]"); await until(async () => (await A.view(card)).runtimeRequests.some((r: any) => r.status === "pending"));
  await provisional("card", card, "Card below", /MARK-CARD/, px);
});
await section("404 a reply being written, again and again", async () => {
  const px = ios ? 2 : 8; const moves: Array<number | null> = [];
  for (let round = 0; round < 8; round++) {
    const title = `Written ${round}`; const id = await thread(title, `AGAIN${round}`, 4); await A.send(id, `MARK-ROUND${round} explain it all [[eval:stream:4000:120]]`); await A.running(id); await sleep(6000);
    const { one, two } = await provisional(`streaming-${round}`, id, title, new RegExp(`MARK-ROUND${round}`), px); moves.push(one && two ? Math.round(two.y + two.h - one.y - one.h) : null); await A.interrupt(id).catch(() => {});
  }
  check(`404 ${APPNAME}: the message keeps its place while the reply is written, eight times`, moves.every((moved) => moved !== null && Math.abs(moved) <= px), { moves });
});
await section("405 at the last user message", async () => {
  const id = await thread("Opens at my message", "MINE", 4, "stream:300:0"); await A.holdThread(id);
  await fresh([A.pairingUrl]);
  await settings("follow-ups"); await setSwitch(/^Open threads at your last message/, true); await cap("405-last-message-setting");
  D.stop(); await D.launch(); await openThread(A.environmentId, id, "Opens at my message"); await sleep(3500); const before = await cap("405-mine-held");
  await A.release(id); await gone(BUSY, 30_000); await sleep(5000); const after = await cap("405-mine-loaded"); const mine = find(after, /Question 4 of MINE/); const { height } = await D.size();
  check(`405 ${APPNAME}: a thread set to open at the last user message shows the newest message held back, then opens at that message`, before.some((node) => node.type !== "Button" && node.label.length > 80) && onScreen(mine, height * 0.5), { mine: mine && [mine.y, mine.h], height });
});
await section("405 offline, links and quoting", async () => {
  const id = await thread("Off the network", "AWAY", 3); const message = await newestText(id); const text = endOf(message.text);
  await fresh([A.pairingUrl]); await sleep(8000); D.home(); await sleep(4000); D.stop();
  await A.link("cut"); await D.launch(); await openThread(A.environmentId, id, "Off the network"); await sleep(5000); const list = await cap("405-offline");
  check(`405 ${APPNAME}: with the machine offline, a thread that was never opened shows its title and newest message`, has(list, text), say(list, /copy|offline|connect|loading/i));
  await A.link("join"); await sleep(2000);
  await A.holdThread(id); await fresh([A.pairingUrl]); await openThread(A.environmentId, id, "Off the network", message.id); await sleep(3500); await cap("405-link-held"); await A.release(id); await gone(LOADING); await sleep(5000);
  const linked = await cap("405-link-loaded"); const node = find(linked, text); const { height } = await D.size();
  check(`405 ${APPNAME}: a message link to the newest reply lands on it`, onScreen(node, height), node && [node.y, node.h, height]);
  await A.holdThread(id); await fresh([A.pairingUrl]); await openThread(A.environmentId, id, "Off the network"); await sleep(4000);
  const hold = async (name: string) => { const node = find(await nodes(), text)!; const x = Math.round(node.x + Math.min(node.w / 2, 300)), y = Math.round(node.y + node.h - Math.min(30, node.h / 2)); if (ios) await D.axe("touch", "-x", String(x), "-y", String(y), "--down", "--up", "--delay", "1.2"); else D.adb("shell", "input", "swipe", String(x), String(y), String(x), String(y), "1200"); await sleep(2500); return cap(name); };
  const menu = await hold("405-select-held"); if (!ios) D.back(); await sleep(1500);
  await A.release(id); D.stop(); await D.launch(); await openThread(A.environmentId, id, "Off the network"); await gone(LOADING); await sleep(3000);
  const loaded = await hold("405-select-loaded"); if (!ios) D.back();
  const QUOTE = /quote/i;
  check(`405 ${APPNAME}: selected text in the provisional row offers no quoting`, !menu.some((node) => QUOTE.test(node.label)), { held: say(menu, /quote|copy|select|share/i), loaded: say(loaded, /quote|copy|select|share/i) });
});
await section("405 large screen", async () => {
  if (ios) return;
  D.adb("shell", "wm", "size", "1600x2560"); D.adb("shell", "wm", "density", "320"); await sleep(4000);
  try {
    const id = await thread("On a tablet", "SLAB", 4);
    await provisional("tablet", id, "On a tablet", endOf((await newestText(id)).text), 8);
  } finally { D.adb("shell", "wm", "size", "reset"); D.adb("shell", "wm", "density", "reset"); await sleep(4000); }
});

// ---------------------------------------------------------------- 300
const queued = async (server: Server, title: string) => {
  const id = await server.launch(title, "First question. [[eval:reply]]"); await server.send(id, `Second question. [[eval:hold:${id.slice(0, 8)}]]`); await server.running(id);
  await server.send(id, "Add a test for the parser"); await server.send(id, "Then update the README"); await sleep(1500); return id;
};
const LINE = /Position \d/;
const showQueue = async (server: Server, id: string, title: string, name: string) => { D.stop(); await D.launch(); await openThread(server.environmentId, id, title); await sleep(5000); let list = await cap(name); if (!has(list, LINE)) {
    const PILL = /queued$|^Open queue/i; const box = find(list, /^Ask anything$/);
    if (has(list, PILL)) await press(PILL, async () => has(await nodes(), LINE), 1);
    else if (box) { console.log(`PILL not in the accessibility tree: ${name}`); D.rawTree(name); const quiet = find(list, /^The agent has been quiet/); await tapAt(540, quiet ? quiet.y + quiet.h / 2 - 132 : box.y - 107); await sleep(2500); }
    list = await cap(`${name}-open`);
  } return list; };
await section("300 queue line", async () => {
  await fresh([A.pairingUrl]);
  const busy = await queued(A, "Busy with a queue"); let list = await showQueue(A, busy, "Busy with a queue", "300-active");
  check(`300 ${APPNAME}: queued messages show their position and what they wait for`, has(list, /Position 1 · Waiting for the current turn/) && has(list, /Position 2 · Waiting for/), say(list, LINE));
  await A.interrupt(busy, { holdQueue: true }); await sleep(5000); list = await cap("300-stopped"); if (!has(list, LINE)) list = await showQueue(A, busy, "Busy with a queue", "300-stopped-again");
  check(`300 ${APPNAME}: after Stop they say so`, has(list, /Position 1 · Held after Stop/), { line: say(list, LINE), runs: await A.runs(busy) });
  const work = await queued(A, "Held by work"); await A.interrupt(work, { holdQueue: true }); await sleep(2500);
  // The scripted agent has no background work of its own, so the cause that the server stores is written for it.
  A.db((db) => { for (const row of db.prepare("SELECT rowid, payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ?").all(work) as any[]) { const run = JSON.parse(row.payload_json); if (run.status !== "queued") continue; db.prepare("UPDATE orchestration_v2_projection_runs SET payload_json = ? WHERE rowid = ?").run(JSON.stringify({ ...run, queueHeld: true, queueHoldCause: "background_work" }), row.rowid); } });
  list = await showQueue(A, work, "Held by work", "300-background");
  check(`300 ${APPNAME}: the background work hold reads "Held because background work was running"`, has(list, /Position 1 · Held because background work was running/), say(list, LINE));
  const notice = await queued(A, "Notice ahead");
  A.db((db) => { const rows = (db.prepare("SELECT rowid, payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ?").all(notice) as any[]).map((row) => ({ rowid: row.rowid, run: JSON.parse(row.payload_json) })).filter(({ run }) => run.status === "queued"); const first = rows.sort((a, b) => a.run.ordinal - b.run.ordinal)[0]!.run;
    const message = db.prepare("SELECT rowid, payload_json FROM orchestration_v2_projection_messages WHERE message_id = ?").get(first.userMessageId) as any; const value = JSON.parse(message.payload_json);
    db.prepare("UPDATE orchestration_v2_projection_messages SET payload_json = ? WHERE rowid = ?").run(JSON.stringify({ ...value, createdBy: "system", notification: { source: { kind: "command", commandCount: 1 }, outcome: "completed", summary: "Build finished" } }), message.rowid); console.log("NOTICE", Object.keys(value).join()); });
  await fresh([A.pairingUrl]); list = await showQueue(A, notice, "Notice ahead", "300-notice");
  check(`300 ${APPNAME}: a message behind an automatic notice names it`, has(list, /Behind: /), say(list, LINE));
});
await section("300 stock server", async () => {
  if (!process.env.STOCK) return check(`300 ${APPNAME}: a stock server`, false, "no stock build");
  const S = await new Server("stock", { program: [process.env.STOCK] }).create();
  await fresh([S.pairingUrl]); const id = await queued(S, "On a stock server"); D.stop(); await D.launch(); await openThread(S.environmentId, id, "On a stock server"); await sleep(6000); await cap("300-stock"); const list = await showQueue(S, id, "On a stock server", "300-stock-queue");
  check(`300 ${APPNAME}: against stock T3 Code the queued messages show and nothing new is claimed`, has(list, /Add a test for the parser|queued/i) && !list.some((node) => LINE.test(node.label)), { queued: say(list, /parser|README|queue/i), runs: await S.runs(id) });
});

const extra = await import("./mobile-more.ts").catch((error) => { if (/mobile-more/.test(String(error))) return null; throw error; });
await extra?.more({ A, section, seen, gone, say, thread, newestText, endOf, APPNAME });
finish(Path.join(ROOT, "out/shots"));
