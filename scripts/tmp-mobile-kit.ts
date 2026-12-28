// Temporary, not for merge: drives a built simulator client against a disposable server.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";

const protocolHeader = { [ORCHESTRATION_PROTOCOL_HEADER]: String(ORCHESTRATION_PROTOCOL_VERSION) };

export const ROOT = process.cwd();
export const OUT = NodePath.join(ROOT, "mobile-check");
export const BASE = NodePath.join(process.env.RUNNER_TEMP!, "env");
export const APP = process.env.CHECK_APP as "expo" | "nitro";
NodeFS.mkdirSync(OUT, { recursive: true });

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const read = (cmd: string, args: ReadonlyArray<string>, timeout = 180_000) =>
  NodeChildProcess.execFileSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
  });

// Results -------------------------------------------------------------------
const results: Array<{ name: string; ok: boolean; detail: string }> = [];
export const check = (name: string, ok: boolean, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` | ${detail}` : ""}`);
};
export const section = async (name: string, body: () => Promise<void>) => {
  console.log(`\n##### ${name}`);
  try {
    await body();
  } catch (error) {
    check(`${name}: ran to its end`, false, String(error).slice(0, 400));
    try {
      capture(`error-${name}`);
    } catch {}
  }
};
export const finish = () => {
  NodeFS.writeFileSync(NodePath.join(OUT, "results.json"), JSON.stringify(results, null, 2));
  console.log("\n===== RESULTS");
  for (const { name, ok, detail } of results)
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` | ${detail}` : ""}`);
};

// Server --------------------------------------------------------------------
let server: NodeChildProcess.ChildProcess | null = null;
const ready = async (port: number) => {
  for (let attempt = 0; attempt < 240; attempt++) {
    const status = await fetch(`http://127.0.0.1:${port}/api/auth/session`).then(
      (response) => response.status,
      () => 0,
    );
    if (status !== 0 && status !== 503) return;
    await sleep(500);
  }
  throw new Error("The server never finished starting");
};
export const startServer = async (port: number) => {
  const log = NodeFS.openSync(NodePath.join(OUT, "server.log"), "a");
  server = NodeChildProcess.spawn(
    "node",
    [
      "apps/server/src/bin.ts",
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--base-dir",
      BASE,
      "--no-browser",
      "--log-level",
      "warn",
      NodePath.join(BASE, "workspace/acme-app"),
    ],
    {
      cwd: ROOT,
      env: { ...process.env, HOME: NodePath.join(BASE, "home"), T3CODE_TELEMETRY_ENABLED: "false" },
      stdio: ["ignore", log, log],
    },
  );
  await ready(port);
  console.log(`SERVER up`);
};
export const stopServer = async () => {
  const running = server;
  if (running === null) return;
  server = null;
  const closed = new Promise((resolve) => running.once("exit", resolve));
  running.kill("SIGTERM");
  await Promise.race([closed, sleep(20_000).then(() => running.kill("SIGKILL"))]);
  console.log("SERVER down");
};
export const pairingUrl = (port: number) => {
  const out = read("node", [
    "apps/server/src/bin.ts",
    "auth",
    "pairing",
    "create",
    "--base-dir",
    BASE,
    "--base-url",
    `http://127.0.0.1:${port}`,
    "--ttl",
    "30m",
    "--label",
    "simulator",
  ]);
  return /Pair URL:\s*(\S+)/.exec(out)![1]!;
};
export const authorization = () => {
  const out = read("node", ["apps/server/src/bin.ts", "auth", "session", "issue", "--base-dir", BASE, "--token-only"]);
  return { authorization: `Bearer ${out.trim().split("\n").at(-1)!.trim()}`, ...protocolHeader };
};
export const protocolVersion = ORCHESTRATION_PROTOCOL_VERSION;
export const shell = async (port: number): Promise<any> => {
  const out = read("node", ["apps/server/src/bin.ts", "auth", "session", "issue", "--base-dir", BASE, "--token-only"]);
  const token = out.trim().split("\n").at(-1)!.trim();
  const response = await fetch(`http://127.0.0.1:${port}/api/orchestration/shell`, {
    headers: { authorization: `Bearer ${token}`, ...protocolHeader },
  });
  if (!response.ok) throw new Error(`shell: ${response.status}`);
  return await response.json();
};
export const database = <A>(use: (db: NodeSqlite.DatabaseSync) => A, readOnly = true): A => {
  const db = new NodeSqlite.DatabaseSync(NodePath.join(BASE, "userdata/statev2.sqlite"), {
    readOnly,
    timeout: 10_000,
  });
  try {
    return use(db);
  } finally {
    db.close();
  }
};
export const threadPayload = (threadId: string): Record<string, unknown> =>
  database((db) =>
    JSON.parse(
      (
        db
          .prepare(
            "SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?",
          )
          .get(threadId) as { payload_json: string }
      ).payload_json,
    ),
  );

