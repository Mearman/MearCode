// oxlint-disable effecttsgo/node-builtin-import -- Runs the generated runner in a real shell.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { DATABASE_MIGRATION_PROGRESS_MESSAGE } from "@t3tools/shared/databaseMigrationLog";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Result from "effect/Result";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { captureLauncher, captureLauncherFor, runLauncher } from "./launcherTestHarness.ts";
import * as SshAuth from "./auth.ts";
import { remoteStateKey } from "./command.ts";
import { ownershipCases, type OwnershipProcess } from "./testing.ts";
import { SshCommandError, SshPasswordPromptError, SshReadinessError } from "./errors.ts";
import * as SshTunnel from "./tunnel.ts";

const isSshCommandError = Schema.is(SshCommandError);

const makeSuccessfulProcess = (stdout: string) => {
  const stdoutStream = Stream.make(new TextEncoder().encode(stdout));
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(123),
    stdout: stdoutStream,
    stderr: Stream.empty,
    all: stdoutStream,
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
    exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
};

const makeRunningProcess = (onKill: () => void) => {
  let finish: ((exitCode: ChildProcessSpawner.ExitCode) => void) | null = null;
  const exitCode = Effect.callback<ChildProcessSpawner.ExitCode>((resume) => {
    finish = (code) => resume(Effect.succeed(code));
    return Effect.sync(() => {
      finish = null;
    });
  });
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(123),
    stdout: Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    exitCode,
    exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited", code })),
    isRunning: Effect.succeed(true),
    kill: () =>
      Effect.sync(() => {
        onKill();
        finish?.(ChildProcessSpawner.ExitCode(143));
      }),
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
};

const testHttpClient = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 200 }))),
);

const hangingHttpClient = HttpClient.make(() => Effect.never);

const testNetService = NetService.NetService.of({
  canListenOnHost: () => Effect.succeed(true),
  probeListenOnHost: () => Effect.succeed(true),
  isPortAvailableOnLoopback: () => Effect.succeed(true),
  hasListenerOnHost: () => Effect.succeed(true),
  reserveLoopbackPort: () => Effect.succeed(41_773),
  findAvailablePort: (preferred) => Effect.succeed(preferred),
});

function commandArgs(command: ChildProcess.Command): ReadonlyArray<string> {
  return command._tag === "StandardCommand" ? command.args.map(String) : [];
}

const ARCHIVE = { archiveVersion: "1.2.3-preview.20260911.4" } as const;

