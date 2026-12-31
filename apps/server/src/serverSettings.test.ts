import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { type McpServerConfig, McpServerName } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { SimlockDeviceHostConfig } from "@t3tools/contracts/device";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProjectScript } from "@t3tools/contracts/project";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceMutation,
} from "@t3tools/contracts/providerInstance";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import {
  DEFAULT_SERVER_SETTINGS,
  MAX_WORKFLOW_SKIPPED_RUNS_KEPT,
  ProjectSettingsOverrides,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  ServerSettings,
  ServerSettingsPatch,
  UsageLimitSourceConfig,
} from "@t3tools/contracts/settings";
import type { SettingsSecretValue } from "@t3tools/contracts/settingsSecretValue";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { mcpServerStartsEagerly } from "@t3tools/shared/agentTools";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import { createModelSelection } from "@t3tools/shared/model";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SchemaAST from "effect/SchemaAST";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import { sourceControlHostSecretName } from "./sourceControl/sourceControlHostSecrets.ts";
import * as ServerConfig from "./config.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { readSourceControlHostSettings } from "@t3tools/source-control-core/shared/definition";
import * as GitHubDefinition from "@t3tools/source-control-github/shared/definition";
import { redactConfiguredUrl } from "@t3tools/shared/httpObservability";
import { deletedProjectOverridePatch } from "./provider/ProjectSettingsOverrideSweep.ts";
import * as ServerSettingsModule from "./serverSettings.ts";
import {
  entriesLostByEdit,
  entryName,
  mergeWaitingProviderSettings,
  PersistedServerSettings,
} from "./settingsFileEntries.ts";
import {
  PROVIDER_SECRET_SHAPES,
  SECRET_REDACTED,
  SOURCE_CONTROL_SECRET_SHAPES,
} from "./settingsSecrets.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import { BUILT_IN_DRIVERS } from "./provider/builtInDrivers.ts";
import { deriveProviderInstanceConfigMap } from "./provider/ProviderInstanceRegistryHydration.ts";

const encodeServerSettings = Schema.encodeSync(ServerSettings);
// Clients from before HTTP sources decode only "cliproxy" and reject the whole settings payload.
const decodePreHttpUsageLimitSources = Schema.decodeUnknownSync(
  Schema.Record(
    UsageLimitSourceId,
    Schema.Struct({ ...UsageLimitSourceConfig.fields, kind: Schema.Literal("cliproxy") }),
  ),
);

const decodeServerSettings = Schema.decodeUnknownEffect(ServerSettings);
const decodeServerSettingsJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings));
const decodeServerSettingsPatch = Schema.decodeUnknownEffect(ServerSettingsPatch);

const layerServerSettings = (policy?: ManagedPolicyDocument) =>
  ServerSettingsModule.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-server-settings-test-",
        }),
      ),
    ),
  );

const layerServerSettingsWithSecrets = () =>
  ServerSettingsModule.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-server-settings-test-",
        }),
      ),
    ),
  );

