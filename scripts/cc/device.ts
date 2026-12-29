// Temporary, not for merge: reads and presses a built mobile client on an emulator or a simulator.
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
import { ROOT, sleep } from "./env.ts";

export const APP = process.env.CHECK_APP as "expo" | "nitro";
export const ios = process.env.CHECK_PLATFORM === "ios";
export const bundle = APP === "expo" ? "com.t3tools.t3code" : "com.t3tools.nitrotrial";
export const scheme = APP === "expo" ? "t3code" : "t3nitro";
export const OUT = Path.join(ROOT, "out/shots");
FS.mkdirSync(OUT, { recursive: true });
export const run = (cmd: string, args: string[], timeout = 180_000) => CP.execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, timeout, stdio: ["ignore", "pipe", "pipe"] });
export const adb = (...args: string[]) => run("adb", args);
export const simctl = (...args: string[]) => run("xcrun", ["simctl", ...args], 900_000);
export let udid = "";

export interface Node { label: string; value: string; type: string; x: number; y: number; w: number; h: number; off: boolean }
export const unescape = (text: string) => text.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
export const iosNodes = (): Node[] => {
  const found: Node[] = [];
  const walk = (node: any) => {
    if ((node.AXLabel || node.AXValue) && node.frame) found.push({ label: String(node.AXLabel ?? "").replace(/…[\n\u2028 ]/g, ""), value: String(node.AXValue ?? ""), type: node.type ?? "?", x: node.frame.x, y: node.frame.y, w: node.frame.width, h: node.frame.height, off: node.enabled === false });
    node.children?.forEach(walk);
  };
  JSON.parse(run("axe", ["describe-ui", "--udid", udid])).forEach(walk);
  return found;
};
export let maestroOnly = false;
export const maestroNodes = (): Node[] => {
  const out = run(process.env.MAESTRO!, ["hierarchy"], 120_000);
  const found: Node[] = [];
  const walk = (node: any) => {
    const read = (name: string) => String(node.attributes?.[name] ?? "");
    const box = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(read("bounds"));
    if (box) {
      const [x1, y1, x2, y2] = box.slice(1).map(Number) as [number, number, number, number];
      for (const label of new Set([read("text"), read("accessibilityText"), read("hintText")].filter(Boolean)))
        found.push({ label, value: /Switch|CheckBox/.test(read("class")) ? (read("checked") === "true" ? "1" : "0") : "", type: read("class").split(".").at(-1)!, x: x1, y: y1, w: x2 - x1, h: y2 - y1, off: node.enabled === false || read("enabled") === "false" });
    }
    node.children?.forEach(walk);
  };
  walk(JSON.parse(out.slice(out.indexOf("{"))));
  return found;
};
export const androidNodes = (): Node[] => {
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
export const nodes = async (): Promise<Node[]> => {
  for (let attempt = 0; ; attempt++) {
    try { return ios ? iosNodes() : androidNodes(); } catch (error) { if (attempt === 8) throw error; await sleep(3000); }
  }
};
export const find = (seen: Node[], match: RegExp) => seen.findLast((node) => match.test(node.label) && node.type === "Button") ?? seen.findLast((node) => match.test(node.label));
export const has = (seen: Node[], match: RegExp) => find(seen, match) !== undefined;
export let step = 0;
export const cap = async (name: string) => {
  const file = Path.join(OUT, `${String(++step).padStart(2, "0")}-${name}`);
  if (ios) simctl("io", udid, "screenshot", `${file}.png`);
  else FS.writeFileSync(`${file}.png`, CP.execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 28 }));
  const seen = await nodes(); if (!ios) console.log(`read by ${maestroOnly ? "Maestro" : "uiautomator"}`);
  const lines = seen.map((node) => [node.type, node.label.replace(/\s+/g, " "), node.value, [node.x, node.y, node.w, node.h].map(Math.round).join(","), node.off ? "disabled" : ""].join(" | "));
  FS.writeFileSync(`${file}.txt`, lines.join("\n"));
  console.log(`== ${Path.basename(file)}\n${lines.map((line) => `   ${line.slice(0, 200)}`).join("\n")}`);
  return seen;
};
export const shoot = (name: string) => { const file = Path.join(OUT, `${name}.png`); if (ios) simctl("io", udid, "screenshot", file); else FS.writeFileSync(file, CP.execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 28 })); };
/** Both readers' full trees, to settle whether something drawn is missing from accessibility. */
export const rawTree = (name: string) => {
  try { FS.writeFileSync(path2(name, "maestro.json"), run(process.env.MAESTRO!, ["hierarchy"], 120_000)); } catch (error) { console.log("maestro", String(error).slice(0, 200)); }
  try { adb("shell", "uiautomator", "dump", "/sdcard/raw.xml"); FS.writeFileSync(path2(name, "uiautomator.xml"), adb("exec-out", "cat", "/sdcard/raw.xml")); } catch (error) { console.log("uiautomator", String(error).slice(0, 200)); }
};
const path2 = (name: string, end: string) => Path.join(OUT, `tree-${name}-${end}`);
export const waitFor = async (match: RegExp, ms = 60_000) => {
  const end = Date.now() + ms;
  for (;;) { const found = find(await nodes(), match); if (found) return found; if (Date.now() > end) throw new Error(`Nothing on screen matches ${match}`); await sleep(1500); }
};
/** The simulator tool refuses some presses on a loaded runner. One it says was not sent is safe to repeat. */
export const axe = async (...args: string[]) => {
  for (let attempt = 1; ; attempt++) {
    try { run("axe", [...args, "--udid", udid]); return; }
    catch (error) {
      const text = String((error as { stderr?: string }).stderr ?? error); console.log(`AXE ${args[0]} ${attempt} ${text.trim().slice(0, 160)}`);
      if (/may have been sent/.test(text)) return;
      if (!/No input was sent/.test(text) || attempt === 30) throw error;
      await sleep(8000);
    }
  }
};
export const tapAt = async (x: number, y: number) => {
  if (ios) await axe("tap", "-x", String(Math.round(x)), "-y", String(Math.round(y)));
  else adb("shell", "input", "tap", String(Math.round(x)), String(Math.round(y)));
  await sleep(2500);
};
export const tap = async (match: RegExp) => { const node = find(await nodes(), match); if (!node) throw new Error(`Nothing to tap matches ${match}`); console.log(`tap ${node.label.slice(0, 60)}`); await tapAt(node.x + node.w / 2, node.y + node.h / 2); };
/** A loaded runner can lose a press, so this repeats it until its effect shows, and says how many it took. */
export const press = async (match: RegExp, done: () => Promise<boolean> | boolean, tries = 4) => {
  for (let attempt = 1; attempt <= tries; attempt++) {
    if (has(await nodes(), match)) await tap(match);
    for (let wait = 0; wait < 8; wait++) { if (await done()) return attempt; await sleep(1500); }
  }
  return 0;
};
export const size = async () => { const seen = await nodes(); return { width: Math.max(...seen.map((n) => n.x + n.w)), height: Math.max(...seen.map((n) => n.y + n.h)) }; };
export const drag = async (from: number, to: number) => { const { width, height } = await size(); const [x, y1, y2] = [width / 2, height * from, height * to].map((v) => String(Math.round(v))) as [string, string, string]; if (ios) await axe("swipe", "--start-x", x, "--start-y", y1, "--end-x", x, "--end-y", y2, "--duration", "0.4"); else adb("shell", "input", "swipe", x, y1, x, y2, "500"); await sleep(2000); };
export const type = async (text: string) => { if (ios) await axe("type", text); else adb("shell", "input", "text", text.replaceAll(" ", "%s")); await sleep(2500); };
export const back = () => adb("shell", "input", "keyevent", "4");
export const openUrl = async (url: string) => {
  if (ios) { simctl("openurl", udid, url); await sleep(4000); if (has(await nodes(), /^Open$/)) await tap(/^Open$/); }
  else { adb("shell", `am start -a android.intent.action.VIEW -d '${url}' ${bundle}`); await sleep(5000); }
};

