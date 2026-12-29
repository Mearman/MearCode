// Temporary, not for merge: the link between a client and a server, in a process of its own. It can be cut, slowed, and made to hold back named requests, and it writes down each request.
import * as FS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeWS from "@effect/platform-node/NodeWS";

const [target, port, control] = process.argv.slice(2, 5).map(Number) as [number, number, number];
const log = process.argv[5]!;
const WS = NodeWS as any;
const live = new Set<NodeNet.Socket>();
const holds = new Map<string, { re: RegExp; queue: Array<() => void> }>();
let delay = 0;
const note = (entry: object) => FS.appendFileSync(log, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
/** `go` in order after the delay, unless a hold names it. */
const pass = (what: string | null, go: () => void) => {
  const hold = what === null ? undefined : [...holds.values()].find(({ re }) => re.test(what));
  if (what !== null) note({ what, held: hold !== undefined });
  if (hold) hold.queue.push(go); else if (delay > 0) setTimeout(go, delay / 2); else go();
};
const later = (go: () => void) => (delay > 0 ? void setTimeout(go, delay / 2) : go());
const nameOf = (text: string) => {
  const tag = /"tag":"([^"]+)"/.exec(text)?.[1];
  return tag === undefined ? null : `${tag} ${/"threadId":"([^"]+)"/.exec(text)?.[1] ?? ""} ${/"type":"([^"]+)"/.exec(text)?.[1] ?? ""}`;
};
const sockets = new WS.WebSocketServer({ noServer: true });
const server = NodeHttp.createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () =>
    pass(`HTTP ${request.method} ${decodeURIComponent((request.url ?? "").replace(/(ticket|token|credential)=[^&]+/gi, "$1="))}`, () => {
      const out = NodeHttp.request({ host: "127.0.0.1", port: target, method: request.method, path: request.url, headers: request.headers }, (answer) =>
        later(() => { response.writeHead(answer.statusCode!, answer.headers); answer.pipe(response); }));
      out.on("error", () => response.destroy());
      out.end(Buffer.concat(chunks));
    }));
});
server.on("connection", (socket) => { live.add(socket); socket.on("close", () => live.delete(socket)); });
server.on("upgrade", (request, socket, head) =>
  sockets.handleUpgrade(request, socket, head, (client: any) => {
    const upstream = new WS.WebSocket(`ws://127.0.0.1:${target}${request.url}`, { headers: Object.fromEntries(Object.entries(request.headers).filter(([name]) => !/^(sec-websocket-.*|connection|upgrade)$/.test(name))) });
    const early: Array<() => void> = [];
    client.on("message", (data: any, binary: boolean) =>
      pass(nameOf(String(data)), () => {
        const go = () => upstream.readyState === 1 && upstream.send(data, { binary });
        if (upstream.readyState === 0) early.push(go); else go();
      }));
    upstream.on("open", () => { note({ what: "SOCKET open" }); early.forEach((go) => go()); });
    upstream.on("message", (data: any, binary: boolean) => later(() => client.readyState === 1 && client.send(data, { binary })));
    const end = () => { client.terminate(); upstream.terminate(); };
    for (const side of [client, upstream]) side.on("close", end).on("error", end);
  }));
const join = () => new Promise<void>((done) => server.listen(port, "0.0.0.0", done));
const cut = () => new Promise<void>((done) => { server.close(() => done()); for (const socket of live) socket.destroy(); });
await join();
NodeHttp.createServer(async (request, response) => {
  const url = new URL(request.url!, "http://proxy");
  const q = (name: string) => url.searchParams.get(name)!;
  if (url.pathname === "/cut" && server.listening) await cut();
  if (url.pathname === "/join" && !server.listening) await join();
  if (url.pathname === "/delay") delay = Number(q("ms"));
  if (url.pathname === "/hold") holds.set(q("name"), { re: new RegExp(q("re")), queue: [] });
  if (url.pathname === "/release") { const held = holds.get(q("name")); holds.delete(q("name")); held?.queue.forEach((go) => go()); }
  note({ what: `CONTROL ${url.pathname}${url.search}` });
  response.end("ok");
}).listen(control, "127.0.0.1", () => console.log("PROXY ready"));
