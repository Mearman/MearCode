// Temporary, not for merge: presses the hold card's buttons in a built mobile client, against a disposable server.
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
import { BASE, OUT as ROOT_OUT, SEED, pairingUrl, runLine, runs, sleep, startServer, stopServer } from "./tmp-530-lib.ts";

const APP = process.env.CHECK_APP as "expo" | "nitro";
const BEFORE = process.env.CHECK_REV === "base";
const ios = process.env.CHECK_PLATFORM === "ios";
const bundle = APP === "expo" ? "com.t3tools.t3code" : "com.t3tools.nitrotrial";
const scheme = APP === "expo" ? "t3code" : "t3nitro";
const { port, environmentId, threads: T } = JSON.parse(FS.readFileSync(SEED, "utf8"));
const OUT = Path.join(ROOT_OUT, "shots");
FS.mkdirSync(OUT, { recursive: true });
const run = (cmd: string, args: string[], timeout = 180_000) => CP.execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, timeout, stdio: ["ignore", "pipe", "pipe"] });
const adb = (...args: string[]) => run("adb", args);
const simctl = (...args: string[]) => run("xcrun", ["simctl", ...args], 900_000);
let udid = "";
/** AXe refuses input when a loaded runner lists the simulator's displays too slowly. It says when nothing was sent, and only then is a repeat safe. False means part of the input may have gone. */
const axeInput = async (...args: string[]) => {
  for (let attempt = 1; ; attempt++) {
    try { run("axe", [...args, "--verbose", "--udid", udid]); return true; } catch (error) {
      console.log(`AXE RECEIPT ${String((error as { stdout?: string }).stdout).slice(0, 3000)}`);
      if (String(error).includes("Some input may have been sent")) return false;
      if (attempt === 40 || !String(error).includes("No input was sent.")) throw error;
      console.log(`AXE REFUSED ${args[0]} (attempt ${attempt})`);
      await sleep(2000);
    }
  }
};

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
const check = (name: string, ok: boolean, detail: unknown = "") => {
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  results.push({ name, ok, detail: text });
  console.log(`${ok ? "PASS" : "FAIL"} ${name} | ${text}`);
};

