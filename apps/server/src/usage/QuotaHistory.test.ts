import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";

import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { recordQuota } from "./QuotaHistory.ts";

it.effect(
  "keeps independent native, HTTP and management series across duplicate reads and resets",
  () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const at = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(now + ms));
      const instanceId = ProviderInstanceId.make("local");
      const driver = ProviderDriverKind.make("codex");
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: { [instanceId]: { driver, quota: { group: "group" } } },
      };
      const sample = (offset: number, usedPercent: number, reset: number) => {
        const checkedAt = at(offset);
        const windows = [
          {
            kind: "weekly" as const,
            id: "weekly",
            label: "Weekly",
            usedPercent,
            resetsAt: at(reset),
          },
        ];
        const usageLimits = { checkedAt, windows };
        const provider: ServerProvider = {
          instanceId,
          driver,
          enabled: true,
          installed: true,
          version: null,
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt,
          models: [],
          slashCommands: [],
          skills: [],
          usageLimits,
        };
        return recordQuota(
          [provider],
          [
            {
              id: UsageLimitSourceId.make("http"),
              kind: "http",
              label: "Quota",
              checkedAt,
              accounts: [],
              quotaAccounts: [{ id: "acct", label: "Account", windows }],
            },
            {
              id: UsageLimitSourceId.make("management"),
              kind: "cliproxy",
              label: "Gateway",
              checkedAt,
              accounts: [{ id: "acct", driver, usageLimits }],
            },
          ],
          settings,
        );
      };
      yield* sample(-7200000, 10, -5400000);
      yield* sample(-3600000, 20, 3600000);
      yield* sample(0, 22, 3600000);
      const providers = yield* sample(0, 22, 3600000);
      expect(providers[0]?.usageLimits?.windows[0]?.burnPerHour).toBe(2);
      const sql = yield* SqlClient.SqlClient;
      const counts = yield* sql`SELECT COUNT(*) AS n FROM fork_quota_history`;
      expect(counts[0]?.n).toBe(9);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
