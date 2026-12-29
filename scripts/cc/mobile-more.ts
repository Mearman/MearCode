// Temporary, not for merge: slow links, load order, quiet turns and cut turns in the mobile clients.
import * as FS from "node:fs";
import * as Path from "node:path";
import { ROOT, Server, check, off, on, sleep, until } from "./env.ts";
import * as D from "./device.ts";

const { APP, ios, nodes, has, find, cap, tap, press, drag, openThread, settings, fresh, openUrl, scheme } = D;

export const more = async (kit: any) => {
const { section, seen, gone, say, thread, newestText, endOf, APPNAME } = kit; const A: Server = kit.A;

// ---------------------------------------------------------------- 455
const SLOW = /Slow connection/;
await section("455 slow connection", async () => {
  const id = await thread("On a slow link", "SLOW", 2);
  await fresh([A.pairingUrl]); await openThread(A.environmentId, id, "On a slow link");
  // A healthy link first, with the app put away and taken out again.
  let wrong = 0; for (let n = 0; n < 6; n++) { D.home(); await sleep(n % 2 ? 12_000 : 4000); await D.launch(); await sleep(10_000); if (has(await nodes(), SLOW)) wrong++; }
  await cap("455-healthy");
  check(`455 ${APPNAME}: put away and taken out again six times on a healthy link, the label never shows`, wrong === 0, { wrong });
  await openThread(A.environmentId, id, "On a slow link"); await A.link("delay?ms=1500"); const from = Date.now();
  const thread1 = await seen(SLOW, 300_000); const took = Math.round((Date.now() - from) / 1000); let list = await cap("455-thread");
  check(`455 ${APPNAME}: the open thread says so on a link with a 1.5 second round trip`, thread1, { seconds: took, said: say(list, SLOW) });
  await settings("environments"); await sleep(6000); list = await cap("455-environments"); const rows = say(list, SLOW);
  if (!rows.length) { await seen(SLOW, 60_000); list = await cap("455-environments-later"); }
  check(`455 ${APPNAME}: the environment row says so`, say(list, SLOW).length > 0, say(list, /Machine|connect/i));
  await openUrl(`${scheme}://new`); await sleep(6000); list = await cap("455-new-task");
  if (!has(list, SLOW) && !has(list, /Machine A/) && has(list, /^acme-app/)) { await tap(/^acme-app/); await sleep(4000); list = await cap("455-new-task-draft"); }
  if (!has(list, SLOW)) { const pick = find(list, /^Choose environment/) ?? find(list, /Machine A/); if (pick) { await D.tapAt(pick.x + pick.w / 2, pick.y + pick.h / 2); await sleep(2000); /* A deep link counts as a return to the app, which judges the link anew. */ await seen(SLOW, 150_000); list = await cap("455-new-task-picker"); } }
  check(`455 ${APPNAME}: the new task picker says so`, has(list, SLOW), say(list, /Machine|connect|environment/i));
  await openThread(A.environmentId, id, "On a slow link"); const still = await seen(SLOW, 60_000);
  await A.link("delay?ms=0"); const cleared = await gone(SLOW, 420_000); await cap("455-cleared");
  await settings("environments"); await sleep(5000); const last = await cap("455-environments-cleared");
  check(`455 ${APPNAME}: the label goes once the delay is gone`, still && cleared && !has(last, SLOW), { still, cleared, rows: say(last, /connect/i) });
});

// ---------------------------------------------------------------- 419
await section("419 load order", async () => {
  const id = await thread("Opened first", "FAST", 3); for (const title of ["Second in the list", "Third in the list"]) await A.launch(title, "Hello. [[eval:reply]]");
  await fresh([A.pairingUrl]); await openThread(A.environmentId, id, "Opened first"); await sleep(6000); D.home(); await sleep(3000); D.stop();
  await A.link("delay?ms=1200"); const since = Date.now(); await openUrl(D.threadLink(A.environmentId, id));
  const shown = await seen(endOf((await newestText(id)).text), 60_000); await cap("419-thread-first");
  const asked = A.requests(since).filter(({ what }) => /subscribeThread|subscribeShell|HTTP GET \/api\/orchestration/.test(what)).map(({ what, at }) => `${at - since}ms ${what.replace(id, "<thread>").slice(0, 80)}`);
  const first = asked.findIndex((line) => /<thread>/.test(line)); const lists = asked.findIndex((line) => /Shell|shell/.test(line));
  check(`419 ${APPNAME}: started on an open thread over a slow link, the thread is asked for before the list and shows`, shown && first >= 0 && (lists < 0 || first < lists), asked.slice(0, 8));
  if (!ios) D.back(); else await openUrl(`${scheme}://`); const filled = await seen(/^Second in the list/, 60_000); await cap("419-list");
  check(`419 ${APPNAME}: the list then fills in`, filled); await A.link("delay?ms=0");
});
let B: Server | null = null; const second = async () => (B ??= await new Server("b").create());
await section("419 a machine that keeps its list back", async () => {
  const b = await second(); await b.hold("list", "subscribeShell|/api/orchestration/shell"); await fresh([A.pairingUrl, b.pairingUrl]); await sleep(5000); await cap("419-two-machines");
  D.stop(); await D.launch(); await sleep(3000);
  const link = `${scheme}://new?prompt=${encodeURIComponent("Fix the build PROMPT-LINK")}&repo=${encodeURIComponent("example/acme-app")}`;
  const since = Date.now(); await openUrl(link); const told = await seen(/^Prompt from a link$|PROMPT-LINK/, 40_000); const seconds = Math.round((Date.now() - since) / 1000); if (has(await nodes(), /^Prompt from a link$/)) { await cap("419-prompt-told"); await tap(/^OK$/i); await sleep(1500); } const opened = told && await seen(/PROMPT-LINK/, 10_000); await cap("419-prompt-link");
  const held = b.requests(since - 60_000).filter((entry) => entry.held).length;
  check(`419 ${APPNAME}: a prompt link opens although one connected machine owes its list`, opened && held > 0, { seconds, held });
  if (ios) await openUrl(`${scheme}://pull-requests`); else { D.stop(); await D.launch(); await tap(/^(PRs|Pulls)$/); } await sleep(9000); const list = await cap("419-pull-requests"); await sleep(8000); const later = await cap("419-pull-requests-later");
  check(`419 ${APPNAME}: the pull request list does not wait for ever`, later.some((node) => /pull request/i.test(node.label)) && !later.some((node) => /^Loading/.test(node.label)), { at9s: list.map((n) => n.label.slice(0, 50)).slice(0, 14), at17s: later.map((n) => n.label.slice(0, 50)).slice(0, 14) });
  await b.release("list");
});

// ---------------------------------------------------------------- 446
const statuses = async (server: Server, id: string) => (await server.view(id)).runs.map((r: any) => `${r.status}@${r.providerInstanceId}`);
const liveness = async (id: string) => (await A.view(id)).runs.at(-1).liveness;
const silent = async (title: string, script: string) => { const id = await A.launch(title, `Look at the parser. [[chk:${script}]]`, { wait: false }); return id; };
await section("446 notices", async () => {
  const b = await second(); const code = /[?#&](?:token|code|credential)=([^&]+)/.exec(b.pairingUrl(b.origin))?.[1] ?? b.pairingUrl(b.origin).split(/[#=]/).at(-1)!;
  const link = await A.rpc("peerLinks.link", { url: b.origin, pairingCode: decodeURIComponent(code), access: "full-access" }).then((made) => made.environmentId === b.environmentId, (error) => String(error).slice(0, 300));
  console.log("LINKED", link);
  await fresh([A.pairingUrl, b.pairingUrl]);
  const quiet = await silent("A quiet turn", "quiet"); const command = await silent("A long command", "long-command"); const sw = await silent("Switch it", "quiet"); const move = await silent("Move it", "quiet"); const lost = await silent("Fails after the Stop", "quiet"); const lost2 = await silent("Switch fails after the Stop", "quiet");
  await sleep(5000); A.put("hang-session"); const unstarted = await silent("Never starts", "quiet");
  if (!(await until(async () => (await Promise.all([quiet, command, sw, move, lost, lost2, unstarted].map(liveness))).every(Boolean), 200_000))) console.log("LIVENESS", JSON.stringify(await Promise.all([quiet, command, sw, move, lost, lost2, unstarted].map(liveness))));
  await openUrl(`${scheme}://`); if (!ios) { D.stop(); await D.launch(); } await sleep(5000); const rows = await cap("446-list");
  check(`446 ${APPNAME}: the rows say Quiet and Not started, and the long command's row does not`, say(rows, /Quiet\b/).length > 0 && say(rows, /Not started/).length > 0 && !rows.some((node) => /A long command.*(Quiet|Not started)/.test(node.label)), { quiet: say(rows, /Quiet\b/), unstarted: say(rows, /Not started/), command: say(rows, /long command/) });
  await openThread(A.environmentId, quiet, "A quiet turn"); await seen(/has been quiet since/, 20_000); let list = await cap("446-quiet");
  check(`446 ${APPNAME}: a quiet turn's notice says since when and what was last seen, with its actions`, has(list, /The agent has been quiet since/) && has(list, /Last seen: a reply/) && ["Keep waiting", "Stop and continue", "Switch provider", "Stop and move"].every((label) => has(list, new RegExp(`^${label}$`))), say(list, /quiet|Last seen|Keep|Stop|Switch/));
  await openThread(A.environmentId, command, "A long command"); await seen(/Still running/, 20_000); list = await cap("446-command");
  check(`446 ${APPNAME}: a long command's notice names it`, has(list, /Still running: .*soak-test/), say(list, /Still|Nothing else|Keep/));
  await press(/^Keep waiting$/, async () => !has(await nodes(), /Still running/)); await cap("446-keep-waiting");
  check(`446 ${APPNAME}: Keep waiting puts the notice away and leaves the turn running`, !has(await nodes(), /Still running/) && (await statuses(A, command)).at(-1)!.startsWith("running"));
  await openThread(A.environmentId, unstarted, "Never starts"); await seen(/has not started since/, 20_000); list = await cap("446-not-started");
  check(`446 ${APPNAME}: a turn that never starts says so and offers Retry`, has(list, /The agent has not started since/) && has(list, /^Retry$/), say(list, /started|session|Retry|Switch|Stop/));
  await press(/^Retry$/, async () => (await statuses(A, unstarted)).length > 1, 2); await sleep(2000); await cap("446-retried"); A.take("hang-session");
  check(`446 ${APPNAME}: Retry stops the turn and starts it again`, (await statuses(A, unstarted)).length === 2, await statuses(A, unstarted));
  await openThread(A.environmentId, sw, "Switch it"); await press(/^Switch provider$/, async () => has(await nodes(), /^Continue with Second Bot$/)); await cap("446-switch-choices");
  await press(/^Continue with Second Bot$/, async () => (await statuses(A, sw)).length > 1, 2); await sleep(2000); await cap("446-switched");
  check(`446 ${APPNAME}: Switch provider stops the turn and goes on with the other one`, /evalbot_two/.test((await statuses(A, sw)).at(-1) ?? ""), await statuses(A, sw));
  await openThread(A.environmentId, move, "Move it"); await press(/^Stop and move$/, async () => has(await nodes(), /Continue on another machine|running turn is stopped/)); await sleep(3000); list = await cap("446-move-sheet");
  const before = await statuses(A, move); check(`446 ${APPNAME}: Stop and move does not stop the turn before a machine is picked`, has(list, /The running turn is stopped once you choose where to move/) && before.at(-1)!.startsWith("running"), before);
  await press(/^Machine B/, async () => !(await statuses(A, move)).at(-1)!.startsWith("running") || has(await nodes(), /^(Move|Add project and move)$/), 2); if (has(await nodes(), /^acme-app$/)) { await tap(/^acme-app$/); } if (has(await nodes(), /^(Move|Add project and move)$/)) await press(/^(Move|Add project and move)$/, async () => !(await statuses(A, move)).at(-1)!.startsWith("running"), 2);
  const arrived = await until(async () => { const answer = await fetch(`${b.origin}/api/orchestration/shell`, { headers: b.headers() }); return /Move it/.test(await answer.text()); }, 60_000); await cap("446-moved");
  check(`446 ${APPNAME}: after a machine is picked the turn stops and the thread moves`, !(await statuses(A, move)).at(-1)!.startsWith("running") && arrived, { runs: await statuses(A, move), arrived });
  for (const [id, title, how] of [[lost, "Fails after the Stop", "retry"], [lost2, "Switch fails after the Stop", "switch"]] as const) {
    if (!ios) { D.stop(); await D.launch(); } await openThread(A.environmentId, id, title); await seen(/has been quiet since/, 20_000); on("fail-dispatch");
    if (how === "retry") await tap(/^Stop and continue$/); else { await press(/^Switch provider$/, async () => has(await nodes(), /^Continue with Second Bot$/)); await tap(/^Continue with Second Bot$/); }
    const alert = await seen(/^Could not continue the thread$/, 45_000); await cap(`446-alert-${how}`); off("fail-dispatch");
    check(`446 ${APPNAME}: a ${how} that fails after the Stop shows an alert`, alert && !(await statuses(A, id)).at(-1)!.startsWith("running"), await statuses(A, id)); if (alert) await tap(/^OK$/i).catch(() => {});
  }
  const limited = await A.launch("At its limit", "Go on. [[eval:fail]]");
  A.db((db) => { for (const row of db.prepare("SELECT rowid, payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = ?").all(limited) as any[]) { const item = JSON.parse(row.payload_json); if (item.type !== "error" || !item.failure) continue; db.prepare("UPDATE orchestration_v2_projection_turn_items SET payload_json = ? WHERE rowid = ?").run(JSON.stringify({ ...item, failure: { ...item.failure, class: "usage_limit", message: "You have reached your usage limit.", resetAt: new Date(Date.now() + 5 * 3600e3).toISOString() } }), row.rowid); } });
  D.stop(); await D.launch(); await openThread(A.environmentId, limited, "At its limit"); await sleep(5000); list = await cap("446-limit");
  check(`446 ${APPNAME}: the usage limit notice offers the switch and the move`, has(list, /^Switch provider$/) && has(list, /^Move thread$/), say(list, /limit|Resets|Switch|Move/i));
});

// ---------------------------------------------------------------- 400
await section("400 cut turns", async () => {
  const bin = Path.join(ROOT, "bin"); FS.mkdirSync(bin, { recursive: true }); const holdOp = Path.join(ROOT, "hold-op");
  FS.writeFileSync(Path.join(bin, "op"), `#!/bin/sh\nwhile [ -f ${holdOp} ]; do sleep 0.2; done\ncase "$*" in *" inject "*) for f; do last=$f; done; sed 's/{{ [^}]* }}/made-up/g' "$last";; *" read "*) printf made-up;; *) echo '[]';; esac\n`, { mode: 0o755 });
  const C = await new Server("c", { env: { PATH: `${bin}:${process.env.PATH}` }, settings: (all) => {
    all.secretProviders = { vault: { kind: "one_password", label: "Vault", config: { account: "check" } } };
    all.providerInstances.locked = { ...all.providerInstances.evalbot, displayName: "Locked Bot", environment: [...all.providerInstances.evalbot.environment, { name: "CHECK_TOKEN", value: "", sensitive: true, secret: { provider: "vault", reference: "op://check/item/field" } }] };
  } }).create();
  await sleep(8000);
  const steps = async (title: string, instance = "evalbot") => {
    let id = ""; for (let attempt = 0; id === ""; attempt++) try { id = await C.launch(title, "Take the steps. [[chk:long-steps]]", { wait: false, instance }); } catch (error) { console.log("LAUNCH", title, attempt, JSON.stringify(error, null, 1)?.slice(0, 600)); if (attempt === 5) throw error; await sleep(6000); }
    await C.running(id); await sleep(3000); return id; };
  // Over the wire a secret is the variable's value; only the stored file keeps it beside an empty one.
  const wire = (all: any) => Object.fromEntries(Object.entries(all).map(([name, entry]: [string, any]) => [name, { ...entry, environment: entry.environment.map(({ secret, ...variable }: any) => (secret ? { ...variable, value: secret } : variable)) }]));
  const setProviders = (all: any) => C.rpc("server.updateSettings", { patch: { providerInstances: wire(all) } });
  const touch = async (instance: string, value: string) => setProviders({ ...C.settings.providerInstances, [instance]: { ...C.settings.providerInstances[instance], environment: [...C.settings.providerInstances[instance].environment, { name: "CHECK_EXTRA", value, sensitive: false }] } });
  const notices = async (id: string) => (await C.view(id)).turnItems.filter((item: any) => /system_notice|error/.test(item.type)).map((item: any) => `${item.type}: ${(item.message ?? item.text ?? item.failure?.message ?? item.title ?? "").slice(0, 160)}`);
  // Nitro asks before it stops a turn.
  const agree = async (): Promise<number> => { let n = 0; for (; n < 4; n++) { const list = await nodes(); if (!has(list, /^Stop agent\?$/)) break; const b = list.findLast((node) => /^(Stop|Stop agent)$/.test(node.label)); if (b) await D.tapAt(b.x + b.w / 2, b.y + b.h / 2); } console.log("STOP DIALOGS", n); return n; };
  const confirm = agree;
  const halt = async () => { await tap(STOP).catch(() => {}); await confirm(); };
  const STOP = /^Stop( agent)?$/; const YOU = /You stopped/;
  await fresh([C.pairingUrl]);
  const foldOnly = /folded/.test(process.env.ONLY ?? "");
  let list: D.Node[] = [];
  if (!foldOnly) {
  const changed = await steps("Settings changed"); await openThread(C.environmentId, changed, "Settings changed"); await sleep(3000); await cap("400-running"); await touch("evalbot", "1");
  const went = await until(async () => (await C.view(changed)).messages.some((m: any) => /steps done/.test(m.text)), 120_000); await sleep(3000); list = await cap("400-settings");
  check(`400 ${APPNAME}: with a provider's settings changed mid-turn, the turn goes on and does not read as stopped`, went && (await C.runs(changed)).length > 1 && !has(list, YOU), { runs: await C.runs(changed), notices: await notices(changed), shown: say(list, /stopped|resum|continu|Cancel|exited/i) });
  const removed = await steps("Provider removed", "evalbot_two"); await openThread(C.environmentId, removed, "Provider removed"); C.put("hang-load"); C.put("hang-session"); await touch("evalbot_two", "2"); await sleep(9000);
  const { evalbot_two: _gone, ...rest } = C.settings.providerInstances; await setProviders(rest); await sleep(5000); C.take("hang-load"); C.take("hang-session"); const said = await seen(/Not continued/, 90_000); await sleep(2000); list = await cap("400-removed");
  check(`400 ${APPNAME}: with the provider removed while the turn was starting again, the thread says why`, said && list.some((node) => /turned off or gone/.test(node.label)) && !has(list, YOU), { shown: say(list, /Not continued|stopped/), notices: await notices(removed) });
  await setProviders(C.settings.providerInstances); await sleep(4000);
  }
  // The server starts again and its vault stays locked.
  // The server gives a secret about half a minute, less than two reads of a busy screen take, so Stop is pressed where it was before the restart.
  const wait = await steps("Waits for its secret", "locked"); await openThread(C.environmentId, wait, "Waits for its secret"); await seen(STOP, 60_000); const spot = find(await nodes(), STOP)!;
  FS.writeFileSync(holdOp, ""); await C.stop(); const from = Date.now(); await C.start();
  const linked = await until(() => C.requests(from).some(({ what }) => /subscribeThread/.test(what) && what.includes(wait)), 40_000); await sleep(3000); D.shoot("400-secret-waiting");
  const noticed = await notices(wait); const at = Math.round((Date.now() - from) / 1000); await D.tapAt(spot.x + spot.w / 2, spot.y + spot.h / 2); D.shoot("400-secret-pressed"); await confirm();
  const ended = await until(async () => (await notices(wait)).some((line: string) => /it was stopped/.test(line)), 60_000); await sleep(3000); list = await cap("400-secret-stopped");
  check(`400 ${APPNAME}: while a cut turn waits for a secret Stop stays offered, and ends the wait`, linked && ended && !noticed.some((line: string) => /Not continued/.test(line)), { linked, at, noticed, ended, notices: await notices(wait), shown: say(list, /stopped|interrupted|Not continued/i) });
  FS.rmSync(holdOp, { force: true }); await C.stop(); await C.start(); await sleep(8000);
  await C.turn(wait, "Something else. [[eval:reply]]"); await openThread(C.environmentId, wait, "Waits for its secret"); await sleep(5000); const folded = await cap("400-folded");
  check(`400 ${APPNAME}: the stopped turn reads "You stopped" once a newer one folds it`, has(folded, /You stopped/), { runs: await C.runs(wait), shown: say(folded, /stopped|interrupted|Worked/i) }); if (foldOnly) return;
  const back = await steps("Secret read late", "locked"); await openThread(C.environmentId, back, "Secret read late");
  FS.writeFileSync(holdOp, ""); await C.stop(); await C.start(); await sleep(14_000); D.shoot("400-secret-late-waiting"); const before = await notices(back); FS.rmSync(holdOp, { force: true });
  const late = await until(async () => (await C.view(back)).messages.some((m: any) => /steps done/.test(m.text)), 180_000); await sleep(3000); list = await cap("400-secret-late");
  check(`400 ${APPNAME}: once the secret is read the other turn goes on`, late && (await C.runs(back)).length > 1 && !has(list, YOU), { before, runs: await C.runs(back), notices: await notices(back) });
  // A Stop pressed during a short cut, first of a turn that still runs, then of one that was continued meanwhile.
  const okay = async () => { let n = 0; for (; n < 3; n++) { const seenNow = await nodes(); if (!has(seenNow, /^Could not stop agent$/)) break; if (n === 0) console.log("ALERT", say(seenNow, /stopped|connected|newer/i).join(" / ")); await tap(/^OK$/i); } return n; };
  // The dialog is opened first, so that the link is down for seconds only.
  const armed = async () => { await tap(STOP); const list2 = await nodes(); const yes = list2.findLast((node) => /^(Stop|Stop agent)$/.test(node.label))!; const no = find(list2, /^Cancel$/)!; if (!has(list2, /^Stop agent\?$/)) throw new Error("No stop dialog"); return async () => { await D.tapAt(yes.x + yes.w / 2, yes.y + yes.h / 2); if (D.APP === "nitro") await D.tapAt(no.x + no.w / 2, no.y + no.h / 2); }; };
  const kept = await steps("Stopped during a cut"); await openThread(C.environmentId, kept, "Stopped during a cut"); await seen(STOP, 60_000); const go = await armed();
  await C.link("cut"); await sleep(1500); await go(); D.shoot("400-cut-pressed"); const early = await C.runs(kept); await C.link("join");
  const recorded = await until(async () => (await C.runs(kept)).some((run) => /interrupted/.test(run)), 60_000); await sleep(3000); list = await cap("400-cut-recorded");
  check(`400 ${APPNAME}: a Stop pressed while the link is down is recorded once it is back`, recorded && !has(list, /^Could not stop agent$/), { early, after: await C.runs(kept), shown: say(list, /stop|interrupted|connected/i) }); await okay();
  C.put("long-continue"); const blind = await steps("Stopped without a link"); await openThread(C.environmentId, blind, "Stopped without a link"); await seen(STOP, 60_000); const go2 = await armed();
  await C.link("cut"); await touch("evalbot", "3"); const continued = await until(async () => (await C.runs(blind)).length > 1, 30_000); await go2(); await C.link("join");
  const refused = await seen(/^Could not stop agent$/, 60_000); const alert = await cap("400-refused"); await okay(); const again = await seen(STOP, 30_000); const active = await C.runs(blind); if (again) { await halt(); await until(async () => !(await C.runs(blind)).some((r) => /running|starting/.test(r)), 30_000); } await cap("400-stopped-new-run"); C.take("long-continue");
  check(`400 ${APPNAME}: a Stop that names a turn continued meanwhile is refused in an alert, and Stop is offered for the new one`, continued && refused && has(alert, /newer turn has already started/) && again && /interrupted/.test((await C.runs(blind)).at(-1) ?? ""), { continued, refused, alert: say(alert, /stopped|connected|newer/i), again, active, after: await C.runs(blind) });
  // Stopped after its notice, while it is still the latest turn.
  const late2 = await steps("Stopped after its notice", "locked"); await openThread(C.environmentId, late2, "Stopped after its notice"); const run = (await C.view(late2)).runs.at(-1).id;
  await setProviders({ ...C.settings.providerInstances, locked: { ...C.settings.providerInstances.locked, enabled: false } }); await seen(/Not continued/, 60_000); await cap("400-notice"); const dispatched = await C.command({ type: "run.interrupt", threadId: late2, runId: run, holdQueue: true }).then(() => "sent", (error) => String(error).slice(0, 200)); const label = await seen(/^(Run i|I)nterrupted$/, 20_000); await cap("400-interrupted");
  check(`400 ${APPNAME}: a cut turn stopped after its notice reads as interrupted while it is the latest`, label, { dispatched, runs: await C.runs(late2), items: (await C.view(late2)).turnItems.slice(-4).map((item: any) => [item.type, item.status]) });
  await setProviders(C.settings.providerInstances); await sleep(4000);
  // In the list, before it is opened.
  const failed = await steps("Failed in the list", "locked"); await openUrl(`${scheme}://`); if (!ios) { D.stop(); await D.launch(); } await setProviders(Object.fromEntries(Object.entries(C.settings.providerInstances).filter(([name]) => name !== "locked"))); await until(async () => (await notices(failed)).some((line: string) => /Not continued/.test(line)), 60_000); await sleep(4000); const rows = await cap("400-list"); const row = find(rows, /^Failed in the list/);
  const near = row ? rows.filter((node) => Math.abs(node.y - row.y) < (ios ? 40 : 110)).map((node) => node.label) : [];
  check(`400 ${APPNAME}: a cut turn whose provider is gone shows Failed in the list until it is opened`, near.some((text) => /\bFailed\b(?! in the list)/.test(text)), near);
  await openThread(C.environmentId, failed, "Failed in the list"); await sleep(4000); if (!ios) D.back(); else await openUrl(`${scheme}://`); await sleep(4000); const opened = await cap("400-list-opened"); const row2 = find(opened, /^Failed in the list/); console.log("OPENED", JSON.stringify(row2 && opened.filter((node) => Math.abs(node.y - row2.y) < (ios ? 40 : 110)).map((node) => node.label)));
  // A continuation that cannot start is tried again until Stop.
  const retry = await steps("Retried until stopped"); await openThread(C.environmentId, retry, "Retried until stopped"); C.put("fail-load"); await touch("evalbot", "4"); await sleep(12_000); await cap("400-retrying"); const pending = await C.view(retry); console.log("RETRYING", JSON.stringify([pending.runs.map((r: any) => [r.status, r.restartRetryPending]), pending.thread.runtime?.status, await notices(retry)]));
  if (has(await nodes(), STOP)) { await halt(); await until(async () => (await notices(retry)).some((line: string) => /it was stopped/.test(line)), 30_000); } await sleep(3000); list = await cap("400-retry-stopped"); C.take("fail-load");
  check(`400 ${APPNAME}: after Stop ends a pending retry nothing advises retrying`, (await notices(retry)).some((line: string) => /it was stopped/.test(line)) && !list.some((node) => /retry the turn|try again|send .*again/i.test(node.label)), { notices: await notices(retry), shown: say(list, /retry|again|stopped/i) });
});

await section("402 folded", async () => {
  const id = await A.launch("Cut then stopped", "Take the steps. [[chk:long-steps]]", { wait: false }); await A.running(id); await sleep(3000); await fresh([A.pairingUrl]); await openThread(A.environmentId, id, "Cut then stopped"); await sleep(3000);
  const kinds = async () => (await A.view(id)).turnItems.filter((item: any) => /system_notice|interrupt/.test(item.type)).map((item: any) => `${item.type}: ${(item.message ?? item.text ?? "").slice(0, 100)}`);
  A.put("fail-load"); const all = A.settings.providerInstances; await A.rpc("server.updateSettings", { patch: { providerInstances: { ...all, evalbot: { ...all.evalbot, environment: [...all.evalbot.environment, { name: "CHECK_EXTRA", value: "1", sensitive: false }] } } } }); await sleep(12_000);
  await tap(/^Stop( agent)?$/); await sleep(1500); for (let n = 0; n < 4; n++) { const list = await nodes(); if (!has(list, /^Stop agent\?$/)) break; const b = list.findLast((node) => /^(Stop|Stop agent)$/.test(node.label)); if (b) await D.tapAt(b.x + b.w / 2, b.y + b.h / 2); await sleep(1000); }
  const stopped = await until(async () => (await kinds()).some((line: string) => /it was stopped/.test(line)), 40_000); A.take("fail-load"); await sleep(3000); const latest = await cap("402-latest"); await sleep(3000);
  await A.turn(id, "Something else. [[eval:reply]]"); await sleep(4000); const folded = await cap("402-folded");
  check(`402 ${APPNAME}: a cut turn that was stopped says so while it is the latest`, stopped && has(latest, /it was stopped/), { stopped, kinds: await kinds(), shown: say(latest, /stopped|interrupted/i) });
  check(`402 ${APPNAME}: and reads "You stopped" once a newer turn has folded it`, has(folded, /You stopped/), { runs: await A.runs(id), shown: say(folded, /stopped|interrupted|Worked/i) });
});

await section("403 sent once", async () => {
  await fresh([A.pairingUrl]); await A.hold("any", "orchestration\\.(subscribeThread|getThread(Projection|Family))|/api/orchestration/threads/");
  const known = new Set((A.db((db) => db.prepare("SELECT DISTINCT thread_id AS id FROM orchestration_v2_projection_messages").all()) as any[]).map((row) => row.id));
  await openUrl(`${scheme}://new`); await sleep(6000); let list = await nodes(); if (!list.some((node) => node.type === "EditText") && has(list, /^acme-app/)) { await tap(/^acme-app/); await sleep(4000); list = await nodes(); }
  const box = list.findLast((node) => node.type === "EditText")!; await D.tapAt(box.x + box.w / 2, box.y + box.h / 2); await sleep(2000); await D.type("SENT-ONCE say hello [[eval:stream:12:0]]"); await sleep(2000); await cap("403-typed"); await tap(/^(Send|Send message|Start|Submit)$/);
  let id = ""; await until(() => { id = (A.db((db) => db.prepare("SELECT DISTINCT thread_id AS id FROM orchestration_v2_projection_messages").all()) as any[]).map((row) => row.id).find((entry) => !known.has(entry)) ?? ""; return id !== ""; }, 60_000);
  await until(async () => (await A.view(id)).messages.some((m: any) => m.role === "assistant" && !m.streaming), 60_000); await sleep(6000);
  const reply = (await A.view(id)).messages.filter((m: any) => m.role === "assistant" && m.text.trim()).at(-1).text.trim().split(/\n+/).at(-1).slice(-40).replace(/[^\w ]/g, ".");
  const look = (all: D.Node[]) => ({ sent: [...new Set(all.filter((node) => /SENT-ONCE/.test(node.label) && node.y > 320).map((node) => Math.round(node.y / 40)))].length, sentAt: find(all, /^SENT-ONCE/)?.y, replyAt: find(all, new RegExp(reply))?.y, loading: has(all, /Loading messages/) });
  const held = look(await cap("403-held")); await A.release("any"); await sleep(8000); const loaded = look(await cap("403-loaded"));
  check(`403 ${APPNAME}: the first message, still shown as sent, shows once above the newer reply`, held.loading && held.sent === 1 && loaded.sent === 1 && held.replyAt !== undefined && held.replyAt > (held.sentAt ?? Infinity), { held, loaded });
});

await section("401 stop dialog", async () => {
  const id = await A.launch("Stopped once", "Take the steps. [[chk:long-steps]]", { wait: false }); await A.running(id); await fresh([A.pairingUrl]); await openThread(A.environmentId, id, "Stopped once"); await sleep(3000);
  const counts: number[] = [];
  for (let round = 0; round < 4; round++) {
    await tap(/^Stop( agent)?$/); await sleep(1500); await cap(`401-round-${round}-asked`); let n = 0;
    for (; n < 5; n++) { const list = await nodes(); if (!has(list, /^Stop agent\?$/)) break; await tap(/^Cancel$/); await cap(`401-round-${round}-cancelled-${n}`); }
    counts.push(n); await sleep(1500);
  }
  check(`401 ${APPNAME}: one press of Stop asks once`, counts.every((n) => n === 1), { dialogsPerPress: counts, runs: await A.runs(id) });
  await A.interrupt(id).catch(() => {});
});
};
