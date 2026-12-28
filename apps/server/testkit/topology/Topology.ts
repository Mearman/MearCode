import * as NodeOS from "node:os";
import * as NodeProcess from "node:process";

import { AuthGrantScope, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makeLink, type Link } from "./Link.ts";
import { dropNewestCommits, holdCheckpoints } from "./PowerLoss.ts";
import { SKIP_SIGNAL, TIME_SKIPPED } from "./skippableTime.ts";

/** What a client may hold that only looks. */
export const READ_ONLY_SCOPES = AuthGrantScope.literals.filter((scope) => scope.endsWith(":read"));

/** Drivers a server falls back to for generated text. All are off, so no test reaches a model. */
const REAL_PROVIDERS = [
  "codex",
  "claudeAgent",
  "cursor",
  "muse",
  "pi",
  "opencode",
  "githubCopilot",
  "antigravity",
];
const REPLAY_MODEL = { instanceId: "devReplay", model: "showcase" };
/** A dev URL makes a server register the replay agent. Nothing has to answer at it. */
const DEV_URL = "http://127.0.0.1:9";
const DATABASE = "statev2.sqlite";
const DATABASE_FILES = [DATABASE, `${DATABASE}-wal`, `${DATABASE}-shm`];
const LOG_TAIL_CHARACTERS = 4_000;

export class NotTemporaryError extends Schema.TaggedError<NotTemporaryError>()(
  "NotTemporaryError",
  { directory: Schema.String, temporaryRoot: Schema.String },
) {
  override get message(): string {
    return `Refusing to start: ${this.directory} is not inside ${this.temporaryRoot}.`;
  }
}

export class EnvironmentProcessError extends Schema.TaggedError<EnvironmentProcessError>()(
  "EnvironmentProcessError",
  { environment: Schema.String, problem: Schema.String, output: Schema.optional(Schema.String) },
) {
  override get message(): string {
    return `Environment ${this.environment} ${this.problem}.${this.output ? `\n${this.output}` : ""}`;
  }
}

export interface EnvironmentOptions {
  /** What it is called on every device. Without it, its key in `make`. */
  readonly label?: string;
  /**
   * Holds the server's data and its home folder. It has to be inside the system's temporary folder,
   * and so does whatever the links in it lead to.
   */
  readonly baseDir?: string;
  /**
   * Keeps the server starting: it listens, reads nothing from its keybindings and never gets to
   * take commands until `releaseStartup`. POSIX only.
   */
  readonly holdStartup?: boolean;
  /** Lets `skipTime` move the server's clock and timers on. POSIX only, and a `program` has to be Node. */
  readonly skippableTime?: boolean;
  /** The command that is `t3`, for a build other than this checkout. */
  readonly program?: readonly [command: string, ...args: ReadonlyArray<string>];
  /** Serves its web client, which a dev URL replaces. It then registers no replay agent. */
  readonly servesClient?: boolean;
  /** Added to the settings the server starts with. */
  readonly settings?: Readonly<Record<string, unknown>> & {
    readonly providerInstances?: Readonly<Record<string, unknown>>;
  };
  /** Its `T3CODE_FEATURE_FLAGS`. Every flag is off without it. */
  readonly featureFlags?: string;
  /** Writes each thing a provider reports in a transaction of its own, so `losePower` can end between any two. */
  readonly separateProviderCommits?: boolean;
  /** A PEM file of certificates that it trusts besides the usual ones. */
  readonly trustedCertificates?: string;
  /** Fails a start that takes longer. Without it a start waits as long as its caller does. */
  readonly startLimit?: Duration.Duration;
  /** Builds T3 Connect in, with its relay at this `https:` URL. Without it there is no T3 Connect. */
  readonly relayUrl?: string;
}

/** A copy of an environment's database at one moment. */
export interface DatabaseBackup {
  readonly directory: string;
}

const encodeSettings = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/** The real path of `directory`, which need not exist, or a refusal if it is not temporary. */
const requireTemporary = Effect.fn("Topology.requireTemporary")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const temporaryRoot = yield* fs.realPath(NodeOS.tmpdir());
  const missing: Array<string> = [];
  let existing = path.resolve(directory);
  while (!(yield* fs.exists(existing))) {
    const target = yield* Effect.option(fs.readLink(existing));
    // A link to nothing counts as missing, but a write through it creates its target.
    if (Option.isSome(target)) {
      existing = path.resolve(yield* fs.realPath(path.dirname(existing)), target.value);
    } else {
      missing.unshift(path.basename(existing));
      existing = path.dirname(existing);
    }
  }
  const real = path.join(yield* fs.realPath(existing), ...missing);
  const [first = ""] = path.relative(temporaryRoot, real).split(path.sep);
  if (first === "" || first === ".." || path.isAbsolute(first)) {
    return yield* new NotTemporaryError({ directory: real, temporaryRoot });
  }
  return real;
});