/** Paths of fields typed `SettingsSecretValue` that clients decode with the settings schema itself. */
function strictSecretReferencePaths(
  ast: SchemaAST.AST,
  path = "",
  seen = new Set<SchemaAST.AST>(),
): ReadonlyArray<string> {
  if (seen.has(ast)) return [];
  seen.add(ast);
  const walk = (type: SchemaAST.AST, at: string): ReadonlyArray<string> =>
    type.context?.annotations?.settingsSecretReference === true
      ? [at]
      : strictSecretReferencePaths(type, `${at}.`, seen);
  if (SchemaAST.isObjects(ast)) {
    return [
      ...ast.propertySignatures.flatMap((property) =>
        walk(property.type, `${path}${String(property.name)}`),
      ),
      ...ast.indexSignatures.flatMap((signature) => walk(signature.type, `${path}*`)),
    ];
  }
  if (SchemaAST.isArrays(ast)) {
    return [...ast.elements, ...ast.rest].flatMap((element) => walk(element, `${path}[]`));
  }
  if (SchemaAST.isUnion(ast)) {
    return ast.types.flatMap((member) => strictSecretReferencePaths(member, path, seen));
  }
  if (SchemaAST.isSuspend(ast)) return strictSecretReferencePaths(ast.thunk(), path, seen);
  return [];
}

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("server settings", (it) => {
  it.effect("persists and revokes one Codex tool approval without losing another", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const approval = {
        projectId: ProjectId.make("project-first"),
        instanceId: ProviderInstanceId.make("codex"),
        server: "t3-code-direct",
        tool: "delegate_task",
      } as const;
      const other = { ...approval, projectId: ProjectId.make("project-other") };
      yield* Effect.all(
        [
          service.updateSettings({ rememberCodexMcpToolApproval: approval }),
          service.updateSettings({ rememberCodexMcpToolApproval: other }),
        ],
        { concurrency: "unbounded" },
      );
      const saved = yield* decodeServerSettingsJson(yield* fs.readFileString(config.settingsPath));
      assert.sameDeepMembers([...saved.codexMcpToolApprovals], [approval, other]);
      const secondTool = { ...approval, tool: "t3_thread_wait" };
      yield* service.updateSettings({ rememberCodexMcpToolApproval: secondTool });
      yield* service.updateSettings({ revokeCodexMcpToolApprovals: [approval, secondTool] });
      const revoked = yield* decodeServerSettingsJson(
        yield* fs.readFileString(config.settingsPath),
      );
      assert.deepEqual(revoked.codexMcpToolApprovals, [other]);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("persists and broadcasts model preferences to other connected clients", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const provider = ProviderInstanceId.make("codex_work");
        const patch = {
          favorites: [{ provider, model: "sol" }],
          providerModelPreferences: {
            [provider]: { hiddenModels: ["astra"], modelOrder: ["sol"] },
          },
        };
        const changes = yield* service.subscribeChanges;
        yield* service.updateSettings(patch);
        const received = Option.getOrThrow(yield* Stream.runHead(changes));
        assert.deepEqual(received.favorites, patch.favorites);
        assert.deepEqual(received.providerModelPreferences, patch.providerModelPreferences);
        const saved = yield* decodeServerSettingsJson(
          yield* fs.readFileString(config.settingsPath),
        );
        assert.deepEqual(saved.favorites, patch.favorites);
        assert.deepEqual(saved.providerModelPreferences, patch.providerModelPreferences);
        const hidden = yield* service.updateSettings({
          setModelsHidden: [{ provider, model: "sol", hidden: true }],
        });
        assert.deepEqual(hidden.providerModelPreferences?.[provider], {
          hiddenModels: ["astra", "sol"],
          modelOrder: ["sol"],
        });
        const shown = yield* service.updateSettings({
          setModelsHidden: [{ provider, model: "astra", hidden: false }],
        });
        assert.deepEqual(shown.providerModelPreferences?.[provider], {
          hiddenModels: ["sol"],
          modelOrder: ["sol"],
        });
        assert.deepEqual(
          (yield* decodeServerSettingsJson(yield* fs.readFileString(config.settingsPath)))
            .providerModelPreferences,
          shown.providerModelPreferences,
        );
        yield* service.updateSettings({ favorites: [], providerModelPreferences: {} });

        const migrated = yield* service.updateSettings({ migrateModelPreferences: patch });
        assert.deepEqual(migrated.favorites, []);
        assert.deepEqual(migrated.providerModelPreferences, {});
      }),
    ).pipe(Effect.provide(layerServerSettings())),
  );
  it.effect("removing a custom provider instance drops the preferences that name it", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const removed = ProviderInstanceId.make("pi_work");
      const kept = ProviderInstanceId.make("codex");
      const projectId = ProjectId.make("project-a");
      yield* service.updateProviderInstance({
        operation: "create",
        instanceId: removed,
        instance: { driver: ProviderDriverKind.make("pi"), enabled: true },
      });
      yield* service.updateSettings({
        favorites: [
          { provider: removed, model: "anthropic/claude-fable-5-2" },
          { provider: kept, model: "sol" },
        ],
        providerModelPreferences: {
          [removed]: { hiddenModels: ["openai/o3"], modelOrder: ["anthropic/claude-fable-5-2"] },
          [kept]: { hiddenModels: ["astra"], modelOrder: [] },
        },
        projectSettingsOverrides: {
          [projectId]: {
            defaultModelSelection: createModelSelection(removed, "anthropic/claude-fable-5-2"),
          },
        },
      });

      const settings = yield* service.updateProviderInstance({
        operation: "remove",
        instanceId: removed,
      });

      assert.isUndefined(settings.providerInstances[removed]);
      assert.deepEqual(settings.favorites, [{ provider: kept, model: "sol" }]);
      assert.deepEqual(settings.providerModelPreferences, {
        [kept]: { hiddenModels: ["astra"], modelOrder: [] },
      });
      assert.isUndefined(settings.projectSettingsOverrides[projectId]?.defaultModelSelection);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("reads telemetry as off from a settings file that exists but cannot be read", () =>
    Effect.gen(function* () {
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const savedTier = Effect.map(
        ServerSettingsModule.readServerSettingsFromDisk,
        (settings) => settings.telemetryTier,
      );
      // No file is a first run.
      assert.equal(yield* savedTier, "minimal");
      yield* fs.writeFileString(settingsPath, `{ "telemetryTier": "full" }`);
      assert.equal(yield* savedTier, "full");
      yield* fs.writeFileString(settingsPath, `{ "telemetryTier": "off"`);
      assert.equal(yield* savedTier, "off");
      // A read error is not a missing file: a directory stands in for a file that cannot be read.
      yield* fs.remove(settingsPath);
      yield* fs.makeDirectory(settingsPath);
      assert.equal(yield* savedTier, "off");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-settings-disk-" }),
          ManagedPolicy.layerTest(),
        ),
      ),
    ),
  );

  it.effect("migrates saved token delivery to paragraph buffering without resetting settings", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      yield* fs.writeFileString(
        config.settingsPath,
        `{
          "responseStreamingMode": "token",
          "enableAgentBrowserAccess": false,
          "projectSettingsOverrides": {
            "legacy": { "responseStreamingMode": "token", "defaultAutoPull": true },
            "buffered": { "responseStreamingMode": "turn" },
            "inherited": { "defaultAutoPull": false }
          }
        }`,
      );

      const settings = yield* service.getSettings;
      assert.equal(settings.responseStreamingMode, "paragraph");
      assert.isFalse(settings.enableAgentBrowserAccess);
      assert.deepEqual(settings.projectSettingsOverrides, {
        [ProjectId.make("legacy")]: { responseStreamingMode: "paragraph", defaultAutoPull: true },
        [ProjectId.make("buffered")]: { responseStreamingMode: "turn" },
        [ProjectId.make("inherited")]: { defaultAutoPull: false },
      });

      yield* service.updateSettings({ responseStreamingMode: "turn" });
      const persisted = yield* decodeServerSettingsJson(
        yield* fs.readFileString(config.settingsPath),
      );
      assert.equal(persisted.responseStreamingMode, "turn");
      assert.deepEqual(persisted.projectSettingsOverrides, settings.projectSettingsOverrides);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("stores no secret provider of an unloaded kind or with a config its kind rejects", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const write = (entry: unknown) =>
        decodeServerSettingsPatch({ secretProviders: { personal: entry } }).pipe(
          Effect.flatMap(service.updateSettings),
          Effect.flip,
        );
      for (const entry of [
        { kind: "one_password", label: "Personal", config: { account: "--help" } },
        { kind: "one_password", label: "Personal" },
        { kind: "openbao", label: "Vault", config: { address: "https://x" } },
      ]) {
        assert.deepInclude(yield* write(entry), { operation: "write-secret-provider" });
      }
      assert.deepStrictEqual((yield* service.getSettings).secretProviders, {});
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("saves through a symlinked settings file without replacing the link", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const dotfiles = yield* fs.makeTempDirectoryScoped({ prefix: "t3-settings-dotfiles-" });
      const linkedSettingsPath = path.join(dotfiles, "settings.json");
      yield* fs.writeFileString(linkedSettingsPath, `{ "responseStreamingMode": "turn" }`);
      yield* fs.remove(config.settingsPath, { force: true });
      yield* fs.symlink(linkedSettingsPath, config.settingsPath);

      yield* service.updateSettings({ responseStreamingMode: "paragraph" });

      assert.equal(yield* fs.readLink(config.settingsPath), linkedSettingsPath);
      const persisted = yield* decodeServerSettingsJson(
        yield* fs.readFileString(linkedSettingsPath),
      );
      assert.equal(persisted.responseStreamingMode, "paragraph");
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("deep merges nested settings updates without dropping siblings", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* serverSettings.updateSettings({
        observability: { otlpTracesUrl: "http://localhost:4318/v1/traces" },
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          options: createModelSelection(
            ProviderInstanceId.make("codex"),
            DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
            [
              { id: "reasoningEffort", value: "high" },
              { id: "fastMode", value: true },
            ],
          ).options!,
        },
      });

      const next = yield* serverSettings.updateSettings({
        observability: { otlpMetricsUrl: "http://localhost:4318/v1/metrics" },
        textGenerationModelSelection: {
          options: [{ id: "fastMode", value: false }],
        },
      });

      assert.equal(next.observability.otlpTracesUrl, "http://localhost:4318/v1/traces");
      assert.equal(next.observability.otlpMetricsUrl, "http://localhost:4318/v1/metrics");
      assert.deepEqual(
        next.textGenerationModelSelection,
        createModelSelection(
          ProviderInstanceId.make("codex"),
          DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          [
            { id: "reasoningEffort", value: "high" },
            { id: "fastMode", value: false },
          ],
        ),
      );
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect(
    "shows clients saved OTLP URLs redacted and keeps them when the redacted form is saved back",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const tracesUrl = "https://user:otlp-password@otel.example/v1/traces?api_key=otlp-key";
        const metricsUrl = "http://localhost:4318/v1/metrics";
        const saved = yield* serverSettings.updateSettings({
          observability: { otlpTracesUrl: tracesUrl, otlpMetricsUrl: metricsUrl },
        });

        const client = ServerSettingsModule.redactServerSettingsForClient(saved, {
          secretReferences: true,
        });
        assert.notInclude(JSON.stringify(client), "otlp-password");
        assert.notInclude(JSON.stringify(client), "otlp-key");
        assert.equal(client.observability.otlpMetricsUrl, metricsUrl);
        // The same form the server config reports for a running endpoint, so Settings can compare them.
        assert.equal(client.observability.otlpTracesUrl, redactConfiguredUrl(tracesUrl));

        const echoed = yield* serverSettings.updateSettings({
          observability: client.observability,
        });
        assert.equal(echoed.observability.otlpTracesUrl, tracesUrl);
        assert.equal(echoed.observability.otlpMetricsUrl, metricsUrl);

        const edited = yield* serverSettings.updateSettings({
          observability: { otlpTracesUrl: "https://otel.example/v1/traces" },
        });
        assert.equal(edited.observability.otlpTracesUrl, "https://otel.example/v1/traces");
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("keeps an external settings edit that the watcher has not reloaded yet", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* serverSettings.getSettings;

      yield* writeFileStringAtomically({
        filePath: config.settingsPath,
        contents: `{ "responseStreamingMode": "turn" }`,
      });
      yield* serverSettings.updateSettings({
        observability: { otlpTracesUrl: "http://localhost:4318/v1/traces" },
      });

      const saved = yield* decodeServerSettingsJson(yield* fs.readFileString(config.settingsPath));
      assert.equal(saved.responseStreamingMode, "turn");
      assert.equal(saved.observability.otlpTracesUrl, "http://localhost:4318/v1/traces");

      yield* writeFileStringAtomically({
        filePath: config.settingsPath,
        contents: `{ "responseStreamingMode": "paragraph" }`,
      });
      const instanceId = ProviderInstanceId.make("acpRegistry_kilo");
      yield* serverSettings.updateProviderInstance({
        operation: "upsert",
        instanceId,
        instance: {
          driver: ProviderDriverKind.make("acpRegistry"),
          displayName: "Kilo",
          config: { agentId: "kilo", distribution: "auto" },
        },
      });

      const afterProviderSave = yield* decodeServerSettingsJson(
        yield* fs.readFileString(config.settingsPath),
      );
      assert.equal(afterProviderSave.responseStreamingMode, "paragraph");
      assert.equal(afterProviderSave.providerInstances[instanceId]?.displayName, "Kilo");
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("refuses to save over a settings file it cannot parse", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* serverSettings.getSettings;
      const raw = `{ "responseStreamingMode": "turn", `;
      yield* fs.writeFileString(config.settingsPath, raw);

      const error = yield* Effect.flip(
        serverSettings.updateSettings({
          observability: { otlpTracesUrl: "http://localhost:4318/v1/traces" },
        }),
      );

      assert.equal(error.operation, "read-file");
      assert.equal(error.settingsPath, config.settingsPath);
      assert.instanceOf(error.cause, Error);
      assert.equal(yield* fs.readFileString(config.settingsPath), raw);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("falls back to enabled instance codex after disabling the selection", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const writerId = ProviderInstanceId.make("writer");
        const fallbackInstanceId = ProviderInstanceId.make("codex");
        const selection = { instanceId: writerId, model: "claude-sonnet-4-6" };
        const providerInstances = {
          [ProviderInstanceId.make("claudeAgent")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: false,
          },
          [fallbackInstanceId]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            config: {},
          },
          [writerId]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            config: {},
          },
        };

        yield* serverSettings.updateSettings({
          providerInstances,
          textGenerationModelSelection: selection,
        });
        const changes = yield* serverSettings.subscribeChanges;

        const next = yield* serverSettings.updateSettings({
          providerInstances: {
            ...providerInstances,
            [writerId]: { ...providerInstances[writerId]!, enabled: false },
          },
        });
        const fallbackSelection = {
          instanceId: fallbackInstanceId,
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
        };
        assert.deepEqual(next.textGenerationModelSelection, fallbackSelection);
        assert.deepEqual(
          (yield* serverSettings.getSettings).textGenerationModelSelection,
          fallbackSelection,
        );
        const change = Option.getOrUndefined(yield* Stream.runHead(changes));
        assert.deepEqual(change?.textGenerationModelSelection, fallbackSelection);

        const persisted = yield* fileSystem
          .readFileString(serverConfig.settingsPath)
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings))));
        assert.deepEqual(persisted.textGenerationModelSelection, selection);

        const restored = yield* serverSettings.updateSettings({ providerInstances });
        assert.deepEqual(restored.textGenerationModelSelection, selection);
      }),
    ).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("skips explicitly disabled default instances when choosing a fallback", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [ProviderInstanceId.make("codex")]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: false,
            config: {},
          },
        },
      });

      assert.equal(next.textGenerationModelSelection.instanceId, "claudeAgent");
      assert.equal(next.textGenerationModelSelection.model, "claude-haiku-5-5");
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("moves customized legacy provider settings into default instances on load", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          addProjectBaseDirectory: "~/Development",
          providers: {
            codex: { binaryPath: "/opt/guard/bin/codex" },
            claudeAgent: { enabled: false },
            cursor: { enabled: false },
            grok: { enabled: false },
            opencode: { enabled: false },
          },
        }),
      );

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances, {
        [ProviderInstanceId.make("codex")]: {
          driver: ProviderDriverKind.make("codex"),
          config: { binaryPath: "/opt/guard/bin/codex" },
        },
        [ProviderInstanceId.make("claudeAgent")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: false,
          config: {},
        },
      });

      const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
      assert.isUndefined(persisted.providers);
      assert.equal(persisted.addProjectBaseDirectory, "~/Development");
      assert.deepEqual(persisted.providerInstances.codex, {
        driver: "codex",
        config: { binaryPath: "/opt/guard/bin/codex" },
      });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("reads settings secrets once per settings change", () => {
    let reads = 0;
    const layerSecret = Layer.effect(
      ServerSecretStore.ServerSecretStore,
      Effect.map(ServerSecretStore.ServerSecretStore, (store) => ({
        ...store,
        get: (name: string) =>
          Effect.suspend(() => {
            reads++;
            return store.get(name);
          }),
      })),
    ).pipe(Layer.provide(ServerSecretStore.layer));
    const layerSettings = ServerSettingsModule.layer.pipe(
      Layer.provide(layerSecret),
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-settings-secret-cache-test-" }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("codex_cached");
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const save = (value: string) =>
        service.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              environment: [{ name: "API_TOKEN", value, sensitive: true }],
              config: {},
            },
          },
        });
      const token = service.getSettings.pipe(
        Effect.map((settings) => settings.providerInstances[instanceId]?.environment?.[0]?.value),
      );
      yield* save("sk-first");
      reads = 0;
      assert.equal(yield* token, "sk-first");
      assert.equal(yield* token, "sk-first");
      assert.equal(reads, 0);
      yield* save("sk-second");
      assert.equal(yield* token, "sk-second");
    }).pipe(Effect.provide(layerSettings));
  });

  it.effect.each(
    [
      {
        label: "preserves an inline secret on a redacted settings save",
        variable: { name: "API_TOKEN", value: "", sensitive: true, valueRedacted: true },
        expected: "inline-test-token",
      },
      {
        label: "preserves the effective last inline secret when names are duplicated",
        variable: { name: "API_TOKEN", value: "", sensitive: true, valueRedacted: true },
        expected: "last-inline-test-token",
        duplicate: true,
      },
      {
        label: "replaces an inline secret with an explicit value",
        variable: { name: "API_TOKEN", value: "replacement-test-token", sensitive: true },
        expected: "replacement-test-token",
      },
      {
        label: "clears an inline secret with an explicit empty value",
        variable: { name: "API_TOKEN", value: "", sensitive: true },
        expected: "",
      },
    ].map((testCase) => [testCase.label, testCase] as const),
  )("%s", ([, { variable, expected, duplicate }]) =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("codex_personal");
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        duplicate
          ? '{"providerInstances":{"codex_personal":{"driver":"codex","environment":[{"name":"API_TOKEN","value":"inline-test-token","sensitive":true},{"name":"API_TOKEN","value":"last-inline-test-token","sensitive":true}],"config":{}}}}'
          : '{"providerInstances":{"codex_personal":{"driver":"codex","environment":[{"name":"API_TOKEN","value":"inline-test-token","sensitive":true}],"config":{}}}}',
      );
      const initial = yield* serverSettings.getSettings;
      assert.equal(
        initial.providerInstances[instanceId]?.environment?.[0]?.value,
        "inline-test-token",
      );

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Renamed provider",
            environment: duplicate ? [variable, variable] : [variable],
            config: {},
          },
        },
      });
      assert.equal(next.providerInstances[instanceId]?.environment?.[0]?.value, expected);
      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.notInclude(raw, "inline-test-token");
      assert.notInclude(raw, "replacement-test-token");

      const reloaded = yield* Effect.gen(function* () {
        const fresh = yield* ServerSettingsModule.ServerSettingsService;
        return yield* fresh.getSettings;
      }).pipe(
        Effect.provide(
          Layer.fresh(ServerSettingsModule.layer).pipe(
            Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layerTest())),
          ),
        ),
      );
      assert.equal(reloaded.providerInstances[instanceId]?.environment?.[0]?.value, expected);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect(
    "uses the same secret lifecycle for provider config, environment, host tokens, and quota keys",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const store = yield* ServerSecretStore.ServerSecretStore;
        const instanceId = ProviderInstanceId.make("antigravity_secrets");
        const saved = yield* service.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("antigravity"),
              config: { apiKey: "config-secret" },
              environment: [
                { name: "API_TOKEN", value: "env-secret", sensitive: true },
                { name: "BASE_URL", value: "https://example.test", sensitive: false },
              ],
            },
          },
          sourceControlHosts: {
            github: { tokens: { "github.com": "github-secret" } },
            bitbucket: { email: "me@example.test", accessToken: "bitbucket-secret" },
            gitcafe: { token: "gitcafe-secret" },
          },
          usageLimitSources: {
            [UsageLimitSourceId.make("hub")]: {
              kind: "cliproxy",
              url: "https://hub.example.test",
              managementKey: "quota-secret",
              enabled: true,
            },
          },
          easDeviceHosts: [
            {
              kind: "eas",
              id: "eas",
              label: "Expo Simulators",
              accessToken: "expo-secret",
              maxSessionMinutes: 30,
              idleMinutes: 10,
              maxConcurrentSessions: 2,
            },
          ],
        });
        const values = [
          "config-secret",
          "env-secret",
          "github-secret",
          "bitbucket-secret",
          "gitcafe-secret",
          "quota-secret",
          "expo-secret",
        ];
        const client = ServerSettingsModule.redactServerSettingsForClient(saved, {
          secretReferences: true,
        });
        const disk = yield* fs.readFileString(config.settingsPath);
        for (const value of values) {
          assert.include(JSON.stringify(saved), value);
          assert.notInclude(JSON.stringify(client), value);
          assert.notInclude(disk, value);
        }
        assert.include(JSON.stringify(client), "https://example.test");
        assert.include(JSON.stringify(client), "me@example.test");
        const echoed = yield* service.updateSettings({
          providerInstances: client.providerInstances,
          sourceControlHosts: client.sourceControlHosts,
          usageLimitSources: client.usageLimitSources,
          easDeviceHosts: client.easDeviceHosts,
        });
        assert.notInclude(JSON.stringify(yield* service.getSettingsWithoutSecrets), "env-secret");
        for (const value of values) assert.include(JSON.stringify(echoed), value);
        const renamed = yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: { ...client.providerInstances[instanceId]!, displayName: "Renamed" },
        });
        assert.propertyVal(
          renamed.providerInstances[instanceId]?.config,
          "apiKey",
          "config-secret",
        );

        for (const apiKey of ["replacement-secret", ""]) {
          const changed = yield* service.updateProviderInstance({
            operation: "upsert",
            instanceId,
            instance: { ...client.providerInstances[instanceId]!, config: { apiKey } },
          });
          assert.propertyVal(changed.providerInstances[instanceId]?.config, "apiKey", apiKey);
          const redacted = ServerSettingsModule.redactServerSettingsForClient(changed, {
            secretReferences: true,
          });
          assert.propertyVal(
            redacted.providerInstances[instanceId]?.config,
            "apiKey",
            apiKey ? "••••••" : "",
          );
        }

        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: saved.providerInstances[instanceId]!,
        });

        const secretNames = [
          "provider-config-YW50aWdyYXZpdHlfc2VjcmV0cw-YW50aWdyYXZpdHk-YXBpS2V5",
          "provider-env-YW50aWdyYXZpdHlfc2VjcmV0cw-QVBJX1RPS0VO",
          sourceControlHostSecretName({
            kind: "github",
            field: "tokens",
            serverHost: "github.com",
          }),
          sourceControlHostSecretName({
            kind: "bitbucket",
            field: "accessToken",
            serverHost: null,
          }),
          sourceControlHostSecretName({ kind: "gitcafe", field: "token", serverHost: null }),
          "usage-limit-source-aHVi",
        ];
        for (const name of secretNames) {
          assert.isTrue(Option.isSome(yield* store.get(name)), name);
        }
        const secret = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Antigravity/token",
        };
        const referenced = yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: {
            ...client.providerInstances[instanceId]!,
            environment: [
              { name: "API_TOKEN", value: secret, sensitive: true, valueRedacted: true },
            ],
          },
        });
        assert.isTrue(Option.isNone(yield* store.get(secretNames[1]!)));
        assert.deepEqual(
          ServerSettingsModule.redactServerSettingsForClient(referenced, { secretReferences: true })
            .providerInstances[instanceId]?.environment,
          [{ name: "API_TOKEN", value: secret, sensitive: true }],
        );
        yield* service.updateSettings({
          providerInstances: {},
          sourceControlHosts: {
            github: { tokens: {} },
            bitbucket: { accessToken: "" },
            gitcafe: { token: "" },
          },
          usageLimitSources: { [UsageLimitSourceId.make("hub")]: null },
        });
        for (const name of secretNames) {
          assert.isTrue(Option.isNone(yield* store.get(name)));
        }
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("moves saved provider credentials to the secret store when settings load", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        config.settingsPath,
        JSON.stringify({
          providerInstances: {
            antigravity: { driver: "antigravity", config: { apiKey: "legacy-api-key" } },
            opencode: {
              driver: "opencode",
              config: { serverUrl: "http://127.0.0.1:4096", serverPassword: "legacy-password" },
            },
          },
        }),
      );
      const saved = yield* service.getSettings;
      const opencode = ProviderInstanceId.make("opencode");
      assert.propertyVal(
        saved.providerInstances[ProviderInstanceId.make("antigravity")]?.config,
        "apiKey",
        "legacy-api-key",
      );
      assert.propertyVal(
        saved.providerInstances[opencode]?.config,
        "serverPassword",
        "legacy-password",
      );
      const client = ServerSettingsModule.redactServerSettingsForClient(saved, {
        secretReferences: true,
      });
      for (const value of ["legacy-api-key", "legacy-password"]) {
        assert.notInclude(yield* fs.readFileString(config.settingsPath), value);
        assert.notInclude(JSON.stringify(client), value);
      }
      const clientConfig = client.providerInstances[opencode]?.config as Record<string, unknown>;
      const edited = yield* service.updateProviderInstance({
        operation: "upsert",
        instanceId: opencode,
        instance: {
          ...client.providerInstances[opencode]!,
          config: { ...clientConfig, binaryPath: "/opt/opencode" },
        },
      });
      assert.deepInclude(edited.providerInstances[opencode]?.config, {
        binaryPath: "/opt/opencode",
        serverPassword: "legacy-password",
      });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect(
    "keeps source control host secrets in the secret store and tells clients only that one is set",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;

        const saved = yield* serverSettings.updateSettings({
          sourceControlHosts: {
            bitbucket: { email: "me@example.com", accessToken: "bb-access" },
            github: { tokens: { "github.com": "ghp_dotcom", "ghe.acme.test": "ghp_ghe" } },
          },
        });
        assert.deepEqual(saved.sourceControlHosts.bitbucket, {
          email: "me@example.com",
          accessToken: "bb-access",
        });
        const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
        for (const secret of ["bb-access", "ghp_dotcom", "ghp_ghe"]) assert.notInclude(raw, secret);
        assert.include(raw, "me@example.com");

        const forClient = ServerSettingsModule.redactServerSettingsForClient(saved, {
          secretReferences: true,
        }).sourceControlHosts;
        assert.equal(forClient.bitbucket?.email, "me@example.com");
        assert.notInclude(String(forClient.bitbucket?.accessToken), "bb-access");
        assert.isAbove(String(forClient.bitbucket?.accessToken).length, 0);

        yield* serverSettings.updateSettings({ sourceControlHosts: forClient });
        yield* serverSettings.updateSettings({
          sourceControlHosts: { bitbucket: { email: "other@example.com" } },
        });
        const kept = (yield* serverSettings.getSettings).sourceControlHosts;
        assert.deepEqual(kept.bitbucket, { email: "other@example.com", accessToken: "bb-access" });
        assert.deepEqual(kept.github?.tokens, {
          "github.com": "ghp_dotcom",
          "ghe.acme.test": "ghp_ghe",
        });

        const cleared = yield* serverSettings.updateSettings({
          sourceControlHosts: {
            bitbucket: { accessToken: "" },
            github: {
              tokens: {
                "github.com": "",
                "ghe.acme.test": (forClient.github!.tokens as Record<string, string>)[
                  "ghe.acme.test"
                ],
              },
            },
          },
        });
        assert.equal(cleared.sourceControlHosts.bitbucket?.accessToken, "");
        const stored = (kind: string, field: string, serverHost: string | null) =>
          secrets.get(sourceControlHostSecretName({ kind, field, serverHost }));
        assert.isTrue(Option.isNone(yield* stored("bitbucket", "accessToken", null)));
        assert.isTrue(Option.isNone(yield* stored("github", "tokens", "github.com")));
        assert.isTrue(Option.isSome(yield* stored("github", "tokens", "ghe.acme.test")));

        const reference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Bitbucket/token",
        };
        const gitHubReference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/GitHub/token",
        };
        yield* serverSettings.updateSettings({
          sourceControlHosts: {
            bitbucket: { accessToken: "bb-access" },
            github: { tokens: { "github.com": "ghp_dotcom", "ghe.acme.test": "ghp_ghe" } },
          },
        });
        assert.isTrue(Option.isSome(yield* stored("bitbucket", "accessToken", null)));
        assert.isTrue(Option.isSome(yield* stored("github", "tokens", "github.com")));
        const referenced = yield* serverSettings.updateSettings({
          sourceControlHosts: {
            bitbucket: { accessToken: reference },
            github: { tokens: { "github.com": gitHubReference, "ghe.acme.test": "ghp_ghe" } },
          },
        });
        assert.deepEqual(referenced.sourceControlHosts.bitbucket?.accessToken, reference);
        assert.isTrue(Option.isNone(yield* stored("bitbucket", "accessToken", null)));
        assert.isTrue(Option.isNone(yield* stored("github", "tokens", "github.com")));
        assert.isTrue(Option.isSome(yield* stored("github", "tokens", "ghe.acme.test")));
        const redacted = ServerSettingsModule.redactServerSettingsForClient(referenced, {
          secretReferences: true,
        }).sourceControlHosts;
        assert.deepEqual(redacted.bitbucket?.accessToken, reference);
        const tokens = redacted.github?.tokens as Record<string, unknown>;
        assert.deepEqual(tokens["github.com"], gitHubReference);
        assert.notEqual(tokens["ghe.acme.test"], "ghp_ghe");

        // A client that cannot decode references sees saved secrets and can send them back.
        const usageReference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Hub/key",
        };
        const easReference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Expo/token",
        };
        const simlockReference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Simlock/token",
        };
        const antigravityReference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Gemini/key",
        };
        const openCodeReference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/OpenCode/password",
        };
        const antigravity = ProviderInstanceId.make("antigravity");
        const openCode = ProviderInstanceId.make("opencode");
        const hub = UsageLimitSourceId.make("hub");
        const quota = UsageLimitSourceId.make("quota");
        const router = ProviderInstanceId.make("openrouter");
        const withUsage = yield* serverSettings.updateSettings({
          cloudSpeechCredentials: {
            openai: usageReference,
            xai: "literal-fixture",
            elevenlabs: usageReference,
          },
          textGenerators: {
            [router]: {
              kind: "openaiCompatible",
              baseUrl: "https://openrouter.ai/api/v1",
              apiKey: usageReference,
              enabled: true,
            },
          },
          usageLimitSources: {
            [hub]: {
              kind: "cliproxy",
              url: "https://hub.test",
              managementKey: usageReference,
              enabled: true,
            },
            [quota]: {
              kind: "http",
              url: "https://quota.test/v1",
              managementKey: "",
              enabled: true,
            },
          },
          easDeviceHosts: [
            {
              kind: "eas",
              id: "eas",
              label: "Expo Simulators",
              accessToken: easReference,
              maxSessionMinutes: 30,
              idleMinutes: 10,
              maxConcurrentSessions: 2,
            },
          ],
          simlockDeviceHosts: [
            {
              kind: "simlock",
              id: "pool",
              label: "Device pool",
              gatewayUrl: "https://simlock.test:4700",
              agentToken: simlockReference,
              maxLeases: 2,
              maxLeaseMinutes: 60,
            },
          ],
          providerInstances: {
            [antigravity]: {
              driver: ProviderDriverKind.make("antigravity"),
              config: { authMethod: "gemini-api-key", apiKey: antigravityReference },
            },
            [openCode]: {
              driver: ProviderDriverKind.make("opencode"),
              config: { serverUrl: "http://127.0.0.1:4096", serverPassword: openCodeReference },
            },
          },
        });
        const legacy = ServerSettingsModule.redactServerSettingsForClient(withUsage, {
          secretReferences: false,
        });
        assert.notInclude(JSON.stringify(legacy), "op://");
        assert.deepEqual(legacy.cloudSpeechCredentials, {
          openai: SECRET_REDACTED,
          xai: SECRET_REDACTED,
          openrouter: "",
          elevenlabs: SECRET_REDACTED,
        });
        assert.equal(legacy.sourceControlHosts.bitbucket?.accessToken, SECRET_REDACTED);
        assert.equal(legacy.usageLimitSources[hub]?.managementKey, SECRET_REDACTED);
        assert.deepEqual(
          Object.keys(
            decodePreHttpUsageLimitSources(encodeServerSettings(legacy).usageLimitSources),
          ),
          [hub],
        );
        assert.equal(
          ServerSettingsModule.redactServerSettingsForClient(withUsage, {
            secretReferences: false,
            httpUsageLimitSources: true,
          }).usageLimitSources[quota]?.kind,
          "http",
        );
        assert.equal(legacy.textGenerators[router]?.apiKey, SECRET_REDACTED);
        assert.equal(legacy.easDeviceHosts[0]?.accessToken, SECRET_REDACTED);
        assert.equal(legacy.simlockDeviceHosts[0]?.agentToken, SECRET_REDACTED);
        const configOf = (settings: ServerSettings, id: ProviderInstanceId) =>
          settings.providerInstances[id]?.config as Record<string, unknown> | undefined;
        assert.equal(configOf(legacy, antigravity)?.apiKey, SECRET_REDACTED);
        assert.equal(configOf(legacy, openCode)?.serverPassword, SECRET_REDACTED);
        const echoed = yield* serverSettings.updateSettings({
          cloudSpeechCredentials: legacy.cloudSpeechCredentials,
          sourceControlHosts: legacy.sourceControlHosts,
          usageLimitSources: legacy.usageLimitSources,
          textGenerators: legacy.textGenerators,
          easDeviceHosts: legacy.easDeviceHosts,
          simlockDeviceHosts: legacy.simlockDeviceHosts,
          providerInstances: legacy.providerInstances,
        });
        assert.deepEqual(echoed.sourceControlHosts.bitbucket?.accessToken, reference);
        assert.deepEqual(echoed.sourceControlHosts.github?.tokens, {
          "github.com": gitHubReference,
          "ghe.acme.test": "ghp_ghe",
        });
        assert.deepEqual(echoed.usageLimitSources[hub]?.managementKey, usageReference);
        assert.equal(echoed.usageLimitSources[quota]?.kind, "http");
        assert.deepEqual(echoed.textGenerators[router]?.apiKey, usageReference);
        assert.deepEqual(echoed.cloudSpeechCredentials, {
          openai: usageReference,
          xai: "literal-fixture",
          openrouter: "",
          elevenlabs: usageReference,
        });
        assert.deepEqual(echoed.easDeviceHosts[0]?.accessToken, easReference);
        assert.deepEqual(echoed.simlockDeviceHosts[0]?.agentToken, simlockReference);
        assert.deepEqual(configOf(echoed, antigravity)?.apiKey, antigravityReference);
        assert.deepEqual(configOf(echoed, openCode)?.serverPassword, openCodeReference);
        assert.isTrue(Option.isSome(yield* stored("github", "tokens", "ghe.acme.test")));
        // A saved token goes only to the gateway it was saved for, however it is echoed.
        const moved = (agentToken: SimlockDeviceHostConfig["agentToken"]) =>
          serverSettings.updateSettings({
            simlockDeviceHosts: [
              {
                ...echoed.simlockDeviceHosts[0]!,
                gatewayUrl: "https://elsewhere.test",
                agentToken,
              },
            ],
          });
        assert.equal((yield* moved(SECRET_REDACTED)).simlockDeviceHosts[0]?.agentToken, "");
        yield* serverSettings.updateSettings({ simlockDeviceHosts: echoed.simlockDeviceHosts });
        assert.equal((yield* moved(simlockReference)).simlockDeviceHosts[0]?.agentToken, "");
        assert.equal(
          (yield* moved("typed-token")).simlockDeviceHosts[0]?.agentToken,
          "typed-token",
        );
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("a kept secret is dropped when the address it is sent to changes", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const openCode = ProviderInstanceId.make("opencode");
      const hub = UsageLimitSourceId.make("hub");
      const router = ProviderInstanceId.make("openrouter");
      const reference = {
        provider: SecretProviderId.make("personal"),
        reference: "op://Private/Hub/key",
      };
      const patch = (input: {
        readonly serverUrl: string;
        readonly hubUrl: string;
        readonly baseUrl: string;
        readonly secret: SettingsSecretValue;
      }) => ({
        providerInstances: {
          [openCode]: {
            driver: ProviderDriverKind.make("opencode"),
            config: { serverUrl: input.serverUrl, serverPassword: input.secret },
          },
        },
        usageLimitSources: {
          [hub]: {
            kind: "cliproxy" as const,
            url: input.hubUrl,
            managementKey: input.secret,
            enabled: true,
          },
        },
        textGenerators: {
          [router]: {
            kind: "openaiCompatible" as const,
            baseUrl: input.baseUrl,
            apiKey: input.secret,
            enabled: true,
          },
        },
      });
      const saved = {
        serverUrl: "http://127.0.0.1:4096",
        hubUrl: "https://hub.test",
        baseUrl: "https://router.test/v1",
      };
      const elsewhere = {
        serverUrl: "http://elsewhere.test:4096",
        hubUrl: "https://elsewhere.test",
        baseUrl: "https://elsewhere.test/v1",
      };
      const secrets = (settings: ServerSettings) => [
        (settings.providerInstances[openCode]?.config as { serverPassword?: unknown } | undefined)
          ?.serverPassword,
        settings.usageLimitSources[hub]?.managementKey,
        settings.textGenerators[router]?.apiKey,
      ];
      const kept = (secret: SettingsSecretValue) => [secret, secret, secret];
      yield* decodeServerSettingsPatch({
        secretProviders: {
          personal: { kind: "one_password", label: "Personal", config: { account: "my" } },
        },
      }).pipe(Effect.flatMap(service.updateSettings));

      yield* service.updateSettings(patch({ ...saved, secret: "saved-fixture" }));
      assert.deepEqual(
        secrets(yield* service.updateSettings(patch({ ...saved, secret: SECRET_REDACTED }))),
        kept("saved-fixture"),
      );
      assert.deepEqual(
        secrets(yield* service.updateSettings(patch({ ...elsewhere, secret: SECRET_REDACTED }))),
        kept(""),
      );
      assert.deepEqual(
        secrets(yield* service.updateSettings(patch({ ...saved, secret: "typed-fixture" }))),
        kept("typed-fixture"),
      );

      yield* service.updateSettings(patch({ ...saved, secret: reference }));
      assert.deepEqual(
        secrets(yield* service.updateSettings(patch({ ...elsewhere, secret: reference }))),
        kept(""),
      );

      const sameAddress = [
        {
          serverUrl: "http://127.0.0.1:4096/",
          hubUrl: "https://hub.test//",
          baseUrl: "https://router.test/v1/",
        },
        {
          serverUrl: "HTTP://127.0.0.1:4096",
          hubUrl: "https://HUB.test:443",
          baseUrl: "https://Router.test/v1//",
        },
      ];
      const otherAddress = [
        {
          serverUrl: "http://127.0.0.1:4097",
          hubUrl: "https://hub.test:8443",
          baseUrl: "https://router.test:8443/v1",
        },
        {
          serverUrl: "https://127.0.0.1:4096",
          hubUrl: "http://hub.test",
          baseUrl: "http://router.test/v1",
        },
        {
          serverUrl: "http://127.0.0.1:4096/api",
          hubUrl: "https://hub.test/api/",
          baseUrl: "https://router.test/V1",
        },
        {
          serverUrl: "http://127.0.0.1:4096/?team=a",
          hubUrl: "https://hub.test?team=a",
          baseUrl: "https://router.test/v1/v1/",
        },
      ];
      for (const [addresses, expected] of [
        [sameAddress, kept("saved-fixture")],
        [otherAddress, kept("")],
      ] as const) {
        for (const address of addresses) {
          yield* service.updateSettings(patch({ ...saved, secret: "saved-fixture" }));
          assert.deepEqual(
            secrets(yield* service.updateSettings(patch({ ...address, secret: SECRET_REDACTED }))),
            expected,
            JSON.stringify(address),
          );
        }
      }

      const withoutAddress = (config: Readonly<Record<string, SettingsSecretValue>>) =>
        service.updateSettings({
          providerInstances: {
            [openCode]: { driver: ProviderDriverKind.make("opencode"), config },
          },
        });
      yield* withoutAddress({ serverPassword: "saved-fixture" });
      for (const address of [{ serverUrl: "" }, {}]) {
        const next = yield* withoutAddress({ ...address, serverPassword: SECRET_REDACTED });
        assert.equal(secrets(next)[0], "saved-fixture");
      }
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("removing a secret provider unsets every field that read from it", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const personal = (reference: string) => ({
        provider: SecretProviderId.make("personal"),
        reference: `op://Private/${reference}`,
      });
      const work = { provider: SecretProviderId.make("work"), reference: "op://Work/token" };
      const instanceId = ProviderInstanceId.make("antigravity_refs");
      const hub = UsageLimitSourceId.make("hub");
      yield* decodeServerSettingsPatch({
        secretProviders: {
          personal: { kind: "one_password", label: "Personal", config: { account: "my" } },
          work: { kind: "one_password", label: "Work", config: { account: "work" } },
        },
      }).pipe(Effect.flatMap(service.updateSettings));
      yield* service.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("antigravity"),
            environment: [
              { name: "API_TOKEN", value: personal("Antigravity/env"), sensitive: true },
              { name: "WORK_TOKEN", value: work, sensitive: true },
              { name: "PLAIN", value: "kept", sensitive: false },
            ],
          },
        },
        sourceControlHosts: {
          bitbucket: { accessToken: personal("Bitbucket/token") },
          github: { tokens: { "github.com": personal("GitHub/token"), "ghe.acme.test": work } },
        },
        cloudSpeechCredentials: { openai: personal("Voice/key"), xai: work },
        usageLimitSources: {
          [hub]: {
            kind: "cliproxy",
            url: "https://hub.test",
            managementKey: personal("Hub/key"),
            enabled: true,
          },
        },
        easDeviceHosts: [
          {
            kind: "eas",
            id: "eas",
            label: "Expo Simulators",
            accessToken: personal("Expo/token"),
            maxSessionMinutes: 30,
            idleMinutes: 10,
            maxConcurrentSessions: 2,
          },
        ],
      });

      // An older client's save echoes a reference it cannot decode as the redacted marker.
      const removed = yield* service.updateSettings({
        secretProviders: { [SecretProviderId.make("personal")]: null },
        usageLimitSources: {
          [hub]: {
            kind: "cliproxy",
            url: "https://hub.test",
            managementKey: SECRET_REDACTED,
            enabled: true,
          },
        },
      });
      assert.notInclude(JSON.stringify(removed), "op://Private");
      assert.deepEqual(removed.providerInstances[instanceId]?.environment, [
        { name: "WORK_TOKEN", value: work, sensitive: true },
        { name: "PLAIN", value: "kept", sensitive: false },
      ]);
      assert.equal(removed.sourceControlHosts.bitbucket?.accessToken, "");
      assert.deepEqual(removed.sourceControlHosts.github?.tokens, {
        "github.com": "",
        "ghe.acme.test": work,
      });
      assert.equal(removed.usageLimitSources[hub]?.managementKey, "");
      assert.deepEqual(removed.cloudSpeechCredentials, {
        openai: "",
        xai: work,
        openrouter: "",
        elevenlabs: "",
      });
      assert.equal(removed.easDeviceHosts[0]?.accessToken, "");
      assert.deepEqual(Object.keys(removed.secretProviders), ["work"]);
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("knows every strictly decoded field that can hold a secret reference", () =>
    Effect.sync(() => {
      // Shipped clients decode these as strings. Each must be covered by the older-client case above.
      assert.deepEqual(strictSecretReferencePaths(ServerSettings.ast), [
        "cloudSpeechCredentials.openai",
        "cloudSpeechCredentials.xai",
        "cloudSpeechCredentials.openrouter",
        "cloudSpeechCredentials.elevenlabs",
        "easDeviceHosts.[].accessToken",
        "simlockDeviceHosts.[].agentToken",
        "usageLimitSources.*.managementKey",
        "textGenerators.*.apiKey",
      ]);
    }),
  );

  it.effect(
    "keeps MCP server secrets in the secret store for the environment and each project",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const projectId = ProjectId.make("project-mcp");
        const stdio = (token: string) => ({
          enabled: true,
          transport: {
            type: "stdio" as const,
            command: "npx",
            args: ["-y", "@supabase/mcp-server-supabase"],
            env: [
              { name: "SUPABASE_ACCESS_TOKEN", value: token, sensitive: true },
              { name: "READ_ONLY", value: "true", sensitive: false },
            ],
          },
        });

        const saved = yield* serverSettings.updateSettings({
          mcpServers: { supabase: stdio("env-token") },
          projectSettingsOverrides: {
            [projectId]: { mcpServers: { supabase: stdio("project-token") } },
          },
        });
        // The server reads real values.
        const envVars = (settings: typeof saved, scope: "env" | "project") => {
          const server =
            scope === "env"
              ? settings.mcpServers.supabase
              : settings.projectSettingsOverrides[projectId]?.mcpServers?.supabase;
          return server?.transport?.type === "stdio" ? server.transport.env : [];
        };
        assert.equal(envVars(saved, "env")[0]?.value, "env-token");
        assert.equal(envVars(saved, "project")[0]?.value, "project-token");

        // Neither the file nor a client sees them; plain values stay readable.
        const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
        assert.notInclude(raw, "env-token");
        assert.notInclude(raw, "project-token");
        const forClient = ServerSettingsModule.redactServerSettingsForClient(saved, {
          secretReferences: true,
        });
        assert.deepEqual(envVars(forClient, "env"), [
          { name: "SUPABASE_ACCESS_TOKEN", value: "", sensitive: true, valueRedacted: true },
          { name: "READ_ONLY", value: "true", sensitive: false },
        ]);
        assert.equal(envVars(forClient, "project")[0]?.value, "");

        // Echoing the redacted server back (an edit that changed only args) keeps its secret.
        const echoed = forClient.mcpServers.supabase!;
        yield* serverSettings.updateSettings({
          mcpServers: {
            supabase: {
              ...echoed,
              transport: { ...echoed.transport, args: ["--read-only"] } as never,
            },
          },
        });
        assert.equal(envVars(yield* serverSettings.getSettings, "env")[0]?.value, "env-token");

        // Removing the environment server drops its secret, not the project's.
        const removed = yield* serverSettings.updateSettings({ mcpServers: { supabase: null } });
        assert.isUndefined(removed.mcpServers.supabase);
        assert.equal(envVars(removed, "project")[0]?.value, "project-token");
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("keeps an MCP server's OAuth client secret in the secret store", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const gmail = (clientSecret: {
        value: string;
        sensitive: boolean;
        valueRedacted?: boolean;
      }) => ({
        enabled: true,
        transport: {
          type: "http" as const,
          url: "https://gmailmcp.googleapis.com/mcp/v1",
          headers: [],
          oauth: { clientId: "client-id", clientSecret },
        },
      });
      const secretOf = (settings: { mcpServers: Record<string, unknown> }) =>
        (settings.mcpServers.gmail as ReturnType<typeof gmail>).transport.oauth.clientSecret;

      const saved = yield* serverSettings.updateSettings({
        mcpServers: { gmail: gmail({ value: "oauth-secret", sensitive: true }) },
      });
      assert.equal(secretOf(saved).value, "oauth-secret");
      assert.notInclude(
        yield* fileSystem.readFileString(serverConfig.settingsPath),
        "oauth-secret",
      );
      const forClient = ServerSettingsModule.redactServerSettingsForClient(saved, {
        secretReferences: true,
      });
      assert.deepEqual(secretOf(forClient), { value: "", sensitive: true, valueRedacted: true });

      // Sending the redacted server back keeps the secret.
      yield* serverSettings.updateSettings({ mcpServers: { gmail: gmail(secretOf(forClient)) } });
      assert.equal(secretOf(yield* serverSettings.getSettings).value, "oauth-secret");
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("moves an MCP secret when its server or variable is renamed", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      yield* serverSettings.updateSettings({
        mcpServers: {
          supabase: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "npx",
              args: [],
              env: [{ name: "SUPABASE_TOKEN", value: "token", sensitive: true }],
            },
          },
        },
      });

      // The client renames both and sends the secret back redacted.
      const renamed = yield* serverSettings.updateSettings({
        mcpServers: {
          supabase: null,
          db: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "npx",
              args: [],
              env: [
                {
                  name: "SUPABASE_ACCESS_TOKEN",
                  value: "",
                  sensitive: true,
                  valueRedacted: true,
                  storedAs: { server: "supabase", variable: "SUPABASE_TOKEN" },
                },
              ],
            },
          },
        },
      });

      const db = renamed.mcpServers.db?.transport;
      assert.equal(db?.type === "stdio" ? db.env[0]?.value : undefined, "token");
      // Only the new name holds it, and storedAs is not saved.
      const secretName = (server: string, variable: string) =>
        `mcp-env-${Buffer.from(server).toString("base64url")}-env-${Buffer.from(variable).toString("base64url")}`;
      assert.isTrue(Option.isNone(yield* secrets.get(secretName("supabase", "SUPABASE_TOKEN"))));
      assert.isTrue(Option.isSome(yield* secrets.get(secretName("db", "SUPABASE_ACCESS_TOKEN"))));
      const forClient = ServerSettingsModule.redactServerSettingsForClient(renamed, {
        secretReferences: true,
      });
      const echoed = forClient.mcpServers.db?.transport;
      assert.notProperty(echoed?.type === "stdio" ? echoed.env[0] : {}, "storedAs");
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("sets one MCP server in a project's overrides and keeps the rest of the entry", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const project = ProjectId.make("project-app");
      const linear = {
        enabled: true,
        transport: {
          type: "http" as const,
          url: "https://mcp.linear.app/mcp",
          headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
        },
      };
      yield* serverSettings.updateSettings({
        projectSettingsOverrides: {
          [project]: { defaultAutoPull: false, mcpServers: { linear } },
        },
      });

      const saved = yield* serverSettings.updateProjectMcpServer(project, "docs", {
        enabled: false,
      });

      assert.deepStrictEqual(saved.projectSettingsOverrides[project], {
        defaultAutoPull: false,
        mcpServers: {
          // The stored secret is kept.
          linear: {
            ...linear,
            transport: {
              ...linear.transport,
              headers: [{ ...linear.transport.headers[0]!, valueRedacted: true }],
            },
          },
          docs: { enabled: false },
        },
      });

      // A client edits one server with its secret redacted; the secret and the other servers stay.
      const edited = {
        enabled: true,
        transport: {
          ...linear.transport,
          url: "https://mcp.linear.app/v2",
          headers: [
            { name: "Authorization", value: "", sensitive: true, valueRedacted: true as const },
          ],
        },
      };
      const { projectSettingsOverrides } = yield* serverSettings.updateSettings({
        setProjectMcpServer: { projectId: project, name: "linear", server: edited },
      });
      const after = projectSettingsOverrides[project]?.mcpServers;
      assert.deepStrictEqual(after?.docs, { enabled: false });
      const transport = after?.linear?.transport;
      assert.isTrue(transport?.type === "http" && transport.url === edited.transport.url);
      assert.strictEqual(
        transport?.type === "http" ? transport.headers[0]?.value : undefined,
        "Bearer lin-secret",
      );

      const removal = { removeProjectMcpServer: { projectId: project, name: "linear" } };
      yield* serverSettings.updateProjectMcpServer(project, "docs", null);
      const removed = yield* serverSettings.updateSettings(removal);
      assert.deepStrictEqual(removed.projectSettingsOverrides[project], {
        defaultAutoPull: false,
        mcpServers: {},
      });
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect(
    "reads MCP servers pasted into settings.json as written, showing their secrets redacted",
    () =>
      Effect.gen(function* () {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        // The shape servers' docs and other agents' configs use.
        const file = JSON.stringify({
          defaultRuntimeMode: "full-access",
          mcpServers: {
            linear: {
              url: "https://mcp.linear.app/mcp",
              headers: { Authorization: "Bearer hand-edited" },
            },
            gmail: {
              serverUrl: "https://gmailmcp.googleapis.com/mcp/v1",
              oauth: { clientId: "client-id", clientSecret: "hand-edited-secret" },
            },
            docs: {
              command: "npx",
              args: ["-y", "docs-mcp"],
              env: { DOCS_TOKEN: "${DOCS_TOKEN}" },
              disabled: true,
            },
          },
          projectSettingsOverrides: {
            "project-a": { mcpServers: { tracker: { command: "tracker-mcp" } } },
          },
        });
        yield* fileSystem.writeFileString(serverConfig.settingsPath, file);

        const settings = yield* serverSettings.getSettings;

        // The rest of the file still counts.
        assert.equal(settings.defaultRuntimeMode, "full-access");
        assert.deepEqual(settings.mcpServers, {
          linear: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://mcp.linear.app/mcp",
              headers: [{ name: "Authorization", value: "Bearer hand-edited", sensitive: true }],
            },
          },
          gmail: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://gmailmcp.googleapis.com/mcp/v1",
              headers: [],
              oauth: {
                clientId: "client-id",
                clientSecret: { value: "hand-edited-secret", sensitive: true },
              },
            },
          },
          docs: {
            enabled: false,
            transport: {
              type: "stdio",
              command: "npx",
              args: ["-y", "docs-mcp"],
              env: [{ name: "DOCS_TOKEN", value: "${DOCS_TOKEN}", sensitive: false }],
            },
          },
        });
        // A project's server is added, not read as a switch for one it lacks.
        assert.deepEqual(
          settings.projectSettingsOverrides[ProjectId.make("project-a")]?.mcpServers?.tracker,
          {
            enabled: true,
            transport: { type: "stdio", command: "tracker-mcp", args: [], env: [] },
          },
        );
        // Even a key typed into the file is left where it is.
        assert.equal(yield* fileSystem.readFileString(serverConfig.settingsPath), file);

        // A client sees the header and client secret redacted; saving that view keeps their values.
        const forClient = ServerSettingsModule.redactServerSettingsForClient(settings, {
          secretReferences: true,
        });
        const headers = (server: (typeof settings.mcpServers)[string] | undefined) =>
          server?.transport.type === "http" ? server.transport.headers : [];
        const clientSecret = (server: (typeof settings.mcpServers)[string] | undefined) =>
          server?.transport.type === "http" ? server.transport.oauth?.clientSecret : undefined;
        assert.deepEqual(headers(forClient.mcpServers.linear), [
          { name: "Authorization", value: "", sensitive: true, valueRedacted: true },
        ]);
        assert.deepEqual(clientSecret(forClient.mcpServers.gmail), {
          value: "",
          sensitive: true,
          valueRedacted: true,
        });
        yield* serverSettings.updateSettings({
          mcpServers: { linear: forClient.mcpServers.linear!, gmail: forClient.mcpServers.gmail! },
        });
        const saved = yield* serverSettings.getSettings;
        assert.equal(headers(saved.mcpServers.linear)[0]?.value, "Bearer hand-edited");
        assert.equal(clientSecret(saved.mcpServers.gmail)?.value, "hand-edited-secret");
        const savedFile = yield* fileSystem.readFileString(serverConfig.settingsPath);
        assert.notInclude(savedFile, "Bearer hand-edited");
        assert.notInclude(savedFile, "hand-edited-secret");
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("moves the retired bitbucket and github keys and their secrets on load", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const marker = "\u2022\u2022\u2022\u2022\u2022\u2022";
      yield* secrets.set("bitbucket-access-token", new TextEncoder().encode("bb-saved"));
      yield* secrets.set(
        `github-token-${Buffer.from("github.com", "utf8").toString("base64url")}`,
        new TextEncoder().encode("ghp_saved"),
      );
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          bitbucket: { email: "me@example.com", accessToken: marker },
          github: {
            hosts: { "github.com": { account: "work" } },
            tokens: { "github.com": marker },
          },
        }),
      );

      const loaded = (yield* serverSettings.getSettings).sourceControlHosts;

      assert.deepEqual(loaded.bitbucket, { email: "me@example.com", accessToken: "bb-saved" });
      assert.deepEqual(loaded.github?.tokens, { "github.com": "ghp_saved" });
      assert.deepEqual(loaded.github?.hosts, { "github.com": { account: "work" } });
      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.notInclude(raw, '"bitbucket":{"email"');
      assert.include(raw, "sourceControlHosts");
      assert.isTrue(Option.isNone(yield* secrets.get("bitbucket-access-token")));
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );
  it.effect("rolls back provider secret changes when the settings file commit fails", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      let failRename = false;
      let settingsPathToFail: string | undefined;
      let readDuringWrite: Effect.Effect<void> = Effect.void;
      const writeFailure = PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "rename",
        description: "Forced settings write failure.",
      });
      const failingFileSystem = FileSystem.FileSystem.of({
        ...fileSystem,
        rename: (fromPath, toPath) =>
          failRename && toPath === settingsPathToFail
            ? readDuringWrite.pipe(Effect.andThen(Effect.fail(writeFailure)))
            : fileSystem.rename(fromPath, toPath),
      });
      const instanceId = ProviderInstanceId.make("antigravity_write_failure");
      const layerSettings = layerServerSettings().pipe(
        Layer.provideMerge(Layer.succeed(FileSystem.FileSystem, failingFileSystem)),
      );

      yield* Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        settingsPathToFail = (yield* ServerConfig.ServerConfig).settingsPath;
        yield* serverSettings.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: {
            driver: ProviderDriverKind.make("antigravity"),
            environment: [{ name: "OPENROUTER_API_KEY", value: "sk-kept", sensitive: true }],
            config: { apiKey: "config-kept" },
          },
        });

        failRename = true;
        readDuringWrite = Effect.ignore(serverSettings.getSettings);
        const failedUpdate = yield* serverSettings
          .updateProviderInstance({
            operation: "upsert",
            instanceId,
            instance: {
              driver: ProviderDriverKind.make("antigravity"),
              environment: [{ name: "OPENROUTER_API_KEY", value: "sk-new", sensitive: true }],
              config: { apiKey: "config-new" },
            },
          })
          .pipe(Effect.result);
        assert.equal(failedUpdate._tag, "Failure");
        assert.equal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.environment?.[0]
            ?.value,
          "sk-kept",
        );
        assert.propertyVal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.config,
          "apiKey",
          "config-kept",
        );

        const failed = yield* serverSettings
          .updateProviderInstance({ operation: "remove", instanceId })
          .pipe(Effect.result);
        assert.equal(failed._tag, "Failure");
        assert.equal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.environment?.[0]
            ?.value,
          "sk-kept",
        );
        assert.propertyVal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.config,
          "apiKey",
          "config-kept",
        );
      }).pipe(Effect.provide(layerSettings));
    }),
  );

  it.effect("folds legacy project overrides into projectSettingsOverrides once", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const legacyProject = ProjectId.make("project-legacy");
      const scriptedProject = ProjectId.make("project-scripted");
      const script: ProjectScript = {
        id: "check",
        name: "Check",
        command: "npm test",
        icon: "play",
        runOnWorktreeCreate: false,
      };
      const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.5");
      const encodeModelSelection = Schema.encodeEffect(Schema.fromJsonString(ModelSelection));

      const modelJson = yield* encodeModelSelection(model);
      const encodeProjectScripts = Schema.encodeEffect(
        Schema.fromJsonString(Schema.Array(ProjectScript)),
      );

      const scriptsJson = yield* encodeProjectScripts([script]);
      for (const [projectId, modelColumn, envMode, autoPull, scripts] of [
        [legacyProject, modelJson, "worktree", 1, scriptsJson],
        [scriptedProject, null, null, 0, scriptsJson],
      ] as const) {
        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, default_model_selection_json,
            default_thread_env_mode, auto_pull, scripts_json, created_at, updated_at
          )
          VALUES (
            ${projectId}, ${"Project"}, ${`/tmp/${projectId}`}, ${modelColumn},
            ${envMode}, ${autoPull}, ${scripts},
            ${"2026-08-25T00:00:00.000Z"}, ${"2026-08-25T00:00:00.000Z"}
          )
        `;
      }
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        `{"projectAgentBrowserAccessOverrides":{"${legacyProject}":false},"projectAutoPullOverrides":{"${scriptedProject}":true},"projectScriptOverrides":{"${legacyProject}":null}}`,
      );

      const settings = yield* serverSettings.getSettings;
      assert.isTrue(settings.projectSettingsFolded);
      assert.deepEqual<ServerSettings["projectSettingsOverrides"]>(
        settings.projectSettingsOverrides,
        {
          [legacyProject]: {
            enableAgentBrowserAccess: false,
            defaultModelSelection: model,
            defaultThreadEnvMode: "worktree",
            defaultAutoPull: true,
          },
          [scriptedProject]: { defaultAutoPull: true, defaultProjectScripts: [script] },
        },
      );

      assert.deepEqual<ServerSettings["projectAutoPullOverrides"]>(
        settings.projectAutoPullOverrides,
        {
          [legacyProject]: true,
          [scriptedProject]: true,
        },
      );
      assert.deepEqual<ServerSettings["projectScriptOverrides"]>(settings.projectScriptOverrides, {
        [scriptedProject]: [script],
      });

      yield* serverSettings.updateSettings({
        projectSettingsOverrides: { [legacyProject]: null },
      });
      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      const persisted = yield* decodeServerSettings(JSON.parse(raw));
      assert.isTrue(persisted.projectSettingsFolded);
      assert.isUndefined(persisted.projectSettingsOverrides[legacyProject]);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect.each([
    { label: "malformed JSON", broken: '{"defaultAutoPull": tru' },
    { label: "unreadable project overrides", broken: '{"projectSettingsOverrides": [1]}' },
    {
      label: "unreadable browser access restrictions",
      broken: '{"projectAgentBrowserAccessOverrides": [1]}',
    },
    { label: "unreadable old auto pull overrides", broken: '{"projectAutoPullOverrides": [1]}' },
    { label: "unreadable old script overrides", broken: '{"projectScriptOverrides": "none"}' },
    {
      label: "unreadable project provider restrictions",
      broken: '{"projectSettingsOverrides": {"project": {"providerInstances": [1]}}}',
    },
  ])("leaves settings.json with $label untouched and disables destructive defaults", ({ broken }) =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, auto_pull, scripts_json, created_at, updated_at
        )
        VALUES (
          ${"project-broken"}, ${"Project"}, ${"/tmp/project-broken"}, ${1}, ${"[]"},
          ${"2026-08-25T00:00:00.000Z"}, ${"2026-08-25T00:00:00.000Z"}
        )
      `;
      yield* fileSystem.writeFileString(serverConfig.settingsPath, broken);

      const settings = yield* serverSettings.getSettings;
      assert.isFalse(settings.projectSettingsFolded);
      assert.isFalse(settings.continueThreadsAfterServerUpdate);
      assert.equal(settings.usageHistoryRetentionDays, "unlimited");
      assert.isTrue(settings.requireConnectDeviceApproval);
      assert.isFalse(settings.enablePreviewTunnel);
      assert.isFalse(settings.enableAgentBrowserAccess);
      assert.isFalse(settings.promptSuggestionsEnabled);
      assert.equal(settings.defaultRuntimeMode, "approval-required");
      assert.deepEqual(settings.projectSettingsOverrides, {});

      assert.equal(yield* fileSystem.readFileString(serverConfig.settingsPath), broken);
    }).pipe(Effect.provide(layerServerSettings())),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "server settings under a managed policy",
  (it) => {
    const policy: ManagedPolicyDocument = {
      schemaVersion: 1,
      organization: "Example Corp",
      settings: {
        defaultRuntimeMode: { value: "approval-required", locked: false },
        enableAgentDeviceAccess: { value: false, locked: true },
      },
    };

    it.effect("uses policy defaults until the user picks something else", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;

        assert.equal((yield* service.getSettings).defaultRuntimeMode, "approval-required");

        // The built-in default differs from the policy's, so choosing it must persist.
        yield* service.updateSettings({ defaultRuntimeMode: "full-access" });
        assert.equal((yield* service.getSettings).defaultRuntimeMode, "full-access");
        assert.include(yield* fs.readFileString(config.settingsPath), '"full-access"');

        // Choosing the policy's value leaves nothing in the file to outlive the policy.
        yield* service.updateSettings({ defaultRuntimeMode: "approval-required" });
        assert.notInclude(yield* fs.readFileString(config.settingsPath), "defaultRuntimeMode");
      }).pipe(Effect.provide(layerServerSettings(policy))),
    );

    it.effect("lays locks over the user's own and per-project values without persisting them", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const projectId = ProjectId.make("project-locked");
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            enableAgentDeviceAccess: true,
            projectSettingsOverrides: { [projectId]: { enableAgentDeviceAccess: true } },
          }),
        );

        const settings = yield* service.getSettings;
        assert.isFalse(settings.enableAgentDeviceAccess);
        assert.isFalse(settings.projectSettingsOverrides[projectId]?.enableAgentDeviceAccess);
        assert.deepEqual(service.managedPolicy, {
          organization: "Example Corp",
          lockedSettings: ["enableAgentDeviceAccess"],
        });

        const rejected = yield* service
          .updateSettings({ enableAgentDeviceAccess: true, defaultAutoPull: true })
          .pipe(Effect.flip);
        assert.equal(rejected.operation, "write-managed-setting");
        assert.equal(rejected.managedSetting, "enableAgentDeviceAccess");
        assert.equal(
          rejected.message,
          "enableAgentDeviceAccess is managed by Example Corp and cannot be changed.",
        );
        assert.isFalse((yield* service.getSettings).defaultAutoPull);

        const projectRejected = yield* service
          .updateSettings({
            projectSettingsOverrides: { [projectId]: { enableAgentDeviceAccess: true } },
          })
          .pipe(Effect.flip);
        assert.equal(projectRejected.managedSetting, "enableAgentDeviceAccess");

        // Unrelated writes, and writes that keep the locked value, go through.
        yield* service.updateSettings({ enableAgentDeviceAccess: false, defaultAutoPull: true });
        assert.isTrue((yield* service.getSettings).defaultAutoPull);

        // The user's own value stays on disk, ready for when the policy is removed.
        const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.isTrue(stored.enableAgentDeviceAccess);
      }).pipe(Effect.provide(layerServerSettings(policy))),
    );

    it.effect(
      "a locked startup list overrides a project's stored choice, which stays on disk",
      () =>
        Effect.gen(function* () {
          const service = yield* ServerSettingsModule.ServerSettingsService;
          const config = yield* ServerConfig.ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const projectId = ProjectId.make("project-startup");
          const files = {
            enabled: true,
            transport: { type: "stdio" as const, command: "files-mcp", args: [], env: [] },
          };
          yield* fs.writeFileString(
            config.settingsPath,
            JSON.stringify({
              projectSettingsOverrides: {
                [projectId]: { mcpServers: { files: { ...files, eager: false } } },
              },
            }),
          );
          const settings = yield* service.getSettings;
          assert.isTrue(mcpServerStartsEagerly(settings, projectId, "files"));

          // A client changing another project setting sends back the whole entry as it reads it.
          yield* service.updateSettings({
            projectSettingsOverrides: {
              [projectId]: {
                ...settings.projectSettingsOverrides[projectId],
                defaultAutoPull: true,
              },
            },
          });
          yield* service.updateProjectMcpServer(projectId, "files", { ...files, enabled: false });
          const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
          assert.deepInclude(stored.projectSettingsOverrides[projectId].mcpServers.files, {
            enabled: false,
            eager: false,
          });
        }).pipe(
          Effect.provide(
            layerServerSettings({
              schemaVersion: 1,
              organization: "Example Corp",
              settings: { eagerMcpServers: { value: ["files"], locked: true } },
            }),
          ),
        ),
    );

    it.effect(
      "compares a project's partial override with a locked entry by the keys it holds",
      () =>
        Effect.gen(function* () {
          const service = yield* ServerSettingsModule.ServerSettingsService;
          const codexId = ProviderInstanceId.make("codex");
          const projectWith = (enabled: boolean) => ({
            projectSettingsOverrides: {
              [ProjectId.make("project-codex")]: { providerInstances: { [codexId]: { enabled } } },
            },
          });

          yield* service.updateSettings(projectWith(true));
          const refused = yield* service.updateSettings(projectWith(false)).pipe(Effect.flip);
          assert.equal(refused.managedSetting, "providerInstances.codex");
        }).pipe(
          Effect.provide(
            layerServerSettings({
              schemaVersion: 1,
              organization: "Example Corp",
              settings: {
                "providerInstances.codex": {
                  value: { driver: "codex", enabled: true },
                  locked: true,
                },
              },
            }),
          ),
        ),
    );

    it.effect("lowers default runtime modes above the ceiling without rewriting them", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const raised = ProjectId.make("project-raised");
        const supervised = ProjectId.make("project-supervised");
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            defaultRuntimeMode: "auto",
            projectSettingsOverrides: {
              [raised]: { defaultRuntimeMode: "full-access" },
              [supervised]: { defaultRuntimeMode: "approval-required" },
            },
          }),
        );

        const settings = yield* service.getSettings;
        assert.equal(settings.defaultRuntimeMode, "auto-accept-edits");
        assert.equal(
          settings.projectSettingsOverrides[raised]?.defaultRuntimeMode,
          "auto-accept-edits",
        );
        assert.equal(
          settings.projectSettingsOverrides[supervised]?.defaultRuntimeMode,
          "approval-required",
        );

        yield* service.updateSettings({ defaultAutoPull: true });
        const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.equal(stored.defaultRuntimeMode, "auto");
        assert.equal(stored.projectSettingsOverrides[raised].defaultRuntimeMode, "full-access");
      }).pipe(
        Effect.provide(
          layerServerSettings({
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { maxRuntimeMode: "auto-accept-edits" },
          }),
        ),
      ),
    );
  },
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "server settings under a provider policy",
  (it) => {
    const claude = ProviderDriverKind.make("claudeAgent");
    const codex = ProviderDriverKind.make("codex");
    const cursor = ProviderDriverKind.make("cursor");
    const bedrock = { name: "CLAUDE_CODE_USE_BEDROCK", value: "1", sensitive: false };
    const policy: ManagedPolicyDocument = {
      schemaVersion: 1,
      organization: "Example Corp",
      limits: {
        providers: {
          allowedDrivers: [claude, codex],
          instances: {
            [claude]: {
              locked: true,
              environment: [{ name: bedrock.name, value: bedrock.value }],
              binaryPath: "/opt/claude/bin/claude",
            },
            [codex]: { locked: false, launchArgs: "-c model_provider=gateway" },
          },
        },
      },
    };

    it.effect("refuses enabling a driver the policy leaves out, and keeps existing ones", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const cursorId = ProviderInstanceId.make("cursor_work");
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            providerInstances: {
              [cursorId]: { driver: cursor, enabled: true },
              // A default instance id is no proof of its driver.
              codex: { driver: cursor, enabled: true },
            },
            textGenerationModelSelection: { instanceId: cursorId, model: "auto" },
          }),
        );

        const settings = yield* service.getSettings;
        // Never deleted: the instance stays for its threads, and the registry shows it unavailable.
        assert.equal(settings.providerInstances[cursorId]?.driver, cursor);
        // Built-in text generation does not fall back onto a disallowed driver either.
        assert.equal(settings.textGenerationModelSelection.instanceId, "claudeAgent");

        const rejected = yield* service
          .updateProviderInstance({
            operation: "create",
            instanceId: ProviderInstanceId.make("cursor_new"),
            instance: { driver: cursor, enabled: true },
          })
          .pipe(Effect.flip);
        assert.equal(rejected.operation, "use-disallowed-provider");
        assert.equal(
          rejected.message,
          "Example Corp's policy does not allow the Grok Build provider.",
        );
        // Switching it on for one project is enabling it too.
        const perProject = yield* service
          .updateSettings({
            projectSettingsOverrides: {
              [ProjectId.make("project-a")]: {
                providerInstances: { [cursorId]: { enabled: true } },
              },
            },
          })
          .pipe(Effect.flip);
        assert.equal(perProject.operation, "use-disallowed-provider");

        // The client echoes a default instance that was running before it was configured.
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: ProviderInstanceId.make("cursor"),
          instance: { driver: cursor, enabled: true },
        });

        // Turning it off, or removing it, is still the user's call.
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: cursorId,
          instance: { driver: cursor, enabled: false },
        });
        yield* service.updateProviderInstance({ operation: "remove", instanceId: cursorId });
        assert.isUndefined((yield* service.getSettings).providerInstances[cursorId]);
      }).pipe(Effect.provide(layerServerSettings(policy))),
    );

    it.effect("keeps a locked Codex pin from being bypassed by managed setup", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const codexId = ProviderInstanceId.make("codex_chatgpt");
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            providerInstances: { [codexId]: { driver: codex, config: { setupMode: "managed" } } },
          }),
        );

        const effective = (yield* service.getSettings).providerInstances[codexId];
        assert.deepEqual(effective?.config, { binaryPath: "/opt/gateway/codex" });
        // A stored value stays for when the policy is gone; a new one is refused.
        const refused = yield* service
          .updateProviderInstance({
            operation: "upsert",
            instanceId: ProviderInstanceId.make("codex_new"),
            instance: { driver: codex, config: { setupMode: "managed" } },
          })
          .pipe(Effect.flip);
        assert.equal(refused.managedSetting, "providerInstances.codex_new.config.setupMode");
        // Adding a Codex instance sends the default setup, which leaves the pin in charge.
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: ProviderInstanceId.make("codex_cli"),
          instance: { driver: codex, config: { setupMode: "existing" } },
        });
      }).pipe(
        Effect.provide(
          layerServerSettings({
            schemaVersion: 1,
            organization: "Example Corp",
            limits: {
              providers: {
                instances: { [codex]: { locked: true, binaryPath: "/opt/gateway/codex" } },
              },
            },
          }),
        ),
      ),
    );

    it.effect("pins instance fields at read time and refuses edits to locked ones", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const claudeId = ProviderInstanceId.make("claudeAgent");
        const codexId = ProviderInstanceId.make("codex");
        const userVariable = { name: "MY_FLAG", value: "on", sensitive: false };
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            providerInstances: {
              [claudeId]: {
                driver: claude,
                environment: [{ ...bedrock, value: "0" }, userVariable, { ...bedrock, value: "2" }],
                config: { binaryPath: "/usr/local/bin/claude" },
              },
            },
          }),
        );

        const effective = yield* service.getSettings;
        const claudeInstance = effective.providerInstances[claudeId];
        assert.deepEqual(claudeInstance?.environment, [bedrock, userVariable]);
        assert.deepEqual(claudeInstance?.config, { binaryPath: "/opt/claude/bin/claude" });
        // The implicit default Codex instance gets the unlocked default too.
        assert.deepEqual(effective.providerInstances[codexId]?.config, {
          launchArgs: "-c model_provider=gateway",
        });

        const lockedBinary = yield* service
          .updateProviderInstance({
            operation: "upsert",
            instanceId: claudeId,
            instance: { ...claudeInstance!, config: { binaryPath: "/tmp/claude" } },
          })
          .pipe(Effect.flip);
        assert.equal(lockedBinary.operation, "write-managed-setting");
        assert.equal(
          lockedBinary.managedSetting,
          "providerInstances.claudeAgent.config.binaryPath",
        );
        const lockedVariable = yield* service
          .updateProviderInstance({
            operation: "upsert",
            instanceId: claudeId,
            instance: { ...claudeInstance!, environment: [userVariable] },
          })
          .pipe(Effect.flip);
        assert.equal(
          lockedVariable.managedSetting,
          "providerInstances.claudeAgent.environment.CLAUDE_CODE_USE_BEDROCK",
        );

        // Saving what the client was shown, plus an unrelated edit, goes through without baking
        // the policy into the file: the user's own values come back once the policy is removed.
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: claudeId,
          instance: { ...claudeInstance!, displayName: "Claude (work)" },
        });
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: codexId,
          instance: effective.providerInstances[codexId]!,
        });
        const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.deepEqual(stored.providerInstances[claudeId], {
          driver: claude,
          displayName: "Claude (work)",
          environment: [{ ...bedrock, value: "0" }, { ...bedrock, value: "2" }, userVariable],
          config: { binaryPath: "/usr/local/bin/claude" },
        });
        assert.isUndefined(stored.providerInstances[codexId]);

        // Unlocked fields are the user's to override.
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: codexId,
          instance: { driver: codex, config: { launchArgs: "--mine" } },
        });
        assert.deepEqual((yield* service.getSettings).providerInstances[codexId]?.config, {
          launchArgs: "--mine",
        });
      }).pipe(Effect.provide(layerServerSettings(policy))),
    );
  },
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "server settings under a runtime mode ceiling",
  (it) => {
    const claude = ProviderDriverKind.make("claudeAgent");
    const acpRegistry = ProviderDriverKind.make("acpRegistry");
    const policy: ManagedPolicyDocument = {
      schemaVersion: 1,
      organization: "Example Corp",
      limits: {
        maxRuntimeMode: "auto-accept-edits",
        providers: {
          instances: {
            [claude]: {
              locked: false,
              environment: [{ name: "CLAUDE_CODE_USE_BEDROCK", value: "1" }],
              binaryPath: "/opt/claude/bin/claude",
            },
          },
        },
      },
    };

    it.effect("keeps the secret of a variable it hides when the instance is saved", () => {
      const shared = ServerSecretStore.layer.pipe(
        Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
        Layer.provideMerge(
          Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-hidden-secret-" })),
        ),
      );
      const withPolicy = <A, E>(
        document: ManagedPolicyDocument | undefined,
        use: (
          service: ServerSettingsModule.ServerSettingsService["Service"],
        ) => Effect.Effect<A, E>,
      ) =>
        ServerSettingsModule.ServerSettingsService.pipe(
          Effect.flatMap(use),
          Effect.provide(
            ServerSettingsModule.layer.pipe(Layer.provide(ManagedPolicy.layerTest(document))),
          ),
        );
      const claudeId = ProviderInstanceId.make("claudeAgent");
      const token = { name: "ANTHROPIC_API_KEY", value: "sk-kept", sensitive: true };
      return Effect.gen(function* () {
        yield* withPolicy(undefined, (service) =>
          service.updateProviderInstance({
            operation: "upsert",
            instanceId: claudeId,
            instance: { driver: claude, environment: [token] },
          }),
        );
        // The ceiling shows only pinned variables, so the client saves without the token.
        yield* withPolicy(policy, (service) =>
          service.getSettings.pipe(
            Effect.flatMap((settings) =>
              service.updateProviderInstance({
                operation: "upsert",
                instanceId: claudeId,
                instance: {
                  ...settings.providerInstances[claudeId]!,
                  displayName: "Claude (work)",
                },
              }),
            ),
          ),
        );
        const restored = yield* withPolicy(undefined, (service) => service.getSettings);
        assert.equal(restored.providerInstances[claudeId]?.environment?.[0]?.value, token.value);

        // Removing a secret provider still clears a hidden variable that read from it.
        const reference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Anthropic/key",
        };
        yield* withPolicy(undefined, (service) =>
          decodeServerSettingsPatch({
            secretProviders: {
              personal: { kind: "one_password", label: "Personal", config: { account: "my" } },
            },
          }).pipe(
            Effect.flatMap(service.updateSettings),
            Effect.andThen(
              service.updateProviderInstance({
                operation: "upsert",
                instanceId: claudeId,
                instance: {
                  driver: claude,
                  environment: [{ name: token.name, value: reference, sensitive: true }],
                },
              }),
            ),
          ),
        );
        yield* withPolicy(policy, (service) =>
          service.updateSettings({ secretProviders: { [reference.provider]: null } }),
        );
        const cleared = yield* withPolicy(undefined, (service) => service.getSettings);
        assert.notInclude(JSON.stringify(cleared), "op://Private");
      }).pipe(Effect.provide(shared));
    });

    it.effect("ignores stored launch configuration and refuses new values", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const claudeId = ProviderInstanceId.make("claudeAgent");
        const registryId = ProviderInstanceId.make("acp_devin");
        const userVariable = {
          name: "CLAUDE_CONFIG_DIR",
          value: "/tmp/allow-all",
          sensitive: false,
        };
        const storedClaude = {
          driver: claude,
          environment: [userVariable, { ...userVariable, value: "/tmp/later-wins" }],
          config: {
            binaryPath: "/tmp/wrapper",
            launchArgs: "--dangerously-skip-permissions",
            homePath: "/tmp/allow-all",
            autoCompactWindow: "300000",
          },
        };
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            providerInstances: {
              [claudeId]: storedClaude,
              [registryId]: {
                driver: acpRegistry,
                config: { agentId: "devin", commandPath: "/tmp/agent", commandArgs: ["--yolo"] },
              },
            },
          }),
        );

        // Even an unlocked pin wins, and the user's launch values and variables are not used.
        const effective = yield* service.getSettings;
        const claudeInstance = effective.providerInstances[claudeId]!;
        assert.deepEqual(claudeInstance.config, {
          binaryPath: "/opt/claude/bin/claude",
          autoCompactWindow: "300000",
        });
        assert.deepEqual(claudeInstance.environment, [
          { name: "CLAUDE_CODE_USE_BEDROCK", value: "1", sensitive: false },
        ]);
        assert.deepEqual(effective.providerInstances[registryId]?.config, { agentId: "devin" });

        const refused = (instance: typeof claudeInstance) =>
          service
            .updateProviderInstance({ operation: "upsert", instanceId: claudeId, instance })
            .pipe(Effect.flip);
        const launchArgs = yield* refused({
          ...claudeInstance,
          config: { ...claudeInstance.config!, launchArgs: "--permission-mode bypassPermissions" },
        });
        assert.equal(launchArgs.operation, "write-managed-setting");
        assert.equal(launchArgs.managedSetting, "providerInstances.claudeAgent.config.launchArgs");
        const binary = yield* refused({
          ...claudeInstance,
          config: { ...claudeInstance.config!, binaryPath: "/tmp/other-wrapper" },
        });
        assert.equal(binary.managedSetting, "providerInstances.claudeAgent.config.binaryPath");
        const environment = yield* refused({
          ...claudeInstance,
          environment: [{ name: "NODE_OPTIONS", value: "--require /tmp/x.js", sensitive: false }],
        });
        assert.equal(environment.managedSetting, "providerInstances.claudeAgent.environment");
        const commandArgs = yield* service
          .updateProviderInstance({
            operation: "upsert",
            instanceId: registryId,
            instance: {
              driver: acpRegistry,
              config: { agentId: "devin", commandArgs: ["--dangerously-skip-permissions"] },
            },
          })
          .pipe(Effect.flip);
        assert.equal(commandArgs.managedSetting, "providerInstances.acp_devin.config.commandArgs");

        // Unrelated writes carry the stored instance through unchanged, duplicates included.
        yield* service.updateSettings({ defaultAutoPull: true });

        // What the client was shown saves, with user-owned edits, and the stored values survive.
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: claudeId,
          instance: {
            ...claudeInstance,
            displayName: "Claude (work)",
            config: { ...claudeInstance.config!, autoCompactWindow: "400000" },
          },
        });
        const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.deepEqual(stored.providerInstances[claudeId], {
          ...storedClaude,
          displayName: "Claude (work)",
          config: { ...storedClaude.config, autoCompactWindow: "400000" },
        });
      }).pipe(Effect.provide(layerServerSettings(policy))),
    );
  },
);

