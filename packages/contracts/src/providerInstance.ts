import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SecretReference } from "./secretReference.ts";

const PROVIDER_SLUG_MAX_CHARS = 64;
const PROVIDER_SLUG_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const ENVIRONMENT_VARIABLE_NAME_MAX_CHARS = 128;
const ENVIRONMENT_VARIABLE_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const slugSchema = TrimmedNonEmptyString.check(
  Schema.isMaxLength(PROVIDER_SLUG_MAX_CHARS),
  Schema.isPattern(PROVIDER_SLUG_PATTERN),
);

export const ProviderDriverKind = slugSchema.pipe(Schema.brand("ProviderDriverKind"));
export type ProviderDriverKind = typeof ProviderDriverKind.Type;

export const isProviderDriverKind = Schema.is(ProviderDriverKind);

export const ProviderInstanceId = slugSchema.pipe(Schema.brand("ProviderInstanceId"));
export type ProviderInstanceId = typeof ProviderInstanceId.Type;

export const ProviderInstanceEnvironmentVariableName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(ENVIRONMENT_VARIABLE_NAME_MAX_CHARS),
  Schema.isPattern(ENVIRONMENT_VARIABLE_NAME_PATTERN),
);
export type ProviderInstanceEnvironmentVariableName =
  typeof ProviderInstanceEnvironmentVariableName.Type;

const ProviderInstanceEnvironmentVariableValue = Schema.Struct({
  name: ProviderInstanceEnvironmentVariableName,
  value: Schema.Union([Schema.String, SecretReference]),
  sensitive: Schema.Boolean,
  valueRedacted: Schema.optionalKey(Schema.Boolean),
});

// A reference is encoded beside an empty value so older servers and clients still decode it.
const StoredProviderInstanceEnvironmentVariable = Schema.Struct({
  name: ProviderInstanceEnvironmentVariableName,
  value: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  sensitive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  valueRedacted: Schema.optionalKey(Schema.Boolean),
  secret: Schema.optionalKey(SecretReference),
});

export const ProviderInstanceEnvironmentVariable = StoredProviderInstanceEnvironmentVariable.pipe(
  Schema.decodeTo(
    Schema.toType(ProviderInstanceEnvironmentVariableValue),
    SchemaTransformation.transform<
      typeof ProviderInstanceEnvironmentVariableValue.Type,
      typeof StoredProviderInstanceEnvironmentVariable.Type
    >({
      decode: ({ secret, ...variable }) =>
        secret === undefined ? variable : { ...variable, value: secret, sensitive: true },
      encode: ({ value, ...variable }) =>
        typeof value === "string"
          ? { ...variable, value }
          : { ...variable, value: "", secret: value },
    }),
  ),
);
export type ProviderInstanceEnvironmentVariable = typeof ProviderInstanceEnvironmentVariable.Type;

export const ProviderInstanceEnvironment = Schema.Array(ProviderInstanceEnvironmentVariable);
export type ProviderInstanceEnvironment = typeof ProviderInstanceEnvironment.Type;

/** What drivers receive: every secret reference has been read into a plain value. */
export type ResolvedProviderInstanceEnvironment = ReadonlyArray<
  Omit<ProviderInstanceEnvironmentVariable, "value"> & { readonly value: string }
>;

/** Whether T3 may read this provider's local usage files and sign-in. Unset means not asked yet. */
export const ProviderUsageAccess = Schema.Literals(["allowed", "denied"]);
export type ProviderUsageAccess = typeof ProviderUsageAccess.Type;

const percentage = Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThan(100));

/** A named group keeps automatic routing within instances explicitly selected together. */
const InstanceQuota = Schema.Struct({
  group: TrimmedNonEmptyString,
  source: Schema.optionalKey(
    Schema.Struct({ id: TrimmedNonEmptyString, account: TrimmedNonEmptyString }),
  ),
  dedicated_for: Schema.optionalKey(TrimmedNonEmptyString),
  reserveOwner: Schema.optionalKey(Schema.Literals(["proxy", "instance"])),
  borrow_policy: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.Boolean,
      projects: Schema.Array(TrimmedNonEmptyString),
      reserve_7d_percent: percentage,
      ceiling_5h_percent: percentage,
    }),
  ),
}).check(
  Schema.makeFilter(
    (quota) =>
      !quota.borrow_policy?.enabled ||
      (quota.reserveOwner === "instance" &&
        quota.dedicated_for !== undefined &&
        quota.borrow_policy.projects.length > 0 &&
        !quota.borrow_policy.projects.includes("*") &&
        !quota.borrow_policy.projects.includes(quota.dedicated_for)) ||
      "Borrowing needs a dedicated instance-owned reserve and explicit projects.",
  ),
);