interface Node { label: string; value: string; type: string; x: number; y: number; w: number; h: number; off: boolean }
const unescape = (text: string) => text.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const iosNodes = (): Node[] => {
  const found: Node[] = [];
  const walk = (node: any) => {
    if ((node.AXLabel || node.AXValue) && node.frame) found.push({ label: String(node.AXLabel ?? "").replace(/…[\n\u2028 ]/g, ""), value: String(node.AXValue ?? ""), type: node.type ?? "?", x: node.frame.x, y: node.frame.y, w: node.frame.width, h: node.frame.height, off: node.enabled === false });
    node.children?.forEach(walk);
  };
  JSON.parse(run("axe", ["describe-ui", "--udid", udid])).forEach(walk);
  return found;
};
const androidNodes = (): Node[] => {
  adb("shell", "uiautomator", "dump", "/sdcard/ui.xml");
  return [...adb("exec-out", "cat", "/sdcard/ui.xml").matchAll(/<node [^>]*>/g)].flatMap(([tag]) => {
    const read = (name: string) => unescape(new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? "");
    const box = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(read("bounds"));
    if (!box) return [];
    const [x1, y1, x2, y2] = box.slice(1).map(Number) as [number, number, number, number];
    const base = { value: read("checkable") === "true" ? (read("checked") === "true" ? "1" : "0") : "", type: read("class").split(".").at(-1)!, x: x1, y: y1, w: x2 - x1, h: y2 - y1, off: read("enabled") === "false" };
    const labels = [...new Set([read("text"), read("content-desc")])].filter(Boolean);
    if (labels.length === 0 && base.value !== "") labels.push("");
    return labels.map((label) => ({ ...base, label }));
  });
};
const nodes = async (): Promise<Node[]> => {
  for (let attempt = 0; ; attempt++) {
    try { return ios ? iosNodes() : androidNodes(); } catch (error) { if (attempt === 8) throw error; await sleep(3000); }
  }
};
const find = (seen: Node[], match: RegExp) => seen.findLast((node) => match.test(node.label) && node.type === "Button") ?? seen.findLast((node) => match.test(node.label));
const has = (seen: Node[], match: RegExp) => find(seen, match) !== undefined;
let step = 0;
const cap = async (name: string) => {
  const file = Path.join(OUT, `${String(++step).padStart(2, "0")}-${name}`);
  if (ios) simctl("io", udid, "screenshot", `${file}.png`);
  else FS.writeFileSync(`${file}.png`, CP.execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 28 }));
  const seen = await nodes();
  const lines = seen.map((node) => [node.type, node.label.replace(/\s+/g, " "), node.value, [node.x, node.y, node.w, node.h].map(Math.round).join(","), node.off ? "disabled" : ""].join(" | "));
  FS.writeFileSync(`${file}.txt`, lines.join("\n"));
  console.log(`== ${Path.basename(file)}\n${lines.map((line) => `   ${line.slice(0, 200)}`).join("\n")}`);
  return seen;
};
const waitFor = async (match: RegExp, ms = 60_000) => {
  const end = Date.now() + ms;
  for (;;) { const found = find(await nodes(), match); if (found) return found; if (Date.now() > end) throw new Error(`Nothing on screen matches ${match}`); await sleep(1500); }
};
const tapAt = async (x: number, y: number) => {
  if (ios) await axeInput("tap", "-x", String(Math.round(x)), "-y", String(Math.round(y)));
  else adb("shell", "input", "tap", String(Math.round(x)), String(Math.round(y)));
  await sleep(2500);
};
const tap = async (match: RegExp) => { const node = find(await nodes(), match); if (!node) throw new Error(`Nothing to tap matches ${match}`); console.log(`tap ${node.label.slice(0, 60)}`); await tapAt(node.x + node.w / 2, node.y + node.h / 2); };
/** A loaded runner can lose a press, so this repeats it until its effect shows, and says how many it took. */
const press = async (match: RegExp, done: () => Promise<boolean> | boolean, tries = 4) => {
  for (let attempt = 1; attempt <= tries; attempt++) {
    if (has(await nodes(), match)) await tap(match);
    for (let wait = 0; wait < 8; wait++) { if (await done()) return attempt; await sleep(1500); }
  }
  return 0;
};
const size = async () => { const seen = await nodes(); const app = seen.find((n) => n.type === "Application"); if (app) return { width: app.w, height: app.h }; return { width: Math.max(...seen.map((n) => n.x + n.w)), height: Math.max(...seen.map((n) => n.y + n.h)) }; };
const drag = async (from: number, to: number) => { const { width, height } = await size(); const [x, y1, y2] = [width / 2, height * from, height * to].map((v) => String(Math.round(v))) as [string, string, string]; if (ios) await axeInput("swipe", "--start-x", x, "--start-y", y1, "--end-x", x, "--end-y", y2, "--duration", "0.4"); else adb("shell", "input", "swipe", x, y1, x, y2, "500"); await sleep(2000); };
const type = async (text: string) => { if (ios) await axeInput("type", text); else adb("shell", "input", "text", text.replaceAll(" ", "%s")); await sleep(2500); };
const back = () => adb("shell", "input", "keyevent", "4");
const openUrl = async (url: string) => {
  if (ios) { simctl("openurl", udid, url); await sleep(4000); if (has(await nodes(), /^Open$/)) await tap(/^Open$/); }
  else { adb("shell", `am start -a android.intent.action.VIEW -d '${url}' ${bundle}`); await sleep(5000); }
};
/** Each iOS app passed every other section already. */
const ONLY = process.env.ONLY ?? "";
const relaunch = async () => {
  if (ios) simctl("launch", "--terminate-running-process", udid, bundle);
  else { adb("shell", "am", "force-stop", bundle); adb("shell", "monkey", "-p", bundle, "-c", "android.intent.category.LAUNCHER", "1"); }
  await sleep(12_000);
};
const section = async (name: string, body: () => Promise<void>) => {
  if (ONLY && !new RegExp(ONLY).test(name)) return;
  console.log(`\n##### ${name}`);
  try { await relaunch(); await body(); } catch (error) { check(`${name}: ran to its end`, false, String(error).slice(0, 400)); await cap(`error-${name.replace(/\W+/g, "-")}`).catch(() => {}); }
};

