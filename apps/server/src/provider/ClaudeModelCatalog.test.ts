import { assert, describe, it } from "@effect/vitest";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { resolveProviderCatalog, type ModelManifestData } from "./ModelManifest.ts";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  type ClaudeModelCatalog,
  applyClaudeProgramBadges,
  capClaudeCatalogEffort,
  claudeReportedModels,
  defaultClaudeCatalogModels,
  formatClaudeVersionUpgradeMessage,
  getClaudeCatalogModelCapabilities,
  normalizeClaudeCatalogEffort,
  resolveClaudeCatalogApiModelId,
  resolveClaudeCatalogContextWindowTokens,
  resolveClaudeCatalogEffort,
  resolveClaudeModelCatalog,
  resolveClaudeModelsForVersion,
  resolveClaudeModelSlug,
  resolveClaudeUpdateRequiredModels,
  scopeClaudeModelCatalog,
  scopeClaudeUpgradeMessageToChannel,
  stripClaudeCvpSuffix,
  withClaudeCodeModelRoutes,
} from "./ClaudeModelCatalog.ts";

const manifest = (): ModelManifestData => ({
  version: 1,
  currentModels: {},
  providers: {
    claudeAgent: {
      profiles: {
        synthetic: {
          capabilities: {
            optionDescriptors: [
              {
                id: "effort",
                label: "Reasoning",
                type: "select",
                options: [{ id: "extreme", label: "Extreme", isDefault: true }],
              },
              {
                id: "contextWindow",
                label: "Context Window",
                type: "select",
                options: [
                  { id: "large", label: "Large", isDefault: true },
                  { id: "small", label: "Small" },
                ],
              },
            ],
          },
          adapter: {
            claudeCode: {
              effortMap: { extreme: "high" },
              modelSuffixes: { contextWindow: { large: "[large]" } },
            },
          },
        },
      },
      models: [
        {
          slug: "claude-synthetic-next",
          name: "Claude Synthetic Next",
          aliases: ["synthetic"],
          status: "current",
          profile: "synthetic",
          adapter: { claudeCode: { minVersion: "3.2.0" } },
        },
      ],
    },
  },
});

const CLAUDE = ProviderDriverKind.make("claudeAgent");

const catalogFromManifest = (data: ModelManifestData) =>
  resolveClaudeModelCatalog(resolveProviderCatalog(data, CLAUDE) ?? undefined);