/** As `requireTemporary`, for `baseDir` and for everything its files, folders and links lead to. */
const requireTemporaryTree = Effect.fn("Topology.requireTemporaryTree")(function* (
  baseDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* requireTemporary(baseDir);
  const places = new Set([root]);
  // The loop also visits what it adds. A set visits each real path once, so links may form a circle.
  for (const place of places) {
    if (!(yield* fs.exists(place)) || (yield* fs.stat(place)).type !== "Directory") continue;
    for (const entry of yield* fs.readDirectory(place)) {
      places.add(yield* requireTemporary(path.join(place, entry)));
    }
  }
  return root;
});

const makeEnvironment = Effect.fn("Topology.makeEnvironment")(function* (
  name: string,
  baseDir: string,
  {
    holdStartup = false,
    skippableTime = false,
    program,
    servesClient = false,
    settings,
    featureFlags = "",
    separateProviderCommits = false,
    trustedCertificates,
    relayUrl,
    startLimit = Duration.infinity,
  }: EnvironmentOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const topologyScope = yield* Effect.scope;
  const hostEnvironment = yield* HostProcess.Environment;
  const [executable, ...programArgs] = program ?? [
    yield* HostProcess.ExecutablePath,
    yield* path.fromFileUrl(new URL("../../src/bin.ts", import.meta.url)),
  ];
  const port = yield* NetService.NetService.pipe(
    Effect.flatMap((net) => net.reserveLoopbackPort()),
    Effect.provide(NetService.layer),
  );
  const origin = `http://127.0.0.1:${port}`;
  const stateDir = path.join(baseDir, "userdata");
  const home = path.join(baseDir, "home");
  const workspace = path.join(baseDir, "workspace");
  for (const directory of [stateDir, home, workspace]) {
    yield* fs.makeDirectory(directory, { recursive: true });
  }
  yield* fs.writeFileString(
    path.join(stateDir, "settings.json"),
    yield* encodeSettings({
      defaultModelSelection: REPLAY_MODEL,
      ...settings,
      providerInstances: {
        ...Object.fromEntries(
          REAL_PROVIDERS.map((driver) => [
            driver,
            {
              driver,
              enabled: false,
              // Codex is the last resort even while off, so its command does not exist.
              ...(driver === "codex"
                ? { config: { binaryPath: path.join(home, "no-model") } }
                : {}),
            },
          ]),
        ),
        ...settings?.providerInstances,
      },
    }),
  );

  // A pipe with no writer holds the server's read of it for as long as the test likes.
  const keybindings = path.join(stateDir, "keybindings.json");
  const releaseStartup = fs.writeFileString(keybindings, "[]", { flag: "r+" });

  const timeSkipped = yield* Queue.unbounded<void>();
  const command = (args: ReadonlyArray<string>, nodeOptions: ReadonlyArray<string> = []) =>
    ChildProcess.make(
      executable,
      [...nodeOptions, ...programArgs, ...args, "--base-dir", baseDir],
      {
        cwd: workspace,
        extendEnv: false,
        env: {
          PATH: hostEnvironment.PATH,
          TMPDIR: hostEnvironment.TMPDIR,
          HOME: home,
          USERPROFILE: home,
          OTEL_SDK_DISABLED: "true",
          T3CODE_TELEMETRY_ENABLED: "false",
          T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
          T3CODE_ENVIRONMENT_LABEL: name,
          // Always set: a server without it takes the one that the login shell exports.
          T3CODE_FEATURE_FLAGS: featureFlags,
          T3CODE_PROVIDER_COMMIT_BATCHING: String(!separateProviderCommits),
          ...(trustedCertificates === undefined
            ? {}
            : { NODE_EXTRA_CA_CERTS: trustedCertificates }),
          ...(relayUrl === undefined
            ? {}
            : {
                T3CODE_RELAY_URL: relayUrl,
                T3CODE_CLERK_PUBLISHABLE_KEY: "pk_test_example",
                T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "example",
              }),
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        forceKillAfter: "20 seconds",
      },
    );
  const problem = (description: string, output?: string) =>
    new EnvironmentProcessError({ environment: name, problem: description, output });

  let running:
    | {
        readonly pid: number;
        readonly scope: Scope.Closeable;
        readonly exitStatus: ChildProcessSpawner.ChildProcessHandle["exitStatus"];
      }
    | undefined;
  let suspended = false;
  const whileRunning = Effect.suspend(() =>
    running === undefined ? Effect.fail(problem("is not running")) : Effect.succeed(running),
  );
  const whileStopped = Effect.suspend(() =>
    running === undefined ? Effect.void : Effect.fail(problem("has to be stopped first")),
  );
  const holdNextStart = Effect.gen(function* () {
    yield* whileStopped;
    yield* fs.remove(keybindings, { force: true });
    const exitCode = yield* spawner.exitCode(ChildProcess.make("mkfifo", [keybindings]));
    if (Number(exitCode) !== 0) return yield* problem("could not make its startup wait");
  });
  if (holdStartup) yield* holdNextStart;

  /** Signals the server's process group. What the server spawns through Effect has groups of its own. */
  const signal = (pid: number, kind: NodeJS.Signals) =>
    Effect.sync(() => {
      NodeProcess.kill(-pid, kind);
    });

  const wake = Effect.gen(function* () {
    const { pid } = yield* whileRunning;
    yield* signal(pid, "SIGCONT");
    suspended = false;
  });

  const end = Effect.gen(function* () {
    const { scope, exitStatus } = yield* whileRunning;
    yield* Scope.close(scope, Exit.void);
    running = undefined;
    return yield* exitStatus;
  });

  const wasKilled = (status: Effect.Success<typeof end>) =>
    status._tag === "Signaled" && status.signal === "SIGKILL";

  const stop = Effect.gen(function* () {
    if (wasKilled(yield* end)) {
      return yield* problem("did not shut down when asked to");
    }
  });

  const start = Effect.gen(function* () {
    yield* whileStopped;
    const scope = yield* Scope.fork(topologyScope);
    const listening = yield* Deferred.make<void>();
    let output = "";
    const child = yield* spawner
      .spawn(
        command(
          [
            "serve",
            "--host",
            "127.0.0.1",
            "--port",
            String(port),
            ...(servesClient ? [] : ["--dev-url", DEV_URL]),
          ],
          skippableTime ? ["--import", new URL("./skipTimeOnSignal.ts", import.meta.url).href] : [],
        ),
      )
      .pipe(Scope.provide(scope));
    const pid = Number(child.pid);
    // A stopped process cannot act on the signal that ends it.
    yield* Scope.addFinalizer(
      scope,
      Effect.suspend(() => (suspended ? Effect.ignore(wake) : Effect.void)),
    );
    yield* child.all.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => {
        if (line === TIME_SKIPPED) return Queue.offer(timeSkipped, undefined);
        output = `${output}\n${line}`.slice(-LOG_TAIL_CHARACTERS);
        // The token is printed once the server takes commands, which a held one does not.
        const up = holdStartup ? line.includes("Listening on") : line.startsWith("Token:");
        return up ? Deferred.succeed(listening, undefined) : Effect.void;
      }),
      Effect.ignore,
      Effect.forkIn(scope),
    );
    running = { pid, scope, exitStatus: child.exitStatus };
    const exited = child.exitStatus.pipe(
      Effect.flatMap(() => Effect.fail(problem("exited while starting", output))),
    );
    yield* Effect.raceFirst(Deferred.await(listening), exited).pipe(
      Effect.timeoutOrElse({
        duration: startLimit,
        orElse: () =>
          Effect.fail(problem(`did not start within ${Duration.format(startLimit)}`, output)),
      }),
      Effect.onError(() => Effect.ignore(end)),
    );
  });

  const kill = Effect.gen(function* () {
    const { pid } = yield* whileRunning;
    yield* signal(pid, "SIGKILL");
    suspended = false;
    if (!wasKilled(yield* end)) {
      return yield* problem("had ended before it was killed");
    }
  });

  const cli = Effect.fn("Topology.cli")(function* (args: ReadonlyArray<string>) {
    const child = yield* spawner.spawn(command(args));
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        Stream.mkString(Stream.decodeText(child.stdout)),
        Stream.mkString(Stream.decodeText(child.stderr)),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (Number(exitCode) !== 0) {
      return yield* problem(`refused \`${args.slice(0, 2).join(" ")}\``, stderr || stdout);
    }
    return stdout;
  }, Effect.scoped);

  const client = Effect.fn("Topology.client")(function* (options: {
    /** The link its requests take. Without one they go straight to the server. */
    readonly through?: Link;
    /** Defaults to what a paired client gets. */
    readonly scopes?: ReadonlyArray<AuthGrantScope>;
  }) {
    const url = options.through?.url ?? origin;
    const scopes = options.scopes ?? AuthStandardClientScopes;
    const token = yield* cli([
      "auth",
      "session",
      "issue",
      "--token-only",
      ...scopes.flatMap((scope) => ["--scope", scope]),
    ]);
    const api = yield* HttpApiClient.make(EnvironmentHttpApi, { baseUrl: url }).pipe(
      Effect.provide(FetchHttpClient.layer),
    );
    return { url, api, headers: { authorization: `Bearer ${token.trim()}` } };
  });

  const copyDatabase = Effect.fn("Topology.copyDatabase")(function* (from: string, to: string) {
    yield* whileStopped;
    for (const file of DATABASE_FILES) {
      yield* fs.remove(path.join(to, file), { force: true });
      if (yield* fs.exists(path.join(from, file))) {
        yield* fs.copyFile(path.join(from, file), path.join(to, file));
      }
    }
  });

  const backUpDatabase = Effect.gen(function* () {
    const directory = yield* fs.makeTempDirectory({ directory: baseDir, prefix: "backup-" });
    yield* copyDatabase(stateDir, directory);
    return { directory } satisfies DatabaseBackup;
  });

  return {
    name,
    baseDir,
    /** An empty folder for projects. */
    workspace,
    /** The server itself, past every link. */
    origin,
    /** The server's process id while it runs. */
    pid: Effect.map(whileRunning, ({ pid }) => pid),
    /** Starts it again on the same data and port, and returns once it listens. */
    start,
    /** Lets a server started with `holdStartup` finish starting. */
    releaseStartup,
    /**
     * Makes the next start of a server started with `holdStartup` wait as its first one did. Needs
     * the server stopped or killed.
     */
    holdNextStart,
    /** Lets it shut down in order. */
    stop,
    /**
     * Ends it at once, as a crash does: the system still closes its connections. To lose power,
     * where the other side hears nothing, hold both directions of its links first.
     */
    kill,
    /**
     * Keeps what the server writes from now on where a power loss can take it, until the scope ends. Returns the power loss: it kills the server and drops its newest transactions until the SQL query `until` has rows, and returns those of `read` at that point. The server syncs only at a checkpoint, so a real one can drop them too.
     */
    exposeToPowerLoss: Effect.gen(function* () {
      yield* holdCheckpoints(path.join(stateDir, DATABASE));
      return Effect.fn("Topology.losePower")(function* (queries: {
        readonly until: string;
        readonly read: string;
      }) {
        yield* kill;
        const { directory } = yield* backUpDatabase;
        const rows = yield* dropNewestCommits(path.join(directory, DATABASE), queries);
        if (rows === undefined) {
          return yield* problem("wrote no transaction to lose power after");
        }
        yield* copyDatabase(directory, stateDir);
        return rows;
      });
    }),
    /** Stops it where it is, as a sleeping machine: connections stay and nothing answers. */
    suspend: Effect.gen(function* () {
      const { pid } = yield* whileRunning;
      suspended = true;
      yield* signal(pid, "SIGSTOP");
    }),
    wake,
    /**
     * Moves the time of a server started with `skippableTime` on by `TIME_SKIP`, and returns once
     * every timer due by then has fired. `new Date()` alone keeps real time.
     */
    skipTime: Effect.gen(function* () {
      if (!skippableTime) return yield* problem("was started without `skippableTime`");
      const { pid } = yield* whileRunning;
      yield* signal(pid, SKIP_SIGNAL);
      yield* Queue.take(timeSkipped);
    }),
    /** Runs `t3` on its data. The server need not be running. Returns what was printed. */
    cli,
    /** Signs in to a session of its own. */
    client,
    /** Needs the server stopped or killed, as does `restoreDatabase`. */
    backUpDatabase,
    /** Puts an earlier database back and leaves every other file as it is. */
    restoreDatabase: (backup: DatabaseBackup) => copyDatabase(backup.directory, stateDir),
  };
});