process.on("uncaughtException", async (error) => { console.error(error); await stopServer(); process.exit(1); });
FS.rmSync(BASE, { recursive: true, force: true });
FS.cpSync(`${BASE}.seed`, BASE, { recursive: true, verbatimSymlinks: true });
const worktrees = Path.join(BASE, "worktrees");
FS.chmodSync(worktrees, 0o500);
await startServer(port);
if (ios) {
  const listed = JSON.parse(simctl("list", "devices", "available", "-j")).devices as Record<string, any[]>;
  const [runtime, devices] = Object.entries(listed).filter(([name, all]) => name.includes("iOS") && all.some((d) => d.name === "iPhone 17 Pro")).sort(([x], [y]) => x.localeCompare(y, "en", { numeric: true })).at(-1)!;
  udid = devices.find((d) => d.name === "iPhone 17 Pro").udid;
  console.log("SIMULATOR", runtime);
  if (devices.find((d) => d.udid === udid).state !== "Booted") simctl("boot", udid);
  simctl("bootstatus", udid, "-b");
  try { simctl("uninstall", udid, bundle); } catch {}
  simctl("install", udid, process.env.CHECK_BINARY!); simctl("ui", udid, "appearance", "light");
  simctl("spawn", udid, "defaults", "write", "com.apple.launchservices.schemeapproval", `com.apple.CoreSimulator.CoreSimulatorBridge-->${scheme}`, bundle);
  // The boot burst leaves the runner too slow to judge what the app shows.
  for (let i = 0; i < 40; i++) { const load = Number(run("sysctl", ["-n", "vm.loadavg"]).split(/\s+/)[1]); console.log(`LOAD ${load}`); if (load < 15) break; await sleep(30_000); }
  simctl("launch", "--terminate-running-process", udid, bundle);
} else {
  adb("reverse", `tcp:${port}`, `tcp:${port}`);
  adb("shell", "cmd", "uimode", "night", "no");
  adb("shell", "monkey", "-p", bundle, "-c", "android.intent.category.LAUNCHER", "1");
}
await sleep(25_000);
await cap("first-launch");
const FORM = /^Or enter the address and code$|^Pairing code$/i;
await openUrl(`${scheme}://connections/new?pairingUrl=${encodeURIComponent(pairingUrl(port))}&autoConnect=1`);
await sleep(15_000);
await cap("pairing-link");
for (let attempt = 0; attempt < 5 && has(await nodes(), FORM); attempt++) { await tap(/^Add environment$/i); await sleep(8000); }
await cap("paired");

const TITLES: Record<string, RegExp> = { busy: /Stopped, work still running/, stopResume: /Stopped, resume the queue/, stopCancel: /Stopped, cancel from the composer/, stopSend: /Stopped, send a new message/, worktree: /Worktree setup failed/, limit: /Usage limit reached/, machineOff: /Provider off for the machine/, projectOff: /Provider off for the project/ };
const show = async (key: string) => { await openUrl(`${scheme}://threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(T[key])}`); await waitFor(TITLES[key]!, 90_000); await sleep(5000); };

