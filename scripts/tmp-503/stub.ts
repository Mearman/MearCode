// Temporary, not for merge: a model that only answers "OK", or asks for one shell command, and saves what it was sent.
import * as FS from "node:fs";
import * as HTTP from "node:http";
const [port, log] = [Number(process.argv[2]), process.argv[3]!];
let count = 0;
const textOf = (content: any): string => (typeof content === "string" ? content : (content ?? []).map((part: any) => part.text ?? "").join("\n"));
HTTP.createServer((request, response) => {
  let raw = "";
  request.on("data", (chunk) => (raw += chunk));
  request.on("end", () => {
    if (request.method !== "POST") return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "stub", object: "model" }] }));
    const body = JSON.parse(raw);
    FS.appendFileSync(log, `${JSON.stringify({ url: request.url, body })}\n`);
    const id = ++count;
    const responses = /responses$/.test(request.url!);
    const items: any[] = responses ? body.input : body.messages;
    const last = items.findLastIndex((item) => item.role === "user" && /(RUN|TOUCH)TOOL/.test(textOf(item.content)));
    const later = items.slice(last + 1);
    const names: string[] = (body.tools ?? []).map((tool: any) => tool.name ?? tool.function?.name);
    const tool = names.find((name) => ["exec_command", "shell_command", "shell", "bash"].includes(name));
    const call = last >= 0 && tool !== undefined && !later.some((item) => item.role === "user" || item.role === "assistant" || /call/.test(item.type ?? ""));
    const command = /TOUCHTOOL/.test(textOf(items[last]?.content)) ? "touch RAN-GAMMA" : "echo TOOL-OUT-BETA";
    const latest = textOf(items.findLast((item) => item.role === "user")?.content);
    const reply = /summar|compact/i.test(latest) && !/GO-ON/.test(latest) ? "## Objective\n\nSUMMARY-EPSILON\n\n## Next Move\n\nGo on." : `OK ${id}`;
    const definition = (body.tools ?? []).find((entry: any) => (entry.name ?? entry.function?.name) === tool);
    const takesList = (definition?.parameters ?? definition?.function?.parameters)?.properties?.command?.type === "array";
    const args = JSON.stringify(tool === "exec_command" ? { cmd: command } : takesList ? { command: ["bash", "-lc", command] } : { command, description: "Print a word" });
    if (body.stream !== true) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: `c${id}`, object: "chat.completion", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: reply } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (responses) {
      const send = (event: any) => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      const output = [
        { type: "reasoning", id: `rs_${id}`, summary: [], encrypted_content: "ENC-DELTA" },
        call
          ? { type: "function_call", id: `fc_${id}`, call_id: `call_${id}`, name: tool, arguments: args, status: "completed" }
          : { type: "message", id: `msg_${id}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: reply, annotations: [] }] },
      ];
      send({ type: "response.created", response: { id: `resp_${id}`, status: "in_progress", output: [] } });
      output.forEach((item, output_index) => { send({ type: "response.output_item.added", output_index, item }); send({ type: "response.output_item.done", output_index, item }); });
      send({ type: "response.completed", response: { id: `resp_${id}`, status: "completed", output, usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 } } });
      return void response.end();
    }
    const chunk = (delta: object, finish: string | null = null) => response.write(`data: ${JSON.stringify({ id: `c${id}`, object: "chat.completion.chunk", created: 1, model: "stub", choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } : {}) })}\n\n`);
    if (call) { chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${id}`, type: "function", function: { name: tool, arguments: args } }] }); chunk({}, "tool_calls"); }
    else { chunk({ role: "assistant", content: reply }); chunk({}, "stop"); }
    response.end("data: [DONE]\n\n");
  });
}).listen(port, "127.0.0.1", () => console.log("stub up"));
