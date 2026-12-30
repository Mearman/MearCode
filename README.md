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

See [00_development.md](docs/operations/00_development.md) for setup, ports, seeding (`vp run migrate-dev-db`), and [reusable dev auth](docs/operations/00_development.md#reusable-dev-credential). Agent-specific rules:

- **Worktree setup:** Wait while `.t3/setup-running` names a live PID; do not run `vp i` concurrently. If no `.t3/setup-*` marker exists, run `vp i` yourself.
- **Process lifecycle:** Start dev servers, Metro, and builds from your own shell so they exit with your session—never detach with `systemd-run`, `nohup`, `setsid`, or `tmux` unless asked. Stop background tasks with your harness's own stop (`vp` does not forward SIGTERM to child Vite/server processes).
- **Sharing (`vp run dev --share`):** Wait for `pairingUrl:` and hand the full URL to the user. Never wire `tailscale serve` by hand, open the URL yourself, or consume the user's one-time pairing link. Mint another with `node apps/server/src/bin.ts pair` if needed.
- **Test data:** Always copy in (never symlink) and refresh `statev2.sqlite`, not `state.sqlite`. Bring `secrets` / `settings.json` only if the flow under test needs them.
- **Extra checkouts:** Put `git worktree add` next to this worktree, not in `/tmp`, and remove it when done.

## Build, test and lint

- Before you push, run `vp run check:changed`. **Do not run repo-wide checks** (`vp run -r test`) unless asked—CI owns the full suite.
- For documentation edits, also run `node scripts/rebrand-mearcode.ts --check`. Describe T3 Code as upstream where its name is needed.
- Iterate with `vp test run <files>` (add `-t "<name>"` for large files) and `vp run check <paths>` (format, lint, type errors and the Effect rules in one pass; without paths it checks the whole workspace, which takes about a minute and 12 GB of RAM). Plain `vp lint` and `vp check` fail with an unknown `effecttsgo` plugin: only this script loads the Effect build of Oxlint. Run `node -e` snippets from the owning package (`effect` does not resolve from repo root).
- Proof of a fix is not automatically a permanent test: commit a new test only when it clears the keep bar in [15_testing.md](docs/internals/15_testing.md) (zero new tests is valid, and almost never add a new standalone test file for a single bug fix). Follow [15_testing.md](docs/internals/15_testing.md) for draining async work (no sleeps/polling), web browser tests (`await using screen = await render(...)`), and real-app [Scenarios](docs/internals/15_testing.md#scenarios) (`vp run scenarios:prove`).
- Give user-visible frontend changes one integrated pass in a real client: `test-t3-app` for web, `test-t3-mobile` for mobile (primary agent only; subagents do not launch dev servers). Inspect the rendered result and walk the flow as a user using the feature—checking layout, visual hierarchy, and ergonomics—and fix anything rough until you are satisfied before handing back. Use the free `Replay (dev)` provider unless the change depends on a real provider (then pick its cheapest model, e.g. Haiku or Luna). On mobile, run `vp run mobile:install <ios|android> [device-id]` before Metro rather than rebuilding from scratch.

`evals/` checks how real models behave with MearCode's model-facing text: agent instructions, MCP tool descriptions and schemas, and generated titles. Before changing that text, read [evals/README.md](evals/README.md) and run the evals it names. When fixing a model behavior bug, add a case that fails before the fix.

## Architecture

- **you** = the agent reading this file. **maintainer** = whoever maintains MearCode. **user** = person driving coding agents in MearCode. **agent** = coding agent running inside MearCode.
- Domain terms (environment, project, thread, turn, provider, checkpoint, etc.): [00_glossary.md](docs/internals/00_glossary.md).

- `apps/server` - WebSocket, event-sourced orchestration (`Orchestrator` → `EventSink` → `EffectWorker`), providers, checkpointing. Read [02_effect-services.md](docs/internals/02_effect-services.md) and `.repos/effect/LLMS.md`.
- `apps/web` - React/Vite UI. `apps/desktop` wraps it; `apps/mobile` is React Native; `apps/mobile-nitro` is the Nitro UI mobile client that will supersede it.
- `packages/contracts` - Effect/Schema wire contracts plus small derived helpers. No heavy runtime logic.
- `packages/shared` - shared runtime utils, subpath exports, no barrel.
- `packages/client-runtime` - client connection and domain state shared by web and mobile.
- `.repos/` - vendored read-only references. Never edit or import from them (`vpr sync:repos` updates them; if sparse-checked-out, read via `git show origin/main:.repos/<path>`).

### Internal docs by area

Read the matching doc before changing code in that area; code review enforces them.

| Area                                       | Read first                                                                                                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture & orchestration               | [00_glossary.md](docs/internals/00_glossary.md), [01_architecture.md](docs/internals/01_architecture.md)                                                                                          |
| Server Effect services & errors            | [02_effect-services.md](docs/internals/02_effect-services.md)                                                                                                                                     |
| Providers & ACP                            | [03_providers.md](docs/internals/03_providers.md)                                                                                                                                                 |
| Auth, MCP, guest links, assets, security   | [04_environment-auth.md](docs/internals/04_environment-auth.md), [SECURITY.md](SECURITY.md)                                                                                                       |
| Remote routes, peer links, previews        | [05_remote.md](docs/internals/05_remote.md)                                                                                                                                                       |
| T3 Connect & relay                         | [06_t3-connect.md](docs/internals/06_t3-connect.md)                                                                                                                                               |
| Server updates & crash recovery            | [07_server-updates.md](docs/internals/07_server-updates.md)                                                                                                                                       |
| Telemetry & analytics                      | [08_product-analytics.md](docs/internals/08_product-analytics.md)                                                                                                                                 |
| Client connection & sync runtime           | [09_connection-runtime.md](docs/internals/09_connection-runtime.md)                                                                                                                               |
| Web UI primitives, styles & React Compiler | [10_web-ui.md](docs/internals/10_web-ui.md)                                                                                                                                                       |
| Mobile layout, navigation & dev lifecycle  | [11_mobile-layout.md](docs/internals/11_mobile-layout.md), [12_mobile-navigation.md](docs/internals/12_mobile-navigation.md), [13_mobile-development.md](docs/internals/13_mobile-development.md) |
| Translations & UI copy                     | [14_i18n.md](docs/internals/14_i18n.md)                                                                                                                                                           |
| Writing & reviewing tests                  | [15_testing.md](docs/internals/15_testing.md)                                                                                                                                                     |
| Wire budgets, server metrics & perf        | [16_performance-regressions.md](docs/internals/16_performance-regressions.md)                                                                                                                     |
| Repo & package scripts                     | [17_scripts.md](docs/internals/17_scripts.md)                                                                                                                                                     |
| Client parity across web and mobile        | [18_client-parity.md](docs/internals/18_client-parity.md)                                                                                                                                         |

## Conventions

These are good defaults rather than hard rules, and the developer's preferences override them. Prefer ambitious ideas, simple systems and software that feels obvious: do not preserve complexity because it exists, do not add machinery because it looks impressive, and fight scope creep.

- **Performance.** Regressions often come from sending too much data over websockets, CSS animations causing GPU spikes, and lists that are slow to render.
- **Remote ready.** The websocket layer (`mearcode`) carries local network, Tailscale and T3 Connect access; support all of them in new features.
- **Multi-surface.** Web (hosted and served by `mearcode`), desktop (Electron, bundling the server) and mobile all matter.

Most contributions are made from the app itself, often controlled remotely, so take care with data and dev servers: the running instance is the contributor's own.

### Hit every surface

The most common defect in this repo is a change that works on the path you tested and is missing everywhere else. Before calling any feature or fix done, walk this list and fill in the PR's **Surfaces** section (the `Surface Parity` review check reads it):

- **Entry points.** Chat view, Settings, command palette, and keybindings. Fixing one is not fixing the feature.
- **Clients.** Web, desktop (Electron shell/IPC), `apps/mobile` (React Native, shipping today) and `apps/mobile-nitro` (Nitro UI, the future mobile client). Every feature or user-visible change ships on all of them in the same PR; a follow-up, "deferred" or "separate PR" is never a reason to skip one, only the reasons in [18_client-parity.md](docs/internals/18_client-parity.md) are (platform-bound work, or a client that lacks the changed feature, never for a new feature). Core-command keyboard shortcuts belong on both mobile clients (iPad hardware keyboards).
- **Shared logic.** Non-rendering logic goes in `packages/client-runtime`, never a new copy in an app, even if only one client uses it today. Before fixing such logic in one app, search the other apps and `client-runtime` for a copy and fix every copy, or replace them with the shared version.
- **Providers.** Every provider adapter needs a decision, even if the decision is "not supported here".
- **Agents.** Capabilities a user triggers are service methods reachable by MCP tools and scheduled tasks, not inline handler code. A new field on a user command reaches the matching MCP tool's input too.
- **Contracts.** Wire changes go in `packages/contracts` so server, web, mobile, and desktop follow.
- **Reverse states.** Every way in needs a way out and a way to see it (snooze/unsnooze, close/reopen). A one-way door is a bug.
- **Connection modes.** Local, remote/relay, and tunnel; multi-device and multi-environment.
- **Languages.** Translate user-facing copy in `apps/{web,mobile}/src/i18n/translations` (`vp run i18n:generate` / `vp run i18n:check`). See [14_i18n.md](docs/internals/14_i18n.md).
- **Docs.** Check whether the change makes existing guidance inaccurate. Follow [Documentation](#documentation).

### Taste

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb.
- Client mutations use `createEnvironmentRpcCommand`, declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, and gate UI with `permissionAtom` (server stays authoritative). Keep raw RPC clients inside `rpc/`.
- Server features are Effect services using `Effect.fn("Service.operation")` with thin transport handlers; see [02_effect-services.md](docs/internals/02_effect-services.md).
- `apps/web/src/components/ui` exports own their look (`shadcn/no-restyle` enforces this); see [10_web-ui.md](docs/internals/10_web-ui.md).
- Inferred types over annotations. `any` is the enemy.
- Default to no comment. Write one only for a constraint, external quirk, or invariant the code can't show (1–4 lines max; `t3code/no-low-value-comments` enforces this).
- React effects are only for synchronizing with external systems. Derive in render and act in handlers; any remaining effect states its reason via `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`.
- No continuously repainting animations; they peg the GPU on high-refresh displays.
- Security matters, but do not over-index on dev-mode or maintainer-only features. Read [SECURITY.md](SECURITY.md) before auditing or triaging reports.
- If a rule here fights the task in front of you, say so loudly and get a human sign-off before breaking it.

### Documentation

Most code changes do not need an internal documentation change. Agents can read the code.

- `docs/internals/` is for architectural decisions and their reasons, constraints that span components, and implementation traps that are hard to discover from the source. Before adding a paragraph, ask what a maintainer would get wrong without it. If reading the relevant code answers the question, leave it out.
- Do not document every feature, enumerate fields, methods, constants, timeouts, or migration numbers, narrate control flow, maintain file catalogs, or append PR summaries. Anything that can drift will drift; types, tests, and code already record the implementation. The glossary defines shared vocabulary; it is not a feature index.
- A local reason the code can't show goes in a short nearby code comment. Use an internal doc when the reasoning crosses boundaries or needs context the code cannot carry well. Link to the relevant source instead of copying it.
- When a documented decision or constraint changes, rewrite or remove the affected text. Do not append another account of the new behavior. A new internal page needs a distinct, durable reason to exist.
- `docs/user/` helps users accomplish tasks in the shipped product's voice, without implementation details or contributor tooling. Focus on what a feature does, how to start, and anything unintuitive—not descriptions of buttons, layouts, or UI tweaks.
- `docs/operations/` holds maintainer setup, release, and debugging runbooks. Keep end-user server instructions in `docs/user/`.

### Plans and work artifacts

- Do not commit implementation plans, research notes, or agent scratch files (keep temporary material outside the worktree).
- Track active maintainer work in its GitHub issue or project item; external proposals belong in issues. A merged PR is the implementation record.

## Non-obvious behaviour

1. **Killing by pattern.** Never `pkill -f`, `pgrep | kill`, or `kill` a PID you found by matching a name, path, or worktree string. Your own agent process has this worktree's path in its argv, and this machine runs several other dev servers at once. Kill only a PID you captured at spawn, or the owner of your port from `ss -H -ltnp` after confirming `/proc/<pid>/cwd` is your worktree.
2. **Writing to the live install.** `~/.mearcode/userdata` and T3 Code's `~/.t3/userdata` are real databases, in use while you work. Reading or copying from it is fine. Never start a server against it, never open it read-write, never clean it up. <!-- product-name: keep -->
3. **Baking in origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev. Dev is single-origin and Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known`. Setting them bakes localhost into the bundle and silently breaks every remote browser.
4. **Unbounded loop scripts.** Cap ad hoc scripts that build, bundle, or replay data in a loop. Filling RAM gets other agents' sessions killed too. On Linux, wrap the command: `systemd-run --user --scope --quiet --collect --slice-inherit -p MemoryMax=4G -p MemorySwapMax=0 -- timeout -k 10 300 <command>` (`--scope` keeps it in your shell rather than detaching; `-k 10` kills it if it ignores SIGTERM). Where unavailable, cap item count and run time. After an unexpected kill (exit 137), make the job smaller before you run it again.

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

The default branch is upstream's `main` plus MearCode's name, icons, documentation and CI. Add each feature as one standalone change that names the problem it solves, has a test that fails without it, and has been run in an isolated instance.

An earlier fork's features are kept on the `backup/main-before-rebuild-20261222` branch as reference. Do not assume that code is correct. Merging that branch brings nothing back, because its history is already part of the default branch, so copy what you need into new commits.

### Following upstream

The `upstream` branch is a copy of upstream's `main`, updated every hour by [the sync workflow](./.github/workflows/sync-upstream.yml), with one pull request from it into `main`.

After merging upstream, run `vp run icons:export:mearcode` and `node scripts/rebrand-mearcode.ts`. Both have tests that fail while upstream's name or art is still present. The `upstream` branch cannot be committed to, so resolve a conflicting pull request on another branch that merges it.

Upstream's release and deployment workflows are disabled in this repository. MearCode releases through [its own workflow](docs/operations/03_release.md#mearcode).

## Contributing

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.

- Never make a PR unless the developer explicitly asks you to do so.
- `origin` is not always GitHub. Check `git remote get-url origin` before your first forge command and use that forge's CLI and skill. See [Forge mirror](docs/operations/00_development.md#forge-mirror-optional).
- Conventional commit titles, plain language: `fix(web): new threads no longer spike CPU`.
- Body: the problem in a sentence or two, then how you fixed it. In Verification, list your proof (including ephemeral repro output or captures); `Tests kept: none` is normal when a fix does not clear the keep bar. End with the model and harness that did the work.
- UI changes need before/after images; motion or timing needs a short video. Upload PR evidence to GitHub—never commit PR-only screenshots or assets.
- One request is one PR. Split only when asked. Outside contributions follow [CONTRIBUTING.md](CONTRIBUTING.md#one-problem).
- When babysitting: call `watch_pull_request` and end your turn. Do not poll or sleep. Verify each bot finding against the source, fix real ones, dismiss false positives with a written reason. Stay quiet when nothing is new; stop when bots are green on the latest commit.

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

MearCode is derived from [T3 Code](https://github.com/pingdotgg/t3code) and is not the official T3 Code. It uses its own name and icons, and uses no T3 logos or wordmarks.

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons. See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