export type TopologyEnvironment = Effect.Success<ReturnType<typeof makeEnvironment>>;

/**
 * Starts one real server for each name, a process of its own, and stops them with the scope.
 * It refuses a base directory that is not temporary, or that has a link leading out of the temporary
 * folder, before it writes to any or starts a server.
 */
export const make = Effect.fn("Topology.make")(function* <Name extends string>(
  options: Readonly<Record<Name, EnvironmentOptions>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = Object.entries<EnvironmentOptions>(options);
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-topology-" });
  const places = yield* Effect.forEach(entries, ([name, environment]) =>
    Effect.map(
      requireTemporaryTree(environment.baseDir ?? path.join(root, name)),
      (real) => [name, real, environment] as const,
    ),
  );
  const started = yield* Effect.forEach(
    places,
    ([name, baseDir, environmentOptions]) =>
      makeEnvironment(environmentOptions.label ?? name, baseDir, environmentOptions).pipe(
        Effect.tap((environment) => environment.start),
        Effect.map((environment) => [name, environment] as const),
      ),
    { concurrency: "unbounded" },
  );
  return {
    // `Object.fromEntries` forgets the names, which are exactly the keys of `options`.
    environments: Object.fromEntries(started) as Record<Name, TopologyEnvironment>,
    /** A new way to reach `environment`, with conditions and counts of its own. */
    link: (environment: Pick<TopologyEnvironment, "origin">) =>
      makeLink(Effect.succeed(Number(new URL(environment.origin).port))),
    /** A saved address of a machine that is gone: takes connections and never answers. */
    deadRoute: makeLink(undefined),
  };
});