// The launch's POSIX bootstrap without the account login shell around it, so the
// test machine's login profile cannot move HOME.
const launchStateKey = (command: ChildProcess.Command) =>
  /exec sh -s -- ([^"]+)"/u.exec(commandArgs(command).join(" "))?.[1];

describe("ssh tunnel scripts", () => {
  it("rejects archive versions that are not a single exact version segment", () => {
    for (const archiveVersion of [
      "../other",
      "1.2.3/evil",
      "1.2.3\\evil",
      "1.2.3-preview.1 x",
      "1.2.3-preview.1\nrm -rf /",
      "v1.2.3",
    ]) {
      assert.throws(
        () => SshTunnel.buildRemoteT3RunnerScript({ archiveVersion }),
        SshTunnel.SshInvalidArchiveVersionError,
        undefined,
        archiveVersion,
      );
    }
    assert.include(
      SshTunnel.buildRemoteT3RunnerScript(ARCHIVE),
      "T3_ARCHIVE_VERSION='1.2.3-preview.20260911.4'",
    );
  });

  it("names a mirror without its credentials when its download fails", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-ssh-runner-"));
    try {
      const bin = NodePath.join(root, "bin");
      NodeFS.mkdirSync(bin);
      NodeFS.mkdirSync(NodePath.join(root, "home"));
      NodeFS.writeFileSync(
        NodePath.join(bin, "uname"),
        `#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; esac\n`,
        { mode: 0o755 },
      );
      NodeFS.writeFileSync(NodePath.join(bin, "curl"), "#!/bin/sh\nexit 22\n", { mode: 0o755 });
      const runner = NodePath.join(root, "run-t3.sh");
      NodeFS.writeFileSync(
        runner,
        SshTunnel.buildRemoteT3RunnerScript({
          ...ARCHIVE,
          releaseBaseUrl: "https://mirror-user:mirror-secret@mirror.example/t3",
        }),
      );
      const result = NodeChildProcess.spawnSync("sh", [runner, "--version"], {
        encoding: "utf8",
        env: { HOME: NodePath.join(root, "home"), PATH: `${bin}:${process.env.PATH ?? ""}` },
      });
      assert.notEqual(result.status, 0);
      assert.include(result.stderr, "mirror.example/t3");
      assert.notInclude(result.stderr, "mirror-secret");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    { installed: ARCHIVE.archiveVersion, status: 0, reuses: true },
    { installed: "9.9.9", status: 0, reuses: false },
  ])(
    "reuses a host t3 only at exactly the requested version: installed $installed, status $status",
    ({ installed, status, reuses }) => {
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-ssh-runner-"));
      try {
        const bin = NodePath.join(root, "bin");
        NodeFS.mkdirSync(bin);
        NodeFS.mkdirSync(NodePath.join(root, "home"));
        // A host the release archive cannot run on, so only reuse can succeed.
        NodeFS.writeFileSync(
          NodePath.join(bin, "uname"),
          `#!/bin/sh\ncase "$1" in -s) echo Darwin ;; -m) echo x86_64 ;; esac\n`,
          { mode: 0o755 },
        );
        NodeFS.writeFileSync(
          NodePath.join(bin, "t3"),
          `#!/bin/sh\ncase "$1" in --version) echo "t3 v${installed}"; exit ${status} ;; *) echo "host t3 $*" ;; esac\n`,
          { mode: 0o755 },
        );
        const runner = NodePath.join(root, "run-t3.sh");
        NodeFS.writeFileSync(runner, SshTunnel.buildRemoteT3RunnerScript(ARCHIVE));
        const result = NodeChildProcess.spawnSync("sh", [runner, "serve"], {
          encoding: "utf8",
          env: { HOME: NodePath.join(root, "home"), PATH: `${bin}:${process.env.PATH ?? ""}` },
        });
        if (reuses) {
          assert.equal(result.status, 0);
          assert.equal(result.stdout, "host t3 serve\n");
        } else {
          assert.notEqual(result.status, 0);
          assert.include(result.stderr, "has no t3 release archive.");
        }
      } finally {
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("retries when a readiness reply is cut off mid-body", async () => {
    const launch = SshTunnel.buildRemoteLaunchScript({ nodeScriptPath: "/fake/server.ts" });
    const waitReady = /node - "\$REMOTE_PORT"[^\n]*<<'NODE'\n([\s\S]*?)\nNODE\n/.exec(launch)?.[1];
    assert.isDefined(waitReady);
    let requests = 0;
    const server = NodeHttp.createServer((_request, response) => {
      requests += 1;
      if (requests === 1) {
        response.writeHead(200);
        response.write("partial", () => response.socket?.destroy());
        return;
      }
      response.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as NodeNet.AddressInfo;
      const exitCode = await new Promise<number | null>((resolve, reject) => {
        const child = NodeChildProcess.spawn(
          process.execPath,
          ["-", String(port), "5000", "500", "127.0.0.1"],
          { stdio: ["pipe", "ignore", "ignore"] },
        );
        child.once("error", reject);
        child.once("exit", resolve);
        child.stdin.end(waitReady);
      });
      // Ready only after a second probe gets a complete reply.
      assert.strictEqual(exitCode, 0);
      assert.strictEqual(requests, 2);
    } finally {
      server.close();
    }
  });

  it.effect("accepts launch JSON after remote shell startup noise", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(makeSuccessfulProcess('loaded nvm default\n{"remotePort":3774}\n')),
    );
    const layerSpawner = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const layerProcess = Layer.merge(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
      layerSpawner,
    );

    return Effect.gen(function* () {
      const result = yield* SshTunnel.launchOrReuseRemoteServer(target, undefined, ARCHIVE);
      assert.equal(result.remotePort, 3774);
    }).pipe(Effect.provide(layerProcess));
  });

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "loads login settings without changing the POSIX bootstrap or its state key",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ssh-login-" });
        const startupFile = `${directory}/bash-env`;
        const bash = `${directory}/bash`;
        // System profiles can reset HOME. Suppress profile reads while BASH_ENV
        // checks that the launcher still requests Bash login mode.
        yield* fs.writeFileString(bash, '#!/bin/sh\nexec /bin/bash --noprofile "$@"\n');
        yield* fs.chmod(bash, 0o755);
        yield* fs.writeFileString(
          startupFile,
          "if shopt -q login_shell; then export T3_SSH_LOGIN_ENV=loaded; fi\n",
        );
        const target = { alias: "login-test", hostname: "login-test", username: null, port: null };
        const remoteCommands: string[] = [];
        const capture = ChildProcessSpawner.make((command) =>
          Effect.sync(() => {
            const args = commandArgs(command);
            remoteCommands.push(args.slice(args.indexOf(target.alias) + 1).join(" "));
            return makeSuccessfulProcess('{"remotePort":3774,"credential":"test"}\n');
          }),
        );
        yield* SshTunnel.launchOrReuseRemoteServer(target, undefined, ARCHIVE).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, capture),
        );
        yield* SshTunnel.issueRemotePairingToken(target, undefined, ARCHIVE).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, capture),
        );
        yield* fs.writeFileString(
          `${directory}/.zprofile`,
          "if [[ -o login ]]; then export T3_SSH_LOGIN_ENV=loaded; fi\n",
        );
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const cases = [
          { shell: bash, outerShell: "/bin/sh", expected: "loaded" },
          { shell: "/bin/sh", outerShell: "/bin/sh", expected: "missing" },
          { shell: "", outerShell: "/bin/sh", expected: "missing" },
          { shell: "/unavailable/csh", outerShell: "/bin/sh", expected: "missing" },
          { shell: "/unavailable/tcsh", outerShell: "/bin/sh", expected: "missing" },
          { shell: "/unavailable/pwsh", outerShell: "/bin/sh", expected: "missing" },
        ];
        if (yield* fs.exists("/bin/zsh")) {
          cases.push({ shell: "/bin/zsh", outerShell: "/bin/zsh", expected: "loaded" });
        }
        if (yield* fs.exists("/bin/tcsh")) {
          cases.push({ shell: "/bin/tcsh", outerShell: "/bin/tcsh", expected: "missing" });
        }
        const environment = yield* HostProcess.Environment;
        for (const folder of (environment.PATH ?? "").split(":")) {
          const nu = `${folder}/nu`;
          if (folder && (yield* fs.exists(nu))) {
            cases.push({ shell: nu, outerShell: nu, expected: "missing" });
            break;
          }
        }
        for (const { shell, outerShell, expected, index, remoteCommand } of cases.flatMap((entry) =>
          remoteCommands.map((remoteCommand, index) => ({ ...entry, remoteCommand, index })),
        )) {
          const child = yield* spawner.spawn(
            ChildProcess.make(outerShell, ["-c", remoteCommand], {
              env: {
                PATH: environment.PATH ?? "/usr/bin:/bin",
                HOME: directory,
                XDG_CONFIG_HOME: directory,
                SHELL: shell,
                BASH_ENV: startupFile,
                ZDOTDIR: directory,
                T3_SSH_LOGIN_ENV: "",
              },
              stdin: {
                stream: Stream.make(
                  new TextEncoder().encode('printf "%s:%s" "${T3_SSH_LOGIN_ENV:-missing}" "$1"'),
                ),
                endOnDone: true,
              },
            }),
          );
          const [stdout, stderr, exitCode] = yield* Effect.all(
            [
              child.stdout.pipe(
                Stream.decodeText(),
                Stream.runFold(
                  () => "",
                  (a, b) => a + b,
                ),
              ),
              child.stderr.pipe(
                Stream.decodeText(),
                Stream.runFold(
                  () => "",
                  (a, b) => a + b,
                ),
              ),
              child.exitCode,
            ],
            { concurrency: "unbounded" },
          );
          assert.equal(Number(exitCode), 0, stderr);
          // First-run shell messages can precede the bootstrap response.
          const response = stdout.trim().split(/\r?\n/u).at(-1) ?? "";
          assert.match(
            response,
            new RegExp(index === 0 ? `^${expected}:[a-f0-9]{16}$` : `^${expected}:$`),
            shell || "unset SHELL",
          );
        }
      }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
  );

  it("gives up on a listener that closes while its answer is awaited", async () => {
    const launch = SshTunnel.buildRemoteLaunchScript({ nodeScriptPath: "/fake/server.ts" });
    const waitReady = /node - "\$REMOTE_PORT"[^\n]*<<'NODE'\n([\s\S]*?)\nNODE\n/.exec(launch)?.[1];
    assert.isDefined(waitReady);
    const server = NodeHttp.createServer(() => {
      server.close();
      server.closeAllConnections();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as NodeNet.AddressInfo;
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const child = NodeChildProcess.spawn(
        process.execPath,
        ["-", String(port), "3000", "500", "127.0.0.1", "300", "0"],
        { stdio: ["pipe", "ignore", "ignore"] },
      );
      child.once("error", reject);
      child.once("exit", resolve);
      child.stdin.end(waitReady);
    });
    assert.strictEqual(exitCode, 2);
  });

  it.effect.each([
    { name: "whose ssh connection outlasts the readiness timeout", answerMs: 0 },
    { name: "to a server that takes 25 s over every answer", answerMs: 25_000 },
  ])("waits for a tunnel $name", ({ answerMs }) =>
    Effect.gen(function* () {
      const LOCAL_PORT = 41_773;
      // ssh spends ConnectTimeout on each unreachable address before the forward listens.
      const SSH_CONNECT_MS = 25_000;
      let forwardListensAt = Number.POSITIVE_INFINITY;
      const tunnelSpawned = yield* Deferred.make<void>();
      const forwardListening = (port: number) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => port === LOCAL_PORT && now >= forwardListensAt),
        );
      const spawner = ChildProcessSpawner.make((command) =>
        commandArgs(command).includes("-N")
          ? Effect.gen(function* () {
              forwardListensAt = (yield* Clock.currentTimeMillis) + SSH_CONNECT_MS;
              yield* Deferred.succeed(tunnelSpawned, undefined);
              return makeRunningProcess(() => undefined);
            })
          : Effect.succeed(makeSuccessfulProcess('{"remotePort":3773}\n')),
      );
      const httpClient = HttpClient.make((request) =>
        forwardListening(LOCAL_PORT).pipe(
          Effect.flatMap((listening) =>
            listening
              ? Effect.succeed(
                  HttpClientResponse.fromWeb(request, new Response("", { status: 200 })),
                ).pipe(Effect.delay(Duration.millis(answerMs)))
              : Effect.fail(
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({
                      request,
                      description: `connect ECONNREFUSED 127.0.0.1:${LOCAL_PORT}`,
                    }),
                  }),
                ),
          ),
        ),
      );
      const net = NetService.NetService.of({
        ...testNetService,
        reserveLoopbackPort: () => Effect.succeed(LOCAL_PORT),
        canListenOnHost: (port) =>
          forwardListening(port).pipe(Effect.map((listening) => !listening)),
        isPortAvailableOnLoopback: (port) =>
          forwardListening(port).pipe(Effect.map((listening) => !listening)),
        hasListenerOnHost: (port) => forwardListening(port),
      });
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, httpClient),
        Layer.succeed(NetService.NetService, net),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const ensure = yield* Effect.forkChild(
          manager.ensureEnvironment({
            alias: "devbox",
            hostname: "devbox",
            username: null,
            port: null,
          }),
        );
        yield* Deferred.await(tunnelSpawned);
        yield* TestClock.adjust(Duration.seconds(60));
        const environment = yield* Fiber.join(ensure);
        assert.equal(environment.httpBaseUrl, `http://127.0.0.1:${LOCAL_PORT}/`);
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.effect.each([
    // Over a ~1s RTT link each request through the forward takes a few round trips.
    { condition: "responses take over a second", reconnectResponseMs: 2_500 },
    // ssh closes the forwarded connection when nothing listens on the remote port.
    { condition: "server is gone", reconnectResponseMs: 0, serverGone: true },
    {
      condition: "server is gone and the former port is occupied",
      reconnectResponseMs: 0,
      serverGone: true,
      portTaken: true,
    },
    // A live ssh whose forward gets no answer is a server that is only slow...
    { condition: "server outlasts the probe", reconnectResponseMs: 60_000 },
    // ...unless the system slept, when ssh can hold a connection it has not found dead yet.
    { condition: "ssh connection died in sleep", reconnectResponseMs: 60_000, resumed: true },
  ])("reconnects to a tunnel whose $condition", (scenario) =>
    Effect.gen(function* () {
      const { reconnectResponseMs, serverGone, portTaken, resumed } = scenario;
      const RESPONSE_MS = 2_500;
      const tunnelSpawned = yield* Deferred.make<void>();
      const reconnectProbed = yield* Deferred.make<void>();
      const forwardReplaced = yield* Deferred.make<void>();
      let forwards = 0;
      let connected = false;
      let reservations = 0;
      const forwardPorts: string[] = [];
      const spawner = ChildProcessSpawner.make((command) =>
        commandArgs(command).includes("-N")
          ? Effect.sync(() => {
              const args = commandArgs(command);
              forwardPorts.push(args[args.indexOf("-L") + 1]!);
              return ++forwards;
            }).pipe(
              Effect.flatMap((count) =>
                Deferred.succeed(count === 1 ? tunnelSpawned : forwardReplaced, undefined),
              ),
              Effect.as(makeRunningProcess(() => undefined)),
            )
          : Effect.succeed(makeSuccessfulProcess('{"remotePort":3773}\n')),
      );
      const httpClient = HttpClient.make((request) =>
        Effect.gen(function* () {
          if (connected) yield* Deferred.succeed(reconnectProbed, undefined);
          yield* Effect.sleep(Duration.millis(connected ? reconnectResponseMs : RESPONSE_MS));
          if (connected && serverGone && forwards === 1) {
            return yield* new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                description: "socket hang up",
              }),
            });
          }
          return HttpClientResponse.fromWeb(request, new Response("", { status: 200 }));
        }),
      );
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, httpClient),
        Layer.succeed(
          NetService.NetService,
          NetService.NetService.of({
            ...testNetService,
            reserveLoopbackPort: () => Effect.sync(() => 41_773 + reservations++),
            canListenOnHost: () => Effect.succeed(!portTaken),
          }),
        ),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const ensure = yield* Effect.forkChild(
          Effect.result(
            manager.ensureEnvironment({
              alias: "devbox",
              hostname: "devbox",
              username: null,
              port: null,
            }),
          ),
        );
        yield* Deferred.await(tunnelSpawned);
        yield* TestClock.adjust(Duration.seconds(60));
        const result = yield* Fiber.join(ensure);
        assert.isTrue(
          Result.isSuccess(result),
          Result.isFailure(result) ? result.failure.message : undefined,
        );
        if (Result.isFailure(result)) return;

        connected = true;
        if (resumed) yield* manager.markTunnelsUnverified;
        const reconnect = yield* Effect.forkChild(manager.ensureEnvironment(result.success.target));
        yield* Deferred.await(reconnectProbed);
        yield* TestClock.adjust(Duration.seconds(60));
        const outcome = yield* Effect.raceFirst(
          Fiber.join(reconnect).pipe(Effect.map((environment) => environment.httpBaseUrl)),
          Deferred.await(forwardReplaced).pipe(Effect.as("replaced the forward")),
        );
        const replaced = serverGone || resumed;
        assert.equal(outcome, replaced ? "replaced the forward" : result.success.httpBaseUrl);
        if (serverGone) {
          assert.deepEqual(forwardPorts, [
            "41773:127.0.0.1:3773",
            `${portTaken ? 41774 : 41773}:127.0.0.1:3773`,
          ]);
          yield* TestClock.adjust(Duration.seconds(60));
          const restored = yield* Fiber.join(reconnect);
          assert.equal(restored.httpBaseUrl, `http://127.0.0.1:${portTaken ? 41774 : 41773}/`);
        }
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.effect("replaces a forward whose ssh exited without probing its old port", () =>
    Effect.gen(function* () {
      let forwards = 0;
      let firstForwardAlive = true;
      // After ssh exits, its port is free; another OS account's listener answers there.
      let staleRequests = 0;
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.sync(() => {
          if (!commandArgs(command).includes("-N"))
            return makeSuccessfulProcess('{"remotePort":3773}\n');
          const first = ++forwards === 1;
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(123),
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.empty,
            exitCode: Effect.never,
            exitStatus: Effect.never,
            isRunning: Effect.sync(() => !first || firstForwardAlive),
            kill: () => Effect.void,
            stdin: Sink.drain,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          });
        }),
      );
      const httpClient = HttpClient.make((request) =>
        Effect.sync(() => {
          if (!firstForwardAlive && forwards === 1) staleRequests++;
          return HttpClientResponse.fromWeb(request, new Response("", { status: 200 }));
        }),
      );
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, httpClient),
        Layer.succeed(NetService.NetService, testNetService),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const added = yield* manager.ensureEnvironment({
          alias: "devbox",
          hostname: "devbox",
          username: null,
          port: null,
        });
        firstForwardAlive = false;
        yield* manager.ensureEnvironment(added.target);
        assert.equal(forwards, 2);
        assert.equal(staleRequests, 0);
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.effect.each([
    {
      name: "a different explicit port",
      secondPort: 2222,
      retainSecond: false,
      killed: [2222],
      resolves: 2,
    },
  ])(
    "releases the failed add's tunnel with $name",
    ({ secondPort, retainSecond, killed, resolves }) =>
      Effect.gen(function* () {
        let configPort = 22;
        let resolutions = 0;
        const killedPorts: number[] = [];
        const spawner = ChildProcessSpawner.make((command) => {
          const args = commandArgs(command);
          if (args.includes("-G")) {
            resolutions++;
            return Effect.succeed(
              makeSuccessfulProcess(`hostname 127.0.0.1\nuser developer\nport ${configPort}\n`),
            );
          }
          if (args.includes("-N")) {
            const port = Number(args[args.indexOf("-p") + 1]);
            return Effect.succeed(makeRunningProcess(() => killedPorts.push(port)));
          }
          return Effect.succeed(makeSuccessfulProcess('{"remotePort":3773}\n'));
        });
        const layer = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Layer.succeed(HttpClient.HttpClient, testHttpClient),
          Layer.succeed(NetService.NetService, testNetService),
          SshAuth.SshPasswordPrompt.disabledLayer,
          SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
        );
        yield* Effect.gen(function* () {
          const manager = yield* SshTunnel.SshEnvironmentManager;
          const target = { alias: "devbox", hostname: "devbox", username: null, port: null };
          const first = yield* manager.ensureEnvironment(target, { claimTunnel: true });
          assert(first.tunnelClaim !== undefined);
          if (secondPort === undefined) {
            configPort = 2222;
            yield* manager.finishTunnelClaim(first.tunnelClaim, false);
          } else {
            if (!retainSecond) yield* manager.finishTunnelClaim(first.tunnelClaim, true);
            const second = yield* manager.ensureEnvironment(
              { ...target, port: secondPort },
              { claimTunnel: true },
            );
            assert(second.tunnelClaim !== undefined);
            if (retainSecond) {
              assert.strictEqual(second.httpBaseUrl, first.httpBaseUrl);
              yield* manager.finishTunnelClaim(first.tunnelClaim, false);
              assert.deepStrictEqual(killedPorts, []);
            }
            yield* manager.finishTunnelClaim(second.tunnelClaim, retainSecond);
          }
          assert.deepStrictEqual(killedPorts, killed);
          assert.strictEqual(resolutions, resolves);
        }).pipe(Effect.provide(layer), Effect.scoped);
      }),
  );

  it.effect("reuses the local port when an idle tunnel is rebuilt", () =>
    Effect.gen(function* () {
      let reservations = 0;
      const spawner = ChildProcessSpawner.make((command) => {
        const args = commandArgs(command);
        if (args.includes("-G")) {
          return Effect.succeed(
            makeSuccessfulProcess(`hostname 127.0.0.1\nuser developer\nport 22\n`),
          );
        }
        if (args.includes("-N")) {
          return Effect.succeed(makeRunningProcess(() => undefined));
        }
        return Effect.succeed(makeSuccessfulProcess('{"remotePort":3773}\n'));
      });
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, testHttpClient),
        Layer.succeed(
          NetService.NetService,
          NetService.NetService.of({
            ...testNetService,
            reserveLoopbackPort: () => Effect.sync(() => 41_773 + reservations++),
          }),
        ),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const target = { alias: "devbox", hostname: "devbox", username: null, port: null };
        const first = yield* manager.ensureEnvironment(target, { claimTunnel: true });
        assert(first.tunnelClaim !== undefined);
        yield* manager.finishTunnelClaim(first.tunnelClaim, false);
        const second = yield* manager.ensureEnvironment(target, { claimTunnel: true });
        assert(second.tunnelClaim !== undefined);
        assert.strictEqual(second.httpBaseUrl, "http://127.0.0.1:41773/");
        assert.strictEqual(reservations, 1);
        yield* manager.finishTunnelClaim(second.tunnelClaim, false);
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.effect("fails with a readiness error when ssh never connects", () =>
    Effect.gen(function* () {
      const tunnelSpawned = yield* Deferred.make<void>();
      let tunnelKilled = false;
      const spawner = ChildProcessSpawner.make((command) =>
        commandArgs(command).includes("-N")
          ? Deferred.succeed(tunnelSpawned, undefined).pipe(
              Effect.as(
                makeRunningProcess(() => {
                  tunnelKilled = true;
                }),
              ),
            )
          : Effect.succeed(makeSuccessfulProcess('{"remotePort":3773}\n')),
      );
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, hangingHttpClient),
        Layer.succeed(
          NetService.NetService,
          NetService.NetService.of({
            ...testNetService,
            hasListenerOnHost: () => Effect.succeed(false),
          }),
        ),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const ensure = yield* Effect.forkChild(
          Effect.result(
            manager.ensureEnvironment({
              alias: "devbox",
              hostname: "devbox",
              username: null,
              port: null,
            }),
          ),
        );
        yield* Deferred.await(tunnelSpawned);
        yield* TestClock.adjust(Duration.minutes(2));
        const result = yield* Fiber.join(ensure);
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result)) {
          assert.instanceOf(result.failure, SshReadinessError);
          assert.include(result.failure.message, "SSH connection to devbox did not come up");
        }
        assert.isTrue(tunnelKilled);
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.effect.each([
    {
      name: "does not ask for a password when the host key cannot be verified",
      stderr: "Host key verification failed.\r\n",
      expectedPromptAttempts: [],
    },
    {
      name: "asks for a password when the server rejects every key",
      stderr: "julius@devbox: Permission denied (publickey,password).\r\n",
      expectedPromptAttempts: [1],
    },
  ])("$name", ({ stderr, expectedPromptAttempts }) =>
    Effect.gen(function* () {
      const promptAttempts: Array<number> = [];
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.succeed(
          commandArgs(command).includes("-G")
            ? makeSuccessfulProcess("")
            : {
                ...makeSuccessfulProcess(""),
                exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(255)),
                stderr: Stream.make(new TextEncoder().encode(stderr)),
              },
        ),
      );
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, testHttpClient),
        Layer.succeed(NetService.NetService, testNetService),
        Layer.succeed(
          SshAuth.SshPasswordPrompt,
          SshAuth.SshPasswordPrompt.of({
            isAvailable: true,
            request: (request) =>
              Effect.sync(() => {
                promptAttempts.push(request.attempt);
                return null;
              }),
          }),
        ),
        SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const result = yield* Effect.result(
          manager.ensureEnvironment({
            alias: "devbox",
            hostname: "devbox",
            username: null,
            port: null,
          }),
        );
        assert.isTrue(Result.isFailure(result));
        assert.deepEqual(promptAttempts, expectedPromptAttempts);
        if (Result.isFailure(result)) {
          if (expectedPromptAttempts.length === 0) {
            assert.instanceOf(result.failure, SshCommandError);
            if (isSshCommandError(result.failure)) {
              assert.equal(result.failure.stderr, stderr);
            }
          } else {
            assert.instanceOf(result.failure, SshPasswordPromptError);
          }
        }
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.effect.each(["local tunnel", "remote server"] as const)(
    "waits for %s shutdown before reconnecting the same target",
    (stalledStep) =>
      Effect.gen(function* () {
        const shutdownStarted = yield* Deferred.make<void>();
        const finishShutdown = yield* Deferred.make<void>();
        const reconnectsStarted = yield* Deferred.make<void>();
        const pauseShutdown = Deferred.succeed(shutdownStarted, undefined).pipe(
          Effect.andThen(Deferred.await(finishShutdown)),
        );
        let resolutions = 0;
        let launches = 0;
        let tunnels = 0;
        let stops = 0;
        let remoteRunning = false;
        const target = { alias: "devbox", hostname: "devbox", username: null, port: null };
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            const args = commandArgs(command);
            const isTarget = args.includes(target.alias);
            if (args.includes("-G")) {
              if (isTarget && ++resolutions === 4) {
                yield* Deferred.succeed(reconnectsStarted, undefined);
              }
              return makeSuccessfulProcess("");
            }
            if (args.includes("-N")) {
              const tunnel = makeRunningProcess(() => undefined);
              if (isTarget && ++tunnels === 1 && stalledStep === "local tunnel") {
                return {
                  ...tunnel,
                  kill: (options?: ChildProcess.KillOptions) =>
                    pauseShutdown.pipe(Effect.andThen(tunnel.kill(options))),
                };
              }
              return tunnel;
            }
            if (args.includes("-c")) {
              if (isTarget) {
                launches += 1;
                remoteRunning = true;
              }
              return makeSuccessfulProcess('{"remotePort":3773}\n');
            }
            const stop = makeSuccessfulProcess('{"stopped":true}\n');
            if (!isTarget) return stop;
            const pause = ++stops === 1 && stalledStep === "remote server";
            return {
              ...stop,
              exitCode: (pause ? pauseShutdown : Effect.void).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    remoteRunning = false;
                    return ChildProcessSpawner.ExitCode(0);
                  }),
                ),
              ),
            };
          }),
        );
        const layer = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Layer.succeed(HttpClient.HttpClient, testHttpClient),
          Layer.succeed(NetService.NetService, testNetService),
          SshAuth.SshPasswordPrompt.disabledLayer,
          SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
        );
        yield* Effect.gen(function* () {
          const manager = yield* SshTunnel.SshEnvironmentManager;
          yield* manager.ensureEnvironment(target);
          const disconnect = yield* Effect.forkChild(manager.disconnectEnvironment(target));
          yield* Deferred.await(shutdownStarted);
          const firstReconnect = yield* Effect.forkChild(manager.ensureEnvironment(target));
          const secondReconnect = yield* Effect.forkChild(manager.ensureEnvironment(target));
          yield* Deferred.await(reconnectsStarted);

          yield* manager.ensureEnvironment({
            alias: "other",
            hostname: "other",
            username: null,
            port: null,
          });
          yield* TestClock.adjust(Duration.zero);
          const launchesBeforeShutdown = launches;
          yield* Deferred.succeed(finishShutdown, undefined);
          yield* Fiber.join(disconnect);
          const first = yield* Fiber.join(firstReconnect);
          const second = yield* Fiber.join(secondReconnect);

          assert.equal(launchesBeforeShutdown, 1);
          assert.equal(launches, 2);
          assert.equal(tunnels, 2);
          assert.isTrue(remoteRunning);
          assert.equal(first.httpBaseUrl, second.httpBaseUrl);
        }).pipe(
          Effect.ensuring(Deferred.succeed(finishShutdown, undefined)),
          Effect.provide(layer),
          Effect.scoped,
        );
      }),
  );

  it.effect.each([{ name: "rides a live ControlMaster", masterLive: true }])(
    "when the tunnel cannot sign in again, $name",
    ({ masterLive }) =>
      Effect.gen(function* () {
        const denied = "julius@devbox: Permission denied (publickey,keyboard-interactive).\n";
        const openedForwards: Array<string | undefined> = [];
        const cancelledForwards: Array<string | undefined> = [];
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.sync(() => {
            const args = commandArgs(command);
            const forward = args.includes("-L") ? args[args.indexOf("-L") + 1] : undefined;
            const muxCommand = args.includes("-O") ? args[args.indexOf("-O") + 1] : undefined;
            const failed = (stderr: string) => ({
              ...makeSuccessfulProcess(""),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(255)),
              stderr: Stream.make(new TextEncoder().encode(stderr)),
            });
            if (args.includes("-G")) {
              return makeSuccessfulProcess("hostname devbox\ncontrolpath /tmp/t3-cm\n");
            }
            if (muxCommand === "check") {
              return masterLive
                ? makeSuccessfulProcess("")
                : failed("Control socket connect: ENOENT\n");
            }
            if (muxCommand === "cancel") {
              cancelledForwards.push(forward);
              return makeSuccessfulProcess("");
            }
            if (forward !== undefined) {
              // Only the signed-in master can pass the host's one-time-code prompt.
              if (!masterLive || args.includes("ControlPath=none")) return failed(denied);
              openedForwards.push(forward);
              return muxCommand === "forward"
                ? makeSuccessfulProcess("")
                : makeRunningProcess(() => undefined);
            }
            return makeSuccessfulProcess('{"remotePort":3773}\n');
          }),
        );
        const layer = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              openedForwards.length > 0 ? testHttpClient.execute(request) : Effect.never,
            ),
          ),
          Layer.succeed(NetService.NetService, testNetService),
          SshAuth.SshPasswordPrompt.disabledLayer,
          SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
        );
        const target = { alias: "devbox", hostname: "devbox", username: null, port: null };
        yield* Effect.gen(function* () {
          const manager = yield* SshTunnel.SshEnvironmentManager;
          const result = yield* Effect.result(manager.ensureEnvironment(target));
          if (!masterLive) {
            assert.isTrue(Result.isFailure(result));
            if (Result.isFailure(result)) {
              assert.instanceOf(result.failure, SshCommandError);
              assert.include(result.failure.message, "Permission denied");
            }
            assert.deepEqual(openedForwards, []);
            return;
          }
          assert.equal(
            Result.isFailure(result) ? result.failure.message : "connected",
            "connected",
          );
          assert.lengthOf(openedForwards, 1);
          yield* manager.disconnectEnvironment(target);
          // The master keeps a forward after the client that asked for it exits.
          assert.deepEqual(cancelledForwards, openedForwards);
        }).pipe(Effect.provide(layer), Effect.scoped);
      }),
  );
});

