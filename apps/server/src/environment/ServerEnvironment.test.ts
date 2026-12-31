import * as NodeUtil from "node:util";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { meshIdentityFingerprint } from "@t3tools/shared/mesh/fingerprint";
import { DEFAULT_SIGNAL_EXPORT } from "@t3tools/shared/observability";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as OtelEnvironment from "@t3tools/shared/otelEnvironment";
import { PRODUCT_IDENTITY } from "@t3tools/shared/productIdentity";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_URL_SECRET,
} from "../cloud/config.ts";
import { ServiceLauncherHostProcess } from "../cloud/serviceLauncherClient.ts";
import {
  SERVICE_LAUNCHER_CONTEXT_ENV,
  SERVICE_LAUNCHER_PROTOCOL,
} from "../cloud/serviceProtocol.ts";
import * as ServerConfig from "../config.ts";
import * as BlockedPaths from "../process/blockedPaths.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as MachineIdentity from "./MachineIdentity.ts";
import * as ServerEnvironment from "./ServerEnvironment.ts";

/** As the server composes it, with the layer that creates the identity key. */
const layerEnvironment = ServerEnvironment.layer.pipe(Layer.provide(MachineIdentity.layer));

const layerServerEnvironment = (baseDir: string) =>
  layerEnvironment.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
  );

const layerEmptySecretStore = Layer.succeed(
  ServerSecretStore.ServerSecretStore,
  ServerSecretStore.ServerSecretStore.of({
    get: () => Effect.succeedNone,
    set: () => Effect.void,
    create: () => Effect.void,
    getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
    remove: () => Effect.void,
  }),
);

const IDENTITY_KEY_FILE = "machine-identity-ed25519-private-key.bin";
// The published key pair of RFC 8032 section 7.1, test 1.
const RFC_8032_PRIVATE_KEY = Uint8Array.from(
  Buffer.from("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "hex"),
);
const RFC_8032_PUBLIC_KEY = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";

/** The description that a server started on `baseDir` gives, and then the server is stopped. */
const describeOnce = (baseDir: string) =>
  ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getDescriptor),
    Effect.provide(Layer.fresh(layerServerEnvironment(baseDir))),
  );

