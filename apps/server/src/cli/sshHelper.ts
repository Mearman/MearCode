// oxlint-disable effecttsgo/node-builtin-import -- port probes are Promise helpers over raw node:net sockets and a node:http request
// oxlint-disable effecttsgo/global-timers -- wait-ready polls in a plain async loop that sleeps between probes
// oxlint-disable effecttsgo/global-date -- the wait-ready deadline is tracked inside a plain async loop
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";

import packageJson from "../../package.json" with { type: "json" };
import { compareExactServiceVersions, isExactServiceVersion } from "../cloud/serviceProtocol.ts";
import * as DesktopUpdateMarker from "../desktopUpdate/DesktopUpdateMarker.ts";
import { ownerElsewhere } from "../serverOwnerMachine.ts";
import { serviceLauncherIsServing, stateDirOwned } from "../serviceLauncher.ts";

const canBind = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = NodeNet.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close((error) => resolve(!error));
    });
  });

// macOS permits this bind over a wildcard listener, so also check loopback connectivity.
const answersOnLoopback = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = NodeNet.connect({ port, host: "127.0.0.1" });
    socket.setTimeout(1000);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

const pickPort = Command.make("pick-port", {
  portFile: Argument.String("port-file"),
  defaultPort: Argument.Int("default-port"),
  scanWindow: Argument.Int("scan-window"),
}).pipe(
  Command.withHandler(({ portFile, defaultPort, scanWindow }) =>
    Effect.promise(async () => {
      const raw = NodeFS.existsSync(portFile) ? NodeFS.readFileSync(portFile, "utf8").trim() : "";
      const preferred = Number.parseInt(raw, 10);
      const start = Number.isInteger(preferred) ? preferred : defaultPort;
      for (let port = start; port < start + scanWindow; port += 1) {
        if ((await canBind(port)) && !(await answersOnLoopback(port))) {
          process.stdout.write(String(port));
          return;
        }
      }
      process.exitCode = 1;
    }),
  ),
);

/** `pending` holds the request until it settles or its owner takes it out, which voids its answer. */
export const probe = (port: number, host: string, pending = new Set<NodeHttp.ClientRequest>()) =>
  new Promise<"ready" | "refused" | "not-ready">((resolve) => {
    const request = NodeHttp.get({ hostname: host, port, path: "/", agent: false }, (response) => {
      response.resume();
      response.once("end", () => {
        const status = response.statusCode ?? 0;
        resolve(status >= 200 && status < 300 && pending.has(request) ? "ready" : "not-ready");
      });
      response.once("close", () => resolve("not-ready"));
    });
    pending.add(request);
    request.once("close", () => pending.delete(request));
    request.on("error", (error: NodeJS.ErrnoException) =>
      resolve(error.code === "ECONNREFUSED" ? "refused" : "not-ready"),
    );
  });

// An exited server that nobody reaped still accepts signal 0.
const makeServerExited = (pid: number) => {
  let psDueAt = 0;
  return () => {
    if (pid === 0) return false;
    try {
      process.kill(pid, 0);
    } catch (error) {
      return error instanceof Error && "code" in error && error.code === "ESRCH";
    }
    try {
      return /^State:.[ZX]/m.test(NodeFS.readFileSync(`/proc/${pid}/status`, "utf8"));
    } catch {
      // macOS has no /proc. Starting ps for every probe would load a host that is slow already.
      if (Date.now() < psDueAt) return false;
      psDueAt = Date.now() + 1_000;
      const ps = NodeChildProcess.spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {
        encoding: "utf8",
      });
      return /^Z/.test(ps.stdout ?? "");
    }
  };
};

/**
 * Resolves to the launcher's exit code: 0 once the server answers, 2 once its port has refused every
 * connection for `refusedTimeoutMs` or since process `pid` (0 for none) exited, 1 after `timeoutMs`.
 * Unanswered probes stay open. REMOTE_WAIT_READY_SCRIPT in packages/ssh is the archive-free copy.
 */
