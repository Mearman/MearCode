// Temporary, not for merge: answers waiting requests in a built mobile client while no thread can sync.
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
import { ROOT, SECRET, check, finish, held, itemOf, off, on, secretCardFields, sleep, until, withServer } from "./tmp-509-env.ts";

const APP = process.env.CHECK_APP as "expo" | "nitro";
const ios = process.env.CHECK_PLATFORM === "ios";
const bundle = APP === "expo" ? "com.t3tools.t3code" : "com.t3tools.nitrotrial";
const scheme = APP === "expo" ? "t3code" : "t3nitro";
const OUT = Path.join(ROOT, "out/shots");
FS.mkdirSync(OUT, { recursive: true });
const run = (cmd: string, args: string[], timeout = 180_000) => CP.execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, timeout, stdio: ["ignore", "pipe", "pipe"] });
const adb = (...args: string[]) => run("adb", args);
const simctl = (...args: string[]) => run("xcrun", ["simctl", ...args], 900_000);
let udid = "";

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
let maestroOnly = false;
const maestroNodes = (): Node[] => {
  const out = run(process.env.MAESTRO!, ["hierarchy"], 120_000);
  const found: Node[] = [];
  const walk = (node: any) => {
    const read = (name: string) => String(node.attributes?.[name] ?? "");
    const box = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(read("bounds"));
    if (box) {
      const [x1, y1, x2, y2] = box.slice(1).map(Number) as [number, number, number, number];
      for (const label of new Set([read("text"), read("accessibilityText"), read("hintText")].filter(Boolean)))
        found.push({ label, value: "", type: read("class").split(".").at(-1)!, x: x1, y: y1, w: x2 - x1, h: y2 - y1, off: node.enabled === false || read("enabled") === "false" });
    }
    node.children?.forEach(walk);
  };
  walk(JSON.parse(out.slice(out.indexOf("{"))));
  return found;
};
const androidNodes = (): Node[] => {
  // The dump waits for a still screen and leaves the last file where a running turn's clock keeps it moving.
  adb("shell", "rm", "-f", "/sdcard/ui.xml");
  for (let attempt = 0; attempt < 2 && !maestroOnly; attempt++) { try { adb("shell", "uiautomator", "dump", "/sdcard/ui.xml"); if (/ui\.xml/.test(adb("shell", "ls", "/sdcard/"))) break; } catch {} if (attempt === 1 && process.env.MAESTRO) maestroOnly = true; }
  if (maestroOnly) return maestroNodes();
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
    try { const read = ios ? iosNodes() : androidNodes(); if (read.length === 0) throw new Error("The screen read came back empty"); return read; } catch (error) { if (attempt === 8) throw error; await sleep(3000); }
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
  if (ios) for (let attempt = 1; ; attempt++) {
    try { run("axe", ["tap", "-x", String(Math.round(x)), "-y", String(Math.round(y)), "--udid", udid]); break; }
    catch (error) {
      const text = String((error as any).stderr ?? error); console.log(`TAP ${attempt} ${text.trim().slice(0, 160)}`);
      // One that may have landed is not repeated here; whoever pressed looks at the screen again.
      if (/may have been sent/.test(text)) break;
      if (attempt === 6) throw error;
      await sleep(3000);
    }
  }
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
const size = async () => { const seen = await nodes(); return { width: Math.max(...seen.map((n) => n.x + n.w)), height: Math.max(...seen.map((n) => n.y + n.h)) }; };
const drag = async (from: number, to: number) => { const { width, height } = await size(); const [x, y1, y2] = [width / 2, height * from, height * to].map((v) => String(Math.round(v))) as [string, string, string]; if (ios) run("axe", ["swipe", "--start-x", x, "--start-y", y1, "--end-x", x, "--end-y", y2, "--duration", "0.4", "--udid", udid]); else adb("shell", "input", "swipe", x, y1, x, y2, "500"); await sleep(2000); };
const type = async (text: string) => { if (ios) run("axe", ["type", text, "--udid", udid]); else adb("shell", "input", "text", text.replaceAll(" ", "%s")); await sleep(2500); };
const back = () => adb("shell", "input", "keyevent", "4");
const openUrl = async (url: string) => {
  if (ios) { simctl("openurl", udid, url); await sleep(4000); if (has(await nodes(), /^Open$/)) await tap(/^Open$/); }
  else { adb("shell", `am start -a android.intent.action.VIEW -d '${url}' ${bundle}`); await sleep(5000); }
};
const section = async (name: string, body: () => Promise<void>) => {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  console.log(`\n##### ${name}`);
  off("hold-byid", "hold-list", "fail-byid", "fail-list"); on("hold-thread");
  try { await body(); } catch (error) { check(`${name}: ran to its end`, false, String(error).slice(0, 400)); await cap(`error-${name.replace(/\W+/g, "-")}`).catch(() => {}); }
};

await withServer(async (server) => {
if (ios) {
  const listed = JSON.parse(simctl("list", "devices", "available", "-j")).devices as Record<string, any[]>;
  const [runtime, devices] = Object.entries(listed).filter(([name, all]) => name.includes("iOS") && all.some((d) => d.name === "iPhone 17 Pro")).sort(([x], [y]) => x.localeCompare(y, "en", { numeric: true })).at(-1)!;
  udid = devices.find((d) => d.name === "iPhone 17 Pro").udid;
  console.log("SIMULATOR", runtime);
  simctl("boot", udid); simctl("bootstatus", udid, "-b");
  simctl("install", udid, process.env.CHECK_BINARY!); simctl("ui", udid, "appearance", "light");
  simctl("spawn", udid, "defaults", "write", "com.apple.launchservices.schemeapproval", `com.apple.CoreSimulator.CoreSimulatorBridge-->${scheme}`, bundle);
  // The boot burst leaves the runner too slow to judge what the app shows.
  for (let i = 0; i < 40; i++) { const load = Number(run("sysctl", ["-n", "vm.loadavg"]).split(/\s+/)[1]); console.log(`LOAD ${load}`); if (load < 15) break; await sleep(30_000); }
  simctl("launch", "--terminate-running-process", udid, bundle);
} else {
  adb("reverse", `tcp:${server.port}`, `tcp:${server.port}`);
  adb("shell", "cmd", "uimode", "night", "no");
  for (const scale of ["window_animation_scale", "transition_animation_scale", "animator_duration_scale"]) adb("shell", "settings", "put", "global", scale, "0");
  adb("shell", "monkey", "-p", bundle, "-c", "android.intent.category.LAUNCHER", "1");
}
await sleep(25_000);
await cap("first-launch");
const FORM = /^Or enter the address and code$|^Pairing code$/i;
await openUrl(`${scheme}://connections/new?pairingUrl=${encodeURIComponent(await server.pairingUrl())}&autoConnect=1`);
await sleep(15_000);
for (let attempt = 0; attempt < 5 && has(await nodes(), FORM); attempt++) { await tap(/^Add environment$/i); await sleep(8000); }
await cap("paired");

const show = async (id: string, title: string) => { await openUrl(`${scheme}://threads/${encodeURIComponent(server.environmentId)}/${encodeURIComponent(id)}`); await waitFor(new RegExp(`^${title}`), 90_000); await sleep(3000); };
const FIRST = /^First\b/;
const SECOND = /^Second\b/;
const SUBMIT = /^Submit answers?$/;
const ALLOW = /^Allow once$/;
const ALLOW_ANY = /^(Allow|Approve|Always)/;
const DECLINE = /^Decline$/;
const REJECT = /^Reject$/;
const RETRY = /^Couldn.t load work\. Tap to retry\.$/;
const LOADING = /^Loading…$/;
const TAIL = /TAIL-OF-THE-TEXT/;
const TOKEN = /^Check token/;
const seen = (match: RegExp, ms = 60_000) => until(async () => has(await nodes(), match), ms);
const gone = (match: RegExp, ms = 40_000) => until(async () => !has(await nodes(), match), ms);
const said = (list: Node[]) => ({ held: held(), says: list.filter((node) => /^Loading messages/.test(node.label)).map((node) => node.label) });
const answered = (id: string) => async () => (await server.view(id)).runtimeRequests.every((entry: any) => entry.status !== "pending");
const answer = async (id: string, option: RegExp) => { await press(option, async () => (await nodes()).some((node) => SUBMIT.test(node.label) && !node.off)); await press(SUBMIT, answered(id)); return server.outcome(id); };


const COMPOSER = /^Ask anything/;
/** The card's title and its last button are both between the header and the top of the composer. */
const inView = (list: Node[]) => {
  const title = list.findLast((node) => /^(Check token|To run the build there)/.test(node.label) && !/EditText|TextField/.test(node.type));
  const last = find(list, DECLINE);
  const composer = find(list, COMPOSER);
  const header = list.find((node) => /^acme-app/.test(node.label));
  const places = { title: title?.y, buttonEnd: last && last.y + last.h, composer: composer?.y, headerEnd: header && header.y + header.h };
  return { ok: !!title && !!last && !!composer && title.y >= (places.headerEnd ?? 0) && places.buttonEnd! <= composer.y, places };
};
const sync = async (name: string, script: string) => section(name, async () => {
  const title = `${name[0]!.toUpperCase()}${name.slice(1)}`; const id = await server.launch(title, script); await show(id, title);
  await seen(DECLINE); const before = inView(await cap(`${name.replace(/\W+/g, "-")}-before-sync`));
  check(`${name}: the card is in view before the sync`, before.ok && held(), before.places);
  off("hold-thread");
  const synced = await until(async () => !(await nodes()).some((node) => /Loading messages/.test(node.label)), 60_000); await sleep(8000);
  const list = await cap(`${name.replace(/\W+/g, "-")}-after-sync`); const after = inView(list);
  check(`${name}: the card is still in view after it, once`, synced && after.ok && list.filter((node) => node.type !== "TextView" && DECLINE.test(node.label)).length <= 1, { synced, ...after.places, scroll: has(list, /^Scroll to (bottom|end)$/i) });
});
await sync("short thread", "secret");
await sync("long thread", "secret-long");
await sync("short thread again", "secret");
await sync("link card", "link");
await section("setting on", async () => {
  await openUrl(`${scheme}://settings/follow-ups`); await sleep(3000);
  const list = await cap("setting"); const row = find(list, /^Open threads at your last message/);
  if (!row) throw new Error("No setting to turn on");
  const { width } = await size(); await tapAt(APP === "nitro" || ios || !/Switch/.test(row.type) ? width * 0.88 : row.x + row.w / 2, row.y + row.h / 2); await cap("setting-on");
});
await sync("long thread at last message", "secret-long");
off("hold-thread");
});
finish(OUT);
