// oxlint-disable effecttsgo/node-builtin-import -- The scenario starts a local ACP fixture.
import * as NodePath from "node:path";

import { CommandId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

// "ask" makes it ask its user a question. "relay <threadId>" makes it show that thread's question
// through T3's own MCP server, as an orchestrating agent does.
const ACP = `
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const say = (sessionId, text) =>
  send({ method: "session/update", params: { sessionId,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
const servers = new Map();
let sessions = 0;
let asked = 0;
const asking = new Map();

// Every ACP agent gets T3's MCP server over stdio.
function connect({ command, args, env }) {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, ...Object.fromEntries(env.map(({ name, value }) => [name, value])) } });
  const replies = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const { id, result, error } = JSON.parse(line);
    replies.get(id)?.(result ?? { isError: true, content: error });
  });
  const write = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
  let last = 0;
  const rpc = (method, params) => new Promise((resolve) => {
    replies.set(++last, resolve);
    write({ id: last, method, params });
  });
  return { child, rpc, notify: (method) => write({ method }) };
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (method === undefined && asking.has(id)) {
    const { promptId, sessionId } = asking.get(id);
    asking.delete(id);
    say(sessionId, "Going with " + JSON.stringify(result?.content?.database ?? result?.action));
    send({ id: promptId, result: { stopReason: "end_turn" } });
  } else if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: {},
      agentInfo: { name: "Relay fixture", version: "1.0.0" } } });
  } else if (method === "session/new") {
    const sessionId = "relay-session-" + ++sessions;
    servers.set(sessionId, params.mcpServers ?? []);
    send({ id, result: { sessionId } });
  } else if (method === "session/prompt") {
    const { sessionId } = params;
    const text = params.prompt.map((part) => part.text ?? "").join("\\n");
    const relay = /relay (\\S+)/.exec(text);
    if (relay === null) {
      const askId = "ask-" + ++asked;
      asking.set(askId, { promptId: id, sessionId });
      send({ id: askId, method: "elicitation/create", params: { sessionId, mode: "form",
        message: "Which database should the session store use?",
        requestedSchema: { type: "object", required: ["database"], properties: {
          database: { type: "string", title: "Database", oneOf: [
            { const: "postgres", title: "Postgres" }, { const: "sqlite", title: "SQLite" }] } } } } });
      continue;
    }
    try {
      const server = servers.get(sessionId).find((entry) => entry.command !== undefined);
      const { child, rpc, notify } = connect(server);
      await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {},
        clientInfo: { name: "relay-fixture", version: "1" } });
      notify("notifications/initialized");
      const call = (name, args) => rpc("tools/call", { name, arguments: args });
      const listed = await call("t3_pending_request", { action: "list", threadId: relay[1] });
      const [requestId] = listed.structuredContent.requestIds;
      const relayed = await call("t3_pending_request", { action: "relay", threadId: relay[1], requestId });
      say(sessionId, relayed.isError ? "Refused: " + JSON.stringify(relayed.content) : "It needs your answer below.");
      child.kill();
    } catch (error) {
      say(sessionId, "Failed: " + (error.stack ?? error));
    }
    send({ id, result: { stopReason: "end_turn" } });
  } else if (id !== undefined && method !== undefined) {
    send({ id, error: { code: -32601, message: "Method not found" } });
  }
}
`;

const CARD = 'section[aria-label="Question from Store migration"]';

test(
  "Another thread's question is answered from the thread that shows it",
  WEB,
  async ({ t3, app, browser }) => {
    const project = await t3.project("demo", { "relay-agent.mjs": ACP });
    const instanceId = ProviderInstanceId.make("scenario-relay-agent");
    const withClient = <A, E>(
      use: (client: Effect.Success<ReturnType<typeof rpcClient>>) => Effect.Effect<A, E>,
    ) => runPromise(rpcClient(T3_HOME, app.baseUrl ?? "").pipe(Effect.flatMap(use), Effect.scoped));
    await withClient((client) =>
      client["server.updateSettings"]({
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId,
          instance: {
            driver: ProviderDriverKind.make("acpRegistry"),
            displayName: "Relay fixture",
            enabled: true,
            config: {
              source: "local",
              commandPath: process.execPath,
              commandArgs: [NodePath.join(project, "relay-agent.mjs")],
            },
          },
        },
      }),
    );
    const { cli } = makeState(T3_HOME);
    const provider = ["--provider", instanceId, "--model", "default", "--wait", "--json"];
    const start = async (title: string, prompt: string, exits: ReadonlyArray<number>) => {
      const started = await runPromise(
        cli(["thread", "start", project, prompt, "--title", title, ...provider], [...exits]),
      );
      return JSON.parse(started.stdout) as { threadId: string };
    };

    // It exits 2 while the thread waits on a question.
    const asker = await start("Store migration", "ask", [2]);
    const orchestrator = await start("Release plan", `relay ${asker.threadId}`, [0]);

    await t3.open(orchestrator);
    const card = browser.locator(CARD);
    await card.waitFor({ timeout: 60_000 });
    await app.screenshot("original-question-in-the-orchestrator");
    await expect(card).toContainText("Which database should the session store use?");
    await card.getByRole("radio", "Postgres").tap();
    await card.getByRole("button", "Submit answer").tap();
    await card.waitFor({ state: "hidden" });
    await app.screenshot("after-answering");

    // Asked and shown again, then answered in the thread that asked, it leaves by itself.
    await runPromise(
      cli(["thread", "send", asker.threadId, "ask", "--fresh", "--wait", "--json"], [2]),
    );
    await runPromise(
      cli(["thread", "send", orchestrator.threadId, `relay ${asker.threadId}`, "--wait"], [0]),
    );
    await card.waitFor({ timeout: 60_000 });
    await withClient((client) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(asker.threadId);
        const { runtimeRequests } = yield* client[ORCHESTRATION_V2_WS_METHODS.getPendingRequests]({
          threadId,
        });
        const [request] = runtimeRequests;
        yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: "runtime-request.respond",
          commandId: CommandId.make("scenario:answer-elsewhere"),
          threadId,
          requestId: RuntimeRequestId.make(request?.id ?? "missing"),
          answers: { database: "sqlite" },
        });
      }),
    );
    await card.waitFor({ state: "hidden" });
    await app.screenshot("cleared-after-an-answer-elsewhere");
  },
);
