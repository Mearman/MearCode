# Usage and limits

Open **Usage** (`mod+u`) and enable **Show in Usage** for each provider you want scanned under **Settings → Providers**. This allows reading local history and, for some providers, sign-in data. Costs estimate API prices and can differ from your bill. `/wrapped` shows your year.

Scanned history defaults to 92 days. Change `usageHistoryRetentionDays` in `userdata/settings.json`. Views cover up to 90 days.

## Read usage from the CLI

Run these commands on the machine hosting your MearCode server. Each prints one JSON object for the running local environment. Use `--base-dir /path/to/t3-home` or `T3CODE_HOME` to select another local server.

```sh
mearcode usage limits
mearcode usage tokens
mearcode usage cost --since 2026-09-01 --until 2026-09-26
```

`limits` reads cached quotas, counts duplicate accounts once, and reports remaining percentages, reset times, and when each account was checked. HTTP quotas appear under `quotaSources`. Check `notices` for failed readings. The command never refreshes providers or spends reset credits.

Dates are inclusive UTC. Check `unpricedRecords` for missing prices and `accessRequests` for providers awaiting permission.

## Custom model prices and filtering

- **Custom prices & model mapping**: Open the environment dropdown on **Usage → Model prices** (or click **Set price** on an unpriced model) to set USD per million input/output/cache tokens, or set **Map to** to merge a preview/alias model ID into a target model's totals.
- **Filter models**: Add `usageModelFilter` to `<t3-home>/userdata/settings.json` (applied before **Map to**):

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

## Subscription limits

**Usage → Limits** pools subscription quotas per provider across connected environments and hubs (deduplicating the same account signed in on multiple machines).

Use `/usage-limits` for the current model. Pure API keys rarely report quotas. Antigravity can count the same Google account once per environment. **Use reset** spends banked Codex or Claude reset credits where supported.

## Connect a CLIProxyAPI hub

Open **Settings → Providers → Usage sources → Add source → CLIProxyAPI hub** (**Add usage source** on mobile), choose the environment, and enter the hub URL and management key. Pools Codex, Claude, and Grok accounts under **Usage → Limits** (including Codex **Use reset**). Configure the provider's endpoint to the same URL if you want threads to display that hub's limits.

If Claude threads run through the hub, also [set it up to keep Claude's prompt cache](./providers-claude.md#openrouter-and-local-routers).

## Connect an HTTP quota source

Open **Settings → Providers → Usage sources → Add source → HTTP quota source** (**Add usage source** on mobile) with a GET endpoint (and optional bearer token) returning:

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "primary",
      "label": "My coding plan",
      "providerInstanceId": "work-codex",
      "windows": [
        {
          "id": "monthly",
          "kind": "monthly",
          "label": "Monthly budget",
          "usedPercent": 35,
          "resetsAt": "2026-12-01T00:00:00Z"
        }
      ]
    }
  ]
}
```

`kind` is `session`, `weekly`, `monthly`, or `other`. Setting `providerInstanceId` binds the quota windows to that instance's thread details card.

## Balance provider instances for new threads

Give interchangeable instances of the same driver a matching `quota.group` in server settings. The model must be available on the destination, and the project must enable it. Automatic selection compares remaining percentage points per hour through each reset after projected demand, using the tightest applicable window. A new reading must cover both the session and weekly windows and be at most 15 minutes old. Without fresh evidence the usual selection and exhausted-window fallback apply. Running threads keep their binding.

The server retains seven days of observations in SQLite. It separates accounts, windows and resets, and uses the highest measured rate over the recent hour, day, week and matching UTC weekday and hour. An instance reads its own limits unless you bind a quota source by its source and account IDs. HTTP and management sources work independently. When a gateway supplies a forecast through reset, the higher of that demand and the local estimate applies. A scoped limit only affects matching models. For example, these fields belong on a custom provider instance.

```json
{
  "quota": {
    "group": "development",
    "source": { "id": "gateway", "account": "primary" }
  },
  "workloadHeaders": {
    "endpoint": "https://gateway.example.org/v1",
    "project": "X-Workload-Project",
    "repo": "X-Workload-Repo"
  }
}
```

The two header fields are optional. Only a matching custom endpoint receives the requested labels. They contain a project ID and a repository label. Local reports can also attribute sessions using transcript working directories and project records without sending headers. Usage totals are grouped by project and repository after reconciling duplicate sources. Hourly reports also group token demand by UTC hour.

### Dedicated instances

Set `quota.dedicated_for` to the owning project ID. Borrowing starts disabled. When the upstream service owns lending, use `reserveOwner: "proxy"` and leave the instance policy unset. For a reserve managed here, set `reserveOwner: "instance"` and configure `borrow_policy` with `enabled`, an explicit `projects` array of borrower project IDs, `reserve_7d_percent` and `ceiling_5h_percent`. Both percentages must be greater than zero and below 100. The remaining weekly percentage must exceed the forecast plus the reserve. A session reading at or above the ceiling blocks new loans. Usage already in flight can cross a limit. Enforce access to dedicated credentials at the service as well.
