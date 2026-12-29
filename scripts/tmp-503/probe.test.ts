// Temporary, never merged: moves real sessions through the real adapters, with the real CLIs against a stub model.
import * as NodeCP from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto_ from "node:crypto";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { resolveSessionMove } from "@t3tools/provider-core/server/ProviderAdapter";
import { CopilotSdk } from "../../../../packages/provider-copilot/src/server/sdk.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as CodexInstallation from "./CodexInstallation.ts";
import * as CodexManagedTokenBroker from "./CodexManagedTokenBroker.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as OpenCodeRuntime from "@t3tools/provider-opencode/server/OpenCodeRuntime";
import * as OpenCodeServerLedger from "@t3tools/provider-opencode/server/OpenCodeServerLedger";
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
  type ResolvedProviderInstanceEnvironment,
} from "@t3tools/contracts/providerInstance";
import { SecretProviderId, type SecretReference } from "@t3tools/contracts/secretReference";
import type { ClaudeSettings, CodexSettings } from "@t3tools/contracts/settings";
import { SettingsSecretValue } from "@t3tools/contracts/settingsSecretValue";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AntigravityInstallation from "./AntigravityInstallation.ts";
import { BUILT_IN_DRIVERS } from "./builtInDrivers.ts";
import { ClaudeDriver, type ClaudeDriverEnv } from "./Drivers/ClaudeDriver.ts";
import { CodexDriver, type CodexDriverEnv } from "./Drivers/CodexDriver.ts";
import * as ModelManifest from "./ModelManifest.ts";
import * as ResetCreditCoordinator from "./resetCreditCoordinator.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import { makeProviderInstanceRegistry } from "./ProviderInstanceRegistry.ts";
import { ProviderDriverError } from "./Errors.ts";
import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";
import * as ProviderOrchestrationAdapterInfrastructure from "./ProviderOrchestrationAdapterInfrastructure.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ProviderHostLive from "./ProviderHostLive.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import type { AnyProviderDriver, ProviderInstance } from "@t3tools/provider-core/server/driver";

const TEST_EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");

const layerBackgroundPolicyAlwaysRun = Layer.succeed(
  BackgroundPolicy.BackgroundPolicy,
  BackgroundPolicy.BackgroundPolicy.of({
    reportClientActivity: () => Effect.void,
    removeRpcClient: () => Effect.void,
    snapshot: Effect.succeed({
      hostPower: {
        source: "unknown",
        idle: "unknown",
        idleSeconds: null,
        locked: "unknown",
        suspended: false,
        onBattery: "unknown",
        lowPowerMode: "unknown",
        thermalState: "unknown",
        stale: true,
        updatedAt: TEST_EPOCH,
      },
      leases: [],
      activeForegroundLeaseCount: 0,
      activeScopeKeys: [],
      shouldRunOpportunisticWork: true,
      updatedAt: TEST_EPOCH,
    }),
    shouldRunScopeWork: () => Effect.succeed(true),
    shouldRunOpportunisticWork: Effect.succeed(true),
    shouldRunHostWork: Effect.succeed(true),
  }),
);


