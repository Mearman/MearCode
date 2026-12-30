// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Both servers start this file with plain Node as their agent, outside the workspace.
/**
 * An ACP agent that does what the message says, so that a client can be checked by its replies.
 * What a person chose is in the reply, because an agent that goes on whatever it is told proves
 * nothing about the answer. `journey.ts` and `../stock-links/journey.ts` send the messages.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

/** Where the agent says what reached it, and where it is told to go on. */
const directory = process.argv[2]!;

interface Message {
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: unknown;
}

const answers = new Map<string, (result: unknown) => void>();
const running = new Map<string, AbortController>();
interface StdioServer {
  readonly name: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}
const outputServers = new Map<string, StdioServer>();
const folders = new Map<string, string>();
let requests = 0;

const send = (message: Message & { readonly error?: unknown }) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const record = (event: string) =>
  NodeFS.appendFileSync(NodePath.join(directory, "events"), `${event}\n`);

function ask(method: string, params: Record<string, unknown>): Promise<unknown> {
  const id = ++requests;
  send({ id, method, params });
  return new Promise((resolve) => answers.set(String(id), resolve));
}

const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));

/** Settles once the check creates `name`. */
async function told(name: string, signal: AbortSignal) {
  while (!signal.aborted && !NodeFS.existsSync(NodePath.join(directory, name))) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function declareOnStdio(
  server: StdioServer,
  input: Record<string, unknown>,
  signal: AbortSignal,
) {
  const child = NodeChildProcess.spawn(server.command, server.args, {
    env: {
      ...process.env,
      ...Object.fromEntries((server.env ?? []).map(({ name, value }) => [name, value])),
    },
    stdio: ["pipe", "pipe", "pipe"],
    signal,
  });
  let diagnostic = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    diagnostic = (diagnostic + chunk).slice(-400);
  });
  child.on("error", (error) => {
    diagnostic = error.message;
  });
  const lines = NodeReadline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const write = (request: Message) => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n");
  };
  const request = async (id: number, method: string, params: Record<string, unknown>) => {
    write({ id, method, params });
    for (;;) {
      const line = await lines.next();
      if (line.done) throw new Error(`Outputs MCP closed during ${method}. ${diagnostic}`);
      const response = JSON.parse(line.value) as Message & { readonly error?: unknown };
      if (response.id !== id) continue;
      if (response.error !== undefined)
        throw new Error(`Outputs MCP rejected ${method}: ${JSON.stringify(response.error)}`);
      return response.result;
    }
  };
  try {
    await request(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "stock-client-check", version: "1" },
    });
    write({ method: "notifications/initialized" });
    const result = await request(2, "tools/call", { name: "declare_output", arguments: input });
    if (!JSON.stringify(result).includes("Output declared.")) {
      throw new Error(`Outputs MCP did not confirm the declaration: ${JSON.stringify(result)}`);
    }
  } finally {
    child.stdin.end();
    await lines.return?.();
  }
}

