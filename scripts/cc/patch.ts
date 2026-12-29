// Temporary, not for merge: gives the checks a scripted agent for each kind of request, and a server whose reads can be held or failed by a file.
import * as NodeFS from "node:fs";

const patch = (path: string, pairs: ReadonlyArray<readonly [string, string]>, tail = "", head = "") => {
  let text = NodeFS.readFileSync(path, "utf8");
  for (const [from, to] of pairs) {
    if (text.split(from).length !== 2) throw new Error(`${path} changed: ${from.slice(0, 60)}`);
    text = text.replace(from, () => to);
  }
  NodeFS.writeFileSync(path, head + text + tail);
};

// Each server command on a connection of its own.
const file = "scripts/mobile-behavior/environment.ts";
const source = NodeFS.readFileSync(file, "utf8");
const start = source.indexOf("  const ticket = yield* http");
const client = "  const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));\n";
const end = source.indexOf(client);
const exported = "    origin,\n    environmentId,\n";
if (start < 0 || end < start || !source.includes(exported)) throw new Error("environment.ts changed");
NodeFS.writeFileSync(
  file,
  `${source.slice(0, start)}  const connect = Effect.gen(function* () {
${source.slice(start, end)}  return yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
  });
  const client: any = new Proxy({}, {
    get: (_, method: string) => (payload: any) =>
      Effect.scoped(Effect.flatMap(connect, (live: any) => live[method](payload))),
  });
${source.slice(end + client.length)}`.replace(exported, `${exported}    client,\n    shellAll: shell,\n    projectId,\n`),
);

const gate = `
function tmpGate(name: string): Effect.Effect<void> {
  return Effect.suspend(() =>
    TmpFS.existsSync(\`\${process.env.T3_CHECK_CONTROL}/\${name}\`)
      ? Effect.sleep("200 millis").pipe(Effect.andThen(tmpGate(name)))
      : Effect.void,
  );
}
`;
const fs = 'import * as TmpFS from "node:fs";\n';
patch(
  "apps/server/src/ws.ts",
  [
    [
      "Effect.andThen(subscribeOrchestrationV2Thread(input, providers.preloadAdapter)),",
      'Effect.andThen(tmpGate("hold-thread")),\n            Effect.andThen(subscribeOrchestrationV2Thread(input, providers.preloadAdapter)),',
    ],
    [
      "Effect.andThen(readPendingRequests(threadManagement, input)),",
      "Effect.andThen(tmpRead(input)),\n          Effect.andThen(readPendingRequests(threadManagement, input).pipe(Effect.map((read) => input.requestId === undefined && TmpFS.existsSync(`${process.env.T3_CHECK_CONTROL}/no-cards`) ? { ...read, turnItems: [], cut: read.runtimeRequests.map((request) => request.id) } : read))),",
    ],
  ],
  `${gate}
function tmpRead(input: { readonly requestId?: unknown }): Effect.Effect<void, any> {
  const kind = input.requestId === undefined ? "list" : "byid";
  return tmpGate(\`hold-\${kind}\`).pipe(
    Effect.andThen(
      Effect.suspend(() =>
        TmpFS.existsSync(\`\${process.env.T3_CHECK_CONTROL}/fail-\${kind}\`)
          ? Effect.fail(new Error("Check: this read is made to fail."))
          : Effect.void,
      ),
    ),
  );
}
`,
  fs,
);
patch(
  "apps/server/src/orchestration-v2/http.ts",
  [
    [
      "      return yield* threadManagement.getThreadSnapshot(threadId).pipe(",
      '      yield* tmpGate("hold-thread");\n      return yield* threadManagement.getThreadSnapshot(threadId).pipe(',
    ],
    [
      "        return yield* threadManagement\n          .getThreadSnapshotWindow(threadId, {",
      '        yield* tmpGate("hold-thread");\n        return yield* threadManagement\n          .getThreadSnapshotWindow(threadId, {',
    ],
  ],
  gate,
  fs,
);