export const APPS = { now: process.env.CHECK_BINARY!, before: process.env.CHECK_BINARY_BEFORE ?? "" };
export const stop = () => { if (ios) { try { simctl("terminate", udid, bundle); } catch {} } else adb("shell", "am", "force-stop", bundle); };
export const launch = async () => {
  if (ios) simctl("launch", "--terminate-running-process", udid, bundle);
  else adb("shell", "monkey", "-p", bundle, "-c", "android.intent.category.LAUNCHER", "1");
  await sleep(12_000);
};
export const install = (file: string) => { if (ios) simctl("install", udid, file); else adb("install", "-r", "-g", file); };
export const uninstall = () => { try { if (ios) simctl("uninstall", udid, bundle); else adb("uninstall", bundle); } catch {} };
export const home = () => { if (ios) simctl("launch", udid, "com.apple.springboard"); else adb("shell", "input", "keyevent", "3"); };
export const boot = async (model = "iPhone 17 Pro") => {
  if (!ios) {
    adb("shell", "cmd", "uimode", "night", "no");
    for (const scale of ["window_animation_scale", "transition_animation_scale", "animator_duration_scale"]) adb("shell", "settings", "put", "global", scale, "0");
    return;
  }
  const listed = JSON.parse(simctl("list", "devices", "available", "-j")).devices as Record<string, any[]>;
  const [runtime, devices] = Object.entries(listed).filter(([name, all]) => name.includes("iOS") && all.some((d) => d.name.startsWith(model))).sort(([x], [y]) => x.localeCompare(y, "en", { numeric: true })).at(-1)!;
  udid = devices.find((d) => d.name.startsWith(model)).udid;
  console.log("SIMULATOR", model, runtime);
  simctl("boot", udid); simctl("bootstatus", udid, "-b"); simctl("ui", udid, "appearance", "light");
  for (let i = 0; i < 40; i++) { const load = Number(run("sysctl", ["-n", "vm.loadavg"]).split(/\s+/)[1]); if (load < 15) break; await sleep(30_000); }
};
/** The app as after a first install, paired with each of `links`. */
export const fresh = async (links: ReadonlyArray<() => string>, file = APPS.now) => {
  maestroOnly = false; uninstall(); install(file);
  if (ios) simctl("spawn", udid, "defaults", "write", "com.apple.launchservices.schemeapproval", `com.apple.CoreSimulator.CoreSimulatorBridge-->${scheme}`, bundle);
  await launch(); await sleep(8000);
  for (const link of links) await pair(link());
};
const FORM = /^Or enter the address and code$|^Pairing code$/i;
export const pair = async (url: string) => {
  await openUrl(`${scheme}://connections/new?pairingUrl=${encodeURIComponent(url)}&autoConnect=1`);
  await sleep(12_000);
  for (let attempt = 0; attempt < 5 && has(await nodes(), FORM); attempt++) { await tap(/^Add environment$/i); await sleep(8000); }
  if (has(await nodes(), FORM)) throw new Error("The app never paired");
};
export const threadLink = (environmentId: string, id: string, message?: string) => `${scheme}://threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(id)}${message ? `?message=${encodeURIComponent(message)}` : ""}`;
export const openThread = async (environmentId: string, id: string, title: string, message?: string) => { await openUrl(threadLink(environmentId, id, message)); await waitFor(new RegExp(`^${title}`), 60_000); };
export const settings = async (page: string) => { await openUrl(`${scheme}://settings/${page}`); await sleep(2500); };
/** The switch whose row is labelled `label`: its state, and where to press it. */
export const switchOf = (seen: Node[], label: RegExp) => {
  const named = seen.find((node) => label.test(node.label) && /^[01]$/.test(node.value));
  if (named) return named;
  const text = seen.find((node) => label.test(node.label));
  return text && seen.filter((node) => /^[01]$/.test(node.value) && /Switch|CheckBox|Toggle/i.test(node.type)).sort((a, b) => Math.abs(a.y + a.h / 2 - text.y) - Math.abs(b.y + b.h / 2 - text.y))[0];
};
export const setSwitch = async (label: RegExp, on: boolean) => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const seen = await nodes(); const found = switchOf(seen, label);
    if (!found) { await drag(0.75, 0.35); continue; }
    if ((found.value === "1") === on) return found;
    await tapAt(found.x + found.w * (found.w > 400 ? 0.92 : 0.5), found.y + found.h / 2); await sleep(2000);
  }
  throw new Error(`The switch ${label} never turned ${on ? "on" : "off"}`);
};