const makeServerConfig = Effect.fn(function* (baseDir: string) {
  const derivedPaths = yield* ServerConfig.deriveServerPaths(baseDir, undefined);

  return {
    ...derivedPaths,
    logLevel: "Error",
    traceMinLevel: "Info",
    traceTimingEnabled: true,
    traceBatchWindowMs: 200,
    traceMaxBytes: 10 * 1024 * 1024,
    traceMaxFiles: 10,
    otlpTracesUrl: undefined,
    otlpMetricsUrl: undefined,
    otlpLogsUrl: undefined,
    otlpTracesExport: DEFAULT_SIGNAL_EXPORT,
    otlpMetricsExport: DEFAULT_SIGNAL_EXPORT,
    otlpLogsExport: DEFAULT_SIGNAL_EXPORT,
    otelEnvironment: OtelEnvironment.none,
    cwd: process.cwd(),
    baseDir,
    mode: "web",
    autoBootstrapProjectFromCwd: false,
    logWebSocketEvents: false,
    tailscaleServeEnabled: false,
    tailscaleServePort: 443,
    port: 0,
    host: undefined,
    desktopBootstrapToken: undefined,
    staticDir: undefined,
    devUrl: undefined,
    devAllowedOrigins: [],
    noBrowser: false,
    startupPresentation: "browser",
  } satisfies ServerConfig.ServerConfig["Service"];
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("ServerEnvironmentLive", (it) => {
  it.effect("publishes proven install ownership only for manually updated servers", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const platform = yield* HostProcess.Platform;
      const baseDir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const prefix = `${baseDir}/node`;
      const entry = `${prefix}/lib/node_modules/t3/dist/bin.mjs`;
      yield* fs.makeDirectory(`${prefix}/lib/node_modules/t3/dist`, { recursive: true });
      yield* fs.makeDirectory(`${prefix}/bin`, { recursive: true });
      yield* fs.writeFileString(entry, "");
      yield* fs.writeFileString(
        `${prefix}/lib/node_modules/t3/package.json`,
        '{"name":"t3","version":"0.0.45","bin":{"t3":"./dist/bin.mjs"}}',
      );
      yield* fs.symlink(entry, `${prefix}/bin/t3`);
      const config = yield* makeServerConfig(baseDir);
      yield* fs.makeDirectory(config.stateDir, { recursive: true });
      for (const mode of ["web", "desktop"] as const) {
        const descriptor = yield* Effect.gen(function* () {
          const environment = yield* ServerEnvironment.ServerEnvironment;
          return yield* environment.getDescriptor;
        }).pipe(
          Effect.provide(
            layerEnvironment.pipe(
              Layer.provide(layerEmptySecretStore),
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(ServerConfig.layer({ ...config, mode })),
            ),
          ),
          Effect.provideService(HostProcess.Arguments, ["node", entry]),
          Effect.provideService(HostProcess.IsExecutable, false),
          Effect.provideService(HostProcess.Environment, {}),
        );
        expect(descriptor.capabilities.serverInstallation).toEqual(
          mode === "web" && platform !== "win32" ? { kind: "npm-global", prefix } : undefined,
        );
        expect(descriptor.capabilities.serverSelfUpdate).toBe(
          mode === "web" ? undefined : "desktop-managed",
        );
        expect(descriptor.capabilities).toMatchObject({
          settledWorktreeCleanup: true,
          storageCleanupRun: true,
          projectWorktreeCleanup: true,
          worktreesDirectory: true,
          threadAutoSettlementScope: true,
        });
      }
    }),
  );
  it.effect.each([
    { desktopAppUpdate: false, advertised: undefined },
    { desktopAppUpdate: true, advertised: true },
  ])(
    "advertises desktop app updates only when the desktop can install them ($desktopAppUpdate)",
    ({ desktopAppUpdate, advertised }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped();
        const config = yield* makeServerConfig(baseDir);
        yield* fs.makeDirectory(config.stateDir, { recursive: true });
        const descriptor = yield* Effect.gen(function* () {
          const environment = yield* ServerEnvironment.ServerEnvironment;
          return yield* environment.getDescriptor;
        }).pipe(
          Effect.provide(
            layerEnvironment.pipe(
              Layer.provide(layerEmptySecretStore),
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(
                ServerConfig.layer({
                  ...config,
                  mode: "desktop",
                  desktopTelemetryControlFd: 5,
                  desktopAppUpdate,
                }),
              ),
            ),
          ),
          Effect.provideService(HostProcess.Environment, {}),
        );
        const capabilities = descriptor.capabilities;
        expect({
          serverSelfUpdate: capabilities.serverSelfUpdate,
          desktopAppUpdate: capabilities.desktopAppUpdate,
          desktopAppChannelSwitch: capabilities.desktopAppChannelSwitch,
          serverSelfUpdateProgress: capabilities.serverSelfUpdateProgress,
        }).toEqual({
          serverSelfUpdate: "desktop-managed",
          desktopAppUpdate: advertised,
          desktopAppChannelSwitch: advertised,
          serverSelfUpdateProgress: advertised,
        });
      }),
  );
  it.effect.each([
    { platform: "darwin", architecture: "arm64", supported: true },
    { platform: "linux", architecture: "x64", libc: "musl", supported: false },
    { platform: "win32", architecture: "arm64", supported: false },
  ] as const)("advertises voice transcription on $platform-$architecture: $supported", (host) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-server-environment-speech-test-",
      });
      const descriptor = yield* Effect.gen(function* () {
        const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
        return yield* serverEnvironment.getDescriptor;
      }).pipe(
        Effect.provide(layerServerEnvironment(baseDir)),
        Effect.provideService(HostProcess.Platform, host.platform),
        Effect.provideService(HostProcess.Architecture, host.architecture),
        Effect.provideService(HostProcess.LinuxLibc, "libc" in host ? host.libc : "gnu"),
      );
      expect(descriptor.capabilities.voiceTranscription).toBe(host.supported);
    }),
  );
  it.effect.each([
    { name: "missing", content: undefined },
    { name: "empty", content: "" },
  ])("concurrent initializers recover a $name environment id file", ({ content }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const random = yield* SecureRandom.SecureRandom;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-server-environment-concurrent-test-",
      });
      const serverConfig = yield* makeServerConfig(baseDir);
      yield* fileSystem.makeDirectory(serverConfig.stateDir, { recursive: true });
      if (content !== undefined) {
        yield* fileSystem.writeFileString(serverConfig.environmentIdPath, content);
      }
      const bothGenerated = yield* Deferred.make<void>();
      const bothReadEmpty = yield* Deferred.make<void>();
      const firstInitialized = yield* Deferred.make<void>();
      let remaining = 2;
      let emptyReads = 0;
      const readIdentity = Effect.gen(function* () {
        const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
        return yield* identity.getEnvironmentId;
      }).pipe(
        Effect.tap(() => Deferred.succeed(firstInitialized, undefined)),
        Effect.provide(Layer.fresh(ServerEnvironment.layerIdentity)),
        Effect.provideService(ServerConfig.ServerConfig, serverConfig),
        Effect.provideService(FileSystem.FileSystem, {
          ...fileSystem,
          readFileString: (path) =>
            fileSystem.readFileString(path).pipe(
              Effect.tap(
                Effect.fn(function* (value) {
                  if (path !== serverConfig.environmentIdPath || remaining > 0 || value.trim()) {
                    return;
                  }
                  if (++emptyReads === 2) {
                    yield* Deferred.succeed(bothReadEmpty, undefined);
                    yield* Deferred.await(firstInitialized);
                  } else {
                    yield* Deferred.await(bothReadEmpty);
                  }
                }),
              ),
            ),
        }),
        Effect.provideService(SecureRandom.SecureRandom, {
          ...random,
          uuidV4: (() =>
            Effect.gen(function* () {
              const id = yield* random.uuidV4();
              if (--remaining === 0) {
                yield* Deferred.succeed(bothGenerated, undefined);
              }
              yield* Deferred.await(bothGenerated);
              return id;
            })) as SecureRandom.SecureRandom["Service"]["uuidV4"],
        }),
      );

      const [first, second] = yield* Effect.all([readIdentity, readIdentity], {
        concurrency: "unbounded",
      });
      const persisted = yield* fileSystem.readFileString(serverConfig.environmentIdPath);

      expect(first).toBe(second);
      expect(persisted.trim()).toBe(first);
    }),
  );

  it.effect.each([
    { how: "the desktop app", mode: "desktop" as const, environment: {}, startedBy: "desktop" },
    { how: "a terminal", mode: "web" as const, environment: {}, startedBy: "terminal" },
    {
      how: "SSH",
      mode: "web" as const,
      environment: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" },
      startedBy: "ssh",
    },
    { how: "launchd", mode: "web" as const, environment: {}, startedBy: "service" },
  ])("says that $how started it where macOS refuses a path", ({ mode, environment, startedBy }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const service = startedBy === "service";
      const agents = `${home}/Library/LaunchAgents`;
      yield* fs.makeDirectory(agents, { recursive: true });
      yield* fs.writeFileString(
        `${agents}/${PRODUCT_IDENTITY.launchdServiceLabel}.plist`,
        "<plist><dict><key>ProgramArguments</key><array><string>/Users/me/a &amp; b/mearcode</string><string>__service-launcher</string></array></dict></plist>",
      );
      const config = yield* makeServerConfig(`${home}/.t3`);
      yield* fs.makeDirectory(config.stateDir, { recursive: true });
      const blockedPaths = BlockedPaths.makeBlockedPaths();
      yield* Effect.gen(function* () {
        yield* ServerEnvironment.ServerEnvironment;
        blockedPaths.report({
          path: "/Users/me/Documents",
          operation: "read-folder",
          cause: "privacy",
        });
        expect(blockedPaths.current()).toEqual([
          expect.objectContaining({
            startedBy,
            ...(service ? { program: "/Users/me/a & b/mearcode" } : {}),
          }),
        ]);
      }).pipe(
        Effect.provide(
          layerEnvironment.pipe(
            Layer.provide(layerEmptySecretStore),
            Layer.provide(ServerSettings.layerTest()),
            Layer.provide(ServerConfig.layer({ ...config, mode })),
          ),
        ),
        Effect.provideService(BlockedPaths.BlockedPaths, blockedPaths),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(ServiceLauncherHostProcess, {
          connected: service,
          send: () => true,
          on: () => {},
          off: () => {},
        }),
        Effect.provideService(HostProcess.Environment, {
          ...environment,
          ...(service
            ? {
                [SERVICE_LAUNCHER_CONTEXT_ENV]: JSON.stringify({
                  protocol: SERVICE_LAUNCHER_PROTOCOL,
                  childVersion: packageJson.version,
                }),
              }
            : {}),
        }),
      );
    }),
  );

  it.effect("answers the public description while process starts and secret reads are held", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-server-environment-held-test-",
      });
      const layerHeld = layerEnvironment.pipe(
        Layer.provide(
          Layer.succeed(
            ServerSecretStore.ServerSecretStore,
            ServerSecretStore.ServerSecretStore.of({
              get: () => Effect.never,
              set: () => Effect.void,
              create: () => Effect.void,
              getOrCreateRandom: () => Effect.never,
              remove: () => Effect.void,
            }),
          ),
        ),
        Layer.provide(
          Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            ChildProcessSpawner.make(() => Effect.never),
          ),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
        Layer.provide(Layer.succeed(HostProcess.Platform, "darwin")),
        Layer.provide(Layer.succeed(HostProcess.Hostname, "held-host")),
      );

      yield* Effect.gen(function* () {
        const publicDescriptor = yield* ServerEnvironment.ServerEnvironmentPublicDescriptor;
        const request = yield* publicDescriptor.get.pipe(Effect.forkChild);
        // The test clock never advances, so a read that waits for a timeout stays unfinished.
        for (let turn = 0; turn < 10; turn++) yield* Effect.yieldNow;

        const exit = request.pollUnsafe();
        const descriptor = exit !== undefined && Exit.isSuccess(exit) ? exit.value : undefined;
        expect(descriptor?.label).toBe("held-host");
        // A read that has not ended yet is no fault, which the capability without a key would say.
        expect(descriptor?.capabilities).not.toHaveProperty("machineIdentity");
      }).pipe(Effect.provide(layerHeld));
    }),
  );

  // The desktop reads the public description once before acting on it, however long nobody asked.
  it.effect("keeps the public description current without anyone asking for it", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-server-environment-refresh-test-",
      });
      const stored = new Map<string, Uint8Array>();
      const layerRefreshed = layerEnvironment.pipe(
        Layer.provide(
          Layer.succeed(
            ServerSecretStore.ServerSecretStore,
            ServerSecretStore.ServerSecretStore.of({
              get: (name) => Effect.sync(() => Option.fromNullishOr(stored.get(name))),
              set: () => Effect.void,
              create: () => Effect.void,
              getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
              remove: () => Effect.void,
            }),
          ),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
      );

      yield* Effect.gen(function* () {
        const publicDescriptor = yield* ServerEnvironment.ServerEnvironmentPublicDescriptor;
        const encode = (value: string) => new TextEncoder().encode(value);
        // Lets the read made at startup finish before anything changes.
        yield* TestClock.adjust("1 second");
        stored.set(PUBLISH_AGENT_ACTIVITY_SECRET, encode("true"));
        stored.set(RELAY_URL_SECRET, encode("https://relay.example"));
        stored.set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, encode("credential"));

        yield* TestClock.adjust("1 minute");

        expect((yield* publicDescriptor.get).capabilities.agentActivityPublishing).toBe(true);
      }).pipe(Effect.provide(layerRefreshed));
    }),
  );

  it.effect("persists the environment id across service restarts", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-server-environment-test-",
      });

      const first = yield* Effect.gen(function* () {
        const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
        return yield* serverEnvironment.getDescriptor;
      }).pipe(Effect.provide(layerServerEnvironment(baseDir)));
      const second = yield* Effect.gen(function* () {
        const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
        return yield* serverEnvironment.getDescriptor;
      }).pipe(Effect.provide(layerServerEnvironment(baseDir)));

      expect(first.environmentId).toBe(second.environmentId);
      expect(first.orchestrationProtocolVersion).toBe(ORCHESTRATION_PROTOCOL_VERSION);
      expect(second.capabilities.repositoryIdentity).toBe(true);
      expect(second.capabilities.connectionProbe).toBe(true);
      expect(second.capabilities.attachmentUploads).toBe(true);
      expect(second.capabilities.fileAttachments).toEqual({ maxUploadBytes: 50 * 1024 * 1024 });
      expect(second.capabilities.pullRequests).toBe(true);
      expect(second.capabilities.requiredWorktreeBootstrap).toBe(true);
      expect(second.capabilities.usagePriceOverrides).toBe(true);
      expect(second.capabilities.threadActiveReorder).toBe(true);
      expect(second.capabilities.threadTitleRegeneration).toBe(true);
      expect(second.capabilities.threadPullRequests).toBe(true);
      expect(second.capabilities.threadPullRequestLinking).toBe(true);
      expect(second.capabilities.serverResolvedCommandContext).toBe(true);
      expect(second.capabilities.projectProviderInstanceOverrides).toBe(true);
      expect(second.capabilities.wsAckWindow).toBe(4);
      expect(second.capabilities.agentActivityPublishing).toBe(false);
    }),
  );

  // The file's name and content as a release wrote them, so an update that reads another name or
  // format fails here instead of giving every machine a new identity.
  it.effect("keeps the identity key it was started with before", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-identity-kept-" });
      const { secretsDir } = yield* ServerConfig.deriveServerPaths(baseDir, undefined);
      yield* fileSystem.makeDirectory(secretsDir, { recursive: true });
      yield* fileSystem.writeFile(`${secretsDir}/${IDENTITY_KEY_FILE}`, RFC_8032_PRIVATE_KEY);

      const descriptor = yield* describeOnce(baseDir);

      expect(descriptor.identityKey).toBe(RFC_8032_PUBLIC_KEY);
      expect(descriptor.capabilities.machineIdentity).toBe(true);
    }),
  );

  it.effect("creates one identity key and gives a copy without the secrets another", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-identity-" });
      const copyDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-identity-copy-" });

      const first = yield* describeOnce(baseDir);
      const restarted = yield* describeOnce(baseDir);

      const source = yield* ServerConfig.deriveServerPaths(baseDir, undefined);
      const copy = yield* ServerConfig.deriveServerPaths(copyDir, undefined);
      yield* fileSystem.copy(source.stateDir, copy.stateDir);
      yield* fileSystem.remove(copy.secretsDir, { recursive: true });
      const copied = yield* describeOnce(copyDir);

      expect(first.identityKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(restarted.identityKey).toBe(first.identityKey);
      expect(copied.environmentId).toBe(first.environmentId);
      expect(copied.identityKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(copied.identityKey).not.toBe(first.identityKey);
    }),
  );

  it.effect.each([
    { damage: "empty", content: new Uint8Array() },
    { damage: "short", content: new Uint8Array(31) },
  ])("leaves an identity key file that is $damage as it is and shows no key", ({ content }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-identity-bad-" });
      const { secretsDir } = yield* ServerConfig.deriveServerPaths(baseDir, undefined);
      yield* fileSystem.makeDirectory(secretsDir, { recursive: true });
      yield* fileSystem.writeFile(`${secretsDir}/${IDENTITY_KEY_FILE}`, content);

      const descriptor = yield* describeOnce(baseDir);

      expect(descriptor).not.toHaveProperty("identityKey");
      expect(descriptor.capabilities.machineIdentity).toBe(true);
      const kept = yield* fileSystem.readFile(`${secretsDir}/${IDENTITY_KEY_FILE}`);
      expect(Uint8Array.from(kept)).toEqual(content);
    }),
  );

  // A store that goes away can first fail and then look empty, before it is back.
  it.effect(
    "reports an unreadable identity key, creates no other, and shows it once readable",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const baseDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-identity-blocked-",
        });
        const secret = IDENTITY_KEY_FILE.replace(/\.bin$/, "");
        const created: Array<string> = [];
        const logged: Array<string> = [];
        let identityKeyRead: Effect.Effect<
          Option.Option<Uint8Array>,
          ServerSecretStore.SecretStoreError
        > = Effect.fail(
          new ServerSecretStore.SecretStoreReadTimeoutError({ resource: `secret ${secret}` }),
        );
        const encode = (value: string) => new TextEncoder().encode(value);
        const readable = new Map([
          [PUBLISH_AGENT_ACTIVITY_SECRET, encode("true")],
          [RELAY_URL_SECRET, encode("https://relay.example")],
          [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, encode("credential")],
        ]);
        const layerBlocked = layerEnvironment.pipe(
          Layer.provide(
            Layer.succeed(
              ServerSecretStore.ServerSecretStore,
              ServerSecretStore.ServerSecretStore.of({
                get: (name) =>
                  name === secret
                    ? Effect.suspend(() => identityKeyRead)
                    : Effect.sync(() => Option.fromNullishOr(readable.get(name))),
                set: () => Effect.void,
                create: (name) => Effect.sync(() => void created.push(name)),
                getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
                remove: () => Effect.void,
              }),
            ),
          ),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
          Layer.provide(
            Logger.layer([Logger.make(({ message }) => void logged.push(String(message)))]),
          ),
        );

        yield* Effect.gen(function* () {
          const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
          const publicDescriptor = yield* ServerEnvironment.ServerEnvironmentPublicDescriptor;

          const blocked = yield* serverEnvironment.getDescriptor;
          expect(blocked).not.toHaveProperty("identityKey");
          expect(blocked.capabilities).toMatchObject({
            machineIdentity: true,
            agentActivityPublishing: true,
          });
          expect(
            logged.filter((line) => line.includes("identity key could not be read")),
          ).toHaveLength(1);

          identityKeyRead = Effect.succeedNone;
          yield* TestClock.adjust("1 minute");
          expect(yield* publicDescriptor.get).not.toHaveProperty("identityKey");
          expect(created).toEqual([]);

          identityKeyRead = Effect.succeedSome(RFC_8032_PRIVATE_KEY);
          yield* TestClock.adjust("1 minute");
          expect((yield* publicDescriptor.get).identityKey).toBe(RFC_8032_PUBLIC_KEY);
          expect((yield* serverEnvironment.getDescriptor).identityKey).toBe(RFC_8032_PUBLIC_KEY);
        }).pipe(Effect.provide(layerBlocked));
      }),
  );

  it.effect(
    "logs each new identity key once, with its fingerprint, and a failed creation as one",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-identity-log-" });
        const logged: Array<string> = [];
        const layerLog = Logger.layer([
          Logger.make(({ message }) => void logged.push(NodeUtil.inspect(message, { depth: 4 }))),
        ]);
        const aboutKey = () => logged.splice(0).filter((line) => line.includes("identity key"));

        const { identityKey } = yield* describeOnce(baseDir).pipe(Effect.provide(layerLog));
        const creation = aboutKey();
        expect(creation).toHaveLength(1);
        expect(creation[0]).toContain("Created the machine identity key");
        expect(creation[0]).toContain(meshIdentityFingerprint(identityKey ?? ""));

        yield* describeOnce(baseDir).pipe(Effect.provide(layerLog));
        expect(aboutKey()).toEqual([]);

        const describeWithStore = (
          store: Pick<ServerSecretStore.ServerSecretStore["Service"], "get" | "create">,
        ) =>
          ServerEnvironment.ServerEnvironment.pipe(
            Effect.flatMap((environment) => environment.getDescriptor),
            Effect.provide(
              Layer.fresh(layerEnvironment).pipe(
                Layer.provide(
                  Layer.succeed(
                    ServerSecretStore.ServerSecretStore,
                    ServerSecretStore.ServerSecretStore.of({
                      ...store,
                      set: () => Effect.void,
                      getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
                      remove: () => Effect.void,
                    }),
                  ),
                ),
                Layer.provide(ServerSettings.layerTest()),
                Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
                Layer.provide(layerLog),
              ),
            ),
          );
        const failed = yield* describeWithStore({
          get: () => Effect.succeedNone,
          create: (name) =>
            Effect.fail(
              new ServerSecretStore.SecretStorePersistError({ resource: name, cause: "disk full" }),
            ),
        });
        expect(failed).not.toHaveProperty("identityKey");
        expect(failed.capabilities.machineIdentity).toBe(true);
        const failure = aboutKey();
        expect(failure).toHaveLength(1);
        expect(failure[0]).toContain("could not be created");

        let stored: Uint8Array | undefined;
        const unread = yield* describeWithStore({
          get: (name) =>
            stored !== undefined && `${name}.bin` === IDENTITY_KEY_FILE
              ? Effect.fail(new ServerSecretStore.SecretStoreReadTimeoutError({ resource: name }))
              : Effect.succeedNone,
          create: (_name, value) => Effect.sync(() => void (stored = value)),
        });
        expect(unread).not.toHaveProperty("identityKey");
        const [created, unreadable, ...rest] = aboutKey();
        expect(created).toContain("Created the machine identity key");
        expect(unreadable).toContain("could not be read");
        // The loop after a fault only reads, so a machine that never had a key gets none from it.
        expect(unreadable).toContain("restore the file from a backup");
        expect(unreadable).toContain("restart the server");
        expect(rest).toEqual([]);
      }),
  );

  it.effect("names itself from settings and falls back to the machine name", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-server-environment-name-test-",
      });
      yield* Effect.gen(function* () {
        const settings = yield* ServerSettings.ServerSettingsService;
        const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
        const machineName = (yield* serverEnvironment.getDescriptor).label;

        yield* settings.updateSettings({ environmentName: "Big Box" });
        const publicDescriptor = yield* ServerEnvironment.ServerEnvironmentPublicDescriptor;
        expect((yield* publicDescriptor.get).label).toBe("Big Box");
        expect((yield* serverEnvironment.getDescriptor).label).toBe("Big Box");

        yield* settings.updateSettings({ environmentName: "" });
        expect((yield* serverEnvironment.getDescriptor).label).toBe(machineName);
      }).pipe(
        Effect.provide(
          layerEnvironment.pipe(
            Layer.provideMerge(ServerSettings.layerTest()),
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
          ),
        ),
      );
    }),
  );

  it.effect("reports agent activity publishing from the current secret state", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-server-environment-publish-test-",
      });
      const layerTest = Layer.mergeAll(
        layerEnvironment.pipe(
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ServerSettings.layerTest()),
        ),
        ServerSecretStore.layer,
      ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)));

      yield* Effect.gen(function* () {
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
        const encode = (value: string) => new TextEncoder().encode(value);

        const unlinked = yield* serverEnvironment.getDescriptor;
        expect(unlinked.capabilities.agentActivityPublishing).toBe(false);

        yield* secrets.set(PUBLISH_AGENT_ACTIVITY_SECRET, encode("true"));
        const withoutLink = yield* serverEnvironment.getDescriptor;
        expect(withoutLink.capabilities.agentActivityPublishing).toBe(false);

        yield* secrets.set(RELAY_URL_SECRET, encode(""));
        yield* secrets.set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, encode("credential"));
        const emptyUrl = yield* serverEnvironment.getDescriptor;
        expect(emptyUrl.capabilities.agentActivityPublishing).toBe(false);

        yield* secrets.set(RELAY_URL_SECRET, encode("https://relay.example"));
        const linked = yield* serverEnvironment.getDescriptor;
        expect(linked.capabilities.agentActivityPublishing).toBe(true);

        yield* secrets.set(PUBLISH_AGENT_ACTIVITY_SECRET, encode("false"));
        const disabled = yield* serverEnvironment.getDescriptor;
        expect(disabled.capabilities.agentActivityPublishing).toBe(false);
      }).pipe(Effect.provide(layerTest));
    }),
  );
});