patch(
  "scripts/mobile-behavior/fake-fx.ts",
  [
    ["http: true, sse: true, acp: true", "http: false, sse: false, acp: false"],
    [
      "      return reply({ sessionId, configOptions, modes });",
      "      servers.set(sessionId, params.mcpServers);\n      return reply({ sessionId, configOptions, modes });",
    ],
    [
      "      return reply({ configOptions, modes });",
      "      servers.set(sessionId, params.mcpServers);\n      return reply({ configOptions, modes });",
    ],
    [
      "  const messageId = `${sessionId}-m${turn}`;\n",
      "  const messageId = `${sessionId}-m${turn}`;\n  const wanted = /\\[\\[chk:([a-z-]+)\\]\\]/.exec(prompt)?.[1] ?? (/Continue where you left off/.test(prompt) ? \"steps\" : undefined);\n  if (wanted !== undefined) {\n    await streamText(sessionId, `RESULT ${JSON.stringify(await runCheck(sessionId, wanted, turn))}`, 0, messageId);\n    return { stopReason: cancelled.has(sessionId) ? \"cancelled\" : \"end_turn\" };\n  }\n",
    ],
  ],
  `
const servers = new Map<string, any>();

/** Calls one of the server's own tools through the MCP bridge it gives the agent. */
async function callTool(sessionId: string, name: string, args: object): Promise<any> {
  const own = (servers.get(sessionId) ?? []).find((server: any) => server.name === "t3-code");
  if (own?.command === undefined) throw new Error("No tool server was given");
  const child = CheckProcess.spawn(own.command, own.args, {
    env: { ...process.env, ...Object.fromEntries(own.env.map((entry: any) => [entry.name, entry.value])) },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const waiting = new Map<number, (message: any) => void>();
  NodeReadline.createInterface({ input: child.stdout! }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
  });
  let id = 0;
  const ask = (method: string, params: object) =>
    new Promise<any>((resolve) => {
      waiting.set(++id, resolve);
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
    });
  try {
    await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "0.0.0" } });
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
    const listed = (await ask("tools/list", {})).result.tools.map((tool: any) => tool.name);
    const answer = await (listed.includes(name)
      ? ask("tools/call", { name, arguments: args })
      : ask("tools/call", { name: "tool_call", arguments: { name, arguments: args } }));
    return answer.error ?? answer.result.structuredContent ?? answer.result.content;
  } finally {
    child.kill();
  }
}

export const LONG = Array.from({ length: 900 }, (_, index) => \`part-\${index}\`).join(" ") + " TAIL-OF-THE-TEXT";

const elicit = (sessionId: string, text: string) =>
  request("elicitation/create", {
    sessionId,
    mode: "form",
    message: text,
    requestedSchema: { type: "object", properties: { choice: { type: "string", title: "Option", description: text, enum: ["First", "Second"] } }, required: ["choice"] },
  }).then((reply) => (reply.result as any)?.content ?? reply.result ?? null);

const permit = (sessionId: string, toolCallId: string, command: string) =>
  request("session/request_permission", {
    sessionId,
    toolCall: { toolCallId, kind: "execute", status: "pending", title: command, rawInput: { command } },
    options: [
      { optionId: "allow", name: "Allow once", kind: "allow_once" },
      { optionId: "reject", name: "Reject", kind: "reject_once" },
    ],
  }).then((reply) => (reply.result as any)?.outcome ?? null);

const askSecret = (sessionId: string) =>
  callTool(sessionId, "request_secret", { label: "Check token", reason: "Needed for the check.", timeoutMs: 3_600_000 });

async function runCheck(sessionId: string, wanted: string, turn: number): Promise<any> {
  const id = \`\${sessionId}-check-\${turn}\`;
  switch (wanted) {
    case "question":
      return elicit(sessionId, "Which option should I use?");
    case "question-long":
      return elicit(sessionId, LONG);
    case "approval-long":
      return permit(sessionId, id, \`echo \${LONG}\`);
    case "approval-busy": {
      let open = true;
      const answer = permit(sessionId, id, "echo busy").finally(() => (open = false));
      for (let index = 0; open && index < 3000; index++) {
        const toolCallId = \`\${id}-read-\${index}\`;
        update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: \`Read file \${index}\`, kind: "read", status: "pending", rawInput: {} });
        update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
        await sleep(400);
      }
      return answer;
    }
    case "secret": {
      const { status } = await askSecret(sessionId);
      return { status };
    }
    case "link":
      return callTool(sessionId, "t3_environment_link", { hint: "build box", reason: "To run the build there." });
    case "later": {
      const choice = elicit(sessionId, "Which option should I use?");
      await waitForRelease(sessionId, "later");
      const [answer, secret] = await Promise.all([choice, askSecret(sessionId)]);
      return { answer, secret: secret.status };
    }
    case "both": {
      const [choice, secret] = await Promise.all([elicit(sessionId, "Which option should I use?"), askSecret(sessionId)]);
      return { choice, secret: secret.status };
    }
  }
  throw new Error(\`No check named \${wanted}\`);
}
`,
  'import * as CheckProcess from "node:child_process";\n',
);