// On Linux kill -0 accepts a thread ID and kill <tid> signals its whole process,
// but ps lists only thread-group leaders. After a reboot the managed pid file can
// name a thread or a whole process that is not our server.
const launchScript = (command: ChildProcess.Command) => {
  const stdin = command._tag === "StandardCommand" ? command.options.stdin : undefined;
  return typeof stdin === "object" && "stream" in stdin && Stream.isStream(stdin.stream)
    ? stdin.stream.pipe(Stream.decodeText(), Stream.mkString)
    : undefined;
};

// Runs a launch that writes to its `queued` pipe right before it waits for the lock.
const announceLockWait = (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) =>
  ChildProcessSpawner.make((command) => {
    const script = launchScript(command);
    if (command._tag !== "StandardCommand" || script === undefined) return spawner.spawn(command);
    const lockWait = 't3_acquire_lock "$LAUNCH_LOCK"';
    return script.pipe(
      Effect.flatMap((text) =>
        spawner.spawn(
          ChildProcess.make(command.command, command.args, {
            ...command.options,
            stdin: {
              stream: Stream.make(
                new TextEncoder().encode(
                  text.replace(lockWait, () => `printf queued >"$STATE_DIR/queued"\n${lockWait}`),
                ),
              ),
            },
          }),
        ),
      ),
    );
  });

const freeLoopbackPort = Effect.callback<number>((resume) => {
  const server = NodeNet.createServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    server.close(() =>
      resume(Effect.succeed(typeof address === "object" && address ? address.port : 0)),
    );
  });
});

const killAfterTest = (pid: number) =>
  Effect.addFinalizer(() =>
    Effect.sync(() => {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }),
  );