// Simulator -----------------------------------------------------------------
export let udid = "";
export const bundleId = APP === "expo" ? "com.t3tools.t3code" : "com.t3tools.nitrotrial";
export const scheme = APP === "expo" ? "t3code" : "t3nitro";

export const bootDevice = async () => {
  const listed = JSON.parse(read("xcrun", ["simctl", "list", "devices", "available", "-j"])) as {
    devices: Record<string, Array<{ name: string; udid: string }>>;
  };
  udid = listed.devices["com.apple.CoreSimulator.SimRuntime.iOS-26-5"]!.find(
    (device) => device.name === "iPhone 17 Pro",
  )!.udid;
  read("xcrun", ["simctl", "boot", udid]);
  read("xcrun", ["simctl", "bootstatus", udid, "-b"], 900_000);
  const app = NodeFS.readdirSync(process.env.CHECK_PRODUCTS!).find((name) => name.endsWith(".app"))!;
  read("xcrun", ["simctl", "install", udid, NodePath.join(process.env.CHECK_PRODUCTS!, app)], 600_000);
  read("xcrun", ["simctl", "ui", udid, "appearance", "light"]);
  // Otherwise iOS asks "Open in ...?" before every link.
  read("xcrun", ["simctl", "spawn", udid, "defaults", "write", "com.apple.launchservices.schemeapproval", `com.apple.CoreSimulator.CoreSimulatorBridge-->${scheme}`, bundleId]);
  for (let attempt = 0; ; attempt++) {
    try {
      read("axe", ["describe-ui", "--udid", udid]);
      break;
    } catch (error) {
      if (attempt === 40) throw error;
      await sleep(10_000);
    }
  }
  // The boot burst leaves the runner too slow to judge what the app shows, so wait for it to pass.
  for (let attempt = 0; attempt < 36; attempt++) {
    const load = Number(read("sysctl", ["-n", "vm.loadavg"]).split(/\s+/)[1]);
    console.log(`LOAD ${load}`);
    if (load < 15) break;
    await sleep(30_000);
  }
};
export const launchApp = () =>
  read("xcrun", ["simctl", "launch", "--terminate-running-process", udid, bundleId]);

interface UiNode {
  readonly AXLabel?: string | null;
  readonly AXValue?: string | null;
  readonly type?: string;
  readonly enabled?: boolean;
  readonly children?: ReadonlyArray<UiNode>;
  readonly frame?: { x: number; y: number; width: number; height: number };
}
export const nodes = (): ReadonlyArray<UiNode> => {
  const found: Array<UiNode> = [];
  const walk = (node: UiNode) => {
    found.push(node);
    node.children?.forEach(walk);
  };
  for (let attempt = 0; ; attempt++) {
    try {
      (JSON.parse(read("axe", ["describe-ui", "--udid", udid])) as Array<UiNode>).forEach(walk);
      return found;
    } catch (error) {
      if (attempt === 5) throw error;
      NodeChildProcess.execFileSync("sleep", ["3"]);
    }
  }
};
/** A label cut to its width reads "Bran…\\nch name", so the cut is taken out. */
const whole = (label: string) => label.replace(/…[\n\u2028 ]/g, "");
export const labels = () => nodes().flatMap((node) => (node.AXLabel ? [whole(node.AXLabel)] : []));
export const has = (match: RegExp, seen = labels()) => seen.some((label) => match.test(label));