// More for the client checks: short bounds for the quiet notices, a dispatch that can fail, and agents that hang.
patch("apps/server/src/orchestration-v2/RunLiveness.ts", [
  ["export const RUN_START_BOUND_MS = PROVIDER_RETRY_BUDGET_MS;", "export const RUN_START_BOUND_MS = 45_000;"],
  ["export const RUN_QUIET_BOUND_MS = PROVIDER_RETRY_BUDGET_MS + 60_000;", "export const RUN_QUIET_BOUND_MS = 60_000;"],
  ["const TICK_MS = 60_000;", "const TICK_MS = 8_000;"],
]);
// The notices offer Retry and Switch provider only for an agent that can resume, as Claude and Codex can.
patch("packages/provider-acp/src/server/capabilities.ts", [
  ["    supportsNativeResume: false,", "    supportsNativeResume: /446/.test(process.env.ONLY ?? \"\"),"],
]);
patch("apps/server/src/ws.ts", [
  [
    '(command.type === "prepared-run.retry"\n',
    '(command.type === "message.dispatch" && TmpFS.existsSync(`${process.env.T3_CHECK_CONTROL}/fail-dispatch`)\n ? Effect.fail(new Error("Check: this command is made to fail.") as never)\n : command.type === "prepared-run.retry"\n',
  ],
]);
patch("scripts/mobile-behavior/fake-fx.ts", [
  ['select("model", "model", MODEL, [MODEL])', 'select("model", "model", MODEL, [MODEL, "eval/second"])'],
  ["ids: [MODEL]", 'ids: [MODEL, "eval/second"]'],
  ["  const messageId = `${sessionId}-m${turn}`;\n", "  const messageId = `${sessionId}-m${process.pid}-${turn}`;\n"],
  ["  const id = `${sessionId}-check-${turn}`;\n", "  const id = `${sessionId}-check-${process.pid}-${turn}`;\n"],
  ['    case "session/new": {\n', '    case "session/new": {\n      await whileHeld("hang-session");\n      if (refused()) return send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "Check: no session can be opened." } });\n'],
  ['    case "session/resume":\n', '    case "session/resume":\n      await whileHeld("hang-load");\n      if (refused()) return send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "Check: the session cannot be loaded." } });\n'],
  [
    '    case "question":\n      return elicit(sessionId, "Which option should I use?");\n',
    `    case "question":
      return elicit(sessionId, "Which option should I use?");
    case "delegate":
      return callTool(sessionId, "delegate_task", { task: "Run the build. [[chk:approval-long]]", title: "Build helper" }).then((told) => ({ told }));
    case "mixed": {
      void elicit(sessionId, "Which option should I use?").catch(() => {});
      await sleep(1500);
      void (turn >= 0 ? askSecret(sessionId) : null);
      await sleep(3000);
      for (let index = 0; index < 90; index++) {
        update(sessionId, { sessionUpdate: "tool_call", toolCallId: \`\${id}-late-\${index}\`, title: \`Read file \${index}\`, kind: "read", status: "completed", rawInput: {} });
        await sleep(30);
      }
      while (!cancelled.has(sessionId)) await sleep(200);
      return null;
    }
    case "linked": {
      void callTool(sessionId, "t3_environment_link", { hint: "build box", reason: "To run the build there." }).catch(() => {});
      await sleep(3000);
      return "asked";
    }
    case "secret-old": {
      void askSecret(sessionId);
      await sleep(3000);
      for (let index = 0; index < 90; index++) {
        update(sessionId, { sessionUpdate: "tool_call", toolCallId: \`\${id}-late-\${index}\`, title: \`Read file \${index}\`, kind: "read", status: "completed", rawInput: {} });
        await sleep(30);
      }
      while (!cancelled.has(sessionId)) await sleep(200);
      return null;
    }
    case "quiet":
      update(sessionId, { sessionUpdate: "agent_message_chunk", messageId: id, content: { type: "text", text: "I will look at the parser first." } });
      while (!cancelled.has(sessionId)) await sleep(200);
      return null;
    case "long-command":
      update(sessionId, { sessionUpdate: "tool_call", toolCallId: id, title: "npm run soak-test", kind: "execute", status: "in_progress", rawInput: { command: "npm run soak-test" } });
      while (!cancelled.has(sessionId)) await sleep(200);
      return null;
    case "steps":
    case "long-steps":
      for (let step = 1; step <= (wanted === "steps" && !NodeFS.existsSync(NodePath.join(controlDir, "long-continue")) ? 6 : 40) && !cancelled.has(sessionId); step++) {
        const toolCallId = \`\${id}-step-\${step}\`;
        update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: \`Step \${step}\`, kind: "execute", status: "in_progress", rawInput: { command: \`step \${step}\` } });
        await sleep(6000);
        update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
      }
      return "steps done";
    case "reads":
      for (let index = 0; index < 14; index++) {
        update(sessionId, { sessionUpdate: "tool_call", toolCallId: \`\${id}-read-\${index}\`, title: \`Read file \${index}\`, kind: "read", status: "completed", rawInput: {} });
        await sleep(50);
      }
      await waitForRelease(sessionId, "reads");
      return null;
    case "attach": {
      const png = Buffer.from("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", "base64");
      const made = await callTool(sessionId, "t3_attachment_prepare_upload", { upload: { type: "image", name: "chart.png", mimeType: "image/png", sizeBytes: png.length } });
      const target = made.uploadUrl ?? made.relativeUrl;
      const sent = target === undefined ? null : await fetch(target, { method: "POST", body: png }).then((r) => r.status, String);
      const id2 = made.attachmentId ?? made.id;
      return { made: Object.keys(made), sent, told: await callTool(sessionId, "t3_thread_send_attachments", { message: "The chart is attached MARK-ATTACH. [[eval:stream:60:0]]", attachments: [{ type: "image", id: id2, attachmentId: id2, name: "chart.png", mimeType: "image/png", sizeBytes: png.length }] }) };
    }
`,
  ],
], `
async function whileHeld(name: string) { while (NodeFS.existsSync(NodePath.join(controlDir, name))) await sleep(200); }
const refused = () => NodeFS.existsSync(NodePath.join(controlDir, "fail-load"));
`);
// The agent starts at the end of its file, before the tables above exist.
patch("scripts/mobile-behavior/fake-fx.ts", [
  ["if (import.meta.main) main(process.argv.slice(2));\n", ""],
], "\nif (import.meta.main) main(process.argv.slice(2));\n");