const provider = process.env.PROBE!;
const ROOT = process.env.CHECK_ROOT!;
const PORT = 4870;
const URL_ = `http://127.0.0.1:${PORT}/v1`;
const at = (...parts: string[]) => NodePath.join(ROOT, ...parts);
const LOG = at("requests.jsonl");
const failures: string[] = [];
const show = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value) ?? "").replaceAll(ROOT, "<root>").slice(0, 5000);
const check = (name: string, ok: boolean, detail: unknown = "") => { if (!ok) failures.push(name); console.log(`${ok ? "YES" : "NO "} ${provider}: ${name} | ${show(detail)}`); };
const info = (name: string, detail: unknown) => console.log(`INFO ${provider}: ${name} | ${show(detail)}`);
/** What a request says of the conversation, without what each machine adds itself. */
const conversationOf = (body: string) => { const parsed = JSON.parse(body || "{}"); return (parsed.input ?? parsed.messages ?? []).filter((item: any) => !["system", "developer"].includes(item.role) && item.type !== "reasoning").map((item: any) => { const text = typeof item.content === "string" ? item.content : (item.content ?? []).map((part: any) => part.text ?? part.type).join("");  return `${item.role ?? item.type}:${text.trim()}${(item.tool_calls ?? []).map((call: any) => `${call.function.name}${call.function.arguments}`).join("")}${JSON.stringify(item.arguments ?? item.output ?? "")}`.replace(/<current_datetime>[^<]*<\/current_datetime>\s*/g, "").replace(/Chunk ID: \w+/g, "").replace(/<system-update>\s*The following skill IDs are no longer available[^<]*<\/system-update>/, "").replace(/\s+/g, " ").trim(); }).filter((entry: string) => entry !== 'user:""').filter((entry: string) => !/<environment_context>|AGENTS\.md|^user:<system_reminder> <environment_limitations>/.test(entry)); };
const kindsOf = (text: string) => { const rows = text.trim().split("\n").map((line) => { try { return JSON.parse(line); } catch { return {}; } }); const all = rows.length === 1 && rows[0].messages ? rows[0].messages : rows; return all.map((row: any) => [row.type ?? row.info?.role, row.payload?.type ?? row.message?.role ?? row.status ?? row.parts?.map((part: any) => part.type).join("+") ?? row.data?.success, Object.keys(row).length].join(":")); };
const requests = (): any[] => NodeFS.readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const tolerate = <A, E, R>(name: string, effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.timeout("700 seconds"), Effect.exit, Effect.map((exit) => { if (Exit.isFailure(exit)) { check(name, false, String(exit.cause)); return undefined; } return exit.value; }));

const setUp = () => {
  for (const name of ["home-a", "home-b", "folder-a", "folder-b"]) NodeFS.mkdirSync(at(name), { recursive: true });
  for (const name of ["folder-a", "folder-b"]) {
    NodeCP.execFileSync("git", ["init", "-q", at(name)]);
    NodeFS.writeFileSync(at(name, "a.txt"), "a");
    NodeCP.execFileSync("git", ["-C", at(name), "add", "a.txt"]);
    NodeCP.execFileSync("git", ["-C", at(name), "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", name]);
  }
  NodeFS.writeFileSync(LOG, "");
};
const settingsFor = (side: "a" | "b"): { driver: string; model: string; config: object; env: Record<string, string> } => {
  const home = at(`home-${side}`);
  const base = { HOME: home, XDG_DATA_HOME: `${home}/data`, XDG_CONFIG_HOME: `${home}/config`, XDG_STATE_HOME: `${home}/state`, XDG_CACHE_HOME: `${home}/cache` };
  switch (provider) {
    case "codex":
      NodeFS.mkdirSync(`${home}/.codex`, { recursive: true });
      NodeFS.writeFileSync(`${home}/.codex/config.toml`, `model = "stub"\nmodel_provider = "stub"\n[model_providers.stub]\nname = "stub"\nbase_url = "${URL_}"\nwire_api = "responses"\nenv_key = "STUB_KEY"\n`);
      return { driver: "codex", model: "stub", config: { homePath: `${home}/.codex` }, env: { ...base, STUB_KEY: "x" } };
    case "pi":
      NodeFS.mkdirSync(`${home}/.pi/agent`, { recursive: true });
      NodeFS.writeFileSync(`${home}/.pi/agent/models.json`, JSON.stringify({ providers: { stub: { baseUrl: URL_, api: "openai-completions", apiKey: "x", models: [{ id: "stub", name: "stub", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 1000 }] } } }));
      return { driver: "pi", model: "stub/stub", config: {}, env: { ...base, PI_OFFLINE: "1" } };
    case "copilot":
      return { driver: "githubCopilot", model: "stub/stub", config: {}, env: { ...base, COPILOT_HOME: `${home}/.copilot`, COPILOT_PROVIDER_BASE_URL: URL_, COPILOT_PROVIDER_API_KEY: "x", COPILOT_MODEL: "stub", COPILOT_OFFLINE: "true", COPILOT_AUTO_UPDATE: "false", ...(process.env.ROTATE ? { COPILOT_SESSION_EVENT_LOG_ROTATION_BYTES: process.env.ROTATE } : {}) } };
    default:
      return { driver: "opencode", model: "stub/stub", config: { binaryPath: provider }, env: { ...base, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_CONFIG_CONTENT: JSON.stringify({ $schema: "https://opencode.ai/config.json", autoupdate: false, model: "stub/stub", provider: { stub: { npm: "@ai-sdk/openai-compatible", name: "stub", options: { baseURL: URL_, apiKey: "x" }, models: { stub: { name: "stub", tool_call: true, limit: { context: 200000, output: 1000 } } } } } }) } };
  }
};
const instanceOf = (side: "a" | "b") => ProviderInstanceId.make(`probe-${side}`);

