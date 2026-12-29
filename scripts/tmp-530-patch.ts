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