describe.runIf(HostProcess.Platform.defaultValue() === "linux")("stale managed pid file", () => {
  const FAKE_SERVER = `const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
// What the state tests set for this one process: "stubborn" ignores SIGTERM, "silent" never answers.
const is = (behaviour) =>
  fs.existsSync(path.join(process.env.HOME ?? "", behaviour + "-" + process.pid));
let closing = false;
process.on("SIGTERM", () => {
  // Begins to upgrade its database just as it is told to stop.
  if (is("upgrades")) {
    const log = fs.readFileSync(path.join(process.env.HOME, "upgrades-" + process.pid), "utf8");
    fs.appendFileSync(log, "${DATABASE_MIGRATION_PROGRESS_MESSAGE}\\n");
  }
  if (!closing && !is("stubborn")) process.exit(0);
});
let asked = false;
const server = http.createServer((request, response) => {
  if (is("silent")) return;
  // Tells a test that reads this pipe that the launch now waits for an answer.
  const pipe = path.join(process.env.HOME ?? "", "asked");
  const again = path.join(process.env.HOME ?? "", "ask-again");
  if (fs.existsSync(again)) {
    fs.unlinkSync(again);
    asked = false;
  }
  if (!asked && fs.existsSync(pipe)) fs.writeFile(pipe, "asked", () => {});
  asked = true;
  // Closes the listener but stays up, like a server stuck in its teardown.
  if (request.url === "/stop") {
    server.close();
    // A server in its teardown has already acted on SIGTERM; another one changes nothing.
    closing = true;
    setInterval(() => {}, 1 << 30);
    response.setHeader("connection", "close");
  }
  const delayFile = path.join(process.env.HOME ?? "", "answer-delay-ms");
  const delay = fs.existsSync(delayFile) ? Number(fs.readFileSync(delayFile, "utf8")) : 0;
  setTimeout(() => response.end("ok"), delay);
});
const host = args.includes("--host") ? flag("--host") : "127.0.0.1";
server.listen(Number(flag("--port") ?? 0), host, () => {
  const port = server.address().port;
  const base = flag("--base-dir");
  if (base) {
    const origin = "http://" + (host.includes(":") ? "[" + host + "]" : host) + ":" + port;
    const userdata = path.join(base, "userdata");
    fs.mkdirSync(userdata, { recursive: true });
    const started = path.join(process.env.HOME ?? "", "server-pid");
    if (fs.existsSync(started)) {
      const { DatabaseSync } = require("node:sqlite");
      globalThis.owner = new DatabaseSync(path.join(userdata, "server-owner.sqlite"));
      globalThis.owner.exec("PRAGMA busy_timeout = 2000; BEGIN EXCLUSIVE;");
      fs.writeFileSync(started, String(process.pid));
    }
    fs.writeFileSync(
      path.join(userdata, "server-runtime.json"),
      JSON.stringify({ version: 1, pid: process.pid, port, origin }),
    );
  }
  console.log(String(port));
});
`;
  const target = { alias: "devbox", hostname: "devbox", username: null, port: null } as const;
  const staleIds = ["a thread of an unrelated process", "an unrelated process"] as const;

  const remoteEnv = (home: string) => ({ PATH: process.env.PATH ?? "", HOME: home });

  const isRunning = (pid: number) =>
    Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(`/proc/${pid}/stat`)).pipe(
      Effect.map((stat) => !/^\d+ \(.*\) Z/u.test(stat)),
      Effect.orElseSucceed(() => false),
    );

  const prepare = (staleId: (typeof staleIds)[number]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-stale-pid-" });
      const home = `${root}/home`;
      const fakeServer = `${root}/fake-t3.cjs`;
      yield* fs.makeDirectory(home, { recursive: true });
      yield* fs.writeFileString(fakeServer, FAKE_SERVER);
      // Runs the remote command locally under the temp HOME. setsid keeps a launched server alive
      // when the command's process group goes away, as sshd would.
      const sshAsLocalShell = ChildProcessSpawner.make((command) => {
        if (command._tag !== "StandardCommand" || command.command !== "ssh") {
          return realSpawner.spawn(command);
        }
        if (command.args.includes("-G")) return Effect.succeed(makeSuccessfulProcess(""));
        const stateKey = launchStateKey(command);
        const remoteArgs =
          stateKey === undefined
            ? command.args.slice(command.args.indexOf("--") + 2)
            : ["sh", "-s", "--", ...stateKey.split(" ")];
        return realSpawner.spawn(
          ChildProcess.make("setsid", ["-w", ...remoteArgs], {
            ...command.options,
            env: { PATH: `${home}/bin:${process.env.PATH ?? ""}`, HOME: home },
            extendEnv: false,
          }),
        );
      });
      const holder = yield* realSpawner.spawn(ChildProcess.make("node", [fakeServer]));
      const holderPort = Number(
        Option.getOrThrow(
          yield* holder.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead),
        ),
      );
      const tid = Number(
        (yield* fs.readDirectory(`/proc/${holder.pid}/task`)).find(
          (task) => task !== `${holder.pid}`,
        ),
      );
      assert.isTrue(Number.isInteger(tid));
      return {
        fs,
        home,
        fakeServer,
        holder,
        holderPort,
        sshAsLocalShell,
        staleId: staleId === "an unrelated process" ? holder.pid : tid,
        stateDir: `${home}/.t3/ssh-launch/${yield* remoteStateKey(target)}`,
      };
    });

  it.live("a reconnect replaces a previous server stuck shutting down", () =>
    Effect.gen(function* () {
      const { fs, fakeServer, sshAsLocalShell, stateDir } = yield* prepare("an unrelated process");
      const launch = SshTunnel.launchOrReuseRemoteServer(target, undefined, {
        nodeScriptPath: fakeServer,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell));

      const first = yield* launch;
      const stuckPid = Number((yield* fs.readFileString(`${stateDir}/pid`)).trim());
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            process.kill(stuckPid, "SIGKILL");
          } catch {}
        }),
      );
      yield* HttpClient.get(`http://127.0.0.1:${first.remotePort}/stop`).pipe(
        Effect.flatMap((response) => response.text),
        Effect.provide(FetchHttpClient.layer),
      );

      const second = yield* launch;
      const newPid = Number((yield* fs.readFileString(`${stateDir}/pid`)).trim());
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            process.kill(newPid, "SIGKILL");
          } catch {}
        }),
      );
      assert.equal(second.remoteServerKind, "managed");
      assert.notEqual(newPid, stuckPid);
      assert.isFalse(yield* isRunning(stuckPid), "the stuck server was left running");
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live("a server that is slow over every answer is launched once and then reused", () =>
    Effect.gen(function* () {
      const { fs, home, fakeServer, sshAsLocalShell, stateDir } =
        yield* prepare("an unrelated process");
      const launch = SshTunnel.launchOrReuseRemoteServer(target, undefined, {
        nodeScriptPath: fakeServer,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell));
      const readPid = fs.readFileString(`${stateDir}/pid`).pipe(Effect.map(Number));

      yield* fs.writeFileString(`${home}/answer-delay-ms`, "1500");
      const first = yield* launch;
      const pid = yield* readPid;
      yield* killAfterTest(pid);

      yield* fs.writeFileString(`${home}/answer-delay-ms`, "2500");
      assert.deepEqual(yield* launch, first);
      assert.equal(yield* readPid, pid);
      assert.isTrue(yield* isRunning(pid));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live("disconnecting stops a launch that waits for its server, and that server", () =>
    Effect.gen(function* () {
      const { fs, home, fakeServer, sshAsLocalShell, stateDir } =
        yield* prepare("an unrelated process");
      yield* fs.writeFileString(`${home}/answer-delay-ms`, "600000");
      const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const run = (command: string, ...args: ReadonlyArray<string>) =>
        realSpawner.spawn(ChildProcess.make(command, args)).pipe(
          Effect.flatMap((child) => child.exitCode),
          Effect.map((exitCode) => assert.equal(Number(exitCode), 0, command)),
        );
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell),
        Layer.succeed(HttpClient.HttpClient, testHttpClient),
        Layer.succeed(NetService.NetService, testNetService),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer({
          resolveCliRunner: Effect.succeed({ nodeScriptPath: fakeServer }),
        }),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        yield* run("mkfifo", `${home}/asked`);
        const connecting = yield* Effect.forkChild(
          Effect.result(manager.ensureEnvironment(target)),
        );
        yield* run("cat", `${home}/asked`);
        const pid = Number(yield* fs.readFileString(`${stateDir}/pid`));
        yield* killAfterTest(pid);
        const otherConnection = `${home}/.t3/ssh-launch/other-state`;
        yield* fs.makeDirectory(otherConnection, { recursive: true });
        yield* fs.writeFileString(`${otherConnection}/start-budget`, "3600 -\n");
        yield* fs.writeFileString(`${stateDir}/start-budget`, "3600 -\n");
        yield* manager.disconnectEnvironment(target);
        assert.isTrue(Result.isFailure(yield* Fiber.join(connecting)));
        assert.isFalse(yield* isRunning(pid));
        assert.isFalse(yield* fs.exists(`${stateDir}/start-budget`));
        assert.isTrue(yield* fs.exists(`${otherConnection}/start-budget`));
        // The launch itself gives up the lock instead of starting another server.
        const launchLock = `${home}/.t3/ssh-launch/.launch.lock`;
        yield* run("flock", `${launchLock}.guard`, "true");
        assert.isFalse(yield* fs.exists(launchLock));
        assert.isFalse(yield* fs.exists(`${stateDir}/pid`));
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  const managerLayer = (
    spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
    runner: string | typeof ARCHIVE,
    launcherId: string | null = null,
  ) =>
    Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Layer.succeed(HttpClient.HttpClient, testHttpClient),
      Layer.succeed(NetService.NetService, testNetService),
      SshAuth.SshPasswordPrompt.disabledLayer,
      SshTunnel.SshEnvironmentManager.layer({
        resolveCliRunner: Effect.succeed(
          typeof runner === "string" ? { nodeScriptPath: runner } : runner,
        ),
        resolveLauncherId: Effect.succeed(launcherId),
      }),
    );
  const runTool = (command: string, ...args: ReadonlyArray<string>) =>
    Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, (spawner) =>
      spawner.spawn(ChildProcess.make(command, args)),
    ).pipe(
      Effect.flatMap((child) => child.exitCode),
      Effect.map((exitCode) => assert.equal(Number(exitCode), 0, command)),
    );

  it.live("disconnecting stops this desktop's launch and not another desktop's server", () =>
    Effect.gen(function* () {
      const { fs, home, fakeServer, sshAsLocalShell, stateDir } =
        yield* prepare("an unrelated process");
      yield* SshTunnel.launchOrReuseRemoteServer(
        target,
        undefined,
        { nodeScriptPath: fakeServer },
        "a".repeat(32),
      ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell));
      const pid = Number(yield* fs.readFileString(`${stateDir}/pid`));
      yield* killAfterTest(pid);
      yield* fs.writeFileString(`${home}/answer-delay-ms`, "600000");
      // The server tells the test again once the second launch waits for its answer.
      yield* fs.writeFileString(`${home}/ask-again`, "");
      yield* runTool("mkfifo", `${home}/asked`);

      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const connecting = yield* Effect.forkChild(
          Effect.result(manager.ensureEnvironment(target)),
        );
        yield* runTool("cat", `${home}/asked`);
        yield* manager.disconnectEnvironment(target);
        assert.isTrue(Result.isFailure(yield* Fiber.join(connecting)));
        assert.isFalse(
          yield* fs.exists(`${home}/.t3/ssh-launch/.launch.lock`),
          "the launch outlived the disconnect",
        );
        assert.isTrue(yield* isRunning(pid));
      }).pipe(Effect.provide(managerLayer(sshAsLocalShell, fakeServer, "b".repeat(32))));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live.each([
    { name: "ends", ignoresSigterm: false },
    { name: "cannot be ended", ignoresSigterm: true },
  ])("disconnecting stops the old server while a download that $name runs", ({ ignoresSigterm }) =>
    Effect.gen(function* () {
      const { fs, home, fakeServer, sshAsLocalShell, stateDir } =
        yield* prepare("an unrelated process");
      yield* SshTunnel.launchOrReuseRemoteServer(target, undefined, {
        nodeScriptPath: fakeServer,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell));
      const pid = Number(yield* fs.readFileString(`${stateDir}/pid`));
      yield* killAfterTest(pid);

      yield* fs.makeDirectory(`${home}/bin`);
      yield* fs.writeFileString(
        `${home}/bin/curl`,
        ignoresSigterm
          ? `#!/bin/sh\ntrap '' TERM\necho $$ >"$HOME/downloading"\nwhile :; do sleep 600; done\n`
          : `#!/bin/sh\necho $$ >"$HOME/downloading"\nexec sleep 600\n`,
      );
      yield* fs.chmod(`${home}/bin/curl`, 0o755);
      yield* runTool("mkfifo", `${home}/downloading`);
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const connecting = yield* Effect.forkChild(
          Effect.result(manager.ensureEnvironment(target)),
        );
        const download = Number(yield* fs.readFileString(`${home}/downloading`));
        yield* killAfterTest(download);
        const disconnected = yield* Effect.result(manager.disconnectEnvironment(target));
        assert.isTrue(Result.isFailure(yield* Fiber.join(connecting)));
        assert.isFalse(yield* isRunning(pid), "the old server was left running");
        // An attempt that is still there has to reach the user as a failure.
        assert.equal(Result.isFailure(disconnected), ignoresSigterm);
        assert.equal(yield* isRunning(download), ignoresSigterm);
      }).pipe(Effect.provide(managerLayer(sshAsLocalShell, ARCHIVE)));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live("disconnecting lets an installation it ended clean up, however long that takes", () =>
    Effect.gen(function* () {
      const { fs, home, sshAsLocalShell } = yield* prepare("an unrelated process");
      yield* fs.makeDirectory(`${home}/bin`);
      yield* fs.writeFileString(
        `${home}/bin/curl`,
        `#!/bin/sh\necho $$ >"$HOME/downloading"\nexec sleep 600\n`,
      );
      yield* fs.writeFileString(
        `${home}/bin/rm`,
        `#!/bin/sh\ncase "$*" in *.staging*) sleep 3 ;; esac\nPATH=/usr/bin:/bin exec rm "$@"\n`,
      );
      yield* fs.chmod(`${home}/bin/curl`, 0o755);
      yield* fs.chmod(`${home}/bin/rm`, 0o755);
      yield* runTool("mkfifo", `${home}/downloading`);
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const connecting = yield* Effect.forkChild(
          Effect.result(manager.ensureEnvironment(target)),
        );
        yield* killAfterTest(Number(yield* fs.readFileString(`${home}/downloading`)));
        yield* manager.disconnectEnvironment(target);
        assert.isTrue(Result.isFailure(yield* Fiber.join(connecting)));
        const left = (yield* fs.readDirectory(`${home}/.t3/runtime/versions`)).filter(
          (name) => name.startsWith(".staging") || name.endsWith(".install.lock"),
        );
        assert.deepEqual(left, []);
      }).pipe(Effect.provide(managerLayer(sshAsLocalShell, ARCHIVE)));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live("disconnecting does not kill a server that answered after it ran out of time", () =>
    Effect.gen(function* () {
      const { fs, fakeServer, sshAsLocalShell, stateDir } = yield* prepare("an unrelated process");
      const { remotePort } = yield* SshTunnel.launchOrReuseRemoteServer(target, undefined, {
        nodeScriptPath: fakeServer,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell));
      const pid = Number(yield* fs.readFileString(`${stateDir}/pid`));
      yield* killAfterTest(pid);
      // It has published its record since, and takes longer to shut down than a disconnect waits.
      yield* fs.writeFileString(`${stateDir}/starting`, `${pid} - 0 timed-out\n`);
      yield* HttpClient.get(`http://127.0.0.1:${remotePort}/stop`).pipe(
        Effect.flatMap((response) => response.text),
        Effect.provide(FetchHttpClient.layer),
      );
      const disconnected = yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
        Effect.result(manager.disconnectEnvironment(target)),
      ).pipe(Effect.provide(managerLayer(sshAsLocalShell, fakeServer)));
      assert.isTrue(Result.isFailure(disconnected));
      assert.isTrue(yield* isRunning(pid), "a server with work to save was killed");
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live("a desktop that does not know its ID leaves another desktop's launch alone", () =>
    Effect.gen(function* () {
      const { fs, home, fakeServer, sshAsLocalShell, stateDir } =
        yield* prepare("an unrelated process");
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* runTool("mkfifo", `${stateDir}/queued`);
      const launchLock = `${home}/.t3/ssh-launch/.launch.lock`;
      yield* fs.writeFileString(launchLock, `${process.pid}\n`);
      const launch = yield* SshTunnel.launchOrReuseRemoteServer(
        target,
        undefined,
        { nodeScriptPath: fakeServer },
        "a".repeat(32),
      ).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          announceLockWait(sshAsLocalShell),
        ),
        Effect.result,
        Effect.forkChild,
      );
      yield* runTool("cat", `${stateDir}/queued`);
      yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
        manager.disconnectEnvironment(target),
      ).pipe(Effect.provide(managerLayer(sshAsLocalShell, fakeServer)));
      yield* fs.remove(launchLock);
      const result = yield* Fiber.join(launch);
      if (yield* fs.exists(`${stateDir}/pid`)) {
        yield* killAfterTest(Number(yield* fs.readFileString(`${stateDir}/pid`)));
      }
      assert.isTrue(Result.isSuccess(result));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live("a disconnect after a long outage cancels a bounded number of launches", () =>
    Effect.gen(function* () {
      const stopScripts: Array<string> = [];
      // Every connection drops, so none of these launches is known to be over.
      const spawner = ChildProcessSpawner.make((command) => {
        const script = launchScript(command);
        if (launchStateKey(command) !== undefined) {
          return Effect.succeed({
            ...makeSuccessfulProcess(""),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(255)),
          });
        }
        return (script ?? Effect.succeed("")).pipe(
          Effect.map((text) => {
            if (text !== "") stopScripts.push(text);
            return makeSuccessfulProcess('{"stopped":true}\n');
          }),
        );
      });
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        for (let attempt = 0; attempt < 40; attempt += 1) {
          assert.isTrue(Result.isFailure(yield* Effect.result(manager.ensureEnvironment(target))));
        }
        yield* manager.disconnectEnvironment(target);
      }).pipe(Effect.provide(managerLayer(spawner, "/fake/server.ts")));
      const cancelled = /^CANCELLED_LAUNCHES="([^"]*)"$/mu.exec(stopScripts.join("\n"))?.[1];
      assert.isDefined(cancelled);
      const marks = cancelled?.split(" ").length ?? 0;
      assert.isAbove(marks, 1);
      assert.isBelow(marks, 40);
    }),
  );

  it.live("a launch that begins on the host after its disconnect starts no server", () =>
    Effect.gen(function* () {
      const { fs, home, fakeServer, sshAsLocalShell, stateDir } =
        yield* prepare("an unrelated process");
      const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const launched = yield* Deferred.make<{ readonly args: string; readonly script: string }>();
      // The host is so slow that the launch's shell starts only after the disconnect.
      const lateLaunches = ChildProcessSpawner.make((command) => {
        const args = launchStateKey(command);
        const script = launchScript(command);
        if (args === undefined || script === undefined) return sshAsLocalShell.spawn(command);
        return script.pipe(
          Effect.flatMap((text) => Deferred.succeed(launched, { args, script: text })),
          Effect.as(makeRunningProcess(() => undefined)),
        );
      });
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const connecting = yield* Effect.forkChild(
          Effect.result(manager.ensureEnvironment(target)),
        );
        const { args, script } = yield* Deferred.await(launched);
        yield* manager.disconnectEnvironment(target);
        assert.isTrue(Result.isFailure(yield* Fiber.join(connecting)));

        yield* fs.writeFileString(`${home}/launch.sh`, script);
        const late = yield* realSpawner.spawn(
          ChildProcess.make("sh", [`${home}/launch.sh`, ...args.split(" ")], {
            env: remoteEnv(home),
            extendEnv: false,
          }),
        );
        const exitCode = Number(yield* late.exitCode);
        if (yield* fs.exists(`${stateDir}/pid`)) {
          yield* killAfterTest(Number(yield* fs.readFileString(`${stateDir}/pid`)));
        }
        assert.equal(exitCode, 1);
        assert.isFalse(yield* fs.exists(`${stateDir}/pid`));
      }).pipe(Effect.provide(managerLayer(lateLaunches, fakeServer)));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live("disconnecting stops every queued launch of the connection, not only the newest", () =>
    Effect.gen(function* () {
      const { fs, home, fakeServer, sshAsLocalShell, stateDir } =
        yield* prepare("an unrelated process");
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* runTool("mkfifo", `${stateDir}/queued`);
      // Another launch on the host, for which this process stands in, holds the lock.
      const launchLock = `${home}/.t3/ssh-launch/.launch.lock`;
      yield* fs.writeFileString(launchLock, `${process.pid}\n`);
      const queueLaunch = Effect.gen(function* () {
        const launch = yield* SshTunnel.launchOrReuseRemoteServer(target, undefined, {
          nodeScriptPath: fakeServer,
        }).pipe(
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            announceLockWait(sshAsLocalShell),
          ),
          Effect.result,
          Effect.forkChild,
        );
        yield* runTool("cat", `${stateDir}/queued`);
        return launch;
      });
      const older = yield* queueLaunch;
      const newer = yield* queueLaunch;
      yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
        manager.disconnectEnvironment(target),
      ).pipe(Effect.provide(managerLayer(sshAsLocalShell, fakeServer)));
      yield* fs.remove(launchLock);

      const results = [yield* Fiber.join(older), yield* Fiber.join(newer)];
      if (yield* fs.exists(`${stateDir}/pid`)) {
        yield* killAfterTest(Number(yield* fs.readFileString(`${stateDir}/pid`)));
      }
      assert.deepEqual(results.map(Result.isFailure), [true, true]);
      assert.isFalse(yield* fs.exists(`${stateDir}/pid`));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live("replacing a server that a host wrapper started and that never answers stops both", () =>
    Effect.gen(function* () {
      const { fs, home, fakeServer, sshAsLocalShell, stateDir } =
        yield* prepare("an unrelated process");
      const wrapper = `${home}/wrapper.cjs`;
      yield* fs.writeFileString(
        wrapper,
        `require("node:child_process").spawn(process.execPath, [${JSON.stringify(fakeServer)}, ...process.argv.slice(2)], { stdio: "inherit" });`,
      );
      const launch = SshTunnel.launchOrReuseRemoteServer(target, undefined, {
        nodeScriptPath: wrapper,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell));
      yield* launch;
      const serverPid = Number(yield* fs.readFileString(`${stateDir}/pid`));
      yield* killAfterTest(serverPid);
      const stat = yield* fs.readFileString(`/proc/${serverPid}/stat`);
      const wrapperPid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      yield* killAfterTest(wrapperPid);

      // The state a launch leaves whose server never answered: the wrapper's PID, still starting.
      yield* fs.writeFileString(`${stateDir}/pid`, `${wrapperPid}\n`);
      const [, serverId] = (yield* fs.readFileString(`${stateDir}/server-id`)).trim().split(" ");
      yield* fs.writeFileString(`${stateDir}/server-id`, `${wrapperPid} ${serverId}\n`);
      yield* fs.writeFileString(`${stateDir}/starting`, `${wrapperPid} - 0 timed-out\n`);
      yield* fs.remove(`${home}/.t3/userdata/server-runtime.json`);
      yield* fs.writeFileString(`${stateDir}/run-t3.sh`, "another runner");
      yield* launch;
      yield* killAfterTest(Number(yield* fs.readFileString(`${stateDir}/pid`)));
      assert.isFalse(yield* isRunning(wrapperPid));
      assert.isFalse(yield* isRunning(serverPid), "the wrapper's server was left running");
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // The states of a recorded server in docs/internals/05_remote.md, each with the server on its own,
  // below a host wrapper that passes no signal on, and left behind by such a wrapper.
  const topologies = ["on its own", "below a wrapper", "left by its wrapper"] as const;
  const serverStates = {
    starting: { start: "fresh", published: "no", silent: true, log: "" },
    "out of time": { start: "timed-out", published: "no", silent: true, log: "" },
    upgrading: {
      start: "timed-out",
      published: "no",
      silent: true,
      log: DATABASE_MIGRATION_PROGRESS_MESSAGE,
    },
    answered: { start: "none", published: "yes", silent: false, log: "" },
    "answered late": { start: "timed-out", published: "yes", silent: false, log: "" },
    "answered late with a Connect tunnel": {
      start: "timed-out",
      published: "tunnel",
      silent: false,
      log: "",
    },
    "answered and now silent": { start: "timed-out", published: "yes", silent: true, log: "" },
    closing: { start: "none", published: "yes", silent: false, log: "" },
  } as const;
  type ServerState = keyof typeof serverStates;

  // A released app starts its server without an ID and records none.
  const recordServer = (
    state: ServerState,
    topology: (typeof topologies)[number],
    launchedBy: "this app" | "a released app" = "this app",
  ) =>
    Effect.gen(function* () {
      const prepared = yield* prepare("an unrelated process");
      const { fs, home, fakeServer, stateDir } = prepared;
      const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const { start, published, silent, log } = serverStates[state];
      const wrapper = `${home}/wrapper.cjs`;
      yield* fs.writeFileString(
        wrapper,
        `require("node:child_process").spawn(process.execPath, [${JSON.stringify(fakeServer)}, ...process.argv.slice(2)], { stdio: "inherit" });`,
      );
      yield* fs.writeFileString(`${home}/server-pid`, "");
      const port = yield* freeLoopbackPort;
      const root = yield* realSpawner.spawn(
        ChildProcess.make(
          process.execPath,
          [
            topology === "on its own" ? fakeServer : wrapper,
            "serve",
            "--host",
            "127.0.0.1",
            "--port",
            `${port}`,
            "--base-dir",
            `${home}/.t3`,
            ...(launchedBy === "this app" ? ["--launch-id", `${port}-1`] : []),
          ],
          { env: { HOME: home }, extendEnv: true, detached: false },
        ),
      );
      yield* root.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead);
      const serverPid = Number(yield* fs.readFileString(`${home}/server-pid`));
      yield* killAfterTest(serverPid);
      const recordedPid = Number(root.pid);
      if (topology === "left by its wrapper") {
        process.kill(recordedPid, "SIGKILL");
        yield* Effect.exit(root.exitCode);
      }

      const runtimeFile = `${home}/.t3/userdata/server-runtime.json`;
      if (published === "no") yield* fs.remove(runtimeFile);
      if (published === "tunnel") {
        // As the server writes it: the tunnel's own process comes last.
        const runtime = JSON.parse(yield* fs.readFileString(runtimeFile)) as object;
        yield* fs.writeFileString(
          runtimeFile,
          `${JSON.stringify({
            ...runtime,
            connectTunnel: { pid: 1, hostname: "host.example.com", unreachable: false },
          })}\n`,
        );
      }
      if (state === "closing") {
        yield* HttpClient.get(`http://127.0.0.1:${port}/stop`).pipe(
          Effect.flatMap((response) => response.text),
          Effect.provide(FetchHttpClient.layer),
        );
      }
      if (silent) yield* fs.writeFileString(`${home}/silent-${serverPid}`, "");
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(`${stateDir}/pid`, `${recordedPid}\n`);
      yield* fs.writeFileString(`${stateDir}/port`, `${port}\n`);
      yield* fs.writeFileString(`${stateDir}/managed`, "managed\n");
      yield* fs.writeFileString(`${stateDir}/server.log`, `${log}\n`);
      if (launchedBy === "this app") {
        yield* fs.writeFileString(`${stateDir}/server-id`, `${recordedPid} ${port}-1\n`);
      }
      if (start !== "none") {
        const startedAt =
          start === "fresh" ? Math.floor((yield* Clock.currentTimeMillis) / 1000) : 0;
        yield* fs.writeFileString(
          `${stateDir}/starting`,
          `${recordedPid} - ${startedAt}${start === "fresh" ? "" : " timed-out"}\n`,
        );
      }
      return { ...prepared, port, serverPid, recordedPid };
    });

  /**
   * Hands the live server's record to another desktop's connection. This connection keeps the record
   * of a server that is gone and had the same home and port.
   */
  const leaveDeadRecord = (
    server: Effect.Success<ReturnType<typeof recordServer>>,
    launchedBy: "this app" | "a released app",
  ) =>
    Effect.gen(function* () {
      const { fs, home, port, stateDir } = server;
      const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const live = `${home}/.t3/ssh-launch/live-state`;
      yield* fs.rename(stateDir, live);
      yield* fs.writeFileString(`${live}/launcher`, `${"b".repeat(32)}\n`);
      const gone = yield* realSpawner.spawn(ChildProcess.make(process.execPath, ["-e", ""]));
      yield* gone.exitCode;
      yield* fs.makeDirectory(stateDir);
      yield* fs.writeFileString(`${stateDir}/launcher`, `${"a".repeat(32)}\n`);
      yield* fs.writeFileString(`${stateDir}/pid`, `${gone.pid}\n`);
      yield* fs.writeFileString(`${stateDir}/port`, `${port}\n`);
      yield* fs.writeFileString(`${stateDir}/managed`, "managed\n");
      if (launchedBy === "this app") {
        yield* fs.writeFileString(`${stateDir}/server-id`, `${gone.pid} ${port}-2\n`);
        yield* fs.writeFileString(`${stateDir}/starting`, `${gone.pid} - 0 timed-out\n`);
      }
      return live;
    });

  // Ways in which a recorded PID and the ID of its process can disagree.
  const takenPids = {
    "a record of a released app, whose PID another connection's server has": {
      id: "none",
      other: "managed",
      ours: false,
    },
    "a record of a released app, whose PID a released app's server of another connection has": {
      id: "none",
      other: "managed by a released app",
      ours: false,
    },
    "a record of this app, whose PID another connection's server has": {
      id: "another",
      other: "managed",
      ours: false,
    },
    "a record of this app, whose PID a released app's server of another connection has": {
      id: "another",
      other: "managed by a released app",
      ours: false,
    },
    "a record that a released app took over from another connection": {
      id: "none",
      other: "external",
      ours: true,
    },
    "a record of this app, in which a released app launched its server": {
      id: "another",
      other: "none",
      ours: true,
    },
    "a record like that, whose PID the older record of a dead server names too": {
      id: "another",
      other: "dead",
      ours: true,
    },
  } as const;

  const recordTakenPid = (name: keyof typeof takenPids) =>
    Effect.gen(function* () {
      const { id, other } = takenPids[name];
      const released =
        other === "managed by a released app" ||
        other === "dead" ||
        (id === "another" && other === "none");
      const server = yield* recordServer(
        "answered",
        "on its own",
        released ? "a released app" : "this app",
      );
      const { fs, home, port, serverPid, stateDir } = server;
      if (other !== "none") {
        const live = `${home}/.t3/ssh-launch/live-state`;
        yield* fs.copy(stateDir, live);
        if (other === "external") {
          yield* fs.writeFileString(`${live}/managed`, "external\n");
          yield* fs.remove(`${live}/pid`);
        } else {
          yield* fs.writeFileString(`${live}/launcher`, `${"b".repeat(32)}\n`);
          const earlier = (yield* Clock.currentTimeMillis) / 1000 - 60;
          yield* fs.utimes(`${other === "dead" ? live : stateDir}/pid`, earlier, earlier);
        }
      }
      yield* fs.remove(`${stateDir}/server-id`, { force: true });
      if (id === "another") {
        yield* fs.writeFileString(`${stateDir}/server-id`, `${serverPid} ${port}-2\n`);
        yield* fs.writeFileString(`${stateDir}/starting`, `${serverPid} - 0 timed-out\n`);
      }
      yield* fs.writeFileString(`${stateDir}/launcher`, `${"a".repeat(32)}\n`);
      return server;
    });

  // Runs the functions that the launch and disconnect scripts share, in the server's home.
  const runShared = (
    { home, stateDir = "" }: { readonly home: string; readonly stateDir?: string },
    body: string,
  ) =>
    Effect.gen(function* () {
      const script = SshTunnel.buildRemoteLaunchScript({ nodeScriptPath: "/unused.ts" });
      const shared = script.slice(script.indexOf("pid_ours() {"), script.indexOf("\nSERVER_LOG="));
      const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* realSpawner.spawn(
        ChildProcess.make("sh", ["-c", `set -eu\n${shared}\n${body}`, "sh", stateDir], {
          env: remoteEnv(home),
          extendEnv: false,
        }),
      );
      return (yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString)).trim();
    });

  it.live("a record keeps its server when its move to another PID is cut short", () =>
    Effect.gen(function* () {
      const server = yield* recordServer("answered", "left by its wrapper");
      const found = yield* runShared(
        server,
        `(printf() { command printf "$@"; exit 0; }; move_record "$1" ${server.serverPid})
        read_record "$1"
        printf '%s' "$REMOTE_PID"`,
      );
      assert.equal(Number(found), server.serverPid);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live.each(ownershipCases)(
    "finds the server of a record with $name",
    ({ processes, records }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ownership-" });
        // Another test on this machine can use the same IDs at the same time.
        const unique = (id: string) => `${id}${process.pid}`;
        const args = ({ launchId, elsewhere, extraArgument }: OwnershipProcess) => [
          "serve",
          "--host",
          "127.0.0.1",
          "--port",
          elsewhere === "port" ? "3999" : "3773",
          "--base-dir",
          elsewhere === "home" ? `${home}/.t3-dev` : `${home}/.t3`,
          ...(launchId === undefined ? [] : ["--launch-id", unique(launchId)]),
          ...(extraArgument === true ? ["--log-level", "debug"] : []),
        ];
        // Prints its own PID, and starts the process below it if there is one.
        const idle = `process.stdout.write(process.pid + "\\n"); setInterval(() => {}, 1 << 30);`;
        const wrap = (below: OwnershipProcess) =>
          `${idle} require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(idle)}, ...${JSON.stringify(args(below))}], { stdio: "inherit" });`;
        const names = new Map<number, string>();
        for (const [name, process_] of Object.entries(processes)) {
          if (process_.below !== undefined) continue;
          const [child, belowIt] =
            Object.entries(processes).find(([, { below }]) => below === name) ?? [];
          const started = yield* realSpawner.spawn(
            ChildProcess.make(process.execPath, [
              "-e",
              belowIt === undefined ? idle : wrap(belowIt),
              ...args(process_),
            ]),
          );
          const pids = yield* started.stdout.pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.take(child === undefined ? 1 : 2),
            Stream.runCollect,
          );
          for (const pid of pids.map(Number)) {
            if (pid !== Number(started.pid)) yield* killAfterTest(pid);
            names.set(pid, pid === Number(started.pid) || child === undefined ? name : child);
          }
        }
        const pidOf = (name: string) => [...names].find(([, other]) => other === name)?.[0];
        const gone = yield* realSpawner.spawn(ChildProcess.make(process.execPath, ["-e", ""]));
        yield* gone.exitCode;
        for (const [index, record] of records.entries()) {
          const dir = `${home}/.t3/ssh-launch/${record.key}`;
          const pid = pidOf(record.pid) ?? gone.pid;
          yield* fs.makeDirectory(dir, { recursive: true });
          yield* fs.writeFileString(`${dir}/managed`, "managed\n");
          yield* fs.writeFileString(`${dir}/port`, "3773\n");
          yield* fs.writeFileString(`${dir}/pid`, `${pid}\n`);
          yield* fs.utimes(`${dir}/pid`, index * 60, index * 60);
          if (record.launchId !== undefined) {
            yield* fs.writeFileString(`${dir}/server-id`, `${pid} ${unique(record.launchId)}\n`);
          }
        }
        const found = yield* runShared(
          { home },
          `for KEY in ${records.map(({ key }) => key).join(" ")}; do
          find_server "$HOME/.t3/ssh-launch/$KEY"
          printf '%s %s\\n' "$KEY" "$RECORD_SERVERS"
        done`,
        );
        const servers = found.split("\n").map((line) => {
          const [key, ...pids] = line.trim().split(/\s+/u);
          return { key, server: pids.map((pid) => names.get(Number(pid)) ?? pid).toSorted() };
        });
        assert.deepEqual(
          servers,
          records.map(({ key, server }) => ({ key, server: server.toSorted() })),
        );
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live("finds a server by its ID where grep reads only up to a NUL, as in BusyBox", () =>
    Effect.gen(function* () {
      const server = yield* recordServer("answered", "left by its wrapper");
      const found = yield* runShared(
        server,
        `grep() { return 1; }\nread_record "$1"\nprintf '%s' "$REMOTE_PID"`,
      );
      assert.equal(Number(found), server.serverPid);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live("a signal spares another server that has got a stopped one's PID", () =>
    Effect.gen(function* () {
      const server = yield* recordServer("answered", "on its own");
      yield* runShared(
        server,
        `STOPPING_ID=1-1\nSTOPPING_COMMAND=""\nsignal_servers KILL ${server.serverPid}\nsleep 0.2`,
      );
      assert.isTrue(yield* isRunning(server.serverPid));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  const eachTopology = <Row extends object>(rows: ReadonlyArray<Row>) =>
    rows.flatMap((row) => topologies.map((topology) => ({ ...row, topology })));

  describe("disconnecting", () => {
    it.live.each(
      eachTopology((Object.keys(serverStates) as Array<ServerState>).map((state) => ({ state }))),
    )("stops a server that is $state, $topology", ({ state, topology }) =>
      Effect.gen(function* () {
        const server = yield* recordServer(state, topology);
        const disconnected = yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
          Effect.result(manager.disconnectEnvironment(target)),
        ).pipe(Effect.provide(managerLayer(server.sshAsLocalShell, server.fakeServer)));
        // A closing server does not act on another SIGTERM, so it is still there and reported.
        const closing = state === "closing";
        assert.equal(Result.isFailure(disconnected), closing);
        assert.equal(yield* isRunning(server.serverPid), closing);
        assert.equal(yield* server.fs.exists(`${server.stateDir}/pid`), closing);
        assert.isFalse(topology !== "on its own" && (yield* isRunning(server.recordedPid)));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live.each([
      { state: "starting", killed: true },
      { state: "out of time", killed: true },
      { state: "upgrading", killed: false },
      { state: "answered", killed: false },
      { state: "answered late", killed: false },
      { state: "answered late with a Connect tunnel", killed: false },
      { state: "answered and now silent", killed: false },
    ] as const)("kills a server that is $state and ignores SIGTERM: $killed", ({ state, killed }) =>
      Effect.gen(function* () {
        const server = yield* recordServer(state, "below a wrapper");
        yield* server.fs.writeFileString(`${server.home}/stubborn-${server.serverPid}`, "");
        const disconnected = yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
          Effect.result(manager.disconnectEnvironment(target)),
        ).pipe(Effect.provide(managerLayer(server.sshAsLocalShell, server.fakeServer)));
        // Never "stopped" while the server runs, or a later launch adopts it as someone else's.
        assert.equal(Result.isSuccess(disconnected), killed);
        assert.equal(yield* isRunning(server.serverPid), !killed);
        assert.equal(yield* server.fs.exists(`${server.stateDir}/pid`), !killed);
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live.each([
      { state: "answered", launchedBy: "this app" },
      { state: "answered", launchedBy: "a released app" },
      { state: "out of time", launchedBy: "this app" },
      { state: "out of time", launchedBy: "a released app" },
    ] as const)(
      "with the record of a dead server of $launchedBy leaves another desktop's on the same port that is $state",
      ({ state, launchedBy }) =>
        Effect.gen(function* () {
          const server = yield* recordServer(state, "below a wrapper");
          const live = yield* leaveDeadRecord(server, launchedBy);
          yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
            manager.disconnectEnvironment(target),
          ).pipe(
            Effect.provide(managerLayer(server.sshAsLocalShell, server.fakeServer, "a".repeat(32))),
          );
          assert.isFalse(yield* server.fs.exists(`${server.stateDir}/pid`));
          assert.isTrue(yield* isRunning(server.serverPid));
          assert.isTrue(yield* isRunning(server.recordedPid));
          assert.equal(Number(yield* server.fs.readFileString(`${live}/pid`)), server.recordedPid);
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live.each([
      { topology: "on its own", stopped: true },
      { topology: "below a wrapper", stopped: true },
      // The released app had no way to tell whose such a server is, and left it running.
      { topology: "left by its wrapper", stopped: false },
    ] as const)(
      "stops a server that a released app launched, $topology: $stopped",
      ({ topology, stopped }) =>
        Effect.gen(function* () {
          const server = yield* recordServer("answered", topology, "a released app");
          yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
            manager.disconnectEnvironment(target),
          ).pipe(Effect.provide(managerLayer(server.sshAsLocalShell, server.fakeServer)));
          assert.isFalse(yield* server.fs.exists(`${server.stateDir}/pid`));
          assert.equal(yield* isRunning(server.serverPid), !stopped);
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live.each(Object.keys(takenPids) as Array<keyof typeof takenPids>)(
      "stops only its own server with %s",
      (name) =>
        Effect.gen(function* () {
          const server = yield* recordTakenPid(name);
          yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
            manager.disconnectEnvironment(target),
          ).pipe(
            Effect.provide(managerLayer(server.sshAsLocalShell, server.fakeServer, "a".repeat(32))),
          );
          assert.isFalse(yield* server.fs.exists(`${server.stateDir}/pid`));
          assert.equal(yield* isRunning(server.serverPid), !takenPids[name].ours);
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live("stops its own server when a server started by hand has the PID of its wrapper", () =>
      Effect.gen(function* () {
        const server = yield* recordServer("answered", "left by its wrapper");
        const { fs, port, stateDir } = server;
        const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const byHand = yield* realSpawner.spawn(
          ChildProcess.make(
            process.execPath,
            ["-e", "setInterval(() => {}, 1 << 30)", "serve", "--host", "127.0.0.1"].concat([
              "--port",
              "3999",
            ]),
          ),
        );
        yield* fs.writeFileString(`${stateDir}/pid`, `${byHand.pid}\n`);
        yield* fs.writeFileString(`${stateDir}/server-id`, `${byHand.pid} ${port}-1\n`);
        yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
          manager.disconnectEnvironment(target),
        ).pipe(Effect.provide(managerLayer(server.sshAsLocalShell, server.fakeServer)));
        assert.isFalse(yield* isRunning(server.serverPid));
        assert.isTrue(yield* isRunning(Number(byHand.pid)));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live("does not kill a released app's server over the mark of the one before it", () =>
      Effect.gen(function* () {
        const server = yield* recordTakenPid(
          "a record of this app, in which a released app launched its server",
        );
        yield* server.fs.remove(`${server.home}/.t3/userdata/server-runtime.json`);
        yield* server.fs.writeFileString(`${server.home}/stubborn-${server.serverPid}`, "");
        const disconnected = yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
          Effect.result(manager.disconnectEnvironment(target)),
        ).pipe(
          Effect.provide(managerLayer(server.sshAsLocalShell, server.fakeServer, "a".repeat(32))),
        );
        assert.isTrue(Result.isFailure(disconnected));
        assert.isTrue(yield* isRunning(server.serverPid));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live("does not kill a server that begins to upgrade as it is told to stop", () =>
      Effect.gen(function* () {
        const server = yield* recordServer("starting", "below a wrapper");
        const { fs, home, serverPid, stateDir } = server;
        yield* fs.writeFileString(`${home}/stubborn-${serverPid}`, "");
        yield* fs.writeFileString(`${home}/upgrades-${serverPid}`, `${stateDir}/server.log`);
        const disconnected = yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
          Effect.result(manager.disconnectEnvironment(target)),
        ).pipe(Effect.provide(managerLayer(server.sshAsLocalShell, server.fakeServer)));
        assert.isTrue(Result.isFailure(disconnected));
        assert.isTrue(yield* isRunning(serverPid));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live("leaves a server for another home alone, also below the recorded one's port", () =>
      Effect.gen(function* () {
        const server = yield* recordServer("answered", "below a wrapper");
        const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const other = yield* realSpawner.spawn(
          ChildProcess.make(
            process.execPath,
            ["-e", "setInterval(() => {}, 1000)", "serve", "--host", "127.0.0.1"].concat([
              "--port",
              `${server.port}`,
              "--base-dir",
              `${server.home}/.t3-dev`,
            ]),
          ),
        );
        yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
          manager.disconnectEnvironment(target),
        ).pipe(Effect.provide(managerLayer(server.sshAsLocalShell, server.fakeServer)));
        assert.isFalse(yield* isRunning(server.serverPid));
        assert.isTrue(yield* isRunning(Number(other.pid)));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );
  });

  describe("launching", () => {
    // The real script with its waits cut short, so that a server that never answers is given up.
    const launchWith = (
      server: Effect.Success<ReturnType<typeof recordServer>>,
      options: {
        readonly key: string;
        readonly launcherId?: string;
        readonly runnerChanged?: boolean;
      },
    ) =>
      Effect.gen(function* () {
        const { fs, home, fakeServer } = server;
        const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const script = SshTunnel.buildRemoteLaunchScript({ nodeScriptPath: fakeServer })
          .replaceAll(/"(?:60000|120000)"/gu, '"1500"')
          .replaceAll('"2000"', '"400"')
          .replaceAll('"$OWNER_WAITED" -ge 60', () => '"$OWNER_WAITED" -ge 1');
        const dir = `${home}/.t3/ssh-launch/${options.key}`;
        yield* fs.makeDirectory(dir, { recursive: true });
        const runner = script.split("cat >\"$RUNNER_NEXT\" <<'SH'\n")[1]?.split("\nSH\n")[0];
        assert.isDefined(runner);
        yield* fs.writeFileString(
          `${dir}/run-t3.sh`,
          options.runnerChanged === true ? "another runner\n" : `${runner}\n`,
        );
        // The server was launched by the same app, unless the case says otherwise.
        if (dir !== server.stateDir) {
          yield* fs.writeFileString(`${server.stateDir}/run-t3.sh`, `${runner}\n`);
        }
        yield* fs.writeFileString(`${home}/launch.sh`, script);
        const launch = yield* realSpawner.spawn(
          ChildProcess.make("sh", [`${home}/launch.sh`, options.key, options.launcherId ?? ""], {
            env: remoteEnv(home),
            extendEnv: false,
            detached: false,
          }),
        );
        const read = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
          stream.pipe(Stream.decodeText(), Stream.mkString);
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [read(launch.stdout), read(launch.stderr), launch.exitCode.pipe(Effect.map(Number))],
          { concurrency: "unbounded" },
        );
        const pid = yield* fs.readFileString(`${dir}/pid`).pipe(
          Effect.map(Number),
          Effect.orElseSucceed(() => undefined),
        );
        if (pid !== undefined) yield* killAfterTest(pid);
        return { dir, stdout, stderr, exitCode, pid };
      });

    it.live.each(
      eachTopology([
        { state: "starting", outcome: "leaves" },
        { state: "out of time", outcome: "replaces" },
        { state: "upgrading", outcome: "leaves" },
        { state: "answered", outcome: "reuses" },
        { state: "answered late", outcome: "reuses" },
        { state: "answered late with a Connect tunnel", outcome: "reuses" },
        { state: "answered and now silent", outcome: "leaves" },
        { state: "closing", outcome: "replaces" },
      ] as const),
    )("$outcome a server that is $state, $topology", ({ state, outcome, topology }) =>
      Effect.gen(function* () {
        const server = yield* recordServer(state, topology);
        const key = server.stateDir.slice(server.stateDir.lastIndexOf("/") + 1);
        const launch = yield* launchWith(server, { key });
        assert.equal(launch.exitCode, outcome === "leaves" ? 1 : 0, launch.stderr);
        assert.equal(yield* isRunning(server.serverPid), outcome !== "replaces");
        if (outcome === "leaves") {
          assert.include(launch.stderr, `PID ${launch.pid}`);
          assert.include([server.serverPid, server.recordedPid], launch.pid);
        }
        if (outcome === "reuses") assert.equal(launch.pid, server.serverPid);
        if (outcome === "replaces") {
          assert.isFalse(yield* isRunning(server.recordedPid));
          assert.isTrue(launch.pid !== undefined && (yield* isRunning(launch.pid)));
        }
        const start = yield* server.fs
          .readFileString(`${launch.dir}/starting`)
          .pipe(Effect.orElseSucceed(() => ""));
        // Only a server that has never answered is left marked as out of time.
        assert.equal(
          start.includes("timed-out"),
          state === "starting" || state === "upgrading",
          start,
        );
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live.each([
      { state: "starting", outcome: "leaves" },
      { state: "out of time", outcome: "replaces" },
      { state: "upgrading", outcome: "leaves" },
      { state: "answered", outcome: "adopts" },
      { state: "answered late", outcome: "adopts" },
      { state: "answered and now silent", outcome: "leaves" },
      { state: "closing", outcome: "leaves" },
    ] as const)("over another connection $outcome a server that is $state", ({ state, outcome }) =>
      Effect.gen(function* () {
        const server = yield* recordServer(state, "below a wrapper");
        const launch = yield* launchWith(server, { key: "other-state" });
        assert.equal(launch.exitCode, outcome === "leaves" ? 1 : 0, launch.stderr);
        assert.equal(yield* isRunning(server.serverPid), outcome !== "replaces");
        assert.equal(launch.stdout.includes('"serverKind":"external"'), outcome === "adopts");
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live("a newer app replaces all of a server that answered, not only its wrapper", () =>
      Effect.gen(function* () {
        const server = yield* recordServer("answered late", "below a wrapper");
        const key = server.stateDir.slice(server.stateDir.lastIndexOf("/") + 1);
        const launch = yield* launchWith(server, { key, runnerChanged: true });
        assert.equal(launch.exitCode, 0, launch.stderr);
        assert.isFalse(yield* isRunning(server.serverPid));
        assert.isFalse(yield* isRunning(server.recordedPid));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live.each(["this app", "a released app"] as const)(
      "with the record of a dead server of %s adopts another desktop's on the same port",
      (launchedBy) =>
        Effect.gen(function* () {
          const server = yield* recordServer("answered", "below a wrapper");
          yield* leaveDeadRecord(server, launchedBy);
          const key = server.stateDir.slice(server.stateDir.lastIndexOf("/") + 1);
          // A newer app replaces its own server, but never this one.
          const launch = yield* launchWith(server, {
            key,
            launcherId: "a".repeat(32),
            runnerChanged: true,
          });
          assert.equal(launch.exitCode, 0, launch.stderr);
          assert.include(launch.stdout, '"serverKind":"external"');
          assert.isTrue(yield* isRunning(server.serverPid));
          assert.isTrue(yield* isRunning(server.recordedPid));
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live.each([
      { topology: "on its own", kind: "managed" },
      { topology: "below a wrapper", kind: "managed" },
      { topology: "left by its wrapper", kind: "external" },
    ] as const)(
      "uses a server that a released app launched, $topology, as $kind",
      ({ topology, kind }) =>
        Effect.gen(function* () {
          const server = yield* recordServer("answered", topology, "a released app");
          const key = server.stateDir.slice(server.stateDir.lastIndexOf("/") + 1);
          const launch = yield* launchWith(server, { key });
          assert.equal(launch.exitCode, 0, launch.stderr);
          assert.include(launch.stdout, `"serverKind":"${kind}"`);
          assert.isTrue(yield* isRunning(server.serverPid));
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live.each(Object.keys(takenPids) as Array<keyof typeof takenPids>)(
      "a newer app replaces only its own server with %s",
      (name) =>
        Effect.gen(function* () {
          const server = yield* recordTakenPid(name);
          const key = server.stateDir.slice(server.stateDir.lastIndexOf("/") + 1);
          const launch = yield* launchWith(server, {
            key,
            launcherId: "a".repeat(32),
            runnerChanged: true,
          });
          const { ours } = takenPids[name];
          assert.equal(launch.exitCode, 0, launch.stderr);
          assert.include(launch.stdout, `"serverKind":"${ours ? "managed" : "external"}"`);
          assert.equal(yield* isRunning(server.serverPid), !ours);
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live("waits for the home although another server that holds it has the recorded PID", () =>
      Effect.gen(function* () {
        const server = yield* recordServer("starting", "on its own");
        const { fs, port, serverPid, stateDir } = server;
        yield* fs.writeFileString(`${stateDir}/server-id`, `${serverPid} ${port}-2\n`);
        const key = stateDir.slice(stateDir.lastIndexOf("/") + 1);
        const launch = yield* launchWith(server, { key });
        assert.equal(launch.exitCode, 1);
        assert.include(launch.stderr, "no second server was started");
        assert.isTrue(yield* isRunning(serverPid));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live("stops its recorded server, and not the one it adopts in its place", () =>
      Effect.gen(function* () {
        const server = yield* recordServer("starting", "below a wrapper");
        const { fs, home, fakeServer } = server;
        const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const port = yield* freeLoopbackPort;
        const adopted = yield* realSpawner.spawn(
          ChildProcess.make(
            process.execPath,
            [
              fakeServer,
              "serve",
              "--host",
              "127.0.0.1",
              "--port",
              `${port}`,
              "--base-dir",
              `${home}/.t3`,
              "--launch-id",
              `${port}-1`,
            ],
            { env: { HOME: `${home}/elsewhere` }, extendEnv: true, detached: false },
          ),
        );
        yield* adopted.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead);
        const key = server.stateDir.slice(server.stateDir.lastIndexOf("/") + 1);
        const launch = yield* launchWith(server, { key });
        assert.equal(launch.exitCode, 0, launch.stderr);
        assert.include(launch.stdout, `"remotePort":${port},"serverKind":"external"`);
        assert.isTrue(yield* isRunning(Number(adopted.pid)));
        assert.isFalse(yield* isRunning(server.serverPid));
        assert.isFalse(yield* isRunning(server.recordedPid));
        assert.isFalse(yield* fs.exists(`${server.stateDir}/pid`));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live("does not kill a server that begins to upgrade as it is replaced", () =>
      Effect.gen(function* () {
        const server = yield* recordServer("out of time", "below a wrapper");
        const { fs, home, serverPid, stateDir } = server;
        yield* fs.writeFileString(`${home}/stubborn-${serverPid}`, "");
        yield* fs.writeFileString(`${home}/upgrades-${serverPid}`, `${stateDir}/server.log`);
        const key = stateDir.slice(stateDir.lastIndexOf("/") + 1);
        const launch = yield* launchWith(server, { key });
        assert.equal(launch.exitCode, 1);
        assert.isTrue(yield* isRunning(serverPid));
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live("an edited connection keeps the server it launched, whichever PID is on record", () =>
      Effect.gen(function* () {
        const server = yield* recordServer("answered late", "below a wrapper");
        const launcherId = "a".repeat(32);
        yield* server.fs.writeFileString(`${server.stateDir}/launcher`, `${launcherId}\n`);
        const launch = yield* launchWith(server, { key: "edited-state", launcherId });
        assert.equal(launch.exitCode, 0, launch.stderr);
        assert.include(launch.stdout, '"serverKind":"managed"');
        assert.equal(launch.pid, server.serverPid);
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.live("records a server whose host wrapper ends before it answers", () =>
      Effect.gen(function* () {
        const { fs, home, fakeServer, sshAsLocalShell, stateDir } =
          yield* prepare("an unrelated process");
        const wrapper = `${home}/wrapper.cjs`;
        yield* fs.writeFileString(`${home}/answer-delay-ms`, "1500");
        yield* fs.writeFileString(`${home}/server-pid`, "");
        yield* fs.writeFileString(
          wrapper,
          `require("node:child_process").spawn(process.execPath, [${JSON.stringify(fakeServer)}, ...process.argv.slice(2)], { stdio: "inherit", detached: true }).unref();`,
        );
        yield* SshTunnel.launchOrReuseRemoteServer(target, undefined, {
          nodeScriptPath: wrapper,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell));
        const serverPid = Number(yield* fs.readFileString(`${home}/server-pid`));
        yield* killAfterTest(serverPid);
        assert.equal(Number(yield* fs.readFileString(`${stateDir}/pid`)), serverPid);
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );
  });

  it.live("adopts a slow server started elsewhere instead of starting a second one", () =>
    Effect.gen(function* () {
      const { fs, home, fakeServer, sshAsLocalShell, stateDir } =
        yield* prepare("an unrelated process");
      const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      yield* fs.writeFileString(`${home}/answer-delay-ms`, "2500");
      const external = yield* realSpawner.spawn(
        ChildProcess.make("node", [fakeServer, "--port", "0", "--base-dir", `${home}/.t3`], {
          env: { HOME: home },
          extendEnv: true,
        }),
      );
      const externalPort = Number(
        Option.getOrThrow(
          yield* external.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead),
        ),
      );

      const result = yield* SshTunnel.launchOrReuseRemoteServer(target, undefined, {
        nodeScriptPath: fakeServer,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell));
      if (yield* fs.exists(`${stateDir}/pid`)) {
        yield* killAfterTest(Number(yield* fs.readFileString(`${stateDir}/pid`)));
      }
      assert.equal(result.remoteServerKind, "external");
      assert.equal(result.remotePort, externalPort);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live.each([
    { name: "a recorded host wrapper spawned", psWithoutPid: false },
    { name: "a recorded host wrapper spawned, where ps has no -p", psWithoutPid: true },
  ])("a reconnect keeps a server that $name", ({ psWithoutPid }) =>
    Effect.gen(function* () {
      const { fs, home, fakeServer, sshAsLocalShell, stateDir } =
        yield* prepare("an unrelated process");
      if (psWithoutPid) {
        yield* fs.makeDirectory(`${home}/bin`);
        yield* fs.writeFileString(`${home}/bin/ps`, "#!/bin/sh\nexit 1\n");
        yield* fs.chmod(`${home}/bin/ps`, 0o755);
      }
      const wrapper = `${home}/wrapper.cjs`;
      yield* fs.writeFileString(
        wrapper,
        `require("node:child_process").spawn(process.execPath, [${JSON.stringify(fakeServer)}, ...process.argv.slice(2)], { stdio: "inherit" });`,
      );
      const launch = SshTunnel.launchOrReuseRemoteServer(target, undefined, {
        nodeScriptPath: wrapper,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell));
      yield* launch;
      const serverPid = Number(yield* fs.readFileString(`${stateDir}/pid`));
      yield* killAfterTest(serverPid);
      const stat = yield* fs.readFileString(`/proc/${serverPid}/stat`);
      const wrapperPid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      yield* killAfterTest(wrapperPid);

      // A launch that gave up before the server published its record leaves the wrapper's PID here.
      yield* fs.writeFileString(`${stateDir}/pid`, `${wrapperPid}\n`);
      assert.equal((yield* launch).remoteServerKind, "managed");
      assert.equal(Number(yield* fs.readFileString(`${stateDir}/pid`)), serverPid);
      assert.isTrue(yield* isRunning(wrapperPid));
      assert.isTrue(yield* isRunning(serverPid));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live("adopts a running server bound to IPv6 loopback", () =>
    Effect.gen(function* () {
      const { home, fakeServer, sshAsLocalShell } = yield* prepare("an unrelated process");
      const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const external = yield* realSpawner.spawn(
        ChildProcess.make("node", [
          fakeServer,
          "--host",
          "::1",
          "--port",
          "0",
          "--base-dir",
          `${home}/.t3`,
        ]),
      );
      const externalPort = Number(
        Option.getOrThrow(
          yield* external.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead),
        ),
      );

      const result = yield* SshTunnel.launchOrReuseRemoteServer(target, undefined, {
        nodeScriptPath: fakeServer,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell));
      if (result.remoteServerKind === "managed") {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            try {
              process.kill(
                Number(
                  JSON.parse(
                    NodeFS.readFileSync(`${home}/.t3/userdata/server-runtime.json`, "utf8"),
                  ).pid,
                ),
                "SIGKILL",
              );
            } catch {}
          }),
        );
      }

      assert.equal(result.remoteServerKind, "external");
      assert.equal(result.remotePort, externalPort);
      assert.equal(result.remoteHost, "::1");
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live(
    "another desktop with the same connection details neither owns nor stops the server",
    () =>
      Effect.gen(function* () {
        const { fs, home, fakeServer, sshAsLocalShell, stateDir } =
          yield* prepare("an unrelated process");
        const launch = (launcherId: string) =>
          SshTunnel.launchOrReuseRemoteServer(
            target,
            undefined,
            { nodeScriptPath: fakeServer },
            launcherId,
          ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell));
        const runtimePid = fs
          .readFileString(`${home}/.t3/userdata/server-runtime.json`)
          .pipe(Effect.map((runtime) => Number(JSON.parse(runtime).pid)));

        assert.equal((yield* launch("a".repeat(32))).remoteServerKind, "managed");
        const serverPid = yield* runtimePid;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            try {
              process.kill(serverPid, "SIGKILL");
            } catch {}
          }),
        );

        const otherDesktop = yield* launch("b".repeat(32));
        assert.equal(
          yield* fs.readFileString(`${stateDir}/launcher`),
          `${"a".repeat(32)}\n`,
          "the second desktop recorded itself as the server's launcher",
        );
        assert.equal(otherDesktop.remoteServerKind, "external");

        const layer = Layer.mergeAll(
          NodeServices.layer,
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell),
          Layer.succeed(HttpClient.HttpClient, testHttpClient),
          Layer.succeed(NetService.NetService, testNetService),
          SshAuth.SshPasswordPrompt.disabledLayer,
          SshTunnel.SshEnvironmentManager.layer({
            resolveCliRunner: Effect.succeed(ARCHIVE),
            resolveLauncherId: Effect.succeed("b".repeat(32)),
          }),
        );
        yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
          manager.disconnectEnvironment(target),
        ).pipe(Effect.provide(layer));
        assert.isTrue(
          yield* isRunning(serverPid),
          "the second desktop's disconnect stopped the server the first desktop launched",
        );
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live.each(staleIds)("disconnecting does not signal %s named by the managed pid file", (kind) =>
    Effect.gen(function* () {
      const { fs, holder, sshAsLocalShell, staleId, stateDir } = yield* prepare(kind);
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(`${stateDir}/pid`, `${staleId}\n`);
      yield* fs.writeFileString(`${stateDir}/managed`, "managed\n");
      const layer = Layer.mergeAll(
        NodeServices.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell),
        Layer.succeed(HttpClient.HttpClient, testHttpClient),
        Layer.succeed(NetService.NetService, testNetService),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );

      yield* Effect.flatMap(SshTunnel.SshEnvironmentManager, (manager) =>
        manager.disconnectEnvironment(target),
      ).pipe(Effect.provide(layer));
      assert.isTrue(yield* isRunning(holder.pid), `disconnecting signalled ${kind}`);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});

// On macOS, Node can bind 127.0.0.1:<port> while another process (such as the
// desktop app with network access on) listens on *:<port>. Linux refuses that
// bind unless both sockets set SO_REUSEPORT, so on Linux the preload adds it to
// the picker's probe and the holder sets it too.

// Reuse decisions live in generated shell, so drive the real launch script in
// a temporary HOME. Each archive version gets a pre-installed fake runtime
// whose server writes the default runtime file the way `t3 serve` does.
describe("archive launch script", () => {
  const windowsHost = HostProcess.Platform.defaultValue() === "win32";
  const FAKE_T3 = `const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const [version, ...args] = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
const probe = (port) =>
  new Promise((resolve) => {
    http
      .get({ hostname: "127.0.0.1", port, path: "/", timeout: 1000 }, (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      })
      .once("error", () => resolve(false));
  });
const canBind = (port) =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
(async () => {
  if (args[0] === "--version") return console.log(version);
  if (args[0] === "serve") {
    const crash = path.join(process.env.HOME, "crash-on-start");
    if (fs.existsSync(crash)) {
      fs.writeSync(1, "crashed on start\\n");
      fs.unlinkSync(crash);
      process.kill(process.pid, "SIGKILL");
      return;
    }
    if (fs.existsSync(path.join(process.env.HOME, "ignore-sigterm"))) process.on("SIGTERM", () => {});
    const server = http.createServer((_request, response) => response.end("ok"));
    server.listen(Number(flag("--port")), "127.0.0.1", () => {
      const port = server.address().port;
      const userdata = path.join(flag("--base-dir"), "userdata");
      fs.mkdirSync(userdata, { recursive: true });
      fs.writeFileSync(
        path.join(userdata, "server-runtime.json"),
        JSON.stringify({
          version: 1,
          pid: process.pid,
          port,
          origin: "http://127.0.0.1:" + port,
          startedAt: new Date().toISOString(),
          serverVersion: version,
        }),
      );
    });
    return;
  }
  const [helper, a, b, c] = args.slice(1);
  if (helper === "pick-port") {
    const start = Number(fs.existsSync(a) ? fs.readFileSync(a, "utf8") : b);
    for (let port = start; port < start + Number(c); port += 1) {
      if (await canBind(port)) return process.stdout.write(String(port));
    }
  } else if (helper === "wait-ready") {
    const timeout = path.join(process.env.HOME, "migration-timeouts");
    if (fs.existsSync(timeout)) {
      const log = path.join(process.env.HOME, ".t3/ssh-launch/test-state/server.log");
      fs.appendFileSync(log, "${DATABASE_MIGRATION_PROGRESS_MESSAGE} (4 of 14, long step)\\n");
      const remaining = Number(fs.readFileSync(timeout, "utf8")) - 1;
      if (remaining > 0) fs.writeFileSync(timeout, String(remaining));
      else fs.unlinkSync(timeout);
      process.exitCode = 2;
      return;
    }
    const unanswered = path.join(process.env.HOME, "unanswered-waits");
    if (fs.existsSync(unanswered)) {
      const [status, remaining] = fs.readFileSync(unanswered, "utf8").split(" ").map(Number);
      // Status 1 stands for a server that listens, so its launch has to see it do so.
      while (status === 1 && !(await probe(Number(a)))) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      // A server that exits during the wait: one named here, or a new one that crashes.
      const stop = path.join(process.env.HOME, "stop-during-wait");
      if (fs.existsSync(stop)) {
        process.kill(Number(fs.readFileSync(stop, "utf8")), "SIGKILL");
        fs.unlinkSync(stop);
      }
      while (fs.existsSync(path.join(process.env.HOME, "crash-on-start"))) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      if (remaining > 1) fs.writeFileSync(unanswered, status + " " + (remaining - 1));
      else fs.unlinkSync(unanswered);
      process.exitCode = status;
      return;
    }
    const deadline = Date.now() + Number(b);
    while (Date.now() < deadline) {
      if (await probe(Number(a))) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } else if (helper === "runtime-port") {
    try {
      const runtime = JSON.parse(fs.readFileSync(a, "utf8"));
      process.kill(runtime.pid, 0);
      return process.stdout.write(runtime.pid + " " + runtime.port);
    } catch {}
  } else if (helper === "newer-version") {
    if (a !== "-" && a.localeCompare(version, "en", { numeric: true }) > 0) return;
  } else if (helper === "keep-server") {
    try {
      const runtime = JSON.parse(fs.readFileSync(a, "utf8"));
      const order = runtime.serverVersion.localeCompare(version, "en", { numeric: true });
      if (String(runtime.pid) === b && order >= 0) return;
    } catch {}
  }
  process.exitCode = 1;
})();
`;

  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  const runScript = (home: string, args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      // Effect kills a detached command's process group on nonzero exit. A failed SSH
      // command cannot signal the server on the other machine.
      const child = yield* spawner.spawn(
        ChildProcess.make("sh", args, { env: { HOME: home }, detached: false }),
      );
      const collect = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
        stream.pipe(Stream.decodeText(), Stream.mkString);
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [collect(child.stdout), collect(child.stderr), child.exitCode.pipe(Effect.map(Number))],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr, exitCode };
    });

  // Installs a fake runtime per version so the runner never downloads. The
  // seeded remembered port keeps the test off the default 3773, which a live
  // T3 on this machine may own.
  const prepareLaunch = (versions: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-archive-launch-" });
      const home = `${root}/home`;
      const stateDir = `${home}/.t3/ssh-launch/test-state`;
      const fakeT3 = `${root}/fake-t3.cjs`;
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(`${stateDir}/port`, `${yield* freeLoopbackPort}\n`);
      yield* fs.writeFileString(fakeT3, FAKE_T3);
      for (const version of versions) {
        const runtimeDir = `${home}/.t3/runtime/versions/${version}`;
        yield* fs.makeDirectory(runtimeDir, { recursive: true });
        // The runner gets only HOME, so `node` would resolve on sh's default PATH, which may not have it.
        yield* fs.writeFileString(
          `${runtimeDir}/t3`,
          `#!/bin/sh\nexec '${process.execPath}' '${fakeT3}' '${version}' "$@"\n`,
        );
        yield* fs.chmod(`${runtimeDir}/t3`, 0o755);
        yield* fs.writeFileString(`${runtimeDir}/.install-complete`, `${version}\n`);
      }
      const readServerId = fs.readFileString(`${stateDir}/server-id`);
      const readManagedPid = fs
        .readFileString(`${stateDir}/pid`)
        .pipe(Effect.map((pid) => Number(pid.trim())));
      const readServerVersion = fs
        .readFileString(`${home}/.t3/userdata/server-runtime.json`)
        .pipe(Effect.map((raw) => (JSON.parse(raw) as { serverVersion: string }).serverVersion));
      // Launched servers outlive the script, so stop each PID it recorded.
      const launchedPids = new Set<number>();
      yield* Effect.addFinalizer(() =>
        readManagedPid.pipe(
          Effect.map((pid) => [...launchedPids, pid]),
          Effect.orElseSucceed(() => [...launchedPids]),
          Effect.map((pids) => {
            // The managed PID is usually also in launchedPids, and it can exit between checks.
            for (const pid of new Set(pids)) {
              try {
                process.kill(pid, "SIGKILL");
              } catch {}
            }
          }),
        ),
      );
      const tryConnect = (
        archiveVersion: string,
        key = "test-state",
        edit = (script: string) => script,
      ) =>
        Effect.gen(function* () {
          const launch = `${root}/launch-${archiveVersion}.sh`;
          yield* fs.writeFileString(
            launch,
            edit(SshTunnel.buildRemoteLaunchScript({ archiveVersion })),
          );
          return yield* runScript(home, [launch, key]);
        });
      const connect = (archiveVersion: string, key = "test-state") =>
        Effect.gen(function* () {
          const result = yield* tryConnect(archiveVersion, key);
          assert.equal(result.exitCode, 0, result.stderr);
          const pid = Number(yield* fs.readFileString(`${home}/.t3/ssh-launch/${key}/pid`));
          launchedPids.add(pid);
          return pid;
        });
      const timeoutDuringMigration = (waits: number) =>
        fs.writeFileString(`${home}/migration-timeouts`, String(waits));
      const missWaits = (status: number, waits: number) =>
        fs.writeFileString(`${home}/unanswered-waits`, `${status} ${waits}`);
      const crashOnStart = fs.writeFileString(`${home}/crash-on-start`, "");
      const stopDuringWait = (pid: number) =>
        fs.writeFileString(`${home}/stop-during-wait`, String(pid));
      const forgetRuntimeRecord = fs.remove(`${home}/.t3/userdata/server-runtime.json`);
      const hasManagedRecord = fs.exists(`${stateDir}/pid`);
      const ignoreSigterm = fs.writeFileString(`${home}/ignore-sigterm`, "");
      // Moves the recorded start back, as if the server had been starting for that long.
      const startedSecondsAgo = (seconds: number) =>
        fs.readFileString(`${stateDir}/starting`).pipe(
          Effect.map((start) => start.trim().split(" ")),
          Effect.flatMap(([pid, version, startedAt, ...state]) =>
            fs.writeFileString(
              `${stateDir}/starting`,
              startedAt === undefined
                ? [pid, version].join(" ")
                : [pid, version, Number(startedAt) - seconds, ...state].join(" "),
            ),
          ),
        );
      // A server whose first launch gave it both waits in vain, and which never answers.
      const hangOnStart = (archiveVersion: string) =>
        Effect.gen(function* () {
          yield* missWaits(1, 2);
          assert.equal((yield* tryConnect(archiveVersion)).exitCode, 1);
          yield* forgetRuntimeRecord;
          const pid = yield* readManagedPid;
          yield* killAfterTest(pid);
          return pid;
        });
      // A live server under another connection to the host, which has been starting only briefly.
      const recordStartingServer = (key: string) =>
        Effect.gen(function* () {
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const port = yield* freeLoopbackPort;
          const server = yield* spawner.spawn(
            ChildProcess.make(
              process.execPath,
              [
                fakeT3,
                "0.1.6",
                "serve",
                "--host",
                "127.0.0.1",
                "--port",
                `${port}`,
                "--base-dir",
                `${root}/${key}`,
                "--launch-id",
                `${port}-1`,
              ],
              { env: { HOME: home }, extendEnv: true },
            ),
          );
          const dir = `${home}/.t3/ssh-launch/${key}`;
          yield* fs.makeDirectory(dir, { recursive: true });
          yield* fs.writeFileString(`${dir}/managed`, "managed\n");
          yield* fs.writeFileString(`${dir}/pid`, `${server.pid}\n`);
          yield* fs.writeFileString(`${dir}/port`, `${port}\n`);
          yield* fs.writeFileString(`${dir}/server-id`, `${server.pid} ${port}-1\n`);
          yield* fs.writeFileString(`${dir}/starting`, `${server.pid} 0.1.6 0\n`);
          return { pid: Number(server.pid), start: fs.readFileString(`${dir}/starting`) };
        });
      return {
        recordStartingServer,
        crashOnStart,
        stopDuringWait,
        forgetRuntimeRecord,
        hasManagedRecord,
        ignoreSigterm,
        startedSecondsAgo,
        hangOnStart,
        tryConnect,
        connect,
        readManagedPid,
        readServerId,
        readServerVersion,
        timeoutDuringMigration,
        missWaits,
      };
    });

  it.live.skipIf(windowsHost)(
    "a reconnect from an older client keeps a newer managed server running",
    () =>
      Effect.gen(function* () {
        const { connect, readServerVersion } = yield* prepareLaunch(["0.1.5", "0.1.6"]);
        const newerPid = yield* connect("0.1.6");
        assert.equal(yield* readServerVersion, "0.1.6");

        const pidAfterOlderClient = yield* connect("0.1.5");
        assert.isTrue(
          isAlive(newerPid),
          "the 0.1.6 managed server was killed by a 0.1.5 reconnect",
        );
        assert.equal(pidAfterOlderClient, newerPid);
        assert.equal(yield* readServerVersion, "0.1.6");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live.skipIf(windowsHost)("a newer client waits for the replacement server to migrate", () =>
    Effect.gen(function* () {
      const launch = yield* prepareLaunch(["0.1.5", "0.1.6"]);
      const olderPid = yield* launch.connect("0.1.5");

      yield* launch.timeoutDuringMigration(1);
      const newerPid = yield* launch.connect("0.1.6");
      assert.notEqual(newerPid, olderPid);
      assert.isFalse(isAlive(olderPid));
      assert.equal(yield* launch.readServerVersion, "0.1.6");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live.skipIf(windowsHost)(
    "reconnects to the same server after migration outlasts both waits",
    () =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.6"]);
        yield* launch.timeoutDuringMigration(2);
        const result = yield* launch.tryConnect("0.1.6");
        assert.equal(result.exitCode, 1);
        assert.include(result.stderr, "still upgrading");

        const pid = yield* launch.readManagedPid;
        assert.isTrue(isAlive(pid));
        assert.equal(yield* launch.connect("0.1.6"), pid);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  describe.skipIf(windowsHost)("a new server that misses its checks", () => {
    it.live.each([
      { name: "answers no check in time", status: 1, waits: 2 },
      { name: "does not listen in time", status: 2, waits: 1 },
    ])("leaves a new server that $name running for the next launch", ({ status, waits }) =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.6"]);
        yield* launch.missWaits(status, waits);
        const result = yield* launch.tryConnect("0.1.6");
        assert.equal(result.exitCode, 1);

        const pid = yield* launch.readManagedPid;
        assert.isTrue(isAlive(pid));
        assert.include(result.stderr, `PID ${pid}`);
        assert.equal(yield* launch.connect("0.1.6"), pid);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.live.each([
      { name: "the same connection", key: "test-state" },
      { name: "another connection to the host", key: "other-state" },
    ])("replaces one that never answers when $name launches again", ({ key }) =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.6"]);
        const hung = yield* launch.hangOnStart("0.1.6");
        yield* launch.startedSecondsAgo(120);
        yield* launch.missWaits(1, 1);
        const replacement = yield* launch.connect("0.1.6", key);
        assert.notEqual(replacement, hung);
        assert.isFalse(isAlive(hung));
        assert.isTrue(isAlive(replacement));
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.live("a newer client replaces one that ignores SIGTERM, and never runs both", () =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.5", "0.1.6"]);
        yield* launch.ignoreSigterm;
        const hung = yield* launch.hangOnStart("0.1.5");
        yield* launch.startedSecondsAgo(120);
        const replacement = yield* launch.connect("0.1.6");
        assert.isFalse(isAlive(hung));
        assert.notEqual(replacement, hung);
        assert.equal(yield* launch.readServerVersion, "0.1.6");
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.live.each(["test-state", "other-state"])(
      "an older client connecting as %s does not replace a newer one",
      (key) =>
        Effect.gen(function* () {
          const launch = yield* prepareLaunch(["0.1.5", "0.1.6"]);
          const newer = yield* launch.hangOnStart("0.1.6");
          yield* launch.startedSecondsAgo(4_000);
          yield* launch.missWaits(1, 1);
          const result = yield* launch.tryConnect("0.1.5", key);
          assert.equal(result.exitCode, 1);
          assert.isTrue(isAlive(newer));
          assert.include(result.stderr, `PID ${newer}`);
          assert.include(result.stderr, "newer");
        }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.live("gives the server after a replaced one longer to start", () =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.6"]);
        const first = yield* launch.hangOnStart("0.1.6");
        yield* launch.startedSecondsAgo(120);
        // One wait for the hung server, then both for its replacement.
        yield* launch.missWaits(1, 3);
        assert.equal((yield* launch.tryConnect("0.1.6")).exitCode, 1);
        assert.isFalse(isAlive(first));
        yield* launch.forgetRuntimeRecord;
        const second = yield* launch.readManagedPid;
        yield* killAfterTest(second);

        yield* launch.startedSecondsAgo(180);
        yield* launch.missWaits(1, 1);
        assert.equal((yield* launch.tryConnect("0.1.6")).exitCode, 1);
        assert.isTrue(isAlive(second), "the replacement got no longer than the first server");
        assert.equal(yield* launch.connect("0.1.6"), second);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.live("replaces one on a host whose process list cannot be read", () =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.6"]);
        yield* launch.ignoreSigterm;
        const hung = yield* launch.hangOnStart("0.1.6");
        yield* launch.startedSecondsAgo(120);
        yield* launch.missWaits(1, 1);
        const result = yield* launch.tryConnect("0.1.6", "test-state", (script) =>
          script.replace("set -eu\n", () => "set -eu\nawk() { return 127; }\n"),
        );
        assert.equal(result.exitCode, 0, result.stderr);
        assert.isFalse(isAlive(hung), "a second server was started beside the hung one");
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.live("does not count a brief wait for a second one as its whole time to start", () =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.6"]);
        yield* launch.hangOnStart("0.1.6");
        yield* launch.startedSecondsAgo(120);
        const second = yield* launch.recordStartingServer("z-state");
        const before = yield* second.start;
        // The whole wait goes to the first one, which is replaced, and a brief one to the second.
        yield* launch.missWaits(1, 2);
        const result = yield* launch.tryConnect("0.1.6", "another-state");
        assert.equal(result.exitCode, 1);
        assert.include(result.stderr, `PID ${second.pid}`);
        assert.isTrue(isAlive(second.pid));
        assert.equal(yield* second.start, before);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.live("does not hold a new version to the time its predecessor needed", () =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.5", "0.1.6"]);
        const hangAgain = (archiveVersion: string, waits: number) =>
          Effect.gen(function* () {
            yield* launch.missWaits(1, waits);
            assert.equal((yield* launch.tryConnect(archiveVersion)).exitCode, 1);
            yield* launch.forgetRuntimeRecord;
            const pid = yield* launch.readManagedPid;
            yield* killAfterTest(pid);
            return pid;
          });
        yield* launch.hangOnStart("0.1.5");
        yield* launch.startedSecondsAgo(120);
        // This replacement doubles the time for the next 0.1.5.
        yield* hangAgain("0.1.5", 3);
        const newer = yield* hangAgain("0.1.6", 2);
        yield* launch.startedSecondsAgo(120);
        yield* launch.missWaits(1, 1);
        assert.notEqual(yield* launch.connect("0.1.6"), newer);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.live("records one whose launch is stopped as soon as it has spawned it", () =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.6"]);
        const result = yield* launch.tryConnect("0.1.6", "test-state", (script) => {
          const spawned = 'REMOTE_PID="$!"\n';
          assert.include(script, spawned);
          return script.replace(spawned, () => `${spawned}kill -TERM $$\n`);
        });
        assert.equal(result.exitCode, 1);
        assert.isTrue(yield* launch.hasManagedRecord);
        assert.isTrue(isAlive(yield* launch.readManagedPid));
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.live.each([
      { last: "PID", at: '"$REMOTE_PID" >"$PID_FILE"\n  printf \'%s %s\\n\'' },
      { last: "ID", at: '"$REMOTE_PID" "$SERVER_ID" >"$STATE_DIR/server-id"\n' },
    ])("records one, with its ID, whose launch is killed once it has written the $last", ({ at }) =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.6"]);
        const written = at.slice(0, at.indexOf("\n") + 1);
        const killed = yield* launch
          .tryConnect("0.1.6", "test-state", (script) => {
            assert.include(script, at);
            return script.replace(at, () => `${written}kill -9 $$\n${at.slice(written.length)}`);
          })
          .pipe(Effect.flip);
        assert.include(String(killed.cause), "SIGKILL");
        const pid = yield* launch.readManagedPid;
        assert.isTrue(isAlive(pid));
        assert.equal(yield* launch.connect("0.1.6"), pid);
        assert.match(yield* launch.readServerId, new RegExp(`^${pid} \\d+-\\d+\\n$`, "u"));
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.live("keeps one that answered once, however long it is silent later", () =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.6"]);
        const pid = yield* launch.connect("0.1.6");
        yield* launch.forgetRuntimeRecord;
        yield* launch.missWaits(1, 4);
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const result = yield* launch.tryConnect("0.1.6");
          assert.equal(result.exitCode, 1);
          assert.include(result.stderr, `PID ${pid}`);
          assert.isTrue(isAlive(pid));
        }
        assert.equal(yield* launch.connect("0.1.6"), pid);
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.live("forgets one that exited, so the next launch starts another", () =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.6"]);
        yield* launch.crashOnStart;
        yield* launch.missWaits(2, 1);
        const result = yield* launch.tryConnect("0.1.6");
        assert.equal(result.exitCode, 1);
        assert.include(result.stderr, "crashed on start");
        assert.notInclude(result.stderr, "left running");
        assert.isFalse(yield* launch.hasManagedRecord);
        assert.isTrue(isAlive(yield* launch.connect("0.1.6")));
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.live("replaces one that exits while a later launch waits for it", () =>
      Effect.gen(function* () {
        const launch = yield* prepareLaunch(["0.1.6"]);
        const first = yield* launch.connect("0.1.6");
        // Without its record it is a server that has not finished starting.
        yield* launch.forgetRuntimeRecord;
        yield* launch.missWaits(1, 1);
        yield* launch.stopDuringWait(first);
        const second = yield* launch.connect("0.1.6");
        assert.notEqual(second, first);
        assert.isTrue(isAlive(second));
      }).pipe(Effect.provide(NodeServices.layer)),
    );
  });
});

describe("SSH launch during desktop update", () => {
  it.effect("archive launcher reuses the replacement without host Node", () =>
    Effect.gen(function* () {
      const script = yield* captureLauncherFor({ archiveVersion: "1.2.3" });
      const result = runLauncher(script, {
        archive: true,
        marker: { startedAt: 0, expiresAt: 60_000 },
        readyAt: 2_000,
      });
      assert.deepEqual(result.output, { remotePort: 4888, serverKind: "external" });
      assert.equal(result.now, 2_000);
      assert.isFalse(result.events.some((event) => event.startsWith("start ")));
    }),
  );

  it.effect("reuses a recorded managed server without runtime metadata or an update wait", () =>
    Effect.gen(function* () {
      const result = runLauncher(yield* captureLauncher, {
        marker: { startedAt: 0, expiresAt: 60_000 },
        recordedKind: "managed",
      });
      assert.deepEqual(result.output, { remotePort: 5999, serverKind: "managed" });
      assert.equal(result.now, 0);
      assert.isFalse(result.events.some((event) => event.startsWith("kill ")));
      assert.isFalse(result.events.some((event) => event.startsWith("start ")));
    }),
  );

  it.effect("probes a managed server its runtime record names only once on reconnect", () =>
    Effect.gen(function* () {
      const result = runLauncher(yield* captureLauncher, {
        recordedKind: "managed",
        initialPort: 5999,
      });
      assert.deepEqual(result.output, { remotePort: 5999, serverKind: "managed" });
      assert.lengthOf(
        result.events.filter((event) => event.startsWith("probe ")),
        1,
      );
    }),
  );

  it.effect(
    "starts a server instead of adopting a recorded external port nothing vouches for",
    () =>
      Effect.gen(function* () {
        // No runtime record names the port, so whatever answers there may be another account's.
        const result = runLauncher(yield* captureLauncher, { recordedKind: "external" });
        assert.deepEqual(result.output, { remotePort: 5999, serverKind: "managed" });
        assert.isTrue(result.events.some((event) => event.startsWith("start ")));
      }),
  );

  it.effect.each([
    ["exited but unreaped", { stat: "Z" }],
    // Root can signal any account's process, so kill -0 alone proves nothing there.
    ["run by another account", { uid: 4_242_424 }],
  ] as const)(
    "starts a server instead of trusting a runtime record whose server is %s",
    ([, recordedServer]) =>
      Effect.gen(function* () {
        const result = runLauncher(yield* captureLauncher, {
          recordedKind: "external",
          initialPort: 5999,
          recordedServer,
        });
        assert.deepEqual(result.output, { remotePort: 5999, serverKind: "managed" });
        assert.isTrue(result.events.some((event) => event.startsWith("start ")));
      }),
  );

  // Root passes kill -0 for any PID, so a recycled PID with a matching command line is not enough.
  // A setuid program another account started keeps that account as its real uid.
  it.effect.each([
    ["runs", { uid: 4_242_424 }],
    ["started through a setuid program", { ruid: 4_242_424 }],
  ] as const)(
    "starts a server instead of trusting a managed record whose PID another account %s",
    ([, recordedServer]) =>
      Effect.gen(function* () {
        const result = runLauncher(yield* captureLauncher, {
          recordedKind: "managed",
          recordedServer,
        });
        assert.deepEqual(result.output, { remotePort: 5999, serverKind: "managed" });
        assert.isTrue(result.events.some((event) => event.startsWith("start ")));
      }),
  );

  it.effect.skipIf(!NodeFS.existsSync("/proc/self/status"))(
    "checks a runtime record's server through /proc where ps has no -p",
    () =>
      Effect.gen(function* () {
        const result = runLauncher(yield* captureLauncher, {
          recordedKind: "external",
          initialPort: 5999,
          psWithoutPid: true,
        });
        assert.deepEqual(result.output, { remotePort: 5999, serverKind: "external" });
        assert.isFalse(result.events.some((event) => event.startsWith("start ")));
      }),
  );

  it.effect("keeps a recorded external port while the runtime record names it", () =>
    Effect.gen(function* () {
      const result = runLauncher(yield* captureLauncher, {
        recordedKind: "external",
        initialPort: 5999,
      });
      assert.deepEqual(result.output, { remotePort: 5999, serverKind: "external" });
      assert.isFalse(result.events.some((event) => event.startsWith("start ")));
    }),
  );

  it.effect("does not contend for the launch lock while the SSH script is incomplete", () =>
    Effect.gen(function* () {
      const script = yield* captureLauncher;
      // Stop inside the last conditional so even an incremental shell reports a syntax error.
      const end = script.lastIndexOf("\nfi\n");
      assert.isAbove(end, 0);
      const result = runLauncher(script.slice(0, end), {
        launchLocks: { lock: `${process.pid}\n`, releaseAt: 1_000 },
        allowFailure: true,
      });
      assert.equal(result.now, 0);
      assert.notEqual(result.status, 0);
    }),
  );

  it.effect("exits after reporting readiness without reading another command from SSH", () =>
    Effect.gen(function* () {
      // A sentinel after the script makes an extra read fail without a wall-clock timeout.
      const result = runLauncher(`${yield* captureLauncher}\nexit 86\n`, { allowFailure: true });
      assert.equal(result.status, 0);
      assert.deepEqual(result.output, { remotePort: 5999, serverKind: "managed" });
    }),
  );

  it.effect("recovers once a full disk that broke the launch lock's owner writes frees up", () =>
    Effect.gen(function* () {
      const result = runLauncher(yield* captureLauncher, {
        lockWritesFailUntil: 5_000,
        allowFailure: true,
      });
      assert.equal(result.stderr, "");
      assert.deepEqual(result.output, { remotePort: 5999, serverKind: "managed" });
    }),
  );

  // The claim names a boot and PID namespace, which only Linux exposes.
  const noMachineId = !NodeFS.existsSync("/proc/self/ns/pid");
  const bothLaunchers = Effect.gen(function* () {
    return [
      { archive: false, script: yield* captureLauncher },
      { archive: true, script: yield* captureLauncherFor({ archiveVersion: "1.2.3" }) },
    ];
  });

  it.effect("names the process that holds the home without answering", () =>
    Effect.gen(function* () {
      const result = runLauncher(yield* captureLauncher, {
        serviceServing: true,
        allowFailure: true,
      });
      assert.equal(result.status, 1);
      assert.include(result.stderr, `(PID ${process.pid})`);
    }),
  );

  it.effect.skipIf(noMachineId)(
    "names the other machine whose server holds a shared home instead of waiting",
    () =>
      Effect.gen(function* () {
        for (const { archive, script } of yield* bothLaunchers) {
          const result = runLauncher(script, {
            archive,
            serverOwner: { machine: "another-boot-pid1@host-a.sqlite", held: true },
            allowFailure: true,
          });
          assert.equal(result.status, 1);
          assert.include(result.stderr, "runs on host-a, which shares this home directory");
          assert.equal(result.now, 0);
          assert.isFalse(result.events.some((event) => event.startsWith("start ")));
        }
      }),
  );

  it.effect.skipIf(noMachineId)(
    "waits for a local server beside the claim a crashed machine left in a shared home",
    () =>
      Effect.gen(function* () {
        for (const { archive, script } of yield* bothLaunchers) {
          const result = runLauncher(script, {
            archive,
            serverOwner: { machine: "another-boot-pid1@host-a.sqlite", held: false },
            readyAt: 3_000,
          });
          assert.deepEqual(result.output, { remotePort: 4888, serverKind: "external" });
          assert.equal(result.now, 3_000);
        }
      }),
  );

  it.effect.skipIf(noMachineId)(
    "waits for this machine's server when it claimed the home under an earlier hostname",
    () =>
      Effect.gen(function* () {
        const machine =
          `${NodeFS.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}-${NodeFS.readlinkSync("/proc/self/ns/pid")}`.replace(
            /[^a-z0-9-]/gi,
            "",
          );
        for (const { archive, script } of yield* bothLaunchers) {
          const result = runLauncher(script, {
            archive,
            serverOwner: { machine: `${machine}@earlier-name.sqlite`, held: true },
            readyAt: 3_000,
          });
          assert.deepEqual(result.output, { remotePort: 4888, serverKind: "external" });
          assert.equal(result.now, 3_000);
        }
      }),
  );

  it.effect("starts immediately without a marker", () =>
    Effect.gen(function* () {
      const result = runLauncher(yield* captureLauncher, {});
      assert.deepEqual(result.output, { remotePort: 5999, serverKind: "managed" });
      assert.equal(result.now, 0);
      assert.equal(result.events.filter((event) => event.startsWith("start ")).length, 1);
      assert.equal(result.events.filter((event) => event.startsWith("marker ")).length, 1);
      assert.equal(result.events.filter((event) => event.startsWith("runtime ")).length, 1);
    }),
  );

  it.effect.each([
    ["dead owner", "99999999\n", 0],
    ["empty file", "", 4_000],
  ] as const)(
    "launches without deleting an abandoned recovery lock (%s)",
    ([, breakLock, expectedNow]) =>
      Effect.gen(function* () {
        const result = runLauncher(yield* captureLauncher, {
          launchLocks: { lock: "99999999\n", breakLock },
        });
        assert.deepEqual(result.output, { remotePort: 5999, serverKind: "managed" });
        assert.equal(result.now, expectedNow);
        assert.isTrue(result.breakLockExists);
      }),
  );

  it.effect("waits for a live recovery lock instead of failing fast", () =>
    Effect.gen(function* () {
      const result = runLauncher(yield* captureLauncher, {
        launchLocks: { lock: "99999999\n", breakLock: `${process.pid}\n`, releaseAt: 2_000 },
      });
      assert.equal(result.now, 2_000);
      assert.deepEqual(result.output, { remotePort: 5999, serverKind: "managed" });
    }),
  );
});

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("remote stop script", () => {
  // In a container whose PID 1 never reaps orphans (`sshd && exec sleep infinity`),
  // a stopped server stays a zombie, and kill -0 still accepts its PID.
  it.live("disconnecting stops a managed server whose exit is never reaped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-stop-zombie-" });
      const home = `${root}/home`;
      const target = { alias: "devbox", hostname: "devbox", username: null, port: null } as const;
      const stateDir = `${home}/.t3/ssh-launch/${yield* remoteStateKey(target)}`;
      yield* fs.makeDirectory(stateDir, { recursive: true });
      // The shell starts the server, then becomes a sleep that never waits for it.
      const parent = yield* realSpawner.spawn(
        ChildProcess.make("/bin/sh", [
          "-c",
          `"$0" -e 'setInterval(() => {}, 1000)' serve --host 127.0.0.1 --port 5999 --base-dir "$1" & echo $!; exec sleep 30`,
          process.execPath,
          `${home}/.t3`,
        ]),
      );
      const serverPid = Number(
        Option.getOrThrow(
          yield* parent.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead),
        ),
      );
      yield* fs.writeFileString(`${stateDir}/pid`, `${serverPid}\n`);
      yield* fs.writeFileString(`${stateDir}/port`, "5999\n");
      yield* fs.writeFileString(`${stateDir}/managed`, "managed\n");
      const sshAsLocalShell = ChildProcessSpawner.make((command) => {
        if (command._tag !== "StandardCommand" || command.command !== "ssh") {
          return realSpawner.spawn(command);
        }
        if (command.args.includes("-G")) return Effect.succeed(makeSuccessfulProcess(""));
        const [remote = "sh", ...remoteArgs] = command.args.slice(command.args.indexOf("--") + 2);
        return realSpawner.spawn(
          ChildProcess.make(remote as string, remoteArgs, {
            ...command.options,
            env: { PATH: `${home}/bin:${process.env.PATH ?? ""}`, HOME: home },
            extendEnv: false,
          }),
        );
      });
      const layer = Layer.mergeAll(
        NodeServices.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, sshAsLocalShell),
        Layer.succeed(HttpClient.HttpClient, testHttpClient),
        Layer.succeed(NetService.NetService, testNetService),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );

      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        yield* manager.disconnectEnvironment(target, { keepServer: true });
        assert.isTrue(yield* fs.exists(`${stateDir}/pid`), "closing the tunnel stopped the server");
        yield* manager.disconnectEnvironment(target);
      }).pipe(Effect.provide(layer));
      assert.isFalse(yield* fs.exists(`${stateDir}/pid`), "the stopped server is still on record");
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