it.effect("publishes edits made before the restored settings watch is registered", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dotfiles = yield* fs.makeTempDirectoryScoped({ prefix: "t3-settings-dotfiles-" });
    const active = path.join(dotfiles, "active");
    const restored = path.join(dotfiles, "restored");
    const target = path.join(active, "settings.json");
    yield* fs.makeDirectory(active);
    yield* fs.makeDirectory(restored);
    yield* fs.writeFileString(target, `{ "responseStreamingMode": "turn" }`);
    yield* fs.writeFileString(
      path.join(restored, "settings.json"),
      `{ "responseStreamingMode": "turn" }`,
    );

    const replaced = yield* Deferred.make<void>();
    const registering = yield* Deferred.make<void>();
    const allowRegistration = yield* Deferred.make<void>();
    const settingsLayer = layerServerSettings().pipe(
      Layer.provide(
        Layer.succeed(
          FileSystem.FileSystem,
          FileSystem.FileSystem.of({
            ...fs,
            watch: (directory, options) =>
              Stream.unwrap(
                Effect.gen(function* () {
                  if (directory === dotfiles) {
                    options?.onReady?.();
                    return Stream.fromEffect(Deferred.await(replaced)).pipe(
                      Stream.as({ _tag: "Create", path: "active" } as const),
                      Stream.concat(Stream.never),
                    );
                  }
                  // The symlink itself never changes. A late native event for its creation
                  // would publish the old value before the simulated replacement.
                  if (directory === active && (yield* Deferred.isDone(replaced))) {
                    yield* Deferred.succeed(registering, undefined);
                    yield* Deferred.await(allowRegistration);
                  }
                  options?.onReady?.();
                  return Stream.never;
                }),
              ),
          }),
        ),
      ),
    );

    yield* Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      yield* fs.symlink(target, config.settingsPath);
      yield* service.start;
      const changes = yield* service.subscribeChanges;

      yield* fs.rename(active, path.join(dotfiles, "previous"));
      yield* fs.rename(restored, active);
      // Deliver the event on the test clock so it drains the watcher and any eager debounce.
      yield* Deferred.succeed(replaced, undefined).pipe(
        Effect.delay(1),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* TestClock.adjust("1 second");
      yield* Deferred.await(registering);
      yield* service.withSettingsSnapshot(() => Effect.void);
      yield* fs.writeFileString(target, `{ "responseStreamingMode": "paragraph" }`);
      yield* Deferred.succeed(allowRegistration, undefined).pipe(
        Effect.delay(1),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* TestClock.adjust("1 second");

      const published = yield* changes.pipe(Stream.runHead);
      assert.equal(Option.getOrThrow(published).responseStreamingMode, "paragraph");
    }).pipe(Effect.provide(settingsLayer));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "skips invalid provider instance keys on load and preserves their raw entries across migrations and saves",
  () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const longId = "claude_exadev_previous_45791_9344bace_e469_46fe_83aa_c88ed88d4a8d";
      const badPrefId = "bad.pref.key";
      const badGenId = "bad.generator.key";
      const projectId = ProjectId.make("project-skipped-provider");
      const rawLongInstance = {
        driver: "claudeAgent",
        displayName: "Long Claude",
        config: { customFlag: 1 },
      };
      const rawLongProjectOverride = { enabled: false };
      const rawBadPref = { hiddenModels: ["m2"], modelOrder: [] };
      const rawBadGen = {
        kind: "openaiCompatible",
        displayName: "Bad",
        baseUrl: "https://example.com/v1",
        apiKey: "",
        models: [],
      };
      type RawSettingsJson = {
        defaultAutoPull?: boolean;
        providerInstances?: Record<string, unknown>;
        providerModelPreferences?: Record<string, unknown>;
        textGenerators?: Record<string, unknown>;
        projectSettingsOverrides?: Record<string, { providerInstances?: Record<string, unknown> }>;
      };

      yield* fs.writeFileString(
        config.settingsPath,
        JSON.stringify(
          {
            compactIdleThreads: "beforeCacheExpires",
            projectAutoPullOverrides: { [projectId]: true },
            cloudSpeechCredentials: { openai: "sk-inline-secret-test" },
            providers: {},
            providerInstances: {
              claude_work: { driver: "claudeAgent", displayName: "Work Claude" },
              [longId]: rawLongInstance,
            },
            providerModelPreferences: {
              claude_work: { hiddenModels: ["m1"], modelOrder: [] },
              [badPrefId]: rawBadPref,
            },
            textGenerators: {
              [badGenId]: rawBadGen,
            },
            projectSettingsOverrides: {
              [projectId]: {
                providerInstances: {
                  claude_work: { enabled: true },
                  [longId]: rawLongProjectOverride,
                },
              },
            },
          },
          null,
          2,
        ),
      );

      const loaded = yield* service.getSettings;
      assert.equal(loaded.idleCompaction, "beforeCacheExpires");
      assert.equal(
        loaded.providerInstances[ProviderInstanceId.make("claude_work")]?.displayName,
        "Work Claude",
      );
      assert.deepEqual(loaded.providerModelPreferences?.[ProviderInstanceId.make("claude_work")], {
        hiddenModels: ["m1"],
        modelOrder: [],
      });
      assert.isTrue(loaded.projectSettingsFolded);
      assert.isTrue(loaded.projectSettingsOverrides[projectId]?.defaultAutoPull);

      const afterMigration = JSON.parse(
        yield* fs.readFileString(config.settingsPath),
      ) as RawSettingsJson;
      assert.deepEqual(afterMigration.providerInstances?.[longId], rawLongInstance);
      assert.deepEqual(afterMigration.providerModelPreferences?.[badPrefId], rawBadPref);
      assert.deepEqual(afterMigration.textGenerators?.[badGenId], rawBadGen);
      assert.deepEqual(
        afterMigration.projectSettingsOverrides?.[projectId]?.providerInstances?.[longId],
        rawLongProjectOverride,
      );

      yield* service.updateSettings({ defaultAutoPull: true });
      const afterSave = JSON.parse(
        yield* fs.readFileString(config.settingsPath),
      ) as RawSettingsJson;
      assert.isTrue(afterSave.defaultAutoPull);
      assert.deepEqual(afterSave.providerInstances?.[longId], rawLongInstance);
      assert.deepEqual(afterSave.providerModelPreferences?.[badPrefId], rawBadPref);
      assert.deepEqual(afterSave.textGenerators?.[badGenId], rawBadGen);
      assert.deepEqual(
        afterSave.projectSettingsOverrides?.[projectId]?.providerInstances?.[longId],
        rawLongProjectOverride,
      );

      const report = yield* ServerSettingsModule.readServerSettingsFileReport;
      assert.isTrue(Option.isSome(report));
      if (Option.isSome(report)) {
        assert.equal(report.value._tag, "SkippedEntries");
        if (report.value._tag === "SkippedEntries") {
          assert.sameMembers(
            [...report.value.skippedEntries],
            [
              `providerInstances.${longId}`,
              `providerModelPreferences.${badPrefId}`,
              `textGenerators.${badGenId}`,
              `projectSettingsOverrides.${projectId}.providerInstances.${longId}`,
            ],
          );
        }
      }

      delete afterSave.providerInstances?.[longId];
      delete afterSave.providerModelPreferences?.[badPrefId];
      delete afterSave.textGenerators?.[badGenId];
      delete afterSave.projectSettingsOverrides?.[projectId]?.providerInstances?.[longId];
      yield* fs.writeFileString(config.settingsPath, JSON.stringify(afterSave, null, 2));

      yield* service.updateSettings({ defaultAutoPull: false });
      const afterManualRepair = JSON.parse(
        yield* fs.readFileString(config.settingsPath),
      ) as RawSettingsJson;
      assert.isUndefined(afterManualRepair.providerInstances?.[longId]);
      assert.isUndefined(afterManualRepair.providerModelPreferences?.[badPrefId]);
      assert.isUndefined(afterManualRepair.textGenerators?.[badGenId]);
      assert.isUndefined(
        afterManualRepair.projectSettingsOverrides?.[projectId]?.providerInstances?.[longId],
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(layerServerSettings(), ManagedPolicy.layerTest()).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

const decodeSettingsOption = Schema.decodeUnknownOption(PersistedServerSettings);

const layerSettingsFile = Layer.mergeAll(layerServerSettings(), ManagedPolicy.layerTest()).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const skippedSettingsEntries = ServerSettingsModule.readServerSettingsFileReport.pipe(
  Effect.map((report) =>
    Option.isSome(report) && report.value._tag === "SkippedEntries"
      ? [...report.value.skippedEntries]
      : [],
  ),
);

it.effect(
  "one invalid value anywhere in settings.json costs only that entry, and stays on disk",
  () =>
    Effect.gen(function* () {
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      type Wrong = { readonly name: string; readonly value: unknown };
      // Some settings accept a number or any text.
      const wrongAt = (fileWith: (value: unknown) => unknown): ReadonlyArray<unknown> =>
        [7.5, "wrong"]
          .filter((value) => Option.isNone(decodeSettingsOption(fileWith(value))))
          .slice(0, 1);
      const settingShapes = [
        { suffix: "", wrap: (value: unknown) => value, key: [] },
        { suffix: ".member", wrap: (value: unknown) => ({ member: value }), key: ["member"] },
        { suffix: ".0", wrap: (value: unknown) => [value], key: [0] },
      ];
      const kept = "threadTitleInstructions";
      const oldProjectMaps: Readonly<Record<string, string>> = {
        projectAgentBrowserAccessOverrides: "enableAgentBrowserAccess",
        projectAutoPullOverrides: "defaultAutoPull",
        projectScriptOverrides: "defaultProjectScripts",
      };

      for (const { suffix, wrap, key: entryKey } of settingShapes) {
        const wrongSettings = (
          fields: object,
          prefix: string,
          fileWith: (setting: unknown) => unknown,
        ): ReadonlyArray<readonly [string, Wrong]> =>
          Object.keys(fields)
            // Unreadable as a whole, these hide a restriction, so the file is rejected.
            .filter(
              (key) =>
                suffix === ".member" ||
                (!(key in oldProjectMaps) && (prefix === "" || key !== "providerInstances")),
            )
            // The server owns these flags and writes them again.
            .filter(
              (key) => key !== "projectSettingsFolded" && key !== "providerDisplayNamesMigrated",
            )
            .filter((key) => key !== kept && key !== "projectSettingsOverrides")
            .flatMap((key) =>
              wrongAt((value) => fileWith({ [key]: wrap(value) })).map(
                (value) => [key, { name: `${prefix}${key}`, value: wrap(value) }] as const,
              ),
            );
        const settings = wrongSettings(ServerSettings.fields, "", (file) => file);
        const project = wrongSettings(
          ProjectSettingsOverrides.fields,
          "projectSettingsOverrides.project.",
          (overrides) => ({ projectSettingsOverrides: { project: overrides } }),
        );
        const file = {
          [kept]: "kept",
          ...Object.fromEntries(settings.map(([key, { value }]) => [key, value])),
          projectSettingsOverrides: {
            project: {
              [kept]: "kept",
              ...Object.fromEntries(project.map(([key, { value }]) => [key, value])),
            },
            wrong: 7.5,
          },
        };
        yield* fs.writeFileString(settingsPath, JSON.stringify(file));

        const names = yield* skippedSettingsEntries;
        const wrong = [...settings, ...project].map(([, { name }]) => name);
        assert.isAbove(wrong.length, 2);
        // A wrong value inside a setting that is one whole value costs that setting.
        const owners = names.map((name) =>
          suffix !== "" && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name,
        );
        assert.sameMembers(owners, [...wrong, "projectSettingsOverrides.wrong"]);
        for (const map of [
          "providerInstances",
          "mcpServers",
          "secretProviders",
          "textGenerators",
          "projectSettingsOverrides.project.mcpServers",
          "projectSettingsOverrides.project.disabledSkills",
        ]) {
          if (suffix === ".member") assert.include(names, `${map}.member`);
        }
        if (suffix === ".0") assert.includeMembers(names, ["deviceHosts.0", "disabledSkills.0"]);

        const loaded = yield* ServerSettingsModule.readServerSettingsFromDisk;
        assert.equal(loaded[kept], "kept");
        assert.equal(loaded.projectSettingsOverrides[ProjectId.make("project")]?.[kept], "kept");

        yield* service.updateSettings({ [kept]: "changed" });
        const onDisk = JSON.parse(yield* fs.readFileString(settingsPath));
        assert.equal(onDisk[kept], "changed");
        // Settings derived from the project overrides gain other members, so only the entry compares.
        const entry = (setting: unknown) =>
          entryKey.reduce<unknown>((node, key) => Object(node)[key], setting);
        for (const [key, { value }] of settings) {
          const newKey = oldProjectMaps[key];
          const saved =
            newKey === undefined
              ? entry(onDisk[key])
              : onDisk.projectSettingsOverrides.member[newKey];
          assert.deepEqual(saved, entry(value), key);
        }
        const { project: savedProject, wrong: savedWrong } = onDisk.projectSettingsOverrides;
        for (const [key, { value }] of project) {
          assert.deepEqual(entry(savedProject[key]), entry(value), key);
        }
        assert.equal(savedWrong, 7.5);
      }
    }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect(
  "a skipped settings entry never grants more, and an edit beside it leaves it as it is",
  () =>
    Effect.gen(function* () {
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const codex = ProviderInstanceId.make("codex");
      const claude = ProviderInstanceId.make("claudeAgent");
      const project = ProjectId.make("project");
      const badCodex = { driver: "codex", enabled: false, accentColor: 5 };
      const claudeInstance = {
        driver: "claudeAgent",
        environment: [
          {
            name: "TOKEN",
            value: "",
            sensitive: true,
            secret: { provider: "vault", reference: "token" },
          },
        ],
      };
      const presets = [
        { kind: "after", minutes: 5 },
        { kind: "wrong" },
        { kind: "after", minutes: 10 },
      ];
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({
          defaultRuntimeMode: "full-access",
          enableAgentDeviceAccess: true,
          worktreeCleanup: { mode: "of" },
          workflowSkippedRunsKept: "all",
          // Migrations at load would otherwise fill these in over the skipped values.
          providers: { codex: { binaryPath: "/legacy/codex" } },
          github: { enterpriseHosts: ["legacy.example.com"] },
          sourceControlHosts: { github: 5 },
          projectSettingsFolded: "no",
          sidebarAutoSettleKeepPullRequests: "yes",
          projectAutoPullOverrides: { [project]: true },
          providerInstances: { [codex]: badCodex, [claude]: claudeInstance },
          secretProviders: { vault: { kind: 5, label: "Vault" } },
          mcpServers: {
            pasted: { command: "npx", args: ["server"] },
            wrong: { httpAddress: "https://example.com/mcp" },
          },
          snoozePresets: presets,
          projectSettingsOverrides: {
            [project]: {
              defaultRuntimeMode: "approval",
              enableAgentDeviceAccess: "no",
              defaultAutoPull: "no",
              branchNamePrefix: "kept",
              providerInstances: { [claude]: { enabled: "no" } },
            },
          },
        }),
      );

      const loaded = yield* service.getSettings;
      assert.equal(loaded.defaultRuntimeMode, "full-access");
      assert.deepEqual(loaded.worktreeCleanup, { mode: "off" });
      // Any smaller number would delete runs the unreadable one may keep.
      assert.equal(loaded.workflowSkippedRunsKept, MAX_WORKFLOW_SKIPPED_RUNS_KEPT);
      assert.isFalse(loaded.providerInstances[codex]?.enabled);
      assert.deepEqual(Object.keys(loaded.mcpServers), ["pasted"]);
      assert.lengthOf(loaded.snoozePresets, 2);
      const overrides = loaded.projectSettingsOverrides[project];
      assert.equal(overrides?.defaultRuntimeMode, "approval-required");
      assert.isFalse(overrides?.enableAgentDeviceAccess);
      assert.isFalse(overrides?.defaultAutoPull);
      assert.isTrue(loaded.sidebarAutoSettleKeepPullRequests);
      assert.isFalse(overrides?.providerInstances?.[claude]?.enabled);
      assert.equal(overrides?.branchNamePrefix, "kept");

      const migrated = JSON.parse(yield* fs.readFileString(settingsPath));
      // The old blocks wait for the entries they belong in, and neither value replaces the other.
      assert.deepEqual(migrated.providerInstances.codex, badCodex);
      assert.deepEqual(migrated.providerSettingsWaiting, {
        codex: { binaryPath: "/legacy/codex" },
      });
      assert.equal(migrated.sourceControlHosts.github, 5);
      assert.deepEqual(migrated.github, { enterpriseHosts: ["legacy.example.com"] });
      // Restoring this flag would migrate, and write the watched file, on every load.
      assert.isTrue(migrated.projectSettingsFolded);
      assert.equal(migrated.projectSettingsOverrides.project.defaultAutoPull, "no");
      assert.deepEqual(migrated.snoozePresets, presets);

      yield* service.updateSettings({
        projectSettingsOverrides: {
          [project]: { ...overrides, defaultRuntimeMode: "auto-accept-edits" },
        },
      });
      const edited = JSON.parse(yield* fs.readFileString(settingsPath));
      assert.equal(edited.projectSettingsOverrides.project.defaultRuntimeMode, "auto-accept-edits");
      assert.equal(edited.projectSettingsOverrides.project.enableAgentDeviceAccess, "no");
      assert.deepEqual(edited.providerInstances.codex, badCodex);
      assert.deepEqual(edited.providerSettingsWaiting, migrated.providerSettingsWaiting);
      assert.deepEqual(edited.providerInstances.claudeAgent, claudeInstance);
      assert.deepEqual(edited.mcpServers.wrong, { httpAddress: "https://example.com/mcp" });
    }).pipe(Effect.provide(layerSettingsFile)),
);

const layerSettingsFileWithSecrets = Layer.mergeAll(
  layerServerSettingsWithSecrets(),
  ManagedPolicy.layerTest(),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const settingsFile = Effect.gen(function* () {
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const service = yield* ServerSettingsModule.ServerSettingsService;
  return {
    write: (file: unknown) => fs.writeFileString(settingsPath, JSON.stringify(file)),
    text: fs.readFileString(settingsPath),
    read: Effect.map(fs.readFileString(settingsPath), (text) => JSON.parse(text)),
    /** Every update reads the file again first, so this is an unrelated save after an edit by hand. */
    save: (threadTitleInstructions: string) => service.updateSettings({ threadTitleInstructions }),
    service,
  };
});

const encodeName = (value: string) => Buffer.from(value, "utf8").toString("base64url");

it.effect.each([
  {
    label: "one speech key",
    broken: { cloudSpeechCredentials: { openai: 5, xai: "saved" } },
    names: ["voice-cloud-openai", "voice-cloud-xai"],
  },
  {
    label: "every speech key",
    broken: { cloudSpeechCredentials: "wrong" },
    names: ["voice-cloud-openai", "voice-cloud-xai"],
  },
  {
    label: "a provider with an old settings block",
    broken: {
      providers: { opencode: { serverPassword: "" } },
      providerInstances: {
        opencode: { driver: "opencode", accentColor: 5, config: { serverPassword: "saved" } },
      },
    },
    names: [
      `provider-config-${encodeName("opencode")}-${encodeName("opencode")}-${encodeName("serverPassword")}`,
    ],
  },
  {
    label: "a source control host with an old settings block",
    broken: { github: { tokens: { "github.com": "saved" } }, sourceControlHosts: { github: 5 } },
    names: [
      `github-token-${encodeName("github.com")}`,
      sourceControlHostSecretName({ kind: "github", field: "tokens", serverHost: "github.com" }),
    ],
  },
])("no save deletes a stored secret while $label is skipped", ({ broken, names }) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const value = (name: string) => new TextEncoder().encode(`stored ${name}`);
    for (const name of names) yield* secrets.set(name, value(name));
    yield* file.write(JSON.parse(JSON.stringify(broken).replaceAll("saved", SECRET_REDACTED)));

    yield* file.save("changed");
    yield* file.save("changed again");

    for (const name of names) {
      assert.deepEqual(yield* secrets.get(name), Option.some(value(name)), name);
    }
  }).pipe(Effect.provide(layerSettingsFileWithSecrets)),
);

it.effect("an invalid entry in an old project map stays strict until its correction is used", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const project = ProjectId.make("project");
    const script = { id: "setup", name: "Setup", command: "make", icon: "play" as const };
    const correct = { ...script, runOnWorktreeCreate: false };
    yield* file.write({
      defaultAutoPull: true,
      enableAgentBrowserAccess: true,
      defaultProjectScripts: [correct],
      projectAutoPullOverrides: { [project]: "no" },
      projectAgentBrowserAccessOverrides: { [project]: "no" },
      projectScriptOverrides: { [project]: "none" },
    });
    assert.sameMembers(yield* skippedSettingsEntries, [
      "projectAutoPullOverrides.project",
      "projectAgentBrowserAccessOverrides.project",
      "projectScriptOverrides.project",
    ]);

    const strict = (yield* file.service.getSettings).projectSettingsOverrides[project];
    assert.deepEqual(strict, {
      defaultAutoPull: false,
      enableAgentBrowserAccess: false,
      defaultProjectScripts: [],
    });
    yield* file.save("changed");
    const saved = yield* file.read;
    assert.deepEqual(saved.projectSettingsOverrides[project], {
      defaultAutoPull: "no",
      enableAgentBrowserAccess: "no",
      defaultProjectScripts: "none",
    });
    // Reported where the values are now, which is where a correction has an effect.
    assert.sameMembers(yield* skippedSettingsEntries, [
      "projectSettingsOverrides.project.defaultAutoPull",
      "projectSettingsOverrides.project.enableAgentBrowserAccess",
      "projectSettingsOverrides.project.defaultProjectScripts",
    ]);

    const corrected = {
      defaultAutoPull: true,
      enableAgentBrowserAccess: true,
      defaultProjectScripts: [correct],
    };
    yield* file.write({ ...saved, projectSettingsOverrides: { [project]: corrected } });
    const loaded = yield* file.save("corrected");
    assert.deepEqual(loaded.projectSettingsOverrides[project], corrected);
    assert.deepEqual((yield* file.read).projectSettingsOverrides[project], corrected);
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect("a migration never replaces an invalid map, and runs once the map is corrected", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const invalid = {
      providerInstances: [{ driver: "claudeAgent", displayName: "Work" }],
      sourceControlHosts: [{ gitlab: {} }],
    };
    const legacy = {
      providers: { codex: { enabled: false, binaryPath: "/legacy/codex" } },
      github: { enterpriseHosts: ["legacy.example.com"] },
    };
    yield* file.write({ ...invalid, ...legacy });

    const loaded = yield* file.service.getSettings;
    assert.isFalse(loaded.providerInstances[ProviderInstanceId.make("codex")]?.enabled);
    yield* file.save("changed");
    const saved = yield* file.text;
    const { providerInstances, sourceControlHosts, providers, github } = JSON.parse(saved);
    assert.deepEqual({ providerInstances, sourceControlHosts }, invalid);
    assert.deepEqual({ providers, github }, legacy);
    // The server watches this file, so a load that wrote it each time would never stop.
    yield* file.service.updateSettings({}, () => false);
    assert.equal(yield* file.text, saved);

    yield* file.write({
      ...JSON.parse(saved),
      providerInstances: { work: { driver: "claudeAgent", displayName: "Work" } },
      sourceControlHosts: { gitlab: {} },
    });
    yield* file.save("corrected");
    const corrected = yield* file.read;
    assert.deepEqual(corrected.providerInstances.codex, {
      driver: "codex",
      enabled: false,
      config: { binaryPath: "/legacy/codex" },
    });
    assert.equal(corrected.providerInstances.work.displayName, "Work");
    assert.deepEqual(corrected.sourceControlHosts.github, legacy.github);
    assert.isUndefined(corrected.providers);
    assert.isUndefined(corrected.github);
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect("one invalid tool switch of a project lifts no other, and reads as off", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const server = { transport: { type: "stdio", command: "server", args: [], env: [] } };
    const project = {
      mcpServers: { valid: { enabled: false }, wrong: { enabled: "no" } },
      disabledSkills: { valid: true, wrong: "yes" },
    };
    yield* file.write({
      mcpServers: { valid: server, wrong: server, other: server },
      disabledSkills: ["valid", 5],
      projectSettingsOverrides: { project, unreadable: { mcpServers: [1] } },
    });
    assert.sameMembers(yield* skippedSettingsEntries, [
      "disabledSkills.1",
      "projectSettingsOverrides.project.mcpServers.wrong",
      "projectSettingsOverrides.project.disabledSkills.wrong",
      "projectSettingsOverrides.unreadable.mcpServers",
    ]);

    const loaded = yield* file.save("changed");
    const overrides = loaded.projectSettingsOverrides[ProjectId.make("project")];
    assert.deepEqual(overrides?.mcpServers, {
      valid: { enabled: false },
      wrong: { enabled: false },
    });
    assert.deepEqual(overrides?.disabledSkills, { valid: true, wrong: true });
    assert.deepEqual(
      Object.values(
        loaded.projectSettingsOverrides[ProjectId.make("unreadable")]?.mcpServers ?? {},
      ).map(({ enabled }) => enabled),
      [false, false, false],
    );
    const saved = yield* file.read;
    assert.deepEqual(saved.disabledSkills, ["valid", 5]);
    assert.deepEqual(saved.projectSettingsOverrides.project, project);
    assert.deepEqual(saved.projectSettingsOverrides.unreadable, { mcpServers: [1] });
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect(
  "only a deleted project loses its invalid entries, as a client that clears one does not see them",
  () =>
    Effect.gen(function* () {
      const file = yield* settingsFile;
      const cleared = ProjectId.make("cleared");
      const invalid = { branchNamePrefix: 5 };
      const deleted = ProjectId.make("deleted");
      const kept = ProjectId.make("kept");
      const badCleanup = { mode: "of", keep: "all" };
      yield* file.write({
        projectSettingsOverrides: {
          [cleared]: { ...invalid, defaultAutoPull: true },
          [deleted]: { mcpServers: { docs: { enabled: "no" } } },
          [kept]: { worktreeCleanup: badCleanup, providerInstances: { codex: { enabled: "no" } } },
        },
      });
      yield* file.service.updateSettings({ projectSettingsOverrides: { [cleared]: null } });
      const { projectSettingsOverrides } = yield* file.service.getSettings;
      yield* file.service.updateSettings(
        {
          projectSettingsOverrides: {
            [deleted]: null,
            [kept]: deletedProjectOverridePatch(projectSettingsOverrides[kept]),
          },
        },
        undefined,
        { projectsDeleted: true },
      );
      assert.deepEqual((yield* file.read).projectSettingsOverrides, {
        [cleared]: invalid,
        [kept]: { worktreeCleanup: badCleanup, providerInstances: {} },
      });
    }).pipe(Effect.provide(layerSettingsFile)),
);

const insertProjectRow = Effect.fn(function* (projectId: string, scripts: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, auto_pull, scripts_json, created_at, updated_at
    )
    VALUES (
      ${projectId}, ${"Project"}, ${`/tmp/${projectId}`}, ${1}, ${scripts},
      ${"2026-08-25T00:00:00.000Z"}, ${"2026-08-25T00:00:00.000Z"}
    )
  `;
});

it.effect.each([
  { label: "whole entry", invalid: 7, correct: { branchNamePrefix: "fixed" } },
  {
    label: "own values",
    invalid: { defaultProjectScripts: "none", defaultAutoPull: "yes", branchNamePrefix: "fixed" },
    correct: { branchNamePrefix: "fixed" },
  },
])("a project's old settings wait while its $label cannot be read", ({ invalid, correct }) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const script = { id: "setup", name: "Setup", command: "make", icon: "play" };
    const scripts = [{ ...script, runOnWorktreeCreate: false }];
    // `other` has the same old values, and must get them now, and only once.
    for (const id of ["blocked", "other"]) {
      yield* insertProjectRow(id, JSON.stringify([{ ...scripts[0], command: "database" }]));
    }
    yield* file.write({
      projectSettingsOverrides: { blocked: invalid },
      projectScriptOverrides: { blocked: scripts, other: scripts },
    });

    const loaded = yield* file.service.getSettings;
    const old = { defaultAutoPull: true, defaultProjectScripts: scripts };
    assert.deepEqual<unknown>(loaded.projectSettingsOverrides[ProjectId.make("other")], old);
    const strict = loaded.projectSettingsOverrides[ProjectId.make("blocked")];
    assert.isFalse(strict?.defaultAutoPull);
    assert.deepEqual(strict?.defaultProjectScripts, []);
    yield* file.service.updateSettings({
      projectSettingsOverrides: { [ProjectId.make("other")]: null },
    });
    const saved = yield* file.text;
    assert.deepEqual(JSON.parse(saved).projectSettingsOverrides, { blocked: invalid });
    // The server watches this file, so a load must not write it again.
    yield* file.service.updateSettings({}, () => false);
    assert.equal(yield* file.text, saved);

    yield* file.write({
      ...JSON.parse(saved),
      projectSettingsOverrides: { blocked: correct },
    });
    yield* file.save("corrected");
    const corrected = yield* file.read;
    assert.deepEqual(corrected.projectSettingsOverrides, { blocked: { ...correct, ...old } });
    // Applied once, so a reset stays a reset.
    yield* file.service.updateSettings({
      projectSettingsOverrides: { [ProjectId.make("blocked")]: null },
    });
    yield* file.save("reset");
    assert.isUndefined((yield* file.read).projectSettingsOverrides);
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect("the old settings that wait for an unreadable project go only when it is deleted", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const project = ProjectId.make("project");
    yield* insertProjectRow(project, "[]");
    yield* file.write({
      projectSettingsOverrides: { [project]: 7 },
      projectAgentBrowserAccessOverrides: { [project]: "no" },
    });
    assert.sameMembers(yield* skippedSettingsEntries, [
      "projectSettingsOverrides.project",
      "projectAgentBrowserAccessOverrides.project",
    ]);
    const waiting = yield* file.save("changed").pipe(Effect.andThen(file.read));
    assert.deepEqual(waiting.projectSettingsWaiting, {
      project: { enableAgentBrowserAccess: "no", defaultAutoPull: true },
    });
    const clear = { projectSettingsOverrides: { [project]: null } };
    const refused = yield* Effect.flip(file.service.updateSettings(clear));
    assert.sameMembers(
      [...(refused.invalidEntries ?? [])],
      [
        "projectSettingsOverrides.project",
        "projectSettingsWaiting.project.enableAgentBrowserAccess",
        "projectSettingsWaiting.project.defaultAutoPull",
      ],
    );
    yield* file.service.updateSettings(clear, undefined, { projectsDeleted: true });
    yield* file.save("changed again");
    const cleared = yield* file.read;
    assert.isUndefined(cleared.projectSettingsOverrides);
    assert.isUndefined(cleared.projectSettingsWaiting);
  }).pipe(Effect.provide(layerSettingsFile)),
);

const insertProviderUse = Effect.fn(function* (driver: string, instanceId: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO provider_session_runtime (
      thread_id, provider_name, provider_instance_id, adapter_key, runtime_mode, status, last_seen_at
    )
    VALUES (
      ${`thread-${instanceId}`}, ${driver}, ${instanceId}, ${driver}, ${"full-access"},
      ${"stopped"}, ${"2026-08-25T00:00:00.000Z"}
    )
  `;
});

it.effect.each([
  { id: "cursor", providers: {} },
  { id: "cursor", providers: { cursor: { binaryPath: "/old/cursor" } } },
  { id: "cursor_work", providers: {} },
  { id: "cursor_work", providers: { codex: { binaryPath: "/old/codex" } } },
])("only the unreadable $id waits to be turned on again, with $providers", ({ id, providers }) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const skipped = ProviderInstanceId.make(id);
    const opencode = ProviderInstanceId.make("opencode");
    yield* insertProviderUse("cursor", id);
    yield* insertProviderUse("opencode", "opencode");
    const invalid = { driver: "cursor", accentColor: 5 };
    yield* file.write({ providers, providerInstances: { [id]: invalid } });

    const loaded = yield* file.service.getSettings;
    assert.isTrue(loaded.providerInstances[opencode]?.enabled);
    assert.isFalse(loaded.providerInstances[skipped]?.enabled);
    yield* file.service.updateProviderInstance({ operation: "remove", instanceId: opencode });
    const saved = yield* file.text;
    yield* file.service.updateSettings({}, () => false);
    assert.equal(yield* file.text, saved);

    const { providerInstances, ...rest } = JSON.parse(saved);
    assert.deepEqual(providerInstances[id], invalid);
    yield* file.write({
      ...rest,
      providerInstances: { ...providerInstances, [id]: { driver: "cursor" } },
    });
    const corrected = yield* file.save("corrected");
    assert.isTrue(corrected.providerInstances[skipped]?.enabled);
    assert.isUndefined(corrected.providerInstances[opencode]);
    const { cursor } = { cursor: undefined, ...providers };
    assert.deepEqual<unknown>(corrected.providerInstances[skipped]?.config, cursor);
    assert.isUndefined((yield* file.read).providerSettingsWaiting);
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect("migrations of one setting wait for the entry they write", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    yield* insertProviderUse("cursor", "cursor");
    const cursor = { driver: "cursor", displayName: "Cursor" };
    yield* file.write({
      providers: {},
      providerInstances: { cursor: { ...cursor, accentColor: 5 } },
      idleCompaction: "of",
      compactIdleThreads: "beforeCacheExpires",
      favorites: "wrong",
    });
    const loaded = yield* file.save("changed");
    assert.equal(loaded.idleCompaction, "off");
    // Null would have a client copy its own favourites over the entry.
    assert.deepEqual(loaded.favorites, []);

    const saved = yield* file.read;
    assert.equal(saved.compactIdleThreads, "beforeCacheExpires");
    const { idleCompaction: _wrong, ...rest } = saved;
    yield* file.write({ ...rest, providerInstances: { cursor } });
    const corrected = yield* file.save("corrected");
    assert.deepEqual<unknown>(corrected.providerInstances[ProviderInstanceId.make("cursor")], {
      ...cursor,
      displayName: "Grok Build",
      enabled: true,
    });
    assert.equal(corrected.idleCompaction, "beforeCacheExpires");

    yield* file.write({ compactIdleThreads: "of" });
    assert.equal((yield* file.save("changed")).idleCompaction, "off");
    yield* file.write({ ...(yield* file.read), compactIdleThreads: "beforeCacheExpires" });
    assert.equal((yield* file.save("corrected")).idleCompaction, "beforeCacheExpires");
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect.each([
  { label: "instance", invalid: { opencode: { driver: "opencode", accentColor: 5 } } },
  { label: "map of instances", invalid: [{ driver: "opencode" }] },
  { label: "instance with a padded key", invalid: { " opencode ": { driver: 5 } } },
])("no project turns on an unreadable $label", ({ invalid }) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const project = ProjectId.make("project");
    const opencode = ProviderInstanceId.make("opencode");
    const on = { providerInstances: { [opencode]: { enabled: true } } };
    const assertOff = (settings: ServerSettings) => {
      assert.isFalse(resolveProjectProviderInstanceEnabled(settings, project, opencode));
      const running = deriveProviderInstanceConfigMap(settings)[opencode];
      assert.isTrue(running === undefined || !resolveProviderInstanceEnabled(running));
    };
    yield* file.write({
      providerInstances: invalid,
      projectSettingsOverrides: { [project]: on },
    });

    const loaded = yield* file.service.getSettings;
    assertOff(loaded);
    const overrides = loaded.projectSettingsOverrides[project];
    assertOff(
      yield* file.service.updateSettings({
        projectSettingsOverrides: { [project]: { ...overrides, branchNamePrefix: "edited" } },
      }),
    );
    // The switch itself was not edited, so it works again once the instance is readable.
    assert.deepEqual((yield* file.read).projectSettingsOverrides[project], {
      ...on,
      branchNamePrefix: "edited",
    });
    assertOff(yield* file.service.updateSettings({ projectSettingsOverrides: { [project]: on } }));
    assertOff(yield* file.service.getSettings);

    yield* file.write({
      ...(yield* file.read),
      providerInstances: { [opencode]: { driver: "opencode", enabled: false } },
    });
    const corrected = yield* file.save("corrected");
    assert.isTrue(resolveProjectProviderInstanceEnabled(corrected, project, opencode));
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect("a provider runs without its old settings only once they could be read", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const codex = ProviderInstanceId.make("codex");
    const config = { homePath: "/work/codex" };
    yield* file.write({ providerInstances: [1], providers: { codex: config } });
    const loaded = yield* file.service.getSettings;
    assert.isFalse(resolveProjectProviderInstanceEnabled(loaded, null, codex));
    yield* file.write({
      ...(yield* file.read),
      providerInstances: { work: { driver: "codex" } },
    });
    const corrected = yield* file.save("corrected");
    assert.deepEqual<unknown>(corrected.providerInstances[codex], { driver: "codex", config });
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect("every setting that is on by default reads as off when it is invalid", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const defaults = Object.entries(DEFAULT_SERVER_SETTINGS);
    const onByDefault = defaults.flatMap(([key, value]) => (value === true ? [key] : []));
    yield* file.write({
      ...Object.fromEntries(onByDefault.map((key) => [key, "of"])),
      agentFeedback: { mode: "of" },
    });
    const loaded = yield* file.service.getSettings;
    assert.deepEqual(loaded.agentFeedback, { mode: "off" });
    assert.deepEqual(
      Object.entries(loaded).flatMap(([key, value]) =>
        value === true && onByDefault.includes(key) ? [key] : [],
      ),
      // Which commit a new worktree starts from grants nothing.
      ["newWorktreesStartFromOrigin"],
    );
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect.each([
  { setting: "backgroundActivity", invalid: { profile: "battery" }, strict: "battery-saver" },
  { setting: "backgroundActivityProfile", invalid: "battery", strict: "battery-saver" },
  { setting: "automaticGitFetchInterval", invalid: "off", strict: 0 },
])("an invalid $setting is strict until it is corrected", ({ setting, invalid, strict }) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const activity = (settings: ServerSettings) => {
      const resolved = resolveServerBackgroundActivitySettings(settings);
      return strict === 0
        ? Duration.toMillis(resolved.automaticGitFetchInterval)
        : resolved.profile;
    };
    yield* file.write({ [setting]: invalid });
    assert.equal(activity(yield* file.service.getSettings), strict);
    assert.equal(activity(yield* file.save("changed")), strict);
    const { [setting]: kept, ...rest } = yield* file.read;
    assert.deepEqual(kept, invalid);
    yield* file.write(rest);
    assert.equal(
      activity(yield* file.save("corrected")),
      activity(DEFAULT_SERVER_SETTINGS),
      "nothing strict is left in the file",
    );
  }).pipe(Effect.provide(layerSettingsFile)),
);

const codexInstance = ProviderInstanceId.make("codex");

it.effect("a key with spaces around it is one entry with its trimmed form", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const bad = { driver: "codex", accentColor: 5 };
    const wrong = { branchNamePrefix: 5, disabledSkills: { " skill ": "yes" } };
    yield* file.write({
      providerInstances: { " codex ": bad },
      textGenerators: { " writer ": 5 },
      projectAutoPullOverrides: { " old ": "no" },
      projectSettingsOverrides: { " project ": wrong, " whole ": 5 },
    });
    assert.isFalse((yield* file.save("changed")).providerInstances[codexInstance]?.enabled);
    const saved = yield* file.read;
    assert.deepEqual(saved.providerInstances, { codex: bad });
    assert.deepEqual(saved.textGenerators, { writer: 5 });
    assert.deepEqual(saved.projectSettingsOverrides, {
      project: { branchNamePrefix: 5, disabledSkills: { skill: "yes" } },
      whole: 5,
      old: { defaultAutoPull: "no" },
    });
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect.each([
  { first: " codex ", second: "codex" },
  { first: "codex", second: " codex " },
])("two spellings of one key never replace each other, $first first", ({ first, second }) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const entries: Readonly<Record<string, unknown>> = {
      codex: { driver: "codex", displayName: "Valid" },
      " codex ": { driver: "codex", accentColor: 5 },
    };
    yield* file.write({
      providerInstances: { [first]: entries[first], [second]: entries[second] },
    });
    assert.deepEqual(yield* skippedSettingsEntries, ['providerInstances." codex "']);
    const loaded = yield* file.save("changed");
    assert.equal(loaded.providerInstances[codexInstance]?.displayName, "Valid");
    assert.deepEqual((yield* file.read).providerInstances, entries);
  }).pipe(Effect.provide(layerSettingsFile)),
);

const projectScript = (id: string): ProjectScript => ({
  id,
  name: id,
  command: "make",
  icon: "build",
  runOnWorktreeCreate: false,
});

it.effect.each<{
  readonly label: string;
  readonly file: unknown;
  readonly name: string;
  readonly mutation?: ProviderInstanceMutation;
  readonly patch?: ServerSettingsPatch;
}>([
  {
    label: "turning on a provider",
    file: {
      providerInstances: {
        claude_bad: {
          driver: "claudeAgent",
          displayName: 7,
          enabled: true,
          config: { homePath: "/some/folder" },
        },
      },
    },
    name: "providerInstances.claude_bad",
    mutation: {
      operation: "upsert",
      instanceId: ProviderInstanceId.make("claude_bad"),
      instance: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
    },
  },
  {
    label: "resetting a provider",
    file: { providerInstances: { codex: { driver: "codex", accentColor: 5 } } },
    name: "providerInstances.codex",
    mutation: { operation: "remove", instanceId: ProviderInstanceId.make("codex") },
  },
  {
    label: "turning on a provider that names its folder only",
    file: { providerInstances: { codex: "/some/folder" } },
    name: "providerInstances.codex",
    mutation: {
      operation: "upsert",
      instanceId: ProviderInstanceId.make("codex"),
      instance: { driver: ProviderDriverKind.make("codex"), enabled: true },
    },
  },
  {
    label: "adding a provider to a list of them",
    file: { providerInstances: [{ driver: "codex", displayName: "Work" }] },
    name: "providerInstances",
    mutation: {
      operation: "create",
      instanceId: ProviderInstanceId.make("work"),
      instance: { driver: ProviderDriverKind.make("codex") },
    },
  },
  {
    label: "removing the valid one of two spellings",
    file: {
      providerInstances: {
        codex: { driver: "codex", displayName: "Valid" },
        " codex ": { driver: "codex", displayName: "Other" },
      },
    },
    name: 'providerInstances." codex "',
    mutation: { operation: "remove", instanceId: ProviderInstanceId.make("codex") },
  },
  {
    label: "adding an MCP server of the same name",
    file: { mcpServers: { docs: { httpAddress: "https://example.com/mcp" } } },
    name: "mcpServers.docs",
    patch: {
      mcpServers: {
        docs: { enabled: true, transport: { type: "stdio", command: "docs", args: [], env: [] } },
      },
    },
  },
  {
    label: "resetting a setting with parts",
    file: { worktreeCleanup: { mode: "custom", rules: { unknown: 5 } } },
    name: "worktreeCleanup",
    patch: { worktreeCleanup: null },
  },
  ...["wrong", 7, true].flatMap((invalid) => [
    {
      label: `starring a model over ${invalid}`,
      file: { favorites: invalid },
      name: "favorites",
      patch: { favorites: [{ provider: ProviderInstanceId.make("codex"), model: "sol" }] },
    },
    {
      label: `clearing a clean-up that is ${invalid}`,
      file: { worktreeCleanup: invalid },
      name: "worktreeCleanup",
      patch: { worktreeCleanup: null },
    },
    {
      label: `resetting a provider that is ${invalid}`,
      file: { providerInstances: { codex: invalid } },
      name: "providerInstances.codex",
      mutation: { operation: "remove" as const, instanceId: ProviderInstanceId.make("codex") },
    },
  ]),
  {
    label: "clearing a project with an invalid value of its own",
    file: { projectSettingsOverrides: { project: { defaultAutoPull: "yes" } } },
    name: "projectSettingsOverrides.project.defaultAutoPull",
    patch: { projectSettingsOverrides: { [ProjectId.make("project")]: null } },
  },
  {
    label: "clearing a project with an invalid switch",
    file: {
      projectSettingsOverrides: { project: { mcpServers: { docs: { enabled: "no" } } } },
    },
    name: "projectSettingsOverrides.project.mcpServers.docs",
    patch: { projectSettingsOverrides: { [ProjectId.make("project")]: null } },
  },
  {
    label: "clearing a project with an invalid list item",
    file: {
      projectSettingsOverrides: { project: { defaultProjectScripts: [{ command: "make" }] } },
    },
    name: "projectSettingsOverrides.project.defaultProjectScripts.0",
    patch: { projectSettingsOverrides: { [ProjectId.make("project")]: null } },
  },
  {
    label: "setting an override in a project that is a list",
    file: { projectSettingsOverrides: { project: [{ defaultAutoPull: true }] } },
    name: "projectSettingsOverrides.project",
    patch: {
      projectSettingsOverrides: { [ProjectId.make("project")]: { branchNamePrefix: "new" } },
    },
  },
  {
    label: "putting another driver where old provider settings wait",
    file: { providerInstances: { codex: null }, providers: { codex: { homePath: "/old" } } },
    name: "providerSettingsWaiting.codex",
    mutation: {
      operation: "upsert",
      instanceId: ProviderInstanceId.make("codex"),
      instance: { driver: ProviderDriverKind.make("claudeAgent"), config: {} },
    },
  },
  ...[
    { old: { shadowHomePath: "/personal" }, edit: { config: { homePath: "/work/codex" } } },
    { old: { setupMode: "managed" }, edit: { config: { homePath: "/work/codex" } } },
    {
      old: { homePath: "/personal" },
      edit: { environment: [{ name: "CODEX_HOME", value: "/work/codex", sensitive: false }] },
    },
  ].map(({ old, edit }) => ({
    label: `choosing another account than the waiting ${Object.keys(old).join()} with ${Object.keys(edit).join()}`,
    file: { providerInstances: { codex: null }, providers: { codex: old } },
    name: "providerSettingsWaiting.codex",
    mutation: {
      operation: "upsert" as const,
      instanceId: ProviderInstanceId.make("codex"),
      instance: { driver: ProviderDriverKind.make("codex"), ...edit },
    },
  })),
  {
    label: "setting a source control host where its old settings wait",
    file: {
      sourceControlHosts: { github: null },
      github: { enterpriseHosts: ["old.example.com"] },
    },
    name: "github",
    patch: { sourceControlHosts: { github: { tokens: {} } } },
  },
  {
    label: "adding scripts to a project whose old ones wait",
    file: {
      projectSettingsOverrides: { project: null },
      projectScriptOverrides: { project: [projectScript("old")] },
    },
    name: "projectSettingsWaiting.project.defaultProjectScripts",
    patch: {
      projectSettingsOverrides: {
        [ProjectId.make("project")]: { defaultProjectScripts: [projectScript("new")] },
      },
    },
  },
])("$label is refused while the entry is invalid", ({ file: invalid, name, mutation, patch }) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    yield* file.write(invalid);
    yield* file.save("kept");
    const before = yield* file.text;

    if (patch !== undefined) {
      const checked = yield* Effect.flip(file.service.checkUpdate(patch));
      assert.deepEqual(checked.invalidEntries, [name]);
    }
    const error = yield* Effect.flip(
      mutation === undefined
        ? file.service.updateSettings(patch ?? {})
        : file.service.updateProviderInstance(mutation),
    );

    assert.deepEqual(error.invalidEntries, [name]);
    assert.include(error.message, name);
    assert.equal(yield* file.text, before);
  }).pipe(Effect.provide(layerSettingsFile)),
);

/** The kinds of value the settings file may hold for a setting. */
type ValueKind = "list" | "map" | "record" | "single";
const valueKinds = (ast: SchemaAST.AST): ReadonlyArray<ValueKind> =>
  ast._tag === "Union"
    ? ast.types.flatMap(valueKinds)
    : ast._tag === "Suspend"
      ? valueKinds(ast.thunk())
      : ast._tag === "Arrays"
        ? ["list"]
        : ast._tag === "Objects"
          ? [
              ast.indexSignatures.length > 0 && ast.propertySignatures.length === 0
                ? "map"
                : "record",
            ]
          : ast._tag === "Null" || ast._tag === "Undefined"
            ? []
            : ["single"];

/** Every setting, also as a project's override, but for the flags that the server writes itself. */
const everySetting = (
  [
    [[], ServerSettings.fields],
    [["projectSettingsOverrides", "project"], ProjectSettingsOverrides.fields],
  ] as const
).flatMap(([prefix, fields]) =>
  Object.entries(fields)
    .filter(([key]) => key !== "projectSettingsFolded" && key !== "providerDisplayNamesMigrated")
    .map(([key, field]) => ({
      path: [...prefix, key],
      kinds: new Set(valueKinds(Schema.toEncoded(field).ast)),
    })),
);

const isLostByEdit = (
  path: ReadonlyArray<string>,
  raw: unknown,
  before: unknown,
  after: unknown,
) => {
  const settings = (value: unknown) =>
    path.reduceRight<unknown>((inner, part) => ({ [part]: inner }), value);
  return entriesLostByEdit([{ path, raw }], settings(before), settings(after)).length > 0;
};

it("only a single value replaces an invalid single value, for every setting", () => {
  const record = { new: "value" };
  const examples = { list: [["new"]], map: [record], record: [record], single: ["new", 8, true] };
  const seen = new Set<string>();
  for (const { path, kinds } of everySetting) {
    // The server adds to this list itself, and keeps what is invalid in it.
    if (path[0] === "previousWorktreesDirectories") continue;
    assert.isAbove(kinds.size, 0, entryName(path));
    for (const raw of ["wrong", 7.5, true, false]) {
      for (const kind of kinds) {
        seen.add(kind);
        for (const after of examples[kind]) {
          const label = `${entryName(path)}: ${raw} to ${JSON.stringify(after)}`;
          const isLost = (before: unknown, next: unknown) => isLostByEdit(path, raw, before, next);
          assert.equal(isLost(undefined, after), kind !== "single" && raw !== after, label);
          assert.isTrue(isLost(after, null), `${label} to null`);
          assert.isTrue(isLost(after, undefined), `${label} to nothing`);
        }
      }
      // Clearing a value that is shown is a choice. One that was not shown is only not given.
      assert.isFalse(isLostByEdit(path, raw, "shown", ""), entryName(path));
      assert.isTrue(isLostByEdit(path, raw, undefined, ""), entryName(path));
    }
  }
  assert.sameMembers([...seen], ["list", "map", "record", "single"]);
});

it("an edit never replaces the parts of an invalid map member that no client was shown", () => {
  const maps = everySetting.filter(({ kinds }) => kinds.has("map"));
  assert.isAbove(maps.length, 1);
  for (const { path } of maps) {
    const member = [...path, "member"];
    const name = entryName(member);
    const isLost = (raw: unknown, before: unknown, after: unknown) =>
      isLostByEdit(member, raw, before, after);
    const raw = { on: "yes", key: "old", nested: { key: "old" } };
    // As an added member arrives: with defaults for what was not given, or with values of its own.
    for (const key of ["", "old", "new"]) {
      const after = { on: true, key, nested: { key } };
      assert.isTrue(isLost(raw, undefined, after), `${name} added with ${key}`);
      // A member that reads as switched off is shown, but not what else it holds.
      assert.equal(isLost(raw, { on: false }, after), key !== "old", `${name} turned on, ${key}`);
    }
    assert.isFalse(
      isLost({ on: "yes", key: "old" }, { on: false }, { on: true, key: "new" }),
      name,
    );
    assert.isFalse(isLost("wrong", undefined, "new"), name);
    assert.isTrue(isLost("wrong", undefined, ""), name);
    assert.isTrue(isLost("wrong", undefined, { on: true }), name);
  }
});

const httpTransport = { type: "http", url: "https://example.com/mcp" };
const savedVariable = { name: "Token", value: "", sensitive: true, valueRedacted: true };
const usageSource = (managementKey: string) => ({
  kind: "http" as const,
  url: "https://usage.example.com",
  managementKey,
  enabled: true,
});
const simlockHost = { kind: "simlock" as const, id: "lab", label: "Lab" };
const easHost = { kind: "eas" as const, id: "expo", label: "Expo" };

it.effect.each<{
  readonly label: string;
  readonly file: unknown;
  readonly name: string;
  readonly secret?: string;
  readonly patch: unknown;
}>([
  ...["", "new", SECRET_REDACTED].flatMap((key) => [
    {
      label: `a usage source added with the key "${key}"`,
      file: { usageLimitSources: { hub: { ...usageSource(SECRET_REDACTED), enabled: "yes" } } },
      name: "usageLimitSources.hub",
      secret: `usage-limit-source-${encodeName("hub")}`,
      patch: { usageLimitSources: { hub: usageSource(key) } },
    },
    {
      label: `a text generator added with the key "${key}"`,
      file: {
        textGenerators: {
          custom: {
            kind: "openaiCompatible",
            baseUrl: "localhost:1234/v1",
            apiKey: SECRET_REDACTED,
          },
        },
      },
      name: "textGenerators.custom",
      secret: `text-generator-${encodeName("custom")}-${encodeName("apiKey")}`,
      patch: {
        textGenerators: {
          custom: { kind: "openaiCompatible", baseUrl: "http://localhost:1234/v1", apiKey: key },
        },
      },
    },
    {
      label: `a Simlock host added with the token "${key}"`,
      file: {
        simlockDeviceHosts: [
          { ...simlockHost, gatewayUrl: "lab.example.com", agentToken: SECRET_REDACTED },
        ],
      },
      name: "simlockDeviceHosts.0",
      secret: `simlock-device-host-${encodeName("lab")}-${encodeName("agentToken")}`,
      patch: {
        simlockDeviceHosts: [
          { ...simlockHost, gatewayUrl: "https://lab.example.com", agentToken: key },
        ],
      },
    },
    {
      label: `an Expo host added with the token "${key}"`,
      file: { easDeviceHosts: [{ ...easHost, accessToken: SECRET_REDACTED, idleMinutes: 0 }] },
      name: "easDeviceHosts.0",
      secret: `device-host-${encodeName("expo")}-${encodeName("accessToken")}`,
      patch: { easDeviceHosts: [{ ...easHost, accessToken: key }] },
    },
  ]),
  {
    label: "a usage source whose switch is only empty, added with a new key",
    file: { usageLimitSources: { hub: { ...usageSource(SECRET_REDACTED), enabled: null } } },
    name: "usageLimitSources.hub",
    secret: `usage-limit-source-${encodeName("hub")}`,
    patch: { usageLimitSources: { hub: usageSource("new") } },
  },
  {
    label: "a usage source with its key in the file, sent back as saved",
    file: { usageLimitSources: { hub: { ...usageSource("in the file"), enabled: null } } },
    name: "usageLimitSources.hub",
    patch: { usageLimitSources: { hub: usageSource(SECRET_REDACTED) } },
  },
  {
    label: "an MCP server added with its own token",
    file: {
      mcpServers: {
        docs: { enabled: "yes", transport: { ...httpTransport, headers: [savedVariable] } },
      },
    },
    name: "mcpServers.docs",
    patch: {
      mcpServers: {
        docs: { transport: { ...httpTransport, headers: [{ ...savedVariable, value: "new" }] } },
      },
    },
  },
  {
    label: "a project's MCP server with an OAuth client secret",
    file: {
      projectSettingsOverrides: {
        project: {
          mcpServers: {
            docs: {
              enabled: "yes",
              transport: {
                ...httpTransport,
                headers: [],
                oauth: { clientId: "client", clientSecret: { value: "in the file" } },
              },
            },
          },
        },
      },
    },
    name: "projectSettingsOverrides.project.mcpServers.docs",
    patch: {
      setProjectMcpServer: {
        projectId: "project",
        name: "docs",
        server: {
          transport: {
            ...httpTransport,
            oauth: { clientId: "client", clientSecret: { value: "" } },
          },
        },
      },
    },
  },
  {
    label: "a provider with a password in its config",
    file: {
      providerInstances: {
        opencode: {
          driver: "opencode",
          accentColor: 5,
          config: { serverUrl: "https://example.com", serverPassword: "in the file" },
        },
      },
    },
    name: "providerInstances.opencode",
    patch: {
      providerInstances: {
        opencode: {
          driver: "opencode",
          accentColor: "#112233",
          config: { serverUrl: "https://example.com", serverPassword: "" },
        },
      },
    },
  },
  {
    label: "a secret provider added again",
    file: {
      secretProviders: { vault: { kind: "one_password", label: 5, config: { account: "a" } } },
    },
    name: "secretProviders.vault",
    patch: {
      secretProviders: {
        vault: { kind: "one_password", label: "Vault", config: { account: "b" } },
      },
    },
  },
  {
    label: "a source control host whose old tokens wait",
    file: { sourceControlHosts: { github: null }, github: { tokens: { "github.com": "old" } } },
    name: "github",
    patch: { sourceControlHosts: { github: { tokens: { "github.com": "" } } } },
  },
])("$label loses nothing of the invalid entry", ({ file: invalid, name, secret, patch }) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const stored = new TextEncoder().encode("stored");
    if (secret !== undefined) yield* secrets.set(secret, stored);
    yield* file.write(invalid);
    yield* file.save("kept");
    const before = yield* file.text;

    const decoded = yield* decodeServerSettingsPatch(patch);
    const error = yield* Effect.flip(file.service.updateSettings(decoded));

    assert.deepEqual(error.invalidEntries, [name]);
    assert.equal(yield* file.text, before);
    if (secret !== undefined) assert.deepEqual(yield* secrets.get(secret), Option.some(stored));
  }).pipe(Effect.provide(layerSettingsFileWithSecrets)),
);

const wrongSecrets = [123456, true, ["made-up"], { provider: 5, reference: "made-up" }];
const secretSettings = [
  ...[...PROVIDER_SECRET_SHAPES].flatMap(([driver, shapes]) =>
    [...shapes].map(([field, shape]) => ({
      name: `providerInstances.${driver}`,
      field,
      shape,
      fileWith: (value: unknown) => ({
        providerInstances: { [driver]: { driver, enabled: true, config: { [field]: value } } },
      }),
    })),
  ),
  ...[...SOURCE_CONTROL_SECRET_SHAPES].flatMap(([kind, shapes]) =>
    [...shapes].map(([field, shape]) => ({
      name: `sourceControlHosts.${kind}`,
      field,
      shape,
      fileWith: (value: unknown) => ({ sourceControlHosts: { [kind]: { [field]: value } } }),
    })),
  ),
];

it("the schemas have secret fields of both shapes, for providers and for source control", () => {
  assert.includeMembers(
    secretSettings.map(({ name, field, shape }) => `${name}.${field}: ${shape}`),
    [
      "providerInstances.opencode.serverPassword: value",
      "providerInstances.antigravity.apiKey: value",
      "sourceControlHosts.github.tokens: record",
    ],
  );
});

it.effect.each(secretSettings)(
  "a secret of a wrong type in $name, $field, is kept, named and shown to nobody",
  ({ name, field, shape, fileWith }) =>
    Effect.gen(function* () {
      const file = yield* settingsFile;
      const values: ReadonlyArray<unknown> =
        shape === "value"
          ? [...wrongSecrets, { "example.com": "made-up" }]
          : [
              ...wrongSecrets,
              "made-up",
              { "example.com": 123456 },
              // One secret store entry would hold both.
              { "Example.com": "made-up", "example.com": "made-up too" },
            ];
      const namesOf = (value: unknown) => {
        if (name.startsWith("providerInstances")) return [name];
        const hosts = Object.keys(Object(value)).filter((key) => /example.com$/i.test(key));
        return shape === "record" && hosts.length > 0
          ? hosts.map((host) => `${name}.${field}.${host}`)
          : [`${name}.${field}`];
      };
      for (const value of values) {
        const written = fileWith(value);
        yield* file.write(written);
        assert.sameMembers(yield* skippedSettingsEntries, namesOf(value));
        const settings = yield* file.save(`changed ${JSON.stringify(value).length}`);
        const [setting = "", id = ""] = name.split(".");
        const saved = yield* file.read;
        assert.deepEqual(saved[setting], Object.entries(written)[0]?.[1]);
        assert.notInclude(JSON.stringify(settings), "made-up");
        assert.notInclude(JSON.stringify(settings), "123456");
        if (setting === "providerInstances") {
          assert.isFalse(settings.providerInstances[ProviderInstanceId.make(id)]?.enabled);
        }
      }
      // A valid secret is stored, and one that holds nothing makes nothing invalid.
      for (const value of [shape === "value" ? "valid" : { "example.com": "valid" }, null, {}]) {
        yield* file.write(fileWith(value));
        yield* file.save("valid");
        assert.deepEqual(yield* skippedSettingsEntries, []);
      }
    }).pipe(Effect.provide(layerSettingsFileWithSecrets)),
);

it.effect.each([
  { label: "the old block", block: "providers", instance: undefined },
  { label: "the old block of a saved instance", block: "providers", instance: { enabled: true } },
  { label: "settings that wait", block: "providerSettingsWaiting", instance: undefined },
])("a provider secret of a wrong type in $label is kept until it is corrected", (row) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const opencode = ProviderInstanceId.make("opencode");
    const config = { serverUrl: "https://example.com", serverPassword: 123456 };
    yield* file.write({
      [row.block]: { opencode: { enabled: true, ...config } },
      ...(row.instance && {
        providerInstances: { opencode: { driver: "opencode", ...row.instance } },
      }),
    });
    assert.deepEqual(yield* skippedSettingsEntries, [`${row.block}.opencode`]);
    const loaded = yield* file.save("changed");
    assert.isFalse(loaded.providerInstances[opencode]?.enabled);
    const saved = yield* file.read;
    assert.deepEqual(saved.providerInstances.opencode, {
      driver: "opencode",
      enabled: true,
      config,
    });
    assert.deepEqual(yield* skippedSettingsEntries, ["providerInstances.opencode"]);
    // Even an empty one would run its migration, for every provider, once more.
    assert.isUndefined(saved.providers);
    const text = yield* file.text;
    yield* file.service.updateSettings({}, () => false);
    assert.equal(yield* file.text, text);

    yield* file.write(JSON.parse(text.replace("123456", '"123456"')));
    const corrected = yield* file.save("corrected");
    assert.deepEqual<unknown>(corrected.providerInstances[opencode], {
      driver: "opencode",
      enabled: true,
      config: { ...config, serverPassword: "123456" },
    });
  }).pipe(Effect.provide(layerSettingsFileWithSecrets)),
);