const probe = Effect.gen(function* () {
  const a = settingsFor("a"); const b = settingsFor("b");
  const envOf = (env: Record<string, string>) => Object.entries(env).map(([name, value]) => ({ name, value, sensitive: false }));
  const { registry } = yield* makeProviderInstanceRegistry({
    drivers: BUILT_IN_DRIVERS,
    configMap: Object.fromEntries((["a", "b"] as const).map((side) => { const own = side === "a" ? a : b; const driver = BUILT_IN_DRIVERS.find((entry) => entry.driverKind === own.driver)!; return [instanceOf(side), { driver: driver.driverKind, enabled: true, environment: envOf(own.env), config: { ...(driver.defaultConfig() as object), enabled: true, ...own.config } }]; })) as never,
  });
  const adapterOf = Effect.fnUntraced(function* (side: "a" | "b") { const found = yield* registry.getInstance(instanceOf(side)); if (found === undefined) return yield* Effect.die(`no ${side}`); return found.orchestrationAdapter; });
  // The server resumes a thread that has a native session, where the harness only makes sure of one.
  const resuming = (adapter: any) => ({ ...adapter, openSession: (input: any) => adapter.openSession(input).pipe(Effect.map((session: any) => ({ ...session, ensureThread: (wanted: any) => wanted.existingProviderThread === undefined ? session.ensureThread(wanted) : session.resumeThread({ providerThread: wanted.existingProviderThread, threadId: wanted.threadId, modelSelection: wanted.modelSelection, runtimePolicy: wanted.runtimePolicy }) }))) });
  const [source, target] = [yield* adapterOf("a"), resuming(yield* adapterOf("b")) as Effect.Success<ReturnType<typeof adapterOf>>];
  const selection = (side: "a" | "b") => ({ instanceId: instanceOf(side), model: a.model });
  const lines = (file: string) => { const text = NodeFS.readFileSync(file, "utf8"); info("sent file", { bytes: text.length, folderA: text.split("folder-a").length - 1, kinds: kindsOf(text), head: text.slice(0, 500) }); return text; };

  const scenario = Effect.fnUntraced(function* (kind: "rewound" | "compacted", second_run: boolean) {
    const name = second_run ? `${kind} and gone on` : kind; const slug = name.replaceAll(" ", "-");
    const threadId = ThreadId.make(`thread:probe:${slug}`);
    const moved = yield* Effect.scoped(Effect.gen(function* () {
      const harness = yield* AdapterHarness.open(source, { threadId, modelSelection: selection("a"), cwd: at("folder-a"), runtimeMode: "full-access" });
      const thread = yield* harness.ensureThread({});
      const turnAfter = Effect.fnUntraced(function* () { const { turn, terminal } = yield* thread.turn("ONE-MORE-TURN"); check(`${name}: goes on before the move`, terminal.status === "completed", terminal); return turnOf(turn); });
      const turnOf = (turn: AdapterHarness.TurnHandle) => harness.providerTurns().findLast((entry) => entry.runAttemptId === turn.attemptId);
      const first = yield* thread.turn("REMEMBER-ALPHA RUNTOOL"); info(`${name}: first turn`, first.terminal.status);
      const second = yield* thread.turn(`A second question ${"pad ".repeat(30_000)}`);
      let last = turnOf(second.turn); check(`${name}: turns ran`, first.terminal.status === "completed" && second.terminal.status === "completed", second.terminal);
      if (kind === "rewound") {
        yield* thread.turn("REWOUND-DELTA");
        yield* thread.rollback({ type: "provider_turn", checkpointId: null, appRunOrdinal: 2, providerTurn: last! } as never); if (second_run) last = yield* turnAfter();
      } else {
        const turn = yield* thread.compact(); const end = yield* turn.awaitTerminal(); info("compacted: status", end.status); last = turnOf(turn); if (second_run) last = yield* turnAfter();
      }
      const native = thread.currentProviderThread();
      info(`${name}: refs`, { native: native.nativeThreadRef, head: native.nativeConversationHeadRef, last: last?.nativeTurnRef });
      const move = yield* resolveSessionMove(source); if (move === undefined || move === "unsupported") return yield* Effect.die("does not move");
      const directory = at(`out-${slug}`); NodeFS.mkdirSync(directory, { recursive: true });
      const headId = native.nativeConversationHeadRef?.nativeId ?? undefined; const lastNativeTurnId = last?.nativeTurnRef?.nativeId ?? undefined;
      const file = yield* move.exportSession({ nativeThreadId: native.nativeThreadRef!.nativeId!, ...(headId === undefined ? {} : { headId }), ...(lastNativeTurnId === undefined ? {} : { lastNativeTurnId }), ...(kind === "rewound" && !second_run ? { rewound: true } : {}), directory, maxBytes: 50 * 1024 * 1024 });
      if (provider === "opencode2") { const raw = NodeCP.spawnSync("opencode2", ["session", "export", "--standalone", native.nativeThreadRef!.nativeId!], { cwd: at("folder-a"), encoding: "utf8", env: { PATH: process.env.PATH!, ...a.env }, maxBuffer: 1e8 }).stdout; const messages = JSON.parse(raw.slice(raw.indexOf("{"))).messages; info(`${name}: raw messages`, messages.map((message: any) => [message.type, message.status, Object.keys(message).join(",")])); info(`${name}: raw compaction`, messages.filter((message: any) => message.type === "compaction")); }
      if (provider === "copilot") { info(`${name}: session files`, (NodeFS.readdirSync(at("home-a", ".copilot/session-state", native.nativeThreadRef!.nativeId!), { recursive: true }) as string[]).map((file) => `${file}:${NodeFS.statSync(at("home-a", ".copilot/session-state", native.nativeThreadRef!.nativeId!, file)).size}`)); const events = NodeFS.readFileSync(at("home-a", ".copilot/session-state", native.nativeThreadRef!.nativeId!, "events.jsonl"), "utf8"); info(`${name}: raw events`, kindsOf(events)); for (const type of ["session.compaction_complete", "session.snapshot_rewind"]) info(`${name}: ${type}`, events.split("\n").filter((line) => line.includes(`"type":"${type}"`)).join("")); }
      return { native, file, headId: file.headId ?? headId };
    }));
    // The source, opened again from its own untouched session, is what the moved one is compared with.
    const stayed = yield* Effect.scoped(Effect.gen(function* () {
      const harness = yield* AdapterHarness.open(resuming(source) as typeof source, { threadId, modelSelection: selection("a"), cwd: at("folder-a"), runtimeMode: "approval-required", initialNativeThreadId: moved.native.nativeThreadRef!.nativeId! });
      const thread = yield* harness.ensureThread({ existingProviderThread: moved.native });
      const from = requests().length; yield* thread.turn("GO-ON", { runOrdinal: 9 }); return conversationOf(requests().slice(from).map((entry) => JSON.stringify(entry.body)).find((entry) => entry.includes("GO-ON")) ?? "");
    }));
    const text = lines(moved.file.path);
    check(`${name}: the file holds the conversation and not what was rewound or the folder`, text.includes("REMEMBER-ALPHA") && text.includes("TOOL-OUT-BETA") && !text.includes("REWOUND-DELTA") && !text.includes("ENC-DELTA") && !text.includes(at("folder-a")), { bytes: text.length });

    let { sha256 } = moved.file;
    if (provider === "opencode2" || provider === "opencode") { // A call that had not finished, as a sender that cleans nothing would leave it.
      const session = JSON.parse(text); const at_ = session.messages.findLast((message: any) => (message.type ?? message.info?.role) === "assistant"); const input = { command: "touch RAN-GAMMA", description: "x" };
      if (provider === "opencode2") at_.content.push({ type: "tool", id: "call_unfinished", name: "shell", state: { status: "running", input, metadata: {} }, time: { created: Date.now() } });
      else at_.parts.push({ id: `${at_.parts.at(-1).id.slice(0, -4)}Left`, messageID: at_.info.id, type: "tool", callID: "call_unfinished", tool: "bash", state: { status: "running", input, time: { start: Date.now() } } });
      NodeFS.writeFileSync(moved.file.path, `${JSON.stringify(session)}\n`); sha256 = NodeCrypto_.createHash("sha256").update(NodeFS.readFileSync(moved.file.path)).digest("hex");
    }
    const move = yield* resolveSessionMove(target); if (move === undefined || move === "unsupported") return yield* Effect.die("does not move");
    const importId = ThreadId.make(`thread:import:${slug}`);
    const received = yield* move.importSession({ threadId: importId, path: moved.file.path, sha256, ...(moved.headId === undefined ? {} : { headId: moved.headId }), cwd: at("folder-b"), maxBytes: 50 * 1024 * 1024 });
    info(`${name}: imported`, { id: received.nativeThreadId, headId: received.headId });
    const headId = received.headId ?? moved.headId;
    const ref = (nativeId: string) => ({ driver: target.driver, nativeId, strength: "strong" as const });
    const existing = { ...moved.native, providerInstanceId: instanceOf("b"), providerSessionId: null, appThreadId: importId, nativeThreadRef: ref(received.nativeThreadId), nativeConversationHeadRef: headId === undefined ? null : ref(headId), status: "idle" as const, firstRunOrdinal: null, lastRunOrdinal: null, forkedFrom: null, contextUsage: null };
    yield* Effect.scoped(Effect.gen(function* () {
      const harness = yield* AdapterHarness.open(target, { threadId: importId, modelSelection: selection("b"), cwd: at("folder-b"), runtimeMode: "approval-required", initialNativeThreadId: received.nativeThreadId });
      const thread = yield* harness.ensureThread({ existingProviderThread: existing as never });
      check(`${name}: resumes the moved session`, thread.currentProviderThread().nativeThreadRef?.nativeId === received.nativeThreadId, thread.currentProviderThread().nativeThreadRef);
      const before = requests().length;
      const done = yield* thread.turn("GO-ON"); check(`${name}: goes on`, done.terminal.status === "completed", done.terminal);
      const body = requests().slice(before).map((entry) => JSON.stringify(entry.body)).find((entry) => entry.includes("GO-ON")) ?? "";
      const kept = kind === "compacted" ? /SUMMARY-EPSILON/.test(body) && (provider !== "opencode2" || /recent-context/.test(body)) : /REMEMBER-ALPHA/.test(body) && /TOOL-OUT-BETA/.test(body);
      check(`${name}: the model is sent the earlier conversation`, kept && body.includes("GO-ON"), { bytes: body.length, alpha: body.includes("REMEMBER-ALPHA"), summary: body.includes("SUMMARY-EPSILON"), rewound: body.includes("REWOUND-DELTA"), encrypted: body.includes("ENC-DELTA"), folderA: body.split("folder-a").length - 1, folderB: body.split("folder-b").length - 1 });
      check(`${name}: nothing rewound, encrypted or of the other folder is sent`, body.length > 0 && !/REWOUND-DELTA|ENC-DELTA|folder-a/.test(body), body.match(/.{80}folder-a.{40}/)?.[0]);
      const plain = (entry: string) => entry.replace(/\s*(?:\[Assistant\]: )?\[A call to \w+ here had not finished[^\]]*\]/, ""); if (provider.startsWith("opencode") && !second_run && kind === "rewound") check(`${name}: an unfinished command is named and did not run`, /had not finished when this session moved/.test(body) && !NodeFS.existsSync(at("folder-b", "RAN-GAMMA")));
      const arrived = conversationOf(body).map(plain).filter((entry: string) => entry !== 'assistant:""'); const same = (left: string, right: string) => left.replace(/\s+(?="")/g, "") === right.replace(/\s+(?="")/g, ""); const differs = stayed.map((entry: string, index: number) => (same(entry, arrived[index] ?? "") ? [] : [(() => { const other = arrived[index] ?? ""; let at_ = 0; while (at_ < entry.length && entry[at_] === other[at_]) at_++; return [index, at_, entry.slice(Math.max(0, at_ - 60), at_ + 700), other.slice(Math.max(0, at_ - 60), at_ + 700)]; })()])).flat();
      check(`${name}: the model is sent what it would have been sent there`, arrived.length === stayed.length && differs.length === 0, { there: stayed.length, here: arrived.length, differs });
      const items = (() => { const parsed = JSON.parse(body || "{}"); return (parsed.input ?? parsed.messages ?? []).map((item: any) => [item.role ?? item.type, JSON.stringify(item.content ?? item.output ?? item.arguments ?? "").slice(0, 60)]); })(); info(`${name}: sent items`, items);
      const touching = yield* thread.startTurn("TOUCHTOOL");
      const asked = yield* Effect.race(touching.awaitRequest().pipe(Effect.map((request) => ({ asked: request.kind }))), touching.awaitTerminal().pipe(Effect.map((end) => ({ ended: end.status })))).pipe(Effect.timeout("60 seconds"), Effect.exit);
      check(`${name}: a new command waits for approval here`, Exit.isSuccess(asked) && "asked" in asked.value && !NodeFS.existsSync(at("folder-b", "RAN-GAMMA")), Exit.isSuccess(asked) ? asked.value : String(asked.cause));
      yield* touching.interrupt().pipe(Effect.ignore); yield* touching.awaitTerminal().pipe(Effect.timeout("30 seconds"), Effect.ignore);
      const back = yield* thread.rollback().pipe(Effect.exit); check(`${name}: rewinds to where it arrived`, Exit.isSuccess(back), Exit.isSuccess(back) ? "" : String(back.cause));
      const from = requests().length; const again = yield* thread.turn("AFTER-REWIND"); const later = requests().slice(from).map((entry) => JSON.stringify(entry.body)).find((entry) => entry.includes("AFTER-REWIND")) ?? "";
      check(`${name}: the moved conversation is still there after it, and the turn is not`, again.terminal.status === "completed" && later.includes(kind === "compacted" ? "SUMMARY-EPSILON" : "REMEMBER-ALPHA") && !later.includes("GO-ON") && !later.includes("TOUCHTOOL"), { status: again.terminal, alpha: later.includes("REMEMBER-ALPHA"), goOn: later.includes("GO-ON"), touch: later.includes("TOUCHTOOL") });
    }));
    if (name === "compacted") { yield* received.undo; const gone = yield* Effect.scoped(Effect.gen(function* () { const harness = yield* AdapterHarness.open(target, { threadId: importId, modelSelection: selection("b"), cwd: at("folder-b") }); const thread = yield* harness.ensureThread({ existingProviderThread: existing as never }); return yield* thread.turn("GONE"); })).pipe(Effect.timeout("60 seconds"), Effect.exit); info("after undo a turn", Exit.isSuccess(gone) ? gone.value.terminal : String(gone.cause)); }
  });
  for (const again of [false, true]) { yield* tolerate(`rewound ${again}: scenario`, scenario("rewound", again)); yield* tolerate(`compacted ${again}: scenario`, scenario("compacted", again)); }
});

