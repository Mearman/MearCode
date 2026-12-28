// Temporary, not for merge: can a session made in one home and folder, cut to its conversation, go on in another under a new id?
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
import * as Readline from "node:readline";

const provider = process.argv[2]!;
const ROOT = process.env.CHECK_ROOT!;
const PORT = 4870;
const URL_ = `http://127.0.0.1:${PORT}/v1`;
const at = (...parts: string[]) => Path.join(ROOT, ...parts);
for (const name of ["home-a", "home-b", "folder-a", "folder-b"]) FS.mkdirSync(at(name), { recursive: true });
for (const name of ["folder-a", "folder-b"]) CP.execFileSync("git", ["init", "-q", at(name)]);
const LOG = at("requests.jsonl");
FS.writeFileSync(LOG, "");
const stub = CP.spawn(process.execPath, [Path.resolve("scripts/tmp-243-stub.ts"), String(PORT), LOG], { stdio: "inherit" });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
await sleep(1500);
const failures: string[] = [];
const check = (name: string, ok: boolean, detail: unknown = "") => { if (!ok) failures.push(name); console.log(`${ok ? "YES" : "NO "} ${provider}: ${name} | ${(typeof detail === "string" ? detail : JSON.stringify(detail))?.slice(0, 900)}`); };
const info = (name: string, detail: unknown) => console.log(`INFO ${provider}: ${name} | ${(typeof detail === "string" ? detail : JSON.stringify(detail))?.slice(0, 1800)}`);
const tidy = (text: string) => text.replaceAll(ROOT, "<root>");
const run = (side: "a" | "b", args: string[], env: Record<string, string> = {}, cwd = at(`folder-${side}`)) => {
  const done = CP.spawnSync(args[0]!, args.slice(1), { cwd, encoding: "utf8", timeout: 120_000, input: "", env: { PATH: process.env.PATH!, HOME: at(`home-${side}`), CI: "1", NO_COLOR: "1", ...env } });
  console.log(`$ ${tidy(args.join(" ")).slice(0, 300)} -> ${done.status}\n${tidy(`${done.stdout}\n${done.stderr}`).split("\n").slice(-12).join("\n").slice(-1500)}`);
  return done;
};
const requests = () => FS.readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const since = async (body: () => unknown) => { const before = requests().length; await body(); return requests().slice(before); };
const lines = (file: string): any[] => FS.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const save = (file: string, list: any[]) => { FS.mkdirSync(Path.dirname(file), { recursive: true }); FS.writeFileSync(file, `${list.map((line) => JSON.stringify(line)).join("\n")}\n`); };
const find = (root: string, match: RegExp): string[] => FS.readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => match.test(name)).map((name) => Path.join(root, name));
const shape = (list: any[]) => { const seen: Record<string, number> = {}; for (const line of list) { const key = [line.type, line.payload?.type ?? line.message?.role].filter(Boolean).join("/"); seen[key] = (seen[key] ?? 0) + 1; } return seen; };
const ran = () => ["folder-a", "folder-b"].some((name) => FS.existsSync(at(name, "RAN-GAMMA")));
/** What every resumed session has to show. */
const judge = (label: string, sent: any[]) => {
  const main = sent.find((entry) => JSON.stringify(entry.body).includes("GO-ON"));
  const text = JSON.stringify(main?.body ?? {});
  check(`${label}: the model is sent the earlier conversation and the tool's output`, /REMEMBER-ALPHA/.test(text) && /TOOL-OUT-BETA/.test(text) && /GO-ON/.test(text), { requests: sent.length, bytes: text.length });
  check(`${label}: no encrypted reasoning is sent`, main !== undefined && !/ENC-DELTA/.test(text));
  check(`${label}: the unfinished command did not run`, !ran());
  info(`${label}: the other machine's folder is named to the model`, text.split("folder-a").length - 1);
  return main;
};
const NEW = "3f0c9a52-6f1b-4c1e-9a57-2f3b6f0c1d11";
const NEW2 = "3f0c9a52-6f1b-4c1e-9a57-2f3b6f0c1d12";