const EXPECT_BUG = process.env.CHECK_REV === "before";
const thread = (key: string, rest = "") => `${scheme}://threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(T[key])}${rest}`;
/** Only the queue sheet shows a held message's text. */
const QUEUED = /^Then update the README$/;
const SHEET = /^Sheet Grabber$/;
const openQueue = async () => {
  await show("stopResume");
  if (has(await nodes(), QUEUED)) throw new Error("A queued message shows without the sheet");
  await press(/^2 queued|queued messages?$|^Open queue, 2 messages$/i, async () => has(await nodes(), QUEUED));
  const seen = await cap("queue-sheet");
  if (!has(seen, QUEUED)) throw new Error("The queue sheet did not open");
};
await section("queue sheet", async () => {
  await openQueue();
  await openUrl(thread("stopCancel"));
  await waitFor(TITLES.stopCancel!, 60_000);
  await sleep(4000);
  const seen = await cap("queue-then-link");
  check("a link to another thread closes the queue sheet", has(seen, TITLES.stopCancel!) && !has(seen, QUEUED) && !has(seen, SHEET), { queue: has(seen, QUEUED), sheet: has(seen, SHEET) });
});
await section("queue sheet, same thread", async () => {
  await openQueue();
  await openUrl(thread("stopResume"));
  await sleep(4000);
  check("a link to the same thread leaves its queue sheet open", has(await cap("queue-same-thread"), QUEUED));
});
await section("queue sheet, git link", async () => {
  // What the Git sheet of the linked thread shows by itself.
  const GIT = /^(Refresh repository status|Pull latest|Review changes|Branches & worktrees)/;
  await openUrl(thread("stopSend", "/git"));
  await sleep(8000);
  const alone = (await cap("git-alone")).filter((n) => GIT.test(n.label)).map((n) => n.label);
  if (alone.length === 0) throw new Error("The Git sheet shows none of the expected rows");
  await relaunch();
  await openQueue();
  await openUrl(thread("stopCancel", "/git"));
  await sleep(8000);
  const seen = await cap("queue-then-git-link");
  check("a link to another thread's Git sheet shows it in place of the queue sheet", !has(seen, QUEUED) && has(seen, GIT) && (!ios || has(seen, SHEET)), { alone, queue: has(seen, QUEUED), sheet: has(seen, SHEET) });
  await openUrl(thread("stopSend"));
  await sleep(4000);
  const after = await cap("git-then-link");
  check("and a link from there closes the Git sheet", has(after, TITLES.stopSend!) && !has(after, SHEET) && !has(after, QUEUED), { sheet: has(after, SHEET), queue: has(after, QUEUED) });
});
await section("model picker", async () => {
  await show("stopResume");
  const FIND = /^Find a model$|^Search models/i;
  const presses = await press(/^Model and reasoning settings|^eval\/scripted|^Model\b/i, async () => has(await nodes(), FIND) || has(await nodes(), SHEET), 2);
  const open = await cap("model-picker");
  if (!presses) throw new Error("The model picker did not open");
  await openUrl(thread("stopCancel"));
  await sleep(4000);
  const seen = await cap("model-picker-then-link");
  check("a link to another thread closes the model picker", has(open, FIND) && !has(seen, FIND) && !has(seen, SHEET), { sheet: has(seen, SHEET) });
});
await section("snooze list", async () => {
  await show("stopResume");
  await press(TITLES.stopResume!, async () => has(await nodes(), /^Snooze until/), 3);
  await cap("title-menu");
  await openUrl(thread("stopCancel"));
  await sleep(4000);
  check("a link to another thread closes the title menu", !has(await cap("title-menu-then-link"), /^Snooze until/));
  await show("stopResume");
  await press(TITLES.stopResume!, async () => has(await nodes(), /^Snooze until/), 3);
  await press(/^Snooze until/, async () => has(await nodes(), /^Custom…?$/), 2);
  const open = await cap("snooze-list");
  if (!has(open, /^Custom…?$/)) throw new Error("The snooze list did not open");
  await openUrl(thread("stopCancel"));
  await sleep(4000);
  check("a link to another thread closes the snooze list", !has(await cap("snooze-list-then-link"), /^Custom…?$/));
});
await section("a sheet in another tab", async () => {
  await show("stopResume");
  await openUrl(`${scheme}://connect-onboarding`);
  await sleep(5000);
  const open = await cap("settings-sheet");
  if (ios && !has(open, SHEET)) throw new Error("The Settings sheet did not open");
  await openUrl(thread("stopCancel"));
  await sleep(5000);
  const seen = await cap("settings-sheet-then-link");
  check("a link to a thread closes the sheet open in the tab it leaves", has(seen, TITLES.stopCancel!) && !has(seen, SHEET), { sheet: has(seen, SHEET) });
});
await section("files sheet", async () => {
  await show("stopResume");
  await tap(/^(Open files|Files)$/);
  await sleep(3000);
  console.log("INFO files opened as a sheet:", has(await cap("files"), SHEET));
  await openUrl(thread("stopCancel"));
  await sleep(4000);
  const seen = await cap("files-then-link");
  check("a link to another thread closes the files sheet", has(seen, TITLES.stopCancel!) && !has(seen, SHEET), { sheet: has(seen, SHEET) });
});
if (EXPECT_BUG) console.log("INFO this is the app before the fix, so failures above show the fault");
FS.writeFileSync(Path.join(OUT, "results.json"), JSON.stringify(results, null, 2));
FS.chmodSync(worktrees, 0o700);
await stopServer();
const failed = results.filter((r) => !r.ok);
console.log(`\n===== ${results.length - failed.length} passed, ${failed.length} failed`);
for (const { name, detail } of failed) console.log(`FAIL ${name} | ${detail}`);
process.exit(0);