const waitUntilReady = async (input: {
  readonly port: number;
  readonly timeoutMs: number;
  readonly probeGapMs: number;
  readonly host: string;
  readonly refusedTimeoutMs: number;
  readonly pid: number;
}): Promise<0 | 1 | 2> => {
  const start = Date.now();
  const serverExited = makeServerExited(input.pid);
  const pending = new Set<NodeHttp.ClientRequest>();
  const abandon = () => {
    for (const request of pending) {
      pending.delete(request);
      request.destroy();
    }
  };
  let markAnswered: (result: "ready") => void = () => {};
  const answered = new Promise<"ready">((resolve) => {
    markAnswered = resolve;
  });
  let gapMs = input.probeGapMs;
  let refusedSince: number | undefined = start;
  try {
    while (true) {
      const leftMs = Math.max(0, start + input.timeoutMs - Date.now());
      const own = probe(input.port, input.host, pending);
      void own.then((result) => {
        if (result === "ready") markAnswered(result);
      });
      let timer: NodeJS.Timeout | undefined;
      const gap = new Promise<"waiting">((resolve) => {
        timer = setTimeout(() => resolve("waiting"), Math.min(gapMs, leftMs));
      });
      const result = await Promise.race([own, answered, gap]);
      // Left running, it would keep the command alive after its answer.
      clearTimeout(timer);
      if (result === "ready") return 0;
      const now = Date.now();
      if (result === "refused") {
        // Nothing listens any more, so a late answer comes from a server that is closing.
        abandon();
        refusedSince ??= now;
        if (now - refusedSince >= input.refusedTimeoutMs || serverExited()) return 2;
      } else {
        refusedSince = undefined;
      }
      if (now - start >= input.timeoutMs) return 1;
      if (result === "waiting") gapMs = Math.min(gapMs * 2, 8 * input.probeGapMs);
      else await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } finally {
    abandon();
  }
};

const waitReady = Command.make("wait-ready", {
  port: Argument.Int("port"),
  timeoutMs: Argument.Int("timeout-ms"),
  probeGapMs: Argument.Int("probe-gap-ms"),
  host: Argument.Literals("host", ["127.0.0.1", "::1"]).pipe(Argument.withDefault("127.0.0.1")),
  refusedTimeoutMs: Argument.Int("refused-timeout-ms").pipe(Argument.optional),
  pid: Argument.Int("pid").pipe(Argument.withDefault(0)),
}).pipe(
  Command.withHandler(({ refusedTimeoutMs, ...input }) =>
    Effect.promise(async () => {
      process.exitCode = await waitUntilReady({
        ...input,
        refusedTimeoutMs: Option.getOrElse(refusedTimeoutMs, () => input.timeoutMs),
      });
    }),
  ),
);

/** Prints `<pid> <port> <loopback host>` for a live default-home server, or exits 1. */
const runtimePort = Command.make("runtime-port", {
  runtimeFile: Argument.String("runtime-file"),
}).pipe(
  Command.withHandler(({ runtimeFile }) =>
    Effect.sync(() => {
      try {
        // oxlint-disable-next-line effecttsgo/global-json-in-effect -- mirrors the shell snippet's loose parse.
        const runtime = JSON.parse(NodeFS.readFileSync(runtimeFile, "utf8")) as {
          pid?: unknown;
          port?: unknown;
          origin?: unknown;
        };
        const pid = Number(runtime.pid);
        const port = Number(runtime.port);
        if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(port)) {
          process.exitCode = 1;
          return;
        }
        const origin = new URL(String(runtime.origin ?? ""));
        const host =
          origin.hostname === "[::1]"
            ? "::1"
            : ["127.0.0.1", "localhost"].includes(origin.hostname)
              ? "127.0.0.1"
              : "";
        if (origin.protocol !== "http:" || !host) {
          process.exitCode = 1;
          return;
        }
        process.kill(pid, 0);
        process.stdout.write(`${pid} ${port} ${host}`);
      } catch {
        process.exitCode = 1;
      }
    }),
  ),
);

const decodeRunningServer = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ pid: Schema.Number, serverVersion: Schema.String })),
);

/** True when the runtime file names `pid` and a server version at or above `ownVersion`. */
export const keepsRunningServer = (runtimeJson: string, pid: number, ownVersion: string) =>
  Option.match(decodeRunningServer(runtimeJson), {
    onNone: () => false,
    onSome: (runtime) =>
      runtime.pid === pid &&
      isExactServiceVersion(runtime.serverVersion) &&
      compareExactServiceVersions(runtime.serverVersion, ownVersion) >= 0,
  });

/** Exits 0 when the managed server `pid` runs this version or a newer one, else 1. */
const keepServer = Command.make("keep-server", {
  runtimeFile: Argument.String("runtime-file"),
  pid: Argument.Int("pid"),
}).pipe(
  Command.withHandler(({ runtimeFile, pid }) =>
    Effect.sync(() => {
      const runtimeJson = NodeFS.existsSync(runtimeFile)
        ? NodeFS.readFileSync(runtimeFile, "utf8")
        : "";
      if (!keepsRunningServer(runtimeJson, pid, packageJson.version)) process.exitCode = 1;
    }),
  ),
);

/** Exits 0 when `version` is an exact version above this one, else 1. */
const newerVersion = Command.make("newer-version", {
  version: Argument.String("version"),
}).pipe(
  Command.withHandler(({ version }) =>
    Effect.sync(() => {
      const newer =
        isExactServiceVersion(version) &&
        compareExactServiceVersions(version, packageJson.version) > 0;
      if (!newer) process.exitCode = 1;
    }),
  ),
);

const updateRemaining = Command.make("update-remaining", {
  markerFile: Argument.String("marker-file"),
}).pipe(
  Command.withHandler(({ markerFile }) =>
    DesktopUpdateMarker.DesktopUpdateMarker.use((marker) => marker.remainingWait(markerFile)).pipe(
      Effect.flatMap((remaining) =>
        Effect.sync(() => {
          process.stdout.write(Option.match(remaining, { onNone: () => "", onSome: String }));
        }),
      ),
    ),
  ),
  Command.provide(DesktopUpdateMarker.layer),
);

/** Exits 0 while a server holds this home or a boot service is about to start one. */
const homeOwned = Command.make("home-owned", {
  baseDir: Argument.String("base-dir"),
}).pipe(
  Command.withHandler(({ baseDir }) =>
    Effect.promise(async () => {
      if (!((await serviceLauncherIsServing(baseDir)) || (await stateDirOwned(baseDir)))) {
        process.exitCode = 1;
      }
    }),
  ),
);

/** Prints the hostname of another machine whose server holds this home, or exits 1. */
const ownerElsewhereCommand = Command.make("owner-elsewhere", {
  baseDir: Argument.String("base-dir"),
}).pipe(
  Command.withHandler(({ baseDir }) =>
    Effect.sync(() => {
      const hostname = ownerElsewhere(baseDir);
      if (hostname === undefined) process.exitCode = 1;
      else process.stdout.write(hostname);
    }),
  ),
);

export const sshHelperCommand = Command.make("__ssh-helper").pipe(
  Command.unlisted,
  Command.withSubcommands([
    pickPort,
    waitReady,
    runtimePort,
    updateRemaining,
    homeOwned,
    ownerElsewhereCommand,
    keepServer,
    newerVersion,
  ]),
);