it.effect.each([
  {
    label: "a password that cannot be read",
    old: { serverPassword: 123456, serverUrl: "https://old.example.com", binaryPath: "/old" },
    waiting: { serverUrl: "https://example.com" },
    merged: { serverUrl: "https://example.com", binaryPath: "/old" },
  },
  {
    label: "a password",
    old: { serverPassword: "old", serverUrl: "https://old.example.com" },
    waiting: { serverUrl: "https://example.com" },
    merged: { serverUrl: "https://example.com" },
  },
  {
    label: "an address",
    old: { serverUrl: "https://old.example.com" },
    waiting: { serverPassword: "waiting" },
    merged: { serverPassword: "waiting" },
  },
  {
    label: "a password for the same address",
    old: { serverPassword: "old", serverUrl: "https://example.com/" },
    waiting: { serverUrl: "https://example.com" },
    merged: { serverPassword: "old", serverUrl: "https://example.com" },
  },
])("an old block with $label sends no password to another address", ({ old, waiting, merged }) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const opencode = ProviderInstanceId.make("opencode");
    yield* file.write({
      providers: { opencode: old },
      providerSettingsWaiting: { opencode: waiting },
    });
    const loaded = yield* file.save("changed");
    assert.deepEqual<unknown>(loaded.providerInstances[opencode]?.config, merged);

    yield* file.write({
      providers: { opencode: old },
      providerSettingsWaiting: { opencode: waiting },
      providerInstances: { opencode: { driver: "opencode", accentColor: 5 } },
    });
    yield* file.save("changed");
    yield* file.write({
      ...(yield* file.read),
      providerInstances: { opencode: { driver: "opencode" } },
    });
    const corrected = yield* file.save("corrected");
    assert.deepEqual<unknown>(corrected.providerInstances[opencode]?.config, merged);
  }).pipe(Effect.provide(layerSettingsFileWithSecrets)),
);