let step = 0;
/** Saves a screenshot and the accessibility tree, and returns the labels on screen. */
export const capture = (name: string): ReadonlyArray<string> => {
  step += 1;
  const file = `${String(step).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
  read("xcrun", ["simctl", "io", udid, "screenshot", NodePath.join(OUT, `${file}.png`)]);
  const seen = nodes();
  const lines = seen.flatMap((node) =>
    node.AXLabel || node.AXValue
      ? [
          `${node.type ?? "?"} | ${node.AXLabel ?? ""} | ${node.AXValue ?? ""} | ${
            node.frame
              ? [node.frame.x, node.frame.y, node.frame.width, node.frame.height]
                  .map(Math.round)
                  .join(",")
              : ""
          }${node.enabled === false ? " | disabled" : ""}`,
        ]
      : [],
  );
  NodeFS.writeFileSync(NodePath.join(OUT, `${file}.txt`), lines.join("\n"));
  console.log(`== ${file}\n${lines.map((line) => `   ${line}`).join("\n")}`);
  return seen.flatMap((node) => (node.AXLabel ? [whole(node.AXLabel)] : []));
};
export const waitFor = async (match: RegExp, timeoutMs = 60_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = labels().find((label) => match.test(label));
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error(`Nothing on screen matches ${match}`);
    await sleep(1500);
  }
};
export const waitGone = async (match: RegExp, timeoutMs = 60_000) => {
  const deadline = Date.now() + timeoutMs;
  while (has(match)) {
    if (Date.now() > deadline) throw new Error(`Still on screen: ${match}`);
    await sleep(1500);
  }
};
export const maestro = (steps: ReadonlyArray<string>) => {
  const flow = NodePath.join(process.env.RUNNER_TEMP!, "flow.yaml");
  NodeFS.writeFileSync(flow, `appId: ${bundleId}\n---\n${steps.join("\n")}\n`);
  try {
    read("maestro", ["--device", udid, "test", flow], 300_000);
  } catch (error) {
    const output = error as { stdout?: string; stderr?: string };
    throw new Error(`maestro: ${(output.stdout ?? "").slice(-600)}${(output.stderr ?? "").slice(-200)}`);
  }
};
/** Presses the middle of the first element whose label matches, then checks nothing about the result. */
export const tap = async (match: RegExp, kind: "tapOn" | "longPressOn" = "tapOn") => {
  const node = nodes().find((candidate) => candidate.AXLabel && match.test(whole(candidate.AXLabel)) && candidate.frame);
  if (node === undefined) throw new Error(`Nothing to tap matches ${match}`);
  const x = Math.round(node.frame!.x + node.frame!.width / 2);
  const y = Math.round(node.frame!.y + node.frame!.height / 2);
  console.log(`${kind} ${node.AXLabel} at ${x},${y}`);
  maestro([`- ${kind}:\n    point: "${x},${y}"`]);
  await sleep(2500);
};
export const pasteboard = () => read("xcrun", ["simctl", "pbpaste", udid]).trim();
export const swipeDown = async () => {
  maestro([`- swipe:\n    start: "50%,20%"\n    end: "50%,95%"\n    duration: 250`]);
  await sleep(1500);
};
export const openUrl = async (url: string) => {
  read("xcrun", ["simctl", "openurl", udid, url]);
  await sleep(4000);
  if (has(/^Open$/)) await tap(/^Open$/);
};
export const threadUrl = (environmentId: string, threadId: string) =>
  `${scheme}://threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;

/** Pairs the app with the server. */
export const pair = async (port: number) => {
  launchApp();
  await sleep(25_000);
  capture("first-launch");
  await openUrl(
    `${scheme}://connections/new?pairingUrl=${encodeURIComponent(pairingUrl(port))}&autoConnect=1`,
  );
  await sleep(12_000);
  capture("pairing-link");
  // Nitro's link only fills the form in. Its heading has the button's name in another case.
  for (let attempt = 0; attempt < 4 && has(/^Or enter the address and code$/); attempt++) {
    await tap(/^Add environment$/);
    await sleep(8000);
  }
  if (has(/^Or enter the address and code$/)) throw new Error("The app never paired");
  capture("paired");
};