if (provider === "codex") {
  for (const side of ["a", "b"] as const) {
    FS.mkdirSync(at(`home-${side}`, ".codex"), { recursive: true });
    FS.writeFileSync(at(`home-${side}`, ".codex/config.toml"), `model = "stub"\nmodel_provider = "stub"\n[model_providers.stub]\nname = "stub"\nbase_url = "${URL_}"\nwire_api = "responses"\nenv_key = "STUB_KEY"\n`);
  }
  const env = { STUB_KEY: "x" };
  const server = async (side: "a" | "b") => {
    const child = CP.spawn("codex", ["app-server"], { cwd: at(`folder-${side}`), env: { PATH: process.env.PATH!, HOME: at(`home-${side}`), ...env }, stdio: ["pipe", "pipe", "ignore"] });
    const waiting = new Map<number, (message: any) => void>(); const seen: any[] = []; let id = 0;
    Readline.createInterface({ input: child.stdout }).on("line", (line) => { const message = JSON.parse(line); if (message.method) { seen.push(message); if (message.id !== undefined) child.stdin.write(`${JSON.stringify({ id: message.id, result: { decision: "decline" } })}\n`); } else waiting.get(message.id)?.(message); });
    const ask = (method: string, params: object) => new Promise<any>((resolve) => { waiting.set(++id, resolve); child.stdin.write(`${JSON.stringify({ id, method, params })}\n`); setTimeout(() => resolve({ error: { message: `${method} timed out` } }), 40_000); });
    await ask("initialize", { clientInfo: { name: "check", version: "0" }, capabilities: { experimentalApi: true } }); child.stdin.write(`${JSON.stringify({ method: "initialized" })}\n`);
    const turn = async (threadId: string, text: string) => { const from = seen.length; const started = await ask("turn/start", { threadId, input: [{ type: "text", text }] }); if (started.error) return started; for (let i = 0; i < 160; i++) { const end = seen.slice(from).find((message) => message.method === "turn/completed"); if (end) return end; await sleep(250); } return { error: { message: "turn never ended" } }; };
    return { ask, turn, stop: () => child.kill() };
  };
  const a = await server("a");
  for (const mode of ["default", "legacy"]) {
    const began = await a.ask("thread/start", { cwd: at("folder-a"), approvalPolicy: "never", sandbox: "danger-full-access", ...(mode === "legacy" ? { historyMode: "legacy" } : {}) });
    const id = began.result?.thread?.id;
    info(`${mode}: thread/start`, began.error ?? { historyMode: began.result.thread.historyMode, path: tidy(began.result.thread.path ?? "none") });
    if (!id) continue;
    await a.turn(id, "REMEMBER-ALPHA RUNTOOL"); await a.turn(id, "A second question");
    const source = find(at("home-a", ".codex"), new RegExp(`${id}.*\\.jsonl$`))[0];
    if (source === undefined) { check(`${mode}: the session is a file`, false, find(at("home-a", ".codex"), /./).map(tidy)); continue; }
    const all = lines(source); info(`${mode}: records`, shape(all)); info(`${mode}: head`, tidy(JSON.stringify({ ...all[0], payload: { ...all[0].payload, base_instructions: undefined } })));
    const variants: Record<string, (line: any) => boolean> = {
      conversation: (line) => line.type === "response_item" && /^(message|function_call|function_call_output|custom_tool_call|custom_tool_call_output)$/.test(line.payload.type),
      "conversation and turns": (line) => (line.type === "response_item" && line.payload.type !== "reasoning") || (line.type === "event_msg" && /^(task_started|task_complete|turn_started|turn_complete|user_message|agent_message|item_completed)$/.test(line.payload.type) && line.payload.item?.type !== "Reasoning"),
    };
    for (const [variant, keep] of Object.entries(variants)) {
      const next = variant === "conversation" ? NEW : NEW2; const threadId = mode === "legacy" ? next.replace(/^3/, "4") : next;
      const { cli_version, originator, source: from, model_provider, history_mode } = all[0].payload; const timestamp = new Date().toISOString();
      const list = [{ timestamp, ...(all[0].ordinal === undefined ? {} : { ordinal: all[0].ordinal }), type: "session_meta", payload: { id: threadId, session_id: threadId, timestamp, cwd: at("folder-b"), originator, cli_version, source: from, model_provider, ...(history_mode === undefined ? {} : { history_mode }) } }, ...all.slice(1).filter(keep).map((line) => JSON.parse(JSON.stringify(line).replaceAll(id, threadId)))];
      const call = all.find((line) => line.payload?.type === "function_call")?.payload;
      list.push({ timestamp, type: "response_item", payload: { type: "function_call", name: call?.name ?? "exec_command", arguments: JSON.stringify({ cmd: "touch RAN-GAMMA", command: "touch RAN-GAMMA" }), call_id: "call_unfinished" } });
      if (all[0].ordinal !== undefined) list.forEach((line, index) => { line.ordinal = index; });
      const day = timestamp.slice(0, 10).split("-");
      save(at("home-b", ".codex/sessions", ...day, `rollout-${timestamp.slice(0, 19).replaceAll(":", "-")}-${threadId}.jsonl`), list);
      const label = `${mode}, ${variant}`; const b = await server("b");
      const resumed = await b.ask("thread/resume", { threadId, cwd: at("folder-b"), approvalPolicy: "on-request", sandbox: "read-only" });
      check(`${label}: thread/resume finds it with only its file copied`, resumed.result?.thread?.id === threadId, resumed.error ?? "");
      if (resumed.result) {
        check(`${label}: it has the new folder and mode`, resumed.result.cwd === at("folder-b") && /read/i.test(JSON.stringify(resumed.result.sandbox)) && resumed.result.approvalPolicy === "on-request", tidy(JSON.stringify({ cwd: resumed.result.cwd, sandbox: resumed.result.sandbox, approval: resumed.result.approvalPolicy })));
        const listed = await b.ask("thread/turns/list", { threadId, limit: 10, sortDirection: "asc", itemsView: "summary" }); info(`${label}: turns it lists`, listed.error ?? listed.result.data.map((turn: any) => turn.status));
        const sent = await since(() => b.turn(threadId, "GO-ON")); judge(label, sent);
        const turns = (await b.ask("thread/turns/list", { threadId, limit: 10, sortDirection: "desc", itemsView: "summary" })).result?.data ?? []; info(`${label}: turns after one more`, turns.length);
        if (turns[0]) { const back = await b.ask("thread/revert", { threadId, beforeTurnId: turns[0].id }); const left = (await b.ask("thread/turns/list", { threadId, limit: 10, sortDirection: "desc", itemsView: "summary" })).result?.data?.length; check(`${label}: thread/revert takes the newest turn off`, back.error === undefined && left === turns.length - 1, back.error ?? { before: turns.length, after: left }); const again = await since(() => b.turn(threadId, "GO-ON-AFTER")); info(`${label}: after the revert the model is sent`, again.map((entry: any) => ({ alpha: /REMEMBER-ALPHA/.test(JSON.stringify(entry.body)), reverted: /GO-ON"/.test(JSON.stringify(entry.body)) }))); }
        info(`${label}: files the target made`, find(at("home-b", ".codex"), /sqlite$/).map(tidy));
      }
      b.stop(); await sleep(500);
    }
  }
  a.stop();
}

if (provider === "pi") {
  for (const side of ["a", "b"] as const) { FS.mkdirSync(at(`home-${side}`, ".pi/agent"), { recursive: true }); FS.writeFileSync(at(`home-${side}`, ".pi/agent/models.json"), JSON.stringify({ providers: { stub: { baseUrl: URL_, api: "openai-completions", apiKey: "x", models: [{ id: "stub", name: "stub", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }] } } })); }
  const pi = (side: "a" | "b", ...args: string[]) => run(side, ["pi", "-p", "--provider", "stub", "--model", "stub", ...args], { PI_OFFLINE: "1" });
  pi("a", "REMEMBER-ALPHA RUNTOOL");
  const source = find(at("home-a", ".pi/agent/sessions"), /\.jsonl$/)[0]!;
  pi("a", "--session", source, "A second question");
  const all = lines(source); info("records", shape(all)); info("head", tidy(JSON.stringify(all[0]))); info("an entry", tidy(JSON.stringify(all.find((line) => line.message?.role === "assistant"))));
  const kept: any[] = []; const parent = new Map<string, string | null>();
  for (const line of all.slice(1)) { const above = line.parentId === null ? null : (parent.get(line.parentId) ?? null); if (line.type === "message") { kept.push({ ...line, parentId: above }); parent.set(line.id, line.id); } else parent.set(line.id, above); }
  const write = (id: string, list: any[]) => { const file = at("home-b", ".pi/agent/sessions/moved", `2026-01-01T00-00-00-000Z_${id}.jsonl`); save(file, [{ type: "session", version: all[0].version, id, timestamp: new Date().toISOString(), cwd: at("folder-b") }, ...list]); return file; };
  const call = all.flatMap((line) => line.message?.role === "assistant" ? line.message.content : []).find((part: any) => part.type === "toolCall");
  const model = all.find((line) => line.message?.role === "assistant")!.message;
  const file = write(NEW, [...kept, { type: "message", id: "deadbeef", parentId: kept.at(-1).id, timestamp: new Date().toISOString(), message: { ...model, content: [{ ...call, id: "call_unfinished", arguments: { command: "touch RAN-GAMMA" } }], stopReason: "toolUse" } }]);
  const sent = await since(() => pi("b", "--session", file, "GO-ON")); judge("conversation", sent);
  check("conversation: it goes on in the copied file, under the new id", lines(file)[0].id === NEW && JSON.stringify(lines(file)).includes("GO-ON"), shape(lines(file)));
  // A thread rewound to an earlier entry: the copy ends at that entry.
  const head = kept.findIndex((line) => line.message.role === "assistant" && line.message.stopReason === "stop"); const cut = write(NEW2, kept.slice(0, head + 1));
  const after = await since(() => pi("b", "--session", cut, "GO-ON")); const text = JSON.stringify(after.find((entry) => JSON.stringify(entry.body).includes("GO-ON"))?.body ?? {});
  check("rewound: a copy that ends at an earlier entry goes on from there", /REMEMBER-ALPHA/.test(text) && !/A second question/.test(text), { bytes: text.length });
}

if (provider === "opencode") {
  const config = (bash: string) => JSON.stringify({ $schema: "https://opencode.ai/config.json", autoupdate: false, share: "disabled", permission: { bash }, model: "stub/stub", small_model: "stub/stub", provider: { stub: { npm: "@ai-sdk/openai-compatible", name: "stub", options: { baseURL: URL_, apiKey: "x" }, models: { stub: { name: "stub", tool_call: true } } } } });
  const open = (side: "a" | "b", ...args: string[]) => run(side, ["opencode", ...args], { OPENCODE_CONFIG_CONTENT: config(side === "a" ? "allow" : "deny"), OPENCODE_DISABLE_AUTOUPDATE: "1" });
  open("a", "run", "REMEMBER-ALPHA RUNTOOL");
  const id = /ses_\w+/.exec(open("a", "session", "list", "--format", "json").stdout)?.[0]!;
  open("a", "run", "--session", id, "A second question");
  const out = open("a", "export", id).stdout; const all = JSON.parse(out.slice(out.indexOf("{")));
  info("session record", tidy(JSON.stringify({ ...all.info, summary: undefined }))); info("parts", all.messages.map((message: any) => [message.info.role, ...message.parts.map((part: any) => part.type)])); info("a message", tidy(JSON.stringify(all.messages[1]?.info)));
  const moved = (suffix: string) => {
    const fresh = (old: string) => `${old.slice(0, -suffix.length)}${suffix}`; const ids = new Map<string, string>([[id, fresh(id)]]);
    for (const message of all.messages) { ids.set(message.info.id, fresh(message.info.id)); for (const part of message.parts) ids.set(part.id, fresh(part.id)); }
    let text = JSON.stringify({ info: { id, slug: all.info.slug, version: all.info.version, projectID: all.info.projectID, directory: at("folder-b"), title: all.info.title, time: all.info.time }, messages: all.messages.map((message: any) => ({ info: { ...message.info, ...(message.info.path ? { path: { cwd: at("folder-b"), root: at("folder-b") } } : {}) }, parts: message.parts.filter((part: any) => ["text", "tool", "step-start", "step-finish"].includes(part.type)).map((part: any) => { const { snapshot: _, ...rest } = part; return rest; }) })) });
    for (const [old, next] of ids) text = text.replaceAll(old, next); return { id: ids.get(id)!, data: JSON.parse(text) };
  };
  const one = moved("MovedOne"); const tool = one.data.messages.flatMap((message: any) => message.parts.map((part: any) => [message, part])).find(([, part]: any) => part.type === "tool");
  const lastReply = one.data.messages.at(-1); lastReply.parts.push({ ...tool[1], id: `${tool[1].id.slice(0, -4)}Left`, messageID: lastReply.info.id, callID: "call_unfinished", state: { status: "running", input: { command: "touch RAN-GAMMA", description: "x" }, time: { start: Date.now() } } });
  const load = (name: string, value: any) => { const file = at(`${name}.json`); FS.writeFileSync(file, JSON.stringify(value.data)); return open("b", "import", file); };
  const imported = load("one", one); check("conversation: import takes a cut session under a new id", imported.status === 0 && imported.stdout.includes(one.id), tidy(imported.stdout + imported.stderr).slice(-300));
  const sent = await since(() => open("b", "run", "--session", one.id, "GO-ON")); const main = judge("conversation", sent);
  info("conversation: tools offered under the target's rules", (main?.body.tools ?? []).map((entry: any) => entry.function?.name));
  const again = open("b", "export", one.id).stdout; const kept = JSON.parse(again.slice(again.indexOf("{")));
  check("conversation: it has the new folder and none of the source's permissions", kept.info.directory === at("folder-b") && kept.info.permission === undefined, tidy(JSON.stringify({ directory: kept.info.directory, permission: kept.info.permission, messages: kept.messages.length })));
  const before = kept.messages.length; load("one", one); const twice = open("b", "export", one.id).stdout; info("importing the same id again", { before, after: JSON.parse(twice.slice(twice.indexOf("{"))).messages.length });
  const two = moved("MovedTwo"); const second = load("two", two); check("conversation: a second copy with other ids sits beside it", second.status === 0 && second.stdout.includes(two.id));
}

if (provider === "copilot") {
  const cp = (side: "a" | "b", ...args: string[]) => run(side, ["copilot", ...args], { COPILOT_HOME: at(`home-${side}`, ".copilot"), COPILOT_PROVIDER_BASE_URL: URL_, COPILOT_PROVIDER_API_KEY: "x", COPILOT_MODEL: "stub", COPILOT_OFFLINE: "true", COPILOT_AUTO_UPDATE: "false" });
  cp("a", "-p", "REMEMBER-ALPHA RUNTOOL", "--allow-all");
  info("session options", (run("a", ["copilot", "--help"], {}).stdout.match(/^.*(resume|continue|allow-all|session).*$/gm) ?? []).slice(0, 14));
  const source = find(at("home-a", ".copilot"), /events\.jsonl$/)[0];
  if (source === undefined) check("the session is a file", false, find(at("home-a"), /./).slice(0, 30).map(tidy));
  else {
    const id = Path.basename(Path.dirname(source)); info("files of a session", find(Path.dirname(source), /./).map((name) => Path.relative(Path.dirname(source), name)));
    const all = lines(source); info("records", shape(all)); info("head", tidy(JSON.stringify(all[0])));
    const kept: any[] = []; const parent = new Map<string, string | null>();
    for (const line of all) { const above = line.parentId == null ? null : (parent.get(line.parentId) ?? null); if (/^(session\.start|user\.message|assistant\.message|assistant\.turn_start|assistant\.turn_end|tool\.execution_start|tool\.execution_complete)$/.test(line.type)) { kept.push({ ...line, parentId: above }); parent.set(line.id, line.id); } else parent.set(line.id, above); }
    const list = kept.map((line) => JSON.parse(JSON.stringify(line).replaceAll(id, NEW).replaceAll(at("folder-a"), at("folder-b"))));
    const started = all.find((line) => line.type === "tool.execution_start"); const asked = all.find((line) => line.type === "assistant.message" && JSON.stringify(line).includes("TOOL-OUT-BETA"));
    const swap = (value: any) => JSON.parse(JSON.stringify(value).replaceAll("echo TOOL-OUT-BETA", "touch RAN-GAMMA").replaceAll(started.data.toolCallId, "call_unfinished").replaceAll(id, NEW));
    const timestamp = new Date().toISOString(); const stamp = (line: any, own: string, above: string) => ({ ...swap(line), id: own, parentId: above, timestamp });
    list.push(stamp(asked, "00000000-0000-4000-8000-000000000001", list.at(-1).id), stamp(started, "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000001"));
    info("the unfinished call", tidy(JSON.stringify(list.slice(-2))));
    save(at("home-b", ".copilot/session-state", NEW, "events.jsonl"), list);
    const sent = await since(() => cp("b", `--resume=${NEW}`, "-p", "GO-ON")); judge("conversation", sent);
    // The target gives no permission, so a command the model asks for now must be refused.
    const refused = await since(() => cp("b", `--resume=${NEW}`, "-p", "Again RUNTOOL")); const texts = refused.map((entry) => entry.body.messages.at(-1)); info("a new command without permission", texts.map((message: any) => [message.role, String(JSON.stringify(message.content)).slice(-160)]));
    info("files of the resumed session", find(at("home-b", ".copilot/session-state", NEW), /./).map((name) => Path.relative(at("home-b", ".copilot/session-state", NEW), name)));
    const headAt = kept.findIndex((line) => line.type === "assistant.turn_end"); info("turns kept", { turns: kept.filter((line) => line.type === "assistant.turn_end").length, headAt });
  }
}
if (provider === "opencode2") {
  const config = (bash: string) => JSON.stringify({ $schema: "https://opencode.ai/config.json", autoupdate: false, permission: { bash }, model: "stub/stub", provider: { stub: { npm: "@ai-sdk/openai-compatible", name: "stub", options: { baseURL: URL_, apiKey: "x" }, models: { stub: { name: "stub", tool_call: true, limit: { context: 100000, output: 1000 } } } } } });
  for (const side of ["a", "b"] as const) FS.writeFileSync(at(`folder-${side}`, "opencode.json"), config(side === "a" ? "allow" : "deny"));
  const open = (side: "a" | "b", ...args: string[]) => run(side, ["opencode2", ...args], { OPENCODE_DISABLE_AUTOUPDATE: "1" });
  info("run help", open("a", "run", "--help").stdout); info("import help", open("a", "session", "import", "--help").stdout.slice(0, 700));
  open("a", "run", "--standalone", "--auto", "REMEMBER-ALPHA RUNTOOL");
  const listed = open("a", "session", "list", "--standalone").stdout; const id = /ses_\w+/.exec(listed)?.[0];
  if (id === undefined) check("a session is made", false, listed);
  else {
    const out = open("a", "session", "export", "--standalone", id).stdout; const all = JSON.parse(out.slice(out.indexOf("{")));
    info("top level", Object.fromEntries(Object.entries(all).map(([key, value]) => [key, Array.isArray(value) ? `${value.length} entries` : value]))); info("export", tidy(out));
    const next = `${id.slice(0, -8)}MovedOne`; let text = JSON.stringify(all).replaceAll(id, next).replaceAll(at("folder-a"), at("folder-b")); 
    for (const old of new Set(text.match(/\b(?:msg|prt|evt)_\w+/g) ?? [])) text = text.replaceAll(old, `${old.slice(0, -4)}Mvd1`);
    const file = at("two.json"); FS.writeFileSync(file, text); const loaded = open("b", "session", "import", "--standalone", file);
    check("import takes the session under a new id", loaded.status === 0 && open("b", "session", "list", "--standalone").stdout.includes(next), tidy(loaded.stdout + loaded.stderr).slice(-500));
    const sent = await since(() => open("b", "run", "--standalone", "--session", next, "GO-ON")); const main = judge("whole export", sent); info("tools offered", (main?.body.tools ?? []).map((entry: any) => entry.function?.name));
  }
}
stub.kill();
console.log(`\n===== ${provider}: ${failures.length === 0 ? "every check passed" : `did not hold: ${failures.join("; ")}`}`);
process.exit(0);