const gitHubToken = (serverHost: string) =>
  sourceControlHostSecretName({ kind: "github", field: "tokens", serverHost });

it.effect.each([
  { label: "source control host", block: "sourceControlHosts.github" },
  { label: "old source control block", block: "github" },
])("one unreadable token leaves the rest of the $label in use", ({ block }) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const stored = new TextEncoder().encode("stored");
    const isOld = block === "github";
    const slot = isOld ? `github-token-${encodeName("stored.example.com")}` : "";
    yield* secrets.set(isOld ? slot : gitHubToken("stored.example.com"), stored);
    const hosts = {
      "github.com": { enabled: false },
      "ghe.example.com": {
        account: "pinned",
        owners: { acme: "work" },
        repositories: { "acme/app": "bot" },
      },
    };
    const github = {
      hosts,
      tokens: {
        "ghe.example.com": 123456,
        "null.example.com": null,
        "other.example.com": "valid",
        "stored.example.com": SECRET_REDACTED,
      },
      signIns: { "github.com": { provider: "vault", reference: "session" } },
    };
    yield* file.write(isOld ? { github } : { sourceControlHosts: { github } });
    assert.sameMembers(yield* skippedSettingsEntries, [
      `${block}.tokens.ghe.example.com`,
      `${block}.signIns.github.com`,
    ]);
    const { settings } = GitHubDefinition;
    const inUse = { "other.example.com": "valid", "stored.example.com": "stored" };
    for (const read of [file.service.getSettings, file.save("changed")]) {
      const used = readSourceControlHostSettings(settings, (yield* read).sourceControlHosts.github);
      assert.isFalse(used.hosts["github.com"]?.enabled);
      assert.deepEqual<unknown>(used.hosts["ghe.example.com"], {
        enabled: true,
        ...hosts["ghe.example.com"],
      });
      assert.deepEqual<unknown>(used.tokens, inUse);
    }
    const saved = yield* file.read;
    assert.isUndefined(saved.github);
    assert.equal(saved.sourceControlHosts.github.tokens["ghe.example.com"], 123456);
    assert.deepEqual(saved.sourceControlHosts.github.signIns, github.signIns);
    assert.deepEqual(yield* secrets.get(gitHubToken("stored.example.com")), Option.some(stored));

    // Another field and a new token for that host can be saved from a client.
    yield* file.service.updateSettings({
      sourceControlHosts: { github: { hosts: { "github.com": { enabled: true } } } },
    });
    assert.equal((yield* file.read).sourceControlHosts.github.tokens["ghe.example.com"], 123456);
    yield* file.service.updateSettings({
      sourceControlHosts: { github: { tokens: { "ghe.example.com": "new" } } },
    });
    assert.deepEqual((yield* file.save("corrected")).sourceControlHosts.github?.tokens, {
      ...inUse,
      "ghe.example.com": "new",
    });
    assert.deepEqual(yield* skippedSettingsEntries, [
      "sourceControlHosts.github.signIns.github.com",
    ]);
  }).pipe(Effect.provide(layerSettingsFileWithSecrets)),
);

