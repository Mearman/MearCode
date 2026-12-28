// Temporary, not for merge: lets the checks use the harness's server commands, each on a connection of its own.
import * as NodeFS from "node:fs";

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
${source.slice(end + client.length)}`.replace(exported, `${exported}    client,\n    shellAll: shell,\n    command,\n    until,\n`),
);

// Turns that wait for an approval, or for one beside a question. A continued turn told that its approval ended asks again.
const agent = "scripts/mobile-behavior/fake-fx.ts";
let scripted = NodeFS.readFileSync(agent, "utf8");
const swap = (from: string, to: string) => {
  if (scripted.split(from).length !== 2) throw new Error(`fake-fx.ts changed: ${from}`);
  scripted = scripted.replace(from, () => to);
};
swap('"question" | "subagents"', '"question" | "approval" | "both" | "subagents"');
swap(
  '  if (kind === "hold" ||',
  '  if (kind === "approval" || kind === "both" || (kind === undefined && /for an approval.*not a refusal/s.test(prompt)))\n    return { kind: kind === "both" ? "both" : "approval", words: 40, chunkMs: 0, key: "" };\n  if (kind === "hold" ||',
);
swap(
  '  if (script.kind === "question") {\n',
  '  const approve = () => request("session/request_permission", { sessionId, toolCall: { toolCallId: `${sessionId}-deploy-${process.pid}-${turn}`, title: "Deploy the preview", kind: "execute", status: "pending", rawInput: { command: "pnpm deploy:preview" } }, options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }] });\n  const approval = script.kind === "both" ? approve() : undefined;\n  if (script.kind === "approval") await approve();\n  if (script.kind === "question" || script.kind === "both") {\n',
);
swap(
  '    if (reply.error) return { stopReason: "cancelled" };\n',
  '    if (reply.error) return { stopReason: "cancelled" };\n    await approval;\n',
);
NodeFS.writeFileSync(agent, scripted);

// The scripted agent cannot continue a turn without a message, so its adapter gets what the providers that can have: the same start, with a prompt in place of the native resume.
const patch = (path: string, from: string, to: string) => {
  const text = NodeFS.readFileSync(path, "utf8");
  if (text.split(from).length !== 2) throw new Error(`${path} changed`);
  NodeFS.writeFileSync(path, text.replace(from, to));
};
patch(
  "packages/provider-acp/src/server/adapter.ts",
  "\n          startTurn,\n",
  '\n          startTurn,\n          resumeTurn: ({ messageId, ...turn }: any) => startTurn({ ...turn, message: { messageId, text: "Continue.", attachments: [], createdBy: "user", creationSource: "server" } }),\n',
);
patch("packages/provider-fx/src/server/constants.ts", "    ...AcpProviderCapabilities.turns,\n", "    ...AcpProviderCapabilities.turns,\n    supportsNativeResume: true,\n");