export const isCustomWorkloadEndpoint = (value: string): boolean => {
  const url = URL.parse(value);
  if (
    !url ||
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return false;
  const host = url.hostname.replace(/\.+$/u, "");
  return ![
    "anthropic.com",
    "claude.ai",
    "claude.com",
    "openai.com",
    "chatgpt.com",
    "googleapis.com",
    "google.com",
    "x.ai",
  ].some((suffix) => host === suffix || host.endsWith("." + suffix));
};

/** Fixed names prevent accidentally forwarding vendor-specific control headers. */
export const WorkloadHeaders = Schema.Struct({
  endpoint: TrimmedNonEmptyString.check(
    Schema.makeFilter(
      (value) => isCustomWorkloadEndpoint(value) || "A custom endpoint is required.",
    ),
  ),
  project: Schema.optionalKey(Schema.Literal("X-Workload-Project")),
  repo: Schema.optionalKey(Schema.Literal("X-Workload-Repo")),
});

/** Drivers decode their own config; unknown-driver envelopes round-trip verbatim across versions. */
export const ProviderInstanceConfig = Schema.Struct({
  driver: ProviderDriverKind,
  displayName: Schema.optional(TrimmedNonEmptyString),
  accentColor: Schema.optional(TrimmedNonEmptyString),
  environment: Schema.optionalKey(ProviderInstanceEnvironment),
  enabled: Schema.optionalKey(Schema.Boolean),
  usageAccess: Schema.optionalKey(ProviderUsageAccess),
  workloadHeaders: Schema.optionalKey(WorkloadHeaders),
  quota: Schema.optionalKey(InstanceQuota),
  config: Schema.optionalKey(Schema.Unknown),
});
export type ProviderInstanceConfig = typeof ProviderInstanceConfig.Type;

/** The user's answer recorded on an instance; a default instance with no entry gets one. */
export const withProviderUsageAccess = (
  instance: ProviderInstanceConfig | undefined,
  driver: ProviderDriverKind,
  usageAccess: ProviderUsageAccess,
): ProviderInstanceConfig => ({ ...(instance ?? { driver }), usageAccess });

export const ProviderInstanceMutation = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("create"),
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  }),
  Schema.Struct({
    operation: Schema.Literal("upsert"),
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  }),
  Schema.Struct({
    operation: Schema.Literal("remove"),
    instanceId: ProviderInstanceId,
  }),
]);
export type ProviderInstanceMutation = typeof ProviderInstanceMutation.Type;

export const ProviderInstanceConfigMap = Schema.Record(ProviderInstanceId, ProviderInstanceConfig);
export type ProviderInstanceConfigMap = typeof ProviderInstanceConfigMap.Type;

/** Driver-kind ids keep stored selections routable without migration. */
export const defaultInstanceIdForDriver = (driver: ProviderDriverKind): ProviderInstanceId =>
  ProviderInstanceId.make(driver);

/** A source account is one reserve even if several instances refer to it. */
export const ProviderInstanceConfigs = Schema.Record(
  ProviderInstanceId,
  ProviderInstanceConfig,
).check(
  Schema.makeFilter((instances) => {
    const owners = new Map<string, string>();
    for (const instance of Object.values(instances)) {
      const quota = instance.quota;
      if (!quota?.source || !quota.reserveOwner) continue;
      const id = JSON.stringify([quota.source.id, quota.source.account]);
      const owner = owners.get(id);
      if (owner && (owner !== quota.reserveOwner || owner === "instance"))
        return "A quota source account may have only one reserve owner.";
      owners.set(id, quota.reserveOwner);
    }
    return true;
  }),
);