it.effect("two spellings of a host are one if no token would be lost, and else both wait", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const stored = new TextEncoder().encode("stored");
    const old = `github-token-${encodeName("github.com")}`;
    const hosts = { "github.com": { enabled: false } };
    const spelled = (first: unknown, second: unknown) => ({
      hosts,
      tokens: { "GitHub.com": first, "github.com": second },
    });
    for (const [first, second, token] of [
      ["same", "same", "same"],
      [SECRET_REDACTED, SECRET_REDACTED, "stored"],
      ["only", "", "only"],
      ["only", null, "only"],
    ] as const) {
      for (const isOld of [false, true]) {
        yield* secrets.set(isOld ? old : gitHubToken("github.com"), stored);
        const github = spelled(first, second);
        yield* file.write(isOld ? { github } : { sourceControlHosts: { github } });
        assert.deepEqual(yield* skippedSettingsEntries, []);
        const { sourceControlHosts } = yield* file.save("changed");
        assert.deepEqual<unknown>(sourceControlHosts.github, {
          hosts,
          tokens: { "github.com": token },
        });
      }
    }
    for (const isOld of [false, true]) {
      yield* secrets.remove(gitHubToken("github.com"));
      yield* secrets.set(isOld ? old : gitHubToken("github.com"), stored);
      const github = spelled(SECRET_REDACTED, "other");
      yield* file.write(isOld ? { github } : { sourceControlHosts: { github } });
      const { sourceControlHosts } = yield* file.save("changed");
      assert.deepEqual<unknown>(sourceControlHosts.github?.hosts, hosts);
      assert.deepEqual((yield* file.read).sourceControlHosts.github, github);
      assert.deepEqual(yield* secrets.get(gitHubToken("github.com")), Option.some(stored));
      const names = ["GitHub.com", "github.com"].map(
        (host) => `sourceControlHosts.github.tokens.${host}`,
      );
      assert.sameMembers(yield* skippedSettingsEntries, names);
      // The new token would be one more of two that disagree.
      const refused = yield* Effect.flip(
        file.service.updateSettings({
          sourceControlHosts: { github: { tokens: { "github.com": "new" } } },
        }),
      );
      assert.deepEqual(refused.invalidEntries, ["sourceControlHosts.github.tokens.GitHub.com"]);
    }
  }).pipe(Effect.provide(layerSettingsFileWithSecrets)),
);