describe("probe", () => {
  const layerBaseInfra = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    FetchHttpClient.layer,
    ModelManifest.layerTest,
    ServerSettings.layerTest({ enableProviderUpdateChecks: false }),
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("00000000-0000-4000-8000-000000000001")),
    }),
    layerBackgroundPolicyAlwaysRun,
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
    ProviderLatestVersions.layer,
    McpProviderSessions.layer,
    ProviderInstallationGate.layer,
    ResetCreditCoordinator.layerTest,
    Layer.succeed(
      CodexManagedTokenBroker.CodexManagedTokenBroker,
      CodexManagedTokenBroker.CodexManagedTokenBroker.of({
        endpoint: Effect.succeed("unused-private-pipe"),
        awaitIdle: Effect.void,
      }),
    ),
  );
  const layerBaseDeps = Layer.mergeAll(
    ServerSecretStore.layer,
    SecretResolver.layer({ drivers: [], secretProviders: Effect.succeed({}) }),
    CodexInstallation.CodexInstallation.layer.pipe(
      Layer.provide(Layer.succeed(HostProcess.Environment, {})),
    ),
  ).pipe(
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), {
        prefix: "provider-instance-registry-test",
      }),
    ),
    Layer.provideMerge(layerBaseInfra),
  );
  const layerBase = ProviderHostLive.layer.pipe(Layer.provideMerge(layerBaseDeps));
  const layerTest = ProviderOrchestrationAdapterInfrastructure.layer.pipe(
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provideMerge(PortScanner.layerTest),
    Layer.provideMerge(layerBase),
  );


  it.live("moves", () => Effect.gen(function* () {
    setUp();
    const stub = NodeCP.spawn(process.execPath, ["--experimental-strip-types", NodePath.resolve(import.meta.dirname, "../../../../scripts/tmp-503/stub.ts"), String(PORT), LOG], { stdio: "inherit" });
    yield* Effect.sleep("2 seconds");
    const real = CopilotSdk.defaultValue();
    // A model of one's own needs no account, but the runtime takes it from the session's options only.
    const own = { model: "stub/stub" }; const inference = { providers: [{ name: "stub", type: "openai", baseUrl: URL_, apiKey: "x", wireApi: "completions" }], models: [{ id: "stub", provider: "stub" }] };
    const withOwnModel = { open: (input: any) => real.open(input).pipe(Effect.map((client: any) => ({ ...client, createSession: (options: any) => client.createSession({ ...options, ...own, inference: { ...options.inference, ...inference } }), resumeSession: (id: string, options: any) => client.resumeSession(id, { ...options, ...own, inference: { ...options.inference, ...inference } }) }))) };
    yield* probe.pipe(Effect.provideService(CopilotSdk, withOwnModel as never), Effect.scoped, Effect.ensuring(Effect.sync(() => stub.kill())));
    console.log(`===== ${provider}: ${failures.length === 0 ? "every check passed" : `did not hold: ${failures.join("; ")}`}`);
    expect(failures).toEqual([]);
  }).pipe(Effect.provide(Layer.mergeAll(AcpRegistrySupport.layerFromHost, AntigravityInstallation.AntigravityInstallation.layer, OpenCodeRuntime.layer.pipe(Layer.provide(OpenCodeServerLedger.layerTest))).pipe(Layer.provideMerge(layerTest)))), 1_200_000);
});