async function prompt(sessionId: string, text: string, signal: AbortSignal) {
  // The last one, since a thread that moved here brings its earlier messages in front of the new one.
  const [, instruction, word = ""] = [...text.matchAll(/check:(\w+)(?: ([\w-]+))?/g)].at(-1) ?? [];
  const say = (reply: string) =>
    send({
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `${reply}\n\n` },
        },
      },
    });
  switch (instruction) {
    case "output": {
      const external = outputServers.get(sessionId);
      const message = "The migration passed.";
      const title = "Migration report";
      const input = external ? { title, summary: message } : { message, output: title };
      const tool = external ? "declare_output" : "send_to_user";
      const toolCallId = NodeCrypto.randomUUID();
      const name = external?.name ?? "t3-code";
      const update = (value: Record<string, unknown>) =>
        send({ method: "session/update", params: { sessionId, update: { toolCallId, ...value } } });
      update({
        sessionUpdate: "tool_call",
        title: `mcp__${name}__${tool}`,
        kind: "other",
        status: "in_progress",
        rawInput: { server: name, tool, arguments: input },
        _meta: { is_mcp_tool_call: true },
      });
      if (external) {
        await declareOnStdio(external, input, signal);
      } else {
        const result = NodeChildProcess.spawnSync(
          process.execPath,
          [
            NodeURL.fileURLToPath(new URL("../../apps/server/src/bin.ts", import.meta.url)),
            "acp-mcp-call",
            tool,
            JSON.stringify(input),
          ],
          { encoding: "utf8" },
        );
        if (result.status !== 0 || !result.stdout.includes("sentMessage")) {
          throw new Error("The built-in send_to_user tool did not accept the declaration.");
        }
      }
      update({
        sessionUpdate: "tool_call_update",
        status: "completed",
        rawOutput: external ? { declared: true } : { sentMessage: message },
      });
      return say("continued after declaring");
    }
    case "say":
      return say(`said ${word}`);
    case "ask": {
      const answer = (await ask("elicitation/create", {
        sessionId,
        mode: "form",
        message: "Which colour?",
        requestedSchema: {
          type: "object",
          properties: {
            colour: { type: "string", title: "Colour", enum: ["Crimson", "Indigo"] },
          },
          required: ["colour"],
        },
      })) as { readonly content?: { readonly colour?: unknown } };
      return say(`answered ${String(answer.content?.colour)}`);
    }
    case "approve": {
      const toolCallId = NodeCrypto.randomUUID();
      const toolCall = {
        toolCallId,
        title: "Write the checked file",
        kind: "execute",
        status: "pending",
        rawInput: { command: "touch checked" },
      };
      send({
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: "tool_call", ...toolCall } },
      });
      const answer = (await ask("session/request_permission", {
        sessionId,
        toolCall,
        options: [
          { optionId: "refused", name: "Refuse", kind: "reject_once" },
          { optionId: "allowed", name: "Allow once", kind: "allow_once" },
        ],
      })) as { readonly outcome?: { readonly optionId?: unknown } };
      send({
        method: "session/update",
        params: {
          sessionId,
          update: { sessionUpdate: "tool_call_update", toolCallId, status: "completed" },
        },
      });
      return say(`approval ${String(answer.outcome?.optionId)}`);
    }
    case "lend": {
      // Whoever reads the file can use this thread's own T3 tools until it says it is done.
      const { T3_ACP_MCP_ENDPOINT: endpoint, T3_ACP_MCP_AUTHORIZATION: authorization } =
        process.env;
      const file = NodePath.join(directory, `lent-${word}`);
      NodeFS.writeFileSync(
        `${file}.partial`,
        JSON.stringify({ endpoint, authorization, folder: folders.get(sessionId) }),
        { mode: 0o600 },
      );
      NodeFS.renameSync(`${file}.partial`, file);
      await told(`returned-${word}`, signal);
      return say(`lent ${word}`);
    }
    case "read": {
      const found = word
        .split("-")
        .map((name) => NodePath.join(folders.get(sessionId) ?? "", `${name}.txt`))
        .map((file) =>
          NodeFS.existsSync(file) ? NodeFS.readFileSync(file, "utf8").trim() : "nothing",
        );
      return say(`read ${found.join(", ")}`);
    }
    case "hold":
      say("holding");
      await aborted(signal);
      return record("stopped");
    case "wait":
      say("waiting");
      await told("go-on", signal);
      say("went on alone");
      return record("went on");
    default:
      return say("no instruction");
  }
}

async function handle({ method, params = {} }: Message): Promise<unknown> {
  const sessionId = String(params.sessionId);
  switch (method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { embeddedContext: true } },
        authMethods: [],
        agentInfo: { name: "stock-client-check", version: "1" },
      };
    case "session/new":
    case "session/load": {
      const opened = method === "session/new" ? NodeCrypto.randomUUID() : sessionId;
      folders.set(opened, String(params.cwd));
      const outputServer = (params.mcpServers as ReadonlyArray<StdioServer> | undefined)?.find(
        (server) => server.name === "mearcode-outputs" && typeof server.command === "string",
      );
      if (outputServer) outputServers.set(opened, outputServer);
      return {
        ...(method === "session/new" ? { sessionId: opened } : {}),
        models: {
          currentModelId: "scripted",
          availableModels: [{ modelId: "scripted", name: "Scripted" }],
        },
      };
    }
    case "session/cancel":
      running.get(sessionId)?.abort();
      return {};
    case "session/prompt": {
      const controller = new AbortController();
      running.set(sessionId, controller);
      const blocks = params.prompt as ReadonlyArray<{ readonly text?: string }>;
      await prompt(sessionId, blocks.map(({ text }) => text).join("\n"), controller.signal);
      return { stopReason: controller.signal.aborted ? "cancelled" : "end_turn" };
    }
    case "authenticate":
    case "session/set_mode":
    case "session/set_model":
      return {};
    default:
      throw new Error(`Method not found: ${method}`);
  }
}

const input = NodeReadline.createInterface({ input: process.stdin });
// The server is gone. A turn that still waits for the check would keep this process alive.
input.on("close", () => process.exit());
input.on("line", (line) => {
  if (line.trim() === "") return;
  const message = JSON.parse(line) as Message;
  const { id, method, params, result } = message;
  if (method === undefined) {
    answers.get(String(id))?.(result);
    answers.delete(String(id));
  } else if (id === undefined || id === null) {
    if (method === "session/cancel") running.get(String(params?.sessionId))?.abort();
  } else {
    handle(message).then(
      (value) => send({ id, result: value }),
      (error: unknown) => send({ id, error: { code: -32601, message: String(error) } }),
    );
  }
});