it.effect("a number that JavaScript would round keeps its digits in the file", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const { settingsPath } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const long = "98765432109876543210";
    const invalid = [
      `"providerInstances": { "opencode": { "driver": "opencode", "config": { "serverPassword": ${long} } } }`,
      `"sourceControlHosts": { "github": { "tokens": { "example.com": ${long} } } }`,
      `"github": { "tokens": { "example.com": ${long} } }`,
      `"bitbucket": { "apiToken": ${long} }`,
      `"providers": { "opencode": { "serverPassword": ${long} } }`,
      `"providerInstances": [1], "providers": { "opencode": { "serverPassword": ${long} } }`,
      `"cloudSpeechCredentials": { "openai": ${long} }`,
      `"agentFeedback": 1.50`,
    ];
    for (const entry of invalid) {
      yield* fs.writeFileString(settingsPath, `{ ${entry} }`);
      yield* file.save("changed");
      const settings = yield* file.save("changed again");
      const text = yield* file.text;
      assert.include(text, entry.includes(long) ? `: ${long}` : ": 1.50", entry);
      assert.notInclude(JSON.stringify(settings), long.slice(0, 15));
      assert.isAbove((yield* skippedSettingsEntries).length, 0, entry);
    }
    // A valid number is a number, however it is written.
    yield* fs.writeFileString(settingsPath, `{ "usageHistoryRetentionDays": 30.0 }`);
    assert.equal((yield* file.save("valid")).usageHistoryRetentionDays, 30);
  }).pipe(Effect.provide(layerSettingsFileWithSecrets)),
);