describe("Claude model catalog", () => {
  it("resolves capacity from selected options and fixed catalog windows without guessing custom models", () => {
    const source = manifest();
    const profile = source.providers!.claudeAgent!.profiles.synthetic!;
    const catalog = catalogFromManifest({
      ...source,
      providers: {
        claudeAgent: {
          ...source.providers!.claudeAgent!,
          profiles: {
            fixed: {
              capabilities: { optionDescriptors: [] },
              adapter: { claudeCode: { fixedContextWindowTokens: 64_000 } },
            },
            synthetic: {
              ...profile,
              adapter: { claudeCode: { contextWindowTokens: { large: 1_000_000, small: 32_000 } } },
            },
          },
          models: [
            ...source.providers!.claudeAgent!.models,
            {
              slug: "fixed",
              name: "Fixed",
              status: "current",
              profile: "fixed",
            },
          ],
        },
      },
    });
    const selection = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "synthetic" };
    assert.equal(resolveClaudeCatalogContextWindowTokens(catalog, selection), 1_000_000);
    assert.equal(
      resolveClaudeCatalogContextWindowTokens(catalog, {
        ...selection,
        options: [{ id: "contextWindow", value: "small" }],
      }),
      32_000,
    );
    assert.equal(
      resolveClaudeCatalogContextWindowTokens(catalog, { ...selection, model: "fixed" }),
      64_000,
    );
    assert.isUndefined(
      resolveClaudeCatalogContextWindowTokens(catalog, { ...selection, model: "custom" }),
    );
  });

  it("filters models at runtime-version boundaries and derives the upgrade message", () => {
    const catalog = catalogFromManifest(manifest());
    assert.deepStrictEqual(resolveClaudeModelsForVersion(catalog, "3.1.9"), []);
    assert.deepStrictEqual(
      resolveClaudeModelsForVersion(catalog, "3.2.0").map((model) => model.slug),
      ["claude-synthetic-next"],
    );
    assert.deepStrictEqual(resolveClaudeUpdateRequiredModels(catalog, "3.1.9"), [
      { slug: "claude-synthetic-next", name: "Claude Synthetic Next", minVersion: "3.2.0" },
    ]);
    assert.deepStrictEqual(resolveClaudeUpdateRequiredModels(catalog, "3.2.0"), []);
    assert.strictEqual(
      formatClaudeVersionUpgradeMessage(catalog, "3.1.9"),
      "Claude Code v3.1.9 is too old for Claude Synthetic Next. Upgrade to v3.2.0 or newer to access it.",
    );
    // A Homebrew cask that still ships 3.1.9 cannot deliver the upgrade the check asked for.
    const probed = {
      version: "3.1.9",
      message: formatClaudeVersionUpgradeMessage(catalog, "3.1.9"),
      versionAdvisory: { latestVersion: "3.1.9", updateCommand: "brew upgrade --cask claude-code" },
    };
    assert.strictEqual(
      scopeClaudeUpgradeMessageToChannel(catalog, probed).message,
      "Claude Code v3.1.9 is too old for Claude Synthetic Next, which needs v3.2.0 or newer, but the claude-code Homebrew cask only has v3.1.9. Switch to the claude-code@latest cask: brew uninstall --cask claude-code && brew install --cask claude-code@latest",
    );
    assert.strictEqual(
      scopeClaudeUpgradeMessageToChannel(catalog, {
        ...probed,
        versionAdvisory: { latestVersion: "3.1.9", updateCommand: null },
      }).message,
      "Claude Code v3.1.9 is too old for Claude Synthetic Next, which needs v3.2.0 or newer, but the newest version this install can update to is v3.1.9. Install Claude Code another way or wait for a newer release.",
    );
    assert.strictEqual(
      scopeClaudeUpgradeMessageToChannel(catalog, {
        ...probed,
        versionAdvisory: { ...probed.versionAdvisory, latestVersion: "3.2.0" },
      }).message,
      probed.message,
    );
    // Claude Code before 2.1.321 does not know claude-fable-5-2 and runs it with a 200K window.
    assert.notInclude(
      resolveClaudeModelsForVersion(BUNDLED_CLAUDE_MODEL_CATALOG, "2.1.320").map(
        (model) => model.slug,
      ),
      "claude-fable-5-2",
    );
  });

  it("resolves aliases and declarative adapter mappings", () => {
    const base = manifest();
    const input: ModelManifestData = {
      ...base,
      providers: {
        ...base.providers,
        claudeAgent: {
          ...base.providers!.claudeAgent!,
          models: [
            {
              slug: "claude-synthetic-collision",
              name: "Claude Synthetic Collision",
              aliases: ["claude-synthetic-next"],
              status: "current",
            },
            ...base.providers!.claudeAgent!.models,
          ],
        },
      },
    };
    const catalog = catalogFromManifest(input);
    assert.strictEqual(resolveClaudeModelSlug(catalog, "synthetic"), "claude-synthetic-next");
    assert.strictEqual(
      resolveClaudeModelSlug(catalog, "claude-synthetic-next"),
      "claude-synthetic-next",
    );
    assert.strictEqual(normalizeClaudeCatalogEffort(catalog, "extreme", "synthetic"), "high");
    assert.strictEqual(
      resolveClaudeCatalogApiModelId(catalog, {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "synthetic",
      }),
      "claude-synthetic-next[large]",
    );
  });

  it("counts a configured gateway alias as reported even when it resolves to a catalog model", () => {
    const catalog = catalogFromManifest(manifest());
    const reported = [
      {
        value: "gateway/current[1m]",
        resolvedModel: "claude-synthetic-next",
        displayName: "Current",
        description: "",
      },
    ];

    assert.deepStrictEqual(claudeReportedModels(catalog, ["GATEWAY/current"], reported), {
      models: [],
      hasNonCatalogModels: true,
      hasReportedGatedModels: false,
    });
    assert.deepStrictEqual(claudeReportedModels(catalog, [], reported), {
      models: [],
      hasNonCatalogModels: false,
      hasReportedGatedModels: false,
    });
  });

  it("lists a modelPicker model that the family aliases resolve to", () => {
    // Claude Code 2.1.337 folds the picker row into opus/sonnet/haiku when ANTHROPIC_DEFAULT_*_MODEL names it.
    const reported = [
      { value: "default", resolvedModel: "codex-2/gpt-6.1-sol[1m]", displayName: "Default" },
      { value: "opus", resolvedModel: "codex-2/gpt-6.1-sol", displayName: "codex-2/gpt-6.1-sol" },
      { value: "sonnet", resolvedModel: "codex-2/gpt-6.1-sol", displayName: "codex-2/gpt-6.1-sol" },
      { value: "haiku", resolvedModel: "codex-2/gpt-6.1-sol", displayName: "codex-2/gpt-6.1-sol" },
      {
        value: "codex-2/gpt-6-astra",
        resolvedModel: "codex-2/gpt-6-astra",
        displayName: "codex-2/gpt-6-astra",
      },
    ].map((model) => ({ ...model, description: "" }));

    const slugs = claudeReportedModels(BUNDLED_CLAUDE_MODEL_CATALOG, [], reported).models.map(
      (model) => model.slug,
    );

    assert.include(slugs, "codex-2/gpt-6-astra");
    assert.include(slugs, "codex-2/gpt-6.1-sol");
  });

  it("keeps the modelPicker label of a model the family aliases resolve to", () => {
    // Claude Code 2.1.352 lists the alias rows first, then the labeled modelPicker row for the same id.
    const reported = [
      { value: "default", resolvedModel: "acme/route[1m]", displayName: "Default (recommended)" },
      { value: "opus", resolvedModel: "acme/route[1m]", displayName: "acme/route[1m]" },
      { value: "sonnet", resolvedModel: "acme/route[1m]", displayName: "acme/route[1m]" },
      { value: "haiku", resolvedModel: "acme/route[1m]", displayName: "acme/route[1m]" },
      { value: "acme/route[1m]", resolvedModel: "acme/route[1m]", displayName: "route · gateway" },
    ].map((model) => ({ ...model, description: "" }));

    const route = claudeReportedModels(BUNDLED_CLAUDE_MODEL_CATALOG, [], reported).models.find(
      (model) => model.slug.startsWith("acme/route"),
    );

    assert.strictEqual(route?.name, "route · gateway");
  });

  it.each([
    ["synthetic", "gateway/current", ["synthetic"], true],
    ["synthetic", "gateway/current", [], false],
    ["sonnet", "gateway/current", ["sonnet"], false],
  ])(
    "checks gateway inventory for %s resolving to %s with custom models %j",
    (value, resolvedModel, customModels, hasNonCatalogModels) => {
      const catalog =
        value === "sonnet" ? BUNDLED_CLAUDE_MODEL_CATALOG : catalogFromManifest(manifest());
      const reported = [{ value, resolvedModel, displayName: "", description: "" }];

      assert.strictEqual(
        claudeReportedModels(catalog, customModels, reported).hasNonCatalogModels,
        hasNonCatalogModels,
      );
    },
  );

  it("appends custom models with their own descriptors and keeps bare slugs opaque", () => {
    const catalog = scopeClaudeModelCatalog(catalogFromManifest(manifest()), [
      "synthetic",
      {
        slug: "claude-custom-tuned",
        name: "Tuned",
        capabilities: {
          optionDescriptors: [
            {
              id: "effort",
              label: "Reasoning",
              type: "select",
              options: [
                { id: "gentle", label: "Gentle", isDefault: true },
                { id: "brutal", label: "Brutal" },
                { id: "ultracode", label: "Ultracode" },
              ],
            },
          ],
        },
      },
    ]);

    assert.strictEqual(resolveClaudeModelSlug(catalog, "synthetic"), "synthetic");
    assert.isUndefined(resolveClaudeCatalogEffort(catalog, "synthetic", "extreme"));
    assert.strictEqual(resolveClaudeCatalogEffort(catalog, "synthetic", "max"), "max");
    assert.strictEqual(normalizeClaudeCatalogEffort(catalog, "max", "synthetic"), "max");

    assert.strictEqual(
      resolveClaudeCatalogEffort(catalog, "claude-custom-tuned", "brutal"),
      "brutal",
    );
    assert.strictEqual(
      resolveClaudeCatalogEffort(catalog, "claude-custom-tuned", "bogus"),
      "gentle",
    );
    assert.deepStrictEqual(
      getClaudeCatalogModelCapabilities(catalog, "claude-custom-tuned").optionDescriptors?.map(
        ({ id, type }) => `${id}:${type}`,
      ),
      ["effort:select", "ultracode:boolean"],
    );
    assert.strictEqual(
      normalizeClaudeCatalogEffort(catalog, "brutal", "claude-custom-tuned"),
      "brutal",
    );
    assert.strictEqual(
      resolveClaudeCatalogApiModelId(catalog, {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-custom-tuned",
        options: [{ id: "effort", value: "brutal" }],
      }),
      "claude-custom-tuned",
    );
    assert.deepStrictEqual(
      resolveClaudeModelsForVersion(catalog, "3.2.0").map((model) => model.slug),
      ["claude-synthetic-next", "claude-custom-tuned"],
    );
  });

  // Rows Claude Code 2.1.310 reports from initialization for each configuration.
  it("sends the model id Claude Code reports when it serves a catalog model under another id", () => {
    const apiModel = (
      catalog: ClaudeModelCatalog,
      model: string,
      options?: ModelSelection["options"],
    ) =>
      resolveClaudeCatalogApiModelId(catalog, {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model,
        ...(options ? { options } : {}),
      });

    // Bedrock with ANTHROPIC_DEFAULT_*_MODEL and an availableModels allowlist of their ids.
    const configuredBedrock = withClaudeCodeModelRoutes(BUNDLED_CLAUDE_MODEL_CATALOG, [
      { value: "default", resolvedModel: "global.anthropic.claude-opus-5-5" },
      { value: "sonnet", resolvedModel: "global.anthropic.claude-sonnet-5-5[1m]" },
      { value: "opus", resolvedModel: "global.anthropic.claude-opus-5-5" },
      { value: "haiku", resolvedModel: "global.anthropic.claude-haiku-5-5" },
    ]);
    assert.strictEqual(apiModel(configuredBedrock, "claude-haiku-5-5"), "haiku");
    assert.strictEqual(apiModel(configuredBedrock, "haiku-5.5"), "haiku");
    assert.strictEqual(apiModel(configuredBedrock, "claude-sonnet-5-5"), "sonnet");
    assert.strictEqual(apiModel(configuredBedrock, "claude-opus-5-5"), "opus");
    assert.strictEqual(apiModel(configuredBedrock, "claude-opus-5"), "claude-opus-5");

    // Bedrock with no model settings: Claude Code's `haiku` is Haiku 4.5 there.
    const defaultBedrock = withClaudeCodeModelRoutes(BUNDLED_CLAUDE_MODEL_CATALOG, [
      {
        value: "us.anthropic.claude-opus-4-6-v1",
        resolvedModel: "us.anthropic.claude-opus-4-6-v1",
      },
      {
        value: "us.anthropic.claude-opus-4-6-v1[1m]",
        resolvedModel: "us.anthropic.claude-opus-4-6-v1[1m]",
      },
      { value: "haiku", resolvedModel: "us.anthropic.claude-haiku-4-5-20251001-v1:0" },
    ]);
    assert.strictEqual(
      apiModel(defaultBedrock, "claude-opus-4-6", [{ id: "contextWindow", value: "1m" }]),
      "us.anthropic.claude-opus-4-6-v1[1m]",
    );
    assert.strictEqual(
      apiModel(defaultBedrock, "claude-opus-4-6", [{ id: "contextWindow", value: "200k" }]),
      "us.anthropic.claude-opus-4-6-v1",
    );
    assert.strictEqual(apiModel(defaultBedrock, "claude-haiku-4-5"), "haiku");
    assert.strictEqual(apiModel(defaultBedrock, "claude-haiku-5-5"), "claude-haiku-5-5");

    // First-party ids already are what Claude Code runs, even when an alias points elsewhere.
    const firstParty = withClaudeCodeModelRoutes(BUNDLED_CLAUDE_MODEL_CATALOG, [
      { value: "default", resolvedModel: "claude-opus-5-5" },
      { value: "opus", resolvedModel: "claude-opus-5-5" },
      { value: "claude-fable-5-1[1m]", resolvedModel: "claude-fable-5-1[1m]" },
      { value: "haiku", resolvedModel: "claude-haiku-4-5-20251001" },
    ]);
    assert.strictEqual(firstParty, BUNDLED_CLAUDE_MODEL_CATALOG);
  });

  it("gates requireReported catalog models until Claude Code reports them and skips upgrade notices", () => {
    const base = manifest();
    const gatedCatalog = catalogFromManifest({
      ...base,
      providers: {
        claudeAgent: {
          ...base.providers!.claudeAgent!,
          models: [
            ...base.providers!.claudeAgent!.models,
            {
              slug: "claude-gated-synthetic",
              name: "Claude Gated Synthetic",
              aliases: ["gated"],
              status: "current",
              profile: "synthetic",
              adapter: { claudeCode: { minVersion: "9.9.0", requireReported: true } },
            },
          ],
        },
      },
    });
    assert.deepStrictEqual(
      defaultClaudeCatalogModels(gatedCatalog).map((model) => model.slug),
      ["claude-synthetic-next"],
    );
    assert.deepStrictEqual(
      resolveClaudeModelsForVersion(gatedCatalog, "9.9.0").map((model) => model.slug),
      ["claude-synthetic-next"],
    );
    assert.deepStrictEqual(
      resolveClaudeUpdateRequiredModels(gatedCatalog, "3.2.0").map((model) => model.slug),
      [],
    );
    assert.isUndefined(formatClaudeVersionUpgradeMessage(gatedCatalog, "3.2.0"));

    const reportedGated = [
      {
        value: "claude-gated-synthetic[1m]",
        resolvedModel: "claude-gated-synthetic",
        displayName: "Claude Gated Synthetic",
        description: "",
      },
    ];
    assert.deepStrictEqual(
      resolveClaudeModelsForVersion(gatedCatalog, "9.9.0", reportedGated).map((m) => m.slug),
      ["claude-synthetic-next", "claude-gated-synthetic"],
    );
    assert.deepStrictEqual(claudeReportedModels(gatedCatalog, [], reportedGated), {
      models: [],
      hasNonCatalogModels: false,
      hasReportedGatedModels: true,
    });

    // Bundled Mythos entries are gated until reported and expose exact Anthropic capabilities.
    assert.notInclude(
      defaultClaudeCatalogModels(BUNDLED_CLAUDE_MODEL_CATALOG).map((m) => m.slug),
      "claude-mythos-5-2",
    );
    assert.notInclude(
      defaultClaudeCatalogModels(BUNDLED_CLAUDE_MODEL_CATALOG).map((m) => m.slug),
      "claude-mythos-5-1",
    );
    assert.notInclude(
      resolveClaudeUpdateRequiredModels(BUNDLED_CLAUDE_MODEL_CATALOG, "2.1.250").map((m) => m.slug),
      "claude-mythos-5-2",
    );
    assert.notInclude(
      resolveClaudeUpdateRequiredModels(BUNDLED_CLAUDE_MODEL_CATALOG, "2.1.250").map((m) => m.slug),
      "claude-mythos-5-1",
    );

    const mythosReported = [
      {
        value: "claude-mythos-5-2[1m]",
        resolvedModel: "claude-mythos-5-2",
        displayName: "Claude Mythos 5.2",
        description: "",
      },
      {
        value: "claude-mythos-5.1",
        resolvedModel: "claude-mythos-5.1",
        displayName: "Claude Mythos 5.1",
        description: "",
      },
    ];
    const resolved = resolveClaudeModelsForVersion(
      BUNDLED_CLAUDE_MODEL_CATALOG,
      "2.1.355",
      mythosReported,
    );
    const mythos52 = resolved.find((model) => model.slug === "claude-mythos-5-2");
    const mythos51 = resolved.find((model) => model.slug === "claude-mythos-5-1");
    assert.isDefined(mythos52);
    assert.isDefined(mythos51);
    assert.isUndefined(mythos52?.isLegacy);
    assert.isTrue(mythos51?.isLegacy);
    assert.deepStrictEqual(
      mythos52?.capabilities?.optionDescriptors?.map(({ id, type }) => `${id}:${type}`),
      ["effort:select", "ultracode:boolean", "fastMode:boolean"],
    );
    assert.deepStrictEqual(
      mythos51?.capabilities?.optionDescriptors?.map(({ id, type }) => `${id}:${type}`),
      ["effort:select", "ultracode:boolean"],
    );
    const mythos52Effort = mythos52?.capabilities?.optionDescriptors?.find(
      (d) => d.id === "effort",
    );
    const mythos51Effort = mythos51?.capabilities?.optionDescriptors?.find(
      (d) => d.id === "effort",
    );
    assert.strictEqual(
      mythos52Effort?.type === "select"
        ? mythos52Effort.options.find((o) => o.isDefault)?.id
        : undefined,
      "medium",
    );
    assert.strictEqual(
      mythos51Effort?.type === "select"
        ? mythos51Effort.options.find((o) => o.isDefault)?.id
        : undefined,
      "high",
    );
    assert.strictEqual(
      resolveClaudeCatalogContextWindowTokens(BUNDLED_CLAUDE_MODEL_CATALOG, {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-mythos-5-2",
      }),
      1_000_000,
    );
    assert.strictEqual(
      resolveClaudeCatalogContextWindowTokens(BUNDLED_CLAUDE_MODEL_CATALOG, {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-mythos-5-1",
      }),
      1_000_000,
    );
    assert.deepStrictEqual(claudeReportedModels(BUNDLED_CLAUDE_MODEL_CATALOG, [], mythosReported), {
      models: [],
      hasNonCatalogModels: false,
      hasReportedGatedModels: true,
    });

    const capped = capClaudeCatalogEffort(
      BUNDLED_CLAUDE_MODEL_CATALOG,
      [mythos52!],
      [{ modelMaxEffortLevels: new Map([["mythos", "high"]]) }],
    );
    const cappedEffort = capped[0]?.capabilities?.optionDescriptors?.find((d) => d.id === "effort");
    assert.strictEqual(
      cappedEffort?.type === "select"
        ? cappedEffort.options.find((o) => o.id === "max")?.label
        : undefined,
      "Max (capped to High)",
    );
  });

  it("inherits capabilities and pricing routes for CVP suffixes while keeping wire slugs verbatim", () => {
    assert.deepStrictEqual(stripClaudeCvpSuffix("claude-sonnet-5-6-cvp"), {
      base: "claude-sonnet-5-6",
      variant: "cvp",
    });
    assert.deepStrictEqual(stripClaudeCvpSuffix("claude-sonnet-5-6-non-cvp[1m]"), {
      base: "claude-sonnet-5-6[1m]",
      variant: "non-cvp",
    });
    assert.deepStrictEqual(stripClaudeCvpSuffix("-non-cvp"), {
      base: "-non-cvp",
      variant: undefined,
    });
    assert.deepStrictEqual(stripClaudeCvpSuffix("claude-sonnet-5-6"), {
      base: "claude-sonnet-5-6",
      variant: undefined,
    });

    const source = manifest();
    const profile = source.providers!.claudeAgent!.profiles.synthetic!;
    const catalog = catalogFromManifest({
      ...source,
      providers: {
        claudeAgent: {
          ...source.providers!.claudeAgent!,
          profiles: {
            synthetic: {
              ...profile,
              adapter: {
                claudeCode: {
                  effortMap: { extreme: "high" },
                  contextWindowTokens: { large: 1_000_000, small: 32_000 },
                },
              },
            },
          },
        },
      },
    });
    const cvpSelection: ModelSelection = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-synthetic-next-cvp",
    };
    const nonCvpSelection: ModelSelection = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-synthetic-next-non-cvp",
    };

    assert.strictEqual(resolveClaudeCatalogApiModelId(catalog, cvpSelection), cvpSelection.model);
    assert.strictEqual(
      resolveClaudeCatalogApiModelId(catalog, nonCvpSelection),
      nonCvpSelection.model,
    );
    assert.strictEqual(
      resolveClaudeCatalogEffort(catalog, cvpSelection.model, "extreme"),
      "extreme",
    );
    assert.strictEqual(
      normalizeClaudeCatalogEffort(catalog, "extreme", nonCvpSelection.model),
      "high",
    );
    assert.strictEqual(resolveClaudeCatalogContextWindowTokens(catalog, cvpSelection), 1_000_000);
    assert.strictEqual(
      resolveClaudeCatalogContextWindowTokens(catalog, nonCvpSelection),
      1_000_000,
    );

    const reportedInput = [
      {
        value: "claude-synthetic-next-cvp",
        resolvedModel: "claude-synthetic-next",
        displayName: "",
        description: "",
      },
      {
        value: "claude-synthetic-next-non-cvp",
        resolvedModel: "claude-synthetic-next",
        displayName: "",
        description: "",
      },
    ];
    const reported = claudeReportedModels(catalog, [], reportedInput);
    assert.isTrue(reported.hasNonCatalogModels);
    assert.deepStrictEqual(
      reported.models.map((m) => [m.slug, m.name]),
      [
        ["claude-synthetic-next-cvp", "Claude Synthetic Next (CVP)"],
        ["claude-synthetic-next-non-cvp", "Claude Synthetic Next (Non-CVP)"],
      ],
    );
    const baseModel = catalog.models[0]!.model;
    assert.deepStrictEqual(reported.models[0]?.capabilities, baseModel.capabilities);

    const badged = applyClaudeProgramBadges(
      catalog,
      [baseModel, ...reported.models],
      new Map([["claude-synthetic-next", { label: "CVP: Defense Access", shortLabel: "CVP" }]]),
    );
    assert.deepStrictEqual(badged[0]?.programBadge, {
      label: "CVP: Defense Access",
      shortLabel: "CVP",
    });
    assert.deepStrictEqual(badged[1]?.programBadge, {
      label: "CVP: Defense Access",
      shortLabel: "CVP",
    });
    assert.isUndefined(badged[2]?.programBadge);
  });
});
