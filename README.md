<p align="center">
  <img src="./assets/mearcode/mearcode-web-icon-192x192.png" width="80" height="80" alt="MearCode logo" />
</p>

<h1 align="center">MearCode</h1>

<p align="center">An unofficial fork based on the T3 Code source code. It is not affiliated with, endorsed by or maintained by T3 Tools, Inc.</p>

<p align="center">
  <a href="./docs/README.md">Docs</a>
</p>

MearCode runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from another device.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, MearCode can control it.

## What you get

- **Your subscriptions.** MearCode does not resell tokens. It drives the agents you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Desktop and web.** One server, and every client shows the same threads.
- **Remote ready.** Run agents on any machine and connect over your local network or Tailscale.
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.
- **Open.** Source code is MIT licensed (see [Trademarks and forks](#trademarks-and-forks)).

## Install

Get the desktop installers from [GitHub Releases](https://github.com/Mearman/MearCode/releases). Get the standalone `mearcode` command with the [install script](docs/user/install.md#command-line), or use this repository as a [Homebrew tap and Scoop bucket](docs/user/install.md#command-line). To build from source, follow the [development runbook](docs/operations/00_development.md#first-checkout).

MearCode needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. [Provider setup](./docs/user/install.md#providers) has the steps for each agent.

## User documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Develop

Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout): install [Vite+](https://viteplus.dev), run `vp i`, then `vp run dev`.

## Protect the running app

Use your judgment on defaults. If the developer's request conflicts with a rule here, follow the request and say which rule you broke. Still ask before losing data, opening a security hole, touching the live install, publishing a release, or changing other people's PRs.

- Keep `~/.mearcode/userdata` and T3 Code's `~/.t3/userdata` read-only. Never serve from them, clean them up or symlink them into dev. Copy settings or secrets only when needed. Linked worktrees seed automatically from small databases. <!-- product-name: keep -->
- For fresh history, stop the target dev server and check disk space first. Migration replaces the destination database with a filtered snapshot of `statev2.sqlite`. In a linked worktree, run `vp run migrate-dev-db`. In a plain clone or main checkout, run `vp run migrate-dev-db --base-dir .t3` then `vp run dev --home-dir .t3` from the repo root.
- Keep servers, Metro and builds attached to your shell unless asked otherwise. Use the harness stop command (`vp` may leave children running). Never kill by name, path or pattern. Only kill a PID captured at launch or, on Linux, the owner of your port from `ss -H -ltnp` after verifying `/proc/<pid>/cwd` is your worktree.
- Bound ad hoc build, bundle and replay loops. On Linux use `systemd-run --user --scope --quiet --collect --slice-inherit -p MemoryMax=4G -p MemorySwapMax=0 -- timeout -k 10 300 <command>`. Where unavailable, cap item count and runtime. After exit 137, shrink the job before retrying.

## Working locally

- Wait while `.t3/setup-running` names a live PID. Never race installs. Check `.t3/setup-failed` for errors. If no `.t3/setup-*` marker exists, run `vp i`. Put extra worktrees next to this one and remove them when done.
- [Dev setup, ports and auth](docs/operations/00_development.md). Keep browser dev single-origin for remote users. Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset.
- To share, run `vp run dev --share --home-dir .t3` from the repo root and give the user the full `pairingUrl:` unopened. Never consume their link or configure `tailscale serve` manually. Mint a replacement with `node apps/server/src/bin.ts pair --base-dir .t3` from the same root.

## Build, test and lint

- Run `vp test run <files>` and `vp run check <paths>`. Omitting paths checks the entire workspace (~12 GB RAM). Plain `vp lint` and `vp check` fail on the `effecttsgo` plugin. Run Effect snippets from the owning package. Before pushing run `vp run check:changed`. Leave repo-wide checks to CI unless asked.
- Prove every fix. Keep tests only for [realistic, consequential regressions](docs/internals/15_testing.md#what-to-test) missed by existing checks. Extend existing coverage at one layer. Avoid standalone test files for single fixes. Cosmetic polish needs captures only. Keep focused coverage for orchestration, persistence, auth, git safety and provider protocols. Drain async work without sleeps or polling. Use [browser tests](docs/internals/15_testing.md#web-browser-tests) only for behavior that needs a browser. For real-app proof see [Scenarios](docs/internals/15_testing.md#scenarios).
- For visible changes the primary agent walks the integrated flow in a real client, inspects layout and interactions, and fixes rough edges. Use `test-t3-app` or `test-t3-mobile`. Subagents never launch dev servers. Run `vp run mobile:install <ios|android> [device-id]` before Metro. Use free Replay (dev) unless the behavior requires a real provider, then choose its cheapest suitable model.
- Before changing model-facing instructions, MCP descriptions or schemas, or generated titles, read [evals/README.md](evals/README.md) and run the relevant evals. For behavior bugs add a case that fails before the fix and passes afterward.
- For documentation edits, also run `node scripts/rebrand-mearcode.ts --check`. Describe T3 Code as upstream where its name is needed. <!-- product-name: keep -->

## Architecture

- **you** = the agent reading this file. **maintainer** = whoever maintains MearCode. **user** = person driving coding agents in MearCode. **agent** = coding agent running inside MearCode.

- `apps/server` - WebSocket, event-sourced orchestration (`Orchestrator` → `EventSink` → `EffectWorker`), providers, checkpointing. Read [02_effect-services.md](docs/internals/02_effect-services.md) and `.repos/effect/LLMS.md`.
- `apps/web` - React/Vite UI. `apps/desktop` wraps it; `apps/mobile` is React Native; `apps/mobile-nitro` is the Nitro UI mobile client that will supersede it.
- `packages/contracts` - Effect/Schema wire contracts plus small derived helpers. No heavy runtime logic.
- `packages/shared` - shared runtime utils, subpath exports, no barrel.
- `packages/client-runtime` - client connection and domain state shared by web and mobile.
- `.repos/` - vendored read-only references. Never edit or import from them (`vpr sync:repos` updates them; if sparse-checked-out, read via `git show origin/main:.repos/<path>`).

### Internal docs by area

Read the matching doc before changing code in that area; code review enforces them.

| Area                                       | Read first                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Architecture & orchestration               | [01_architecture.md](docs/internals/01_architecture.md)                                     |
| Server Effect services & errors            | [02_effect-services.md](docs/internals/02_effect-services.md)                               |
| Providers & ACP                            | [03_providers.md](docs/internals/03_providers.md)                                           |
| Auth, MCP, guest links, assets, security   | [04_environment-auth.md](docs/internals/04_environment-auth.md), [SECURITY.md](SECURITY.md) |
| Remote routes, peer links, previews        | [05_remote.md](docs/internals/05_remote.md)                                                 |
| T3 Connect & relay                         | [06_t3-connect.md](docs/internals/06_t3-connect.md)                                         |
| Server updates & crash recovery            | [07_server-updates.md](docs/internals/07_server-updates.md)                                 |
| Telemetry & analytics                      | [08_product-analytics.md](docs/internals/08_product-analytics.md)                           |
| Client connection & sync runtime           | [09_connection-runtime.md](docs/internals/09_connection-runtime.md)                         |
| Web UI primitives, styles & React Compiler | [10_web-ui.md](docs/internals/10_web-ui.md)                                                 |
| Mobile layout, navigation & dev lifecycle  | [11_mobile-layout.md](docs/internals/11_mobile-layout.md)                                   |
| Translations & UI copy                     | [14_i18n.md](docs/internals/14_i18n.md)                                                     |
| Writing & reviewing tests                  | [15_testing.md](docs/internals/15_testing.md)                                               |
| Wire budgets, server metrics & perf        | [16_performance-regressions.md](docs/internals/16_performance-regressions.md)               |
| Repo & package scripts                     | [17_scripts.md](docs/internals/17_scripts.md)                                               |
| Client parity across web and mobile        | [18_client-parity.md](docs/internals/18_client-parity.md)                                   |
| Where MearCode differs from upstream       | [fork-ledger.md](docs/internals/fork-ledger.md)                                             |

## Conventions

These are good defaults rather than hard rules, and the developer's preferences override them. Prefer ambitious ideas, simple systems and software that feels obvious: do not preserve complexity because it exists, do not add machinery because it looks impressive, and fight scope creep.

- **Performance.** Regressions often come from sending too much data over websockets, CSS animations causing GPU spikes, and lists that are slow to render.
- **Remote ready.** The websocket layer (`mearcode`) carries local network, Tailscale and T3 Connect access; support all of them in new features.
- **Multi-surface.** Web (hosted and served by `mearcode`), desktop (Electron, bundling the server) and mobile all matter.

Most contributions are made from the app itself, often controlled remotely, so take care with data and dev servers: the running instance is the contributor's own.

### Before you propose or ship

- **Fix the cause before adding UI.** Try a better default, automatic detection, or removing the confusing state. Don't propose new steps, settings, warnings or badges unless asked. Honest errors and a warning before deleting data are fine. Never make the everyday view worse for a rare case.
- **Protect the core paths:** startup, opening a thread, sending a message, starting a turn, streaming. If the normal case now waits on anything new, time it before and after in a repo the size of this one and put both numbers in the PR. A rare bug does not justify a delay on every message.
- **Protect mobile updates and GitHub quota.** Before you call a PR ready, check whether it changes the `apps/mobile` native fingerprint or makes more GitHub requests. If it does, say so first.
- **Don't kill the user's work.** Restarting a provider session can kill dev servers, databases and jobs. Before a restart the user didn't ask for (compaction, suggestions, updates, cleanup), check for them and skip it if any are running.
- **Don't bury the cost.** Right after the problem and fix, say what gets slower, restarts, disappears, changes by default, or went untested on a main path. Use plain words. If there is nothing, add nothing.
- **Trust the model.** Give agents the goal, context and tools, and try the simplest instruction first. Add prompt rules, output repair or restrictions only for a failure you have seen in a current model.
- **Keep the diff the size of the ask.** If it doubles, stop, look for a simpler design, and tell the developer. Fix review findings a real user would hit, plus data loss and your own regressions. Decline the rest with a reason. Never edit review rules to pass review.
- **Finish the job.** "Revert it" includes opening the PR, with no screenshots. If it isn't clear what to revert, ask first. Say "fixed" only after you saw it fail and then pass. If a change touches saved data or sign-in, test it on a copy of an existing install.

### Hit every surface

The most common defect here is fixing only the path you tested.

- Ship user-visible changes together on web, desktop (Electron wraps web), `apps/mobile` and `apps/mobile-nitro`. Follow [client parity](docs/internals/18_client-parity.md). Only platform-specific work or a missing existing feature excuses an omission. Never defer a client on a new feature. Core shortcuts include iPad hardware keyboards on both mobile clients.
- Check chat, Settings, command palette and keybindings. Every way in needs a way out and a way to see it (snooze, find snoozed threads, unsnooze). Check local, remote, relay and tunnel use across devices and environments.
- Decide support for each [provider adapter](docs/internals/03_providers.md). Gate behavior on capabilities and keep accounts separate by provider instance.
- Put non-rendering client logic in `packages/client-runtime` even for one client. Search the runtime and every app for copies and fix them together.
- Add each command field to both the wire schema in `packages/contracts` and the matching MCP input. Expose user commands through a shared service reachable by MCP and scheduled tasks.
- [Translate UI changes](docs/internals/14_i18n.md). Run `vp run i18n:generate` in each affected app (`apps/web`, `apps/desktop`, or `apps/mobile` for both mobile clients). Translate the catalogs and run `vp run i18n:check` at the root.

### Taste

Consult the [internal docs](docs/README.md#internals) for unfamiliar constraints or when crossing a trust boundary.

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb. Prefer inferred types. Avoid `any`.
- Keep contracts to schemas and small derived helpers. Use `packages/shared` subpath exports for server/client utilities. No barrel exports in `packages/shared`.
- In `apps/server`, keep transport handlers thin. Use [Effect services](docs/internals/02_effect-services.md) with `Effect.fn("Service.operation")`. For Effect API questions see `.repos/effect/LLMS.md`. Never edit or import vendored `.repos/` references. For sparse checkouts use `git show origin/main:.repos/<path>`.
- Client mutations use `createEnvironmentRpcCommand`. Declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, gate UI with `permissionAtom` and enforce access on the server. Keep raw RPC clients inside `rpc/`.
- [Web UI primitives](docs/internals/10_web-ui.md) own their styling. Derive state during render and act in handlers. Reserve effects for external synchronization and explain each with `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`. Avoid continuously repainting animations. They peg the GPU on high-refresh displays.
- Read [SECURITY.md](SECURITY.md) before audits or report triage. For auth, MCP, guest links and assets, check the [trust boundaries](docs/internals/04_environment-auth.md).
- If a rule here fights the task in front of you, say so loudly and get a human sign-off before breaking it.

### Documentation

Correct outdated guidance in place. Most changes need no new docs.

- Keep `docs/internals/` for durable decisions, cross-component constraints and traps the code can't explain. Link to source. Skip field lists, control flow, file catalogs and PR summaries. Comment only on a constraint the code cannot show (1–4 lines).
- `docs/user/` helps users accomplish tasks. Maintainer runbooks belong in `docs/operations/`. Track work in issues or project items. Keep plans, research and scratch files outside the worktree.

## Running beside T3 Code <!-- product-name: keep -->

MearCode claims none of the names T3 Code does: its data is in `~/.mearcode`, its command is `mearcode`, and its desktop profile, link scheme (`mearcode://`), background service and Linux package are its own, all derived in `packages/shared/src/productIdentity.ts`. One exception is [managed policy](docs/user/managed-policy.md), which MearCode reads from T3 Code's locations, so one policy binds both. The two connect to each other as any two environments do. <!-- product-name: keep -->

Installs made while MearCode shared T3 Code's names kept their data in `~/.t3`. Nothing moves it, but [`mearcode import`](docs/user/import.md) copies its threads. <!-- product-name: keep -->

MearCode refuses to open T3 Code's data folder. It applies database migrations that T3 Code's releases do not have yet, and T3 Code then refuses to start on that database. `T3CODE_HOME` overrides the data folder for both products, so unset it first if it is set, for example in a shell that an agent in T3 Code runs. <!-- product-name: keep -->

## MearCode and upstream

MearCode is a fork of [pingdotgg/t3code](https://github.com/pingdotgg/t3code) that is deployable and installable in its own right. Its default branch keeps up with upstream and also carries changes that upstream may or may not want.

| Repository                                              | Role                                                                                                                                                                                                                                   |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [pingdotgg/t3code](https://github.com/pingdotgg/t3code) | Upstream.                                                                                                                                                                                                                              |
| [Mearman/MearCode](https://github.com/Mearman/MearCode) | This repository: MearCode itself.                                                                                                                                                                                                      |
| [Mearman/t3code](https://github.com/Mearman/t3code)     | Where contributions to upstream are made. Its `main` mirrors upstream's, through `.github/workflows/mirror-t3code.yml` here. Its pull requests to pingdotgg/t3code can point at code and pull requests here as working demonstrations. |

### Keeping changes portable

Build so that changes from either side are easy to adopt on the other.

- Make each pull request standalone: one change that builds and passes without any other change that only this fork has.
- Do not let a change here hide a contribution that could be made upstream. Keep anything upstream could use separate from changes that only this fork wants, so that it can be offered as it is.
- Where possible, add files and use existing extension points instead of rewriting upstream's lines, and do not reformat or move upstream code. Every such edit is a future merge conflict.
- To offer a change to upstream, apply it to a branch of Mearman/t3code that starts from upstream's `main`, follow upstream's [CONTRIBUTING.md](https://github.com/pingdotgg/t3code/blob/main/CONTRIBUTING.md), and link the pull request here as the demonstration. Branding changes stay here.

### Fixing bugs

When you diagnose and fix a bug, confirm whether it exists in T3 Code or only in MearCode: check upstream's `main`, which the `upstream` branch copies. Say which in the pull request.

A bug fix can merge into MearCode before upstream merges it. If upstream has the bug too, offer the fix there as well.

### Taking part upstream

Engage proactively with the discussions, issues and pull requests of pingdotgg/t3code. Search them before you start work; where one covers the same problem, test it and add what you found instead of opening a duplicate.

### Adding to this fork

The default branch is upstream's `main` plus what the [fork ledger](docs/internals/fork-ledger.md) lists. Add each feature as one standalone change that names the problem it solves, has a test that fails without it, and has been run in an isolated instance.

An earlier fork's features are kept on the `backup/main-before-rebuild-20261222` branch as reference. Do not assume that code is correct. Merging that branch brings nothing back, because its history is already part of the default branch, so copy what you need into new commits.

### Keeping the fork ledger

Always keep [the fork ledger](docs/internals/fork-ledger.md) complete: it lists every feature MearCode has that upstream does not, every behaviour it changes and everything it removes, each with the files that carry it and the pull requests or commits that introduced it. This README holds the rule and the ledger holds the list, so keep short summaries here and put detail in the ledger or in a page under `docs/` that the ledger links.

A change that adds, alters or removes behaviour relative to upstream updates its entry, or adds one, in the same pull request. Fix an entry that is wrong when you notice it, and delete an entry once upstream has the behaviour or the fork drops it. After `git fetch origin upstream`, `node .github/scripts/fork-ledger.cjs --upstream origin/upstream` fails when a file differs from upstream and no entry claims it, when an entry lists a file that no longer differs, and when an entry cites nothing. CI runs it, and it also fails a pull request that adds a file without changing the ledger unless the description says `Ledger: none (<reason>)`. The check proves a file is claimed, not that its entry is accurate, so read the entry whenever you change the files it lists.

### Following upstream

The `upstream` branch is a copy of upstream's `main`, updated every hour by [the sync workflow](./.github/workflows/sync-upstream.yml), with one pull request from it into `main`.

After merging upstream, run `vp run icons:export:mearcode` and `node scripts/rebrand-mearcode.ts`. Both have tests that fail while upstream's name or art is still present. The `upstream` branch cannot be committed to, so resolve a conflicting pull request on another branch that merges it.

Upstream's release and deployment workflows are disabled in this repository. MearCode releases through [its own workflow](docs/operations/03_release.md#mearcode).

## Contributing

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.

- Only open a PR when asked. "Revert it", "ship it" and "get this in" count as asking. One request, one PR unless asked to split. Check `git remote get-url origin` before forge commands and use the matching tools. See [contribution policy](CONTRIBUTING.md#one-problem).
- Use a plain conventional title and the [PR template](.github/pull_request_template.md), including **Surfaces**, verification and model/harness credit. Capture before/after images for UI changes, except reverts, and a short video for motion or timing. Upload PR evidence to GitHub. Never commit PR-only assets.
- End commit messages with all `Co-authored-by` lines together: no blank line between them, nothing after them. GitHub drops the credit of any line outside the last paragraph.
- When babysitting, call `watch_pull_request` and end the turn. Never poll. Verify findings against source, fix real ones and explain dismissals. Stay quiet until something changes. Stop when bots are green on the latest commit.

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

MearCode is derived from [T3 Code](https://github.com/pingdotgg/t3code) and is not the official T3 Code. It uses its own name and icons, and uses no T3 logos or wordmarks.

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons. See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
