// Temporary, not for merge: presses the hold card's buttons in a built mobile client, against a disposable server.
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
import { BASE, OUT as ROOT_OUT, addProject, pairingUrl, sleep, startServer, stopServer } from "./tmp-191-lib.ts";

const APP = process.env.CHECK_APP as "expo" | "nitro";
const BEFORE = process.env.CHECK_REV === "base";
const ios = process.env.CHECK_PLATFORM === "ios";
const bundle = APP === "expo" ? "com.t3tools.t3code" : "com.t3tools.nitrotrial";
const scheme = APP === "expo" ? "t3code" : "t3nitro";
const port = 14191;
const OUT = Path.join(ROOT_OUT, "shots");
FS.mkdirSync(OUT, { recursive: true });
const run = (cmd: string, args: string[], timeout = 180_000) => CP.execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, timeout, stdio: ["ignore", "pipe", "pipe"] });
const adb = (...args: string[]) => run("adb", args);
const simctl = (...args: string[]) => run("xcrun", ["simctl", ...args], 900_000);
let udid = "";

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
  // A simulator that is still busy refuses input, and says that none was sent, so sending it again is safe.
  if (ios) for (let attempt = 1; ; attempt++) {
    try { run("axe", ["tap", "-x", String(Math.round(x)), "-y", String(Math.round(y)), "--udid", udid]); break; }
    catch (error) { if (attempt === 6 || !String(error).includes("No input was sent")) throw error; await sleep(5000); }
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
  try { await body(); } catch (error) { check(`${name}: ran to its end`, false, String(error).slice(0, 400)); await cap(`error-${name.replace(/\W+/g, "-")}`).catch(() => {}); }
};

const [granted, denied] = ["granted", "denied"].map((name) => Path.join(BASE, "workspace", name)) as [string, string];
for (const folder of [granted, denied]) FS.mkdirSync(folder, { recursive: true });
await startServer(port, granted);
addProject(denied);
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
  simctl("privacy", udid, "revoke", "camera", bundle);
  simctl("launch", "--terminate-running-process", udid, bundle);
} else {
  for (const permission of ["CAMERA", "POST_NOTIFICATIONS"]) {
    adb("shell", "pm", "revoke", bundle, `android.permission.${permission}`);
  }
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


const PAGE = `${scheme}://settings/diagnostics`;
const CHECK = /^Check now$/;
const DENIED = /does not have permission to read .*denied/;
const run2 = async (name: string, done: (seen: Node[]) => boolean) => {
  for (let attempt = 1; attempt <= 3; attempt++) {
    await tap(CHECK);
    for (let wait = 0; wait < 10; wait++) { const seen = await nodes(); if (done(seen)) return cap(name); await sleep(2000); }
  }
  return cap(`${name}-gave-up`);
};
await section("permission check", async () => {
  await openUrl(PAGE);
  await waitFor(CHECK);
  const before = await cap("before");
  check("nothing is claimed before a check", !has(before, /^Nothing is missing\.$/));
  FS.chmodSync(denied, 0o000);
  const listed = await run2("denied", (seen) => has(seen, DENIED));
  check("the denied folder is listed with its fix", has(listed, DENIED) && has(listed, /give the user that runs .* permission to read this path/));
  check("the granted folder is not listed", !has(listed, /to read .*granted/));
  const refused = listed.filter((n) => /not allowed/.test(n.label)).map((n) => n.label);
  // The simulator denies the camera. On Android both were withdrawn before the app ever asked.
  if (ios) check("the denied camera is listed", has(listed, /not allowed to use this device.s camera/), refused);
  else check("what was never asked for is not listed", refused.length === 0, refused);
  check("the microphone, never asked for or granted, is not", !has(listed, /microphone/));
  FS.chmodSync(denied, 0o700);
  const after = await run2("granted", (seen) => !has(seen, DENIED) && has(seen, /^Nothing is missing\.$/));
  check("it is gone after the next check once access was granted", !has(after, DENIED) && has(after, /^Nothing is missing\.$/));
});
FS.chmodSync(denied, 0o700);
await stopServer();
for (const { name, ok, detail } of results) console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`);
process.exit(results.every((r) => r.ok) && results.length > 0 ? 0 : 1);