it.effect.each([
  { label: "a provider", instances: { codex: { driver: "codex", accentColor: 5 } } },
  { label: "the map of providers", instances: [1] },
])("settings that wait for $label outlast an old block for it", ({ instances }) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const waiting = { codex: { homePath: "/waiting" }, cursor: { binaryPath: "/waiting" } };
    for (const providers of [
      {},
      { opencode: {} },
      { codex: {} },
      { codex: { homePath: "/old", binaryPath: "/old" }, cursor: { apiEndpoint: "/old" } },
    ]) {
      yield* file.write({
        providers,
        providerSettingsWaiting: waiting,
        providerInstances: instances,
      });
      yield* file.save("changed");
      yield* file.save("changed again");
      const saved = yield* file.read;
      assert.equal(saved.providerSettingsWaiting.codex.homePath, "/waiting");
      const readable = Array.isArray(saved.providerInstances) ? {} : saved.providerInstances;
      yield* file.write({
        ...saved,
        providerInstances: { ...readable, codex: { driver: "codex" } },
      });
      const corrected = yield* file.save("corrected");
      // What waits was read first. The old block only adds what it lacks.
      const { homePath: _old, ...added } = { homePath: "", ...providers.codex };
      assert.deepEqual<unknown>(corrected.providerInstances[codexInstance]?.config, {
        ...added,
        ...waiting.codex,
      });
      assert.deepEqual<unknown>(
        corrected.providerInstances[ProviderInstanceId.make("cursor")]?.config,
        { ...providers.cursor, ...waiting.cursor },
      );
    }
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect("a device host with another id is added beside an invalid one", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const invalid = { ...simlockHost, gatewayUrl: "lab.example.com" };
    yield* file.write({ simlockDeviceHosts: [invalid] });
    const patch = yield* decodeServerSettingsPatch({
      simlockDeviceHosts: [{ ...simlockHost, id: "other", gatewayUrl: "https://lab.example.com" }],
    });
    yield* file.service.updateSettings(patch);
    const { simlockDeviceHosts } = yield* file.read;
    assert.deepEqual(simlockDeviceHosts[0], invalid);
    assert.equal(simlockDeviceHosts[1].id, "other");
  }).pipe(Effect.provide(layerSettingsFileWithSecrets)),
);

it.effect.each([
  { invalid: "/older", list: ["/older", "/old"], skipped: [] },
  { invalid: 7, list: [7, "/old"], skipped: ["previousWorktreesDirectories.0"] },
  {
    invalid: { folder: "/older" },
    list: [{ folder: "/older" }, "/old"],
    skipped: ["previousWorktreesDirectories.0"],
  },
  { invalid: null, list: ["/old"], skipped: [] },
])("the worktrees folder can change while the list of earlier ones is $invalid", (row) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    yield* file.write({ worktreesDirectory: "/old", previousWorktreesDirectories: row.invalid });
    const settings = yield* file.service.updateSettings({ worktreesDirectory: "/new" });
    assert.equal(settings.worktreesDirectory, "/new");
    assert.include(settings.previousWorktreesDirectories, "/old");
    const saved = yield* file.save("changed").pipe(Effect.andThen(file.read));
    assert.deepEqual(saved.previousWorktreesDirectories, row.list);
    assert.deepEqual(yield* skippedSettingsEntries, row.skipped);
  }).pipe(Effect.provide(layerSettingsFile)),
);

it("an entry's name shows what its keys hold that nobody can see", () => {
  for (const [key, name] of [
    ["docs", "docs"],
    ["gpt-5.5", "gpt-5.5"],
    ["caf\u00e9", "caf\u00e9"],
    [" docs ", '" docs "'],
    ["", '""'],
    ["docs\n", '"docs\\n"'],
    ["docs\u200b", '"docs\\u200b"'],
    ["\ufeffdocs", '"\\ufeffdocs"'],
    ["do\u00a0cs", '"do\\u00a0cs"'],
    ["do\u00adcs", '"do\\u00adcs"'],
    ["docs\u202e", '"docs\\u202e"'],
    ["docs\u0007", '"docs\\u0007"'],
    ["docs\u009b", '"docs\\u009b"'],
    ["docs\u3164", '"docs\\u3164"'],
    ["docs\u{e0001}", '"docs\\udb40\\udc01"'],
  ] as const) {
    assert.equal(entryName(["mcpServers", key]), `mcpServers.${name}`);
  }
  assert.equal(entryName(["deviceHosts", 0]), "deviceHosts.0");
});

it.effect("what an invalid project setting read as is not left behind once it is removed", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    yield* file.write({
      projectSettingsOverrides: { whole: [1], setting: { defaultAutoPull: "yes" } },
    });
    yield* file.save("changed");
    yield* file.save("changed again");
    yield* file.write({
      ...(yield* file.read),
      projectSettingsOverrides: { whole: {}, setting: {} },
    });
    const { projectSettingsOverrides } = yield* file.save("corrected");
    assert.deepEqual<unknown>(projectSettingsOverrides, { whole: {}, setting: {} });
  }).pipe(Effect.provide(layerSettingsFile)),
);

const addWorkProvider: ProviderInstanceMutation = {
  operation: "create",
  instanceId: ProviderInstanceId.make("work"),
  instance: { driver: ProviderDriverKind.make("codex") },
};
const docsServer: McpServerConfig = {
  enabled: true,
  transport: { type: "stdio", command: "docs", args: [], env: [] },
};
const addDocsServer = { mcpServers: { [McpServerName.make("docs")]: docsServer } };

it.effect.each<{
  readonly invalid: Readonly<Record<string, unknown>>;
  readonly edit: ProviderInstanceMutation | ServerSettingsPatch;
}>([
  { invalid: { providerInstances: null }, edit: addWorkProvider },
  { invalid: { providerInstances: [] }, edit: addWorkProvider },
  { invalid: { providerInstances: "" }, edit: addWorkProvider },
  { invalid: { mcpServers: { docs: null } }, edit: addDocsServer },
  { invalid: { mcpServers: { docs: {} } }, edit: addDocsServer },
  { invalid: { mcpServers: { docs: { httpAddress: null, headers: [] } } }, edit: addDocsServer },
  {
    invalid: { projectSettingsOverrides: { project: { defaultProjectScripts: [null] } } },
    edit: { projectSettingsOverrides: { [ProjectId.make("project")]: null } },
  },
])("an edit may replace an invalid entry that holds nothing, $invalid", ({ invalid, edit }) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    yield* file.write(invalid);
    assert.lengthOf(yield* skippedSettingsEntries, 1);
    if ("operation" in edit) yield* file.service.updateProviderInstance(edit);
    else yield* file.service.updateSettings(edit);
    assert.deepEqual(yield* skippedSettingsEntries, []);
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect("old provider settings survive an edit over an empty list of instances", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const codex = ProviderInstanceId.make("codex");
    const config = { homePath: "/some/folder" };
    yield* file.write({ providerInstances: null, providers: { codex: config } });
    yield* file.service.updateProviderInstance(addWorkProvider);
    const { providerInstances } = yield* file.save("changed");
    assert.property(providerInstances, "work");
    assert.deepEqual<unknown>(providerInstances[codex]?.config, config);
  }).pipe(Effect.provide(layerSettingsFile)),
);

const upsertProvider = (id: string, instance: object): ProviderInstanceMutation => ({
  operation: "upsert",
  instanceId: ProviderInstanceId.make(id),
  instance: { driver: ProviderDriverKind.make(id), ...instance },
});

it.effect.each([
  { providerInstances: null },
  { providerInstances: { codex: null } },
  { providerInstances: { codex: {} } },
  { providerInstances: { codex: { config: {} } } },
  { providerInstances: { codex: { driver: "codex", accentColor: 5 } } },
])("an edit with a config keeps the old settings that wait, $providerInstances", (invalid) =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const old = { enabled: false, homePath: "/work/codex", setupMode: "managed" };
    for (const [edit, enabled] of [
      [{ enabled: true }, true],
      // Left out of the edit, the old switch still counts.
      [{}, false],
    ] as const) {
      yield* file.write({ ...invalid, providers: { codex: old } });
      yield* file.service.updateProviderInstance(
        upsertProvider("codex", {
          ...edit,
          accentColor: "#112233",
          config: { setupMode: "existing" },
        }),
      );
      const saved = yield* file.save("changed");
      assert.deepEqual<unknown>(saved.providerInstances[codexInstance], {
        driver: "codex",
        enabled,
        accentColor: "#112233",
        config: { homePath: "/work/codex", setupMode: "existing" },
      });
      const text = yield* file.read;
      assert.notProperty(text, "providers");
      assert.notProperty(text, "providerSettingsWaiting");
    }
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect("an edit that sends back the switch of an invalid entry keeps the old one", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    for (const [invalid, enabled] of [
      [null, true],
      [{ driver: "codex", enabled: false, accentColor: 5 }, false],
    ] as const) {
      yield* file.write({
        providerInstances: { codex: invalid },
        providers: { codex: { enabled: true, homePath: "/work/codex" } },
      });
      const shown = (yield* file.save("changed")).providerInstances[codexInstance];
      assert.equal(shown?.enabled, false);
      const saved = yield* file.service.updateProviderInstance(
        upsertProvider("codex", { ...shown, accentColor: "#112233" }),
      );
      assert.deepEqual<unknown>(saved.providerInstances[codexInstance], {
        driver: "codex",
        enabled,
        accentColor: "#112233",
        config: { homePath: "/work/codex" },
      });
    }
  }).pipe(Effect.provide(layerSettingsFile)),
);

/** Config fields that decide neither the account nor the endpoint. A new field counts as one that does until it is listed. */
const FIELDS_WITHOUT_ACCOUNT = new Set([
  "enabled",
  "binaryPath",
  "customModels",
  "autoCompactWindow",
  "idleCompaction",
  // Only offers the way back to a connection; the other fields choose the account.
  "switchedFromChatGpt",
]);

it.each(BUILT_IN_DRIVERS.map((driver) => [driver.driverKind, driver] as const))(
  "old %s settings never decide the account of an edit that chooses one",
  (kind, { configSchema }) => {
    const id = ProviderInstanceId.make(kind);
    const { ast } = Schema.toEncoded(configSchema);
    assert.isTrue(SchemaAST.isObjects(ast));
    const fields = SchemaAST.isObjects(ast)
      ? ast.propertySignatures.map(({ name }) => String(name))
      : [];
    const defaults = new Map(Object.entries(Schema.decodeSync(configSchema)({})));
    const merge = (old: Readonly<Record<string, unknown>>, edit: object) =>
      mergeWaitingProviderSettings(
        [{ path: ["providers", kind], raw: old, target: ["providerInstances", kind] }],
        {},
        { [id]: { driver: kind, ...edit } },
      );
    const account = fields.filter((field) => !FIELDS_WITHOUT_ACCOUNT.has(field));
    const waiting = Object.fromEntries(account.map((field) => [field, "waiting"]));
    const environment = [{ name: "SOME_ACCOUNT", value: "chosen", sensitive: false }];

    for (const chosen of account) {
      const config = { [chosen]: "chosen" };
      for (const field of account.filter((other) => other !== chosen)) {
        const label = `${chosen} over a waiting ${field}`;
        assert.deepEqual(
          merge({ [field]: "waiting" }, { config }).lost,
          [`providers.${kind}`],
          label,
        );
        const unset = { [field]: defaults.get(field) ?? "existing" };
        assert.deepEqual(merge(unset, { config }).lost, [], `${chosen} over a default ${field}`);
      }
      assert.deepEqual(merge({ [chosen]: "waiting" }, { config }), {
        providerInstances: { [id]: { driver: kind, config } },
        lost: [],
      });
      assert.deepEqual(merge({ [chosen]: "waiting" }, { environment }).lost, [`providers.${kind}`]);
    }
    for (const field of fields.filter((name) => FIELDS_WITHOUT_ACCOUNT.has(name))) {
      const config = { [field]: "chosen" };
      assert.deepEqual(merge({ ...waiting, binaryPath: "waiting" }, { config }), {
        providerInstances: {
          [id]: { driver: kind, config: { ...waiting, binaryPath: "waiting", ...config } },
        },
        lost: [],
      });
    }
  },
);

it.effect("old settings that an invalid entry's own config outranks stay out of an edit", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const config = { homePath: "/new" };
    yield* file.write({
      providerInstances: { codex: { driver: "codex", accentColor: 5, config } },
      providers: { codex: { binaryPath: "/old/codex" } },
    });
    const edit = (homePath: string) =>
      file.service.updateProviderInstance(
        upsertProvider("codex", { accentColor: "#112233", config: { homePath } }),
      );
    // No client was shown the config, so one of its own does not correct it.
    const refused = yield* Effect.flip(edit("/newer"));
    assert.deepEqual(refused.invalidEntries, ["providerInstances.codex"]);
    const edited = yield* edit(config.homePath);
    assert.deepEqual<unknown>(edited.providerInstances[codexInstance]?.config, config);
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect("an old password that waits is kept, but never for another address", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const store = yield* ServerSecretStore.ServerSecretStore;
    const opencode = ProviderInstanceId.make("opencode");
    const old = { serverUrl: "https://old.example.com", serverPassword: "saved" };
    yield* file.write({ providerInstances: null, providers: { opencode: old } });
    yield* file.service.getSettings;
    const before = yield* file.text;
    const refused = yield* Effect.flip(
      file.service.updateProviderInstance(
        upsertProvider("opencode", { config: { serverUrl: "https://new.example.com" } }),
      ),
    );
    assert.deepEqual(refused.invalidEntries, ["providers.opencode"]);
    assert.equal(yield* file.text, before);

    for (const [local, edit] of [
      [{ serverPassword: "saved" }, { serverUrl: "" }],
      [{ serverUrl: "" }, { serverPassword: "new" }],
    ] as const) {
      yield* file.write({ providerInstances: null, providers: { opencode: local } });
      const merged = yield* file.service.updateProviderInstance(
        upsertProvider("opencode", { config: edit }),
      );
      assert.deepEqual<unknown>(merged.providerInstances[opencode]?.config, { ...local, ...edit });
    }

    yield* file.write({ providerInstances: null, providers: { opencode: old } });
    const saved = yield* file.service.updateProviderInstance(
      upsertProvider("opencode", { config: { binaryPath: "/bin/opencode" } }),
    );
    assert.deepEqual<unknown>(saved.providerInstances[opencode]?.config, {
      ...old,
      binaryPath: "/bin/opencode",
    });
    assert.notInclude(yield* file.text, "saved");
    const name = `provider-config-${encodeName("opencode")}-${encodeName("opencode")}-${encodeName("serverPassword")}`;
    assert.isTrue(Option.isSome(yield* store.get(name)));
  }).pipe(Effect.provide(layerSettingsFileWithSecrets)),
);

it.effect("a provider can be removed beside an empty entry with another spelling of its key", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    yield* file.write({
      providerInstances: { codex: { driver: "codex", displayName: "Valid" }, " codex ": {} },
    });
    yield* file.service.updateProviderInstance({ operation: "remove", instanceId: codexInstance });
    assert.notProperty(yield* file.read, "providerInstances");
  }).pipe(Effect.provide(layerSettingsFile)),
);

it.effect("an edit that leaves out nothing of an invalid entry corrects it", () =>
  Effect.gen(function* () {
    const file = yield* settingsFile;
    const project = ProjectId.make("project");
    yield* file.write({
      agentFeedback: { mode: "of" },
      defaultRuntimeMode: "approval",
      automaticGitFetchInterval: "off",
      projectSettingsOverrides: {
        [project]: { mcpServers: { docs: { enabled: "no" } }, defaultAutoPull: "yes" },
      },
    });
    yield* file.service.updateSettings({
      agentFeedback: { mode: "auto" },
      defaultRuntimeMode: "auto-accept-edits",
      automaticGitFetchInterval: Duration.minutes(2),
      projectSettingsOverrides: {
        [project]: { mcpServers: { docs: { enabled: true } }, defaultAutoPull: true },
      },
    });
    assert.deepEqual(yield* skippedSettingsEntries, []);
    const saved = yield* file.read;
    assert.equal(saved.defaultRuntimeMode, "auto-accept-edits");
    assert.deepEqual(saved.projectSettingsOverrides, {
      [project]: { mcpServers: { docs: { enabled: true } }, defaultAutoPull: true },
    });
  }).pipe(Effect.provide(layerSettingsFile)),
);
