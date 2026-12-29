import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  ServerProviderUsageLimits,
  UsageLimitSourceSnapshot,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { UsageLimitSources } from "./UsageLimitSources.ts";

interface Reading {
  readonly key: string;
  readonly limits: ServerProviderUsageLimits;
}

const encodeSamples = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        key: Schema.String,
        id: Schema.String,
        observed: Schema.Finite,
        resets: Schema.Finite,
        used: Schema.Finite,
      }),
    ),
  ),
);
const hour = 3_600_000;
const day = 24 * hour;
const accountKey = (source: string, account: string) => JSON.stringify([source, account]);

/** Give a changed credential a new series even when its provider instance is unchanged. */
function readings(
  providers: readonly ServerProvider[],
  sources: readonly UsageLimitSourceSnapshot[],
) {
  const byKey = new Map<string, Reading>();
  const instances = new Map<string, Reading>();
  for (const provider of providers) {
    const limits = provider.usageLimits;
    if (!limits || limits.unavailable) continue;
    const key = JSON.stringify(["native", provider.instanceId, limits.credentialFingerprint]);
    const reading = { key, limits };
    byKey.set(key, reading);
    instances.set(provider.instanceId, reading);
  }
  for (const source of sources) {
    if (source.error) continue;
    for (const account of source.accounts) {
      if (account.usageLimits.unavailable) continue;
      const key = accountKey(source.id, account.id);
      byKey.set(key, { key, limits: account.usageLimits });
    }
    for (const account of source.quotaAccounts ?? []) {
      const key = accountKey(source.id, account.id);
      const limits = {
        checkedAt: source.checkedAt,
        windows: account.windows.map((window) => ({
          ...window,
          reserveOwner: account.reserveOwner,
        })),
      };
      byKey.set(key, { key, limits });
      if (account.providerInstanceId) instances.set(account.providerInstanceId, { key, limits });
    }
  }
  return { byKey, instances };
}

/** Record each provider observation once. A reset or counter decrease starts a new interval. */
export const recordQuota = Effect.fn("QuotaHistory.record")(function* (
  providers: readonly ServerProvider[],
  sources: readonly UsageLimitSourceSnapshot[],
  settings: ServerSettings,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* Clock.currentTimeMillis;
  const { byKey, instances } = readings(providers, sources);
  const samples = [...byKey.values()].flatMap(({ key, limits }) =>
    limits.windows.flatMap((window) => {
      if (!window.resetsAt) return [];
      const observed = Date.parse(window.observedAt ?? limits.checkedAt);
      const resets = Date.parse(window.resetsAt);
      return observed <= now && resets > observed && observed >= now - 7 * day
        ? [{ key, id: window.id, observed, resets, used: window.usedPercent }]
        : [];
    }),
  );

  const samplesJson = yield* encodeSamples(samples);
  const rates = yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DELETE FROM fork_quota_history WHERE observed < ${now - 7 * day}`;
      yield* sql`
      INSERT OR IGNORE INTO fork_quota_history(account, window_id, observed, resets, used)
      SELECT value->>'key', value->>'id', value->>'observed', value->>'resets', value->>'used'
      FROM json_each(${samplesJson})
    `;
      return yield* sql<{ account: string; id: string; rate: number }>`
      WITH deltas AS (
        SELECT account, window_id AS id, observed,
          used - lag(used) OVER w AS consumed,
          observed - lag(observed) OVER w AS duration
        FROM fork_quota_history
        WINDOW w AS (PARTITION BY account, window_id, resets ORDER BY observed)
      )
      SELECT account, id, MAX(
        ${hour} * SUM(consumed) / SUM(duration),
        COALESCE(${hour} * SUM(consumed) FILTER (WHERE observed >= ${now - day}) /
          SUM(duration) FILTER (WHERE observed >= ${now - day}), 0),
        COALESCE(${hour} * SUM(consumed) FILTER (WHERE observed >= ${now - hour}) /
          SUM(duration) FILTER (WHERE observed >= ${now - hour}), 0),
        COALESCE(${hour} * SUM(consumed) FILTER (WHERE strftime('%w%H', observed/1000, 'unixepoch') = strftime('%w%H', ${now}/1000, 'unixepoch')) /
          SUM(duration) FILTER (WHERE strftime('%w%H', observed/1000, 'unixepoch') = strftime('%w%H', ${now}/1000, 'unixepoch')), 0)
      ) AS rate
      FROM deltas WHERE duration > 0 AND consumed >= 0 GROUP BY account, id
    `;
    }),
  );
  const ratesByWindow = new Map(
    rates.map(({ account, id, rate }) => [accountKey(account, id), rate]),
  );
  return providers.map((provider) => {
    const quota = settings.providerInstances[provider.instanceId]?.quota;
    if (!quota) return provider;
    const reading = quota.source
      ? byKey.get(accountKey(quota.source.id, quota.source.account))
      : instances.get(provider.instanceId);
    if (!reading)
      return quota.source
        ? {
            ...provider,
            usageLimits: {
              checkedAt: provider.checkedAt,
              windows: [],
              unavailable: { reason: "probeFailed" as const },
            },
          }
        : provider;
    const windows = reading.limits.windows.map((window) => {
      const rate = ratesByWindow.get(accountKey(reading.key, window.id));
      return rate === undefined
        ? window
        : { ...window, hasTrend: true, burnPerHour: Math.max(rate, window.burnPerHour ?? 0) };
    });
    return { ...provider, usageLimits: { ...reading.limits, windows } };
  });
});

/** Share one subscription across clients and record changes even when no client is connected. */
export const layer = Layer.effect(
  ProviderRegistry,
  Effect.gen(function* () {
    const registry = yield* ProviderRegistry;
    const sources = yield* UsageLimitSources;
    const settings = yield* ServerSettingsService;
    const refresh = Effect.gen(function* () {
      const providers = yield* registry.getProviders;
      return yield* Effect.gen(function* () {
        return yield* recordQuota(providers, yield* sources.current, yield* settings.getSettings);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not update quota history", cause).pipe(
            Effect.as(
              providers.map((provider) =>
                provider.usageLimits
                  ? {
                      ...provider,
                      usageLimits: {
                        ...provider.usageLimits,
                        windows: provider.usageLimits.windows.map((window) => ({
                          ...window,
                          hasTrend: false,
                        })),
                      },
                    }
                  : provider,
              ),
            ),
          ),
        ),
      );
    });
    const state = yield* SubscriptionRef.make(yield* refresh);
    yield* Stream.merge(registry.streamChanges, sources.streamChanges).pipe(
      Stream.runForEach(() =>
        Effect.flatMap(refresh, (value) => SubscriptionRef.set(state, value)),
      ),
      Effect.forkScoped,
    );
    return {
      ...registry,
      getProviders: SubscriptionRef.get(state),
      streamChanges: SubscriptionRef.changes(state),
    };
  }),
);
