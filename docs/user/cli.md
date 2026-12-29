# CLI reference (`mearcode`)

The `mearcode` command runs and manages MearCode servers, background services, remote access, threads, workflows, and diagnostics. Run `mearcode --help` or `mearcode <command> --help` for full flags.

See [Install MearCode](./install.md#command-line) for installation (Homebrew, Scoop, or `curl -fsSL https://github.com/Mearman/MearCode/releases/latest/download/install.sh | sh`). If `T3CODE_HOME` is set (for example in a shell that an agent in T3 Code runs), unset it before running that script. <!-- product-name: keep -->

## Running and connecting

| Command                              | Description                                                                                                                      |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `mearcode [path]` / `mearcode start` | Start a foreground server and open the web app (optionally in a project directory).                                              |
| `mearcode serve`                     | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                     |
| `mearcode app [path]`                | Open a directory as a project/thread in the running desktop app.                                                                 |
| `mearcode up`                        | Interactive setup for remote access (T3 Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `mearcode connect`                   | Manage T3 Connect (`mearcode connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).               |
| `mearcode status`                    | Show how other devices can reach this host (`--json`).                                                                           |
| `mearcode pair`                      | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                    |

## Background service and updates

| Command                     | Description                                                                                                                                         |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mearcode service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `mearcode update [version]` | Update `mearcode` and the service (`--allow-downgrade`, `--yes`).                                                                                   |
| `mearcode install`          | Install this version as the `mearcode` command. To install the background service, run `mearcode service install`.                                  |
| `mearcode uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.mearcode/userdata` and `service.env`).                                  |

## Threads, projects, and workflows

| Command             | Description                                                                                                                                                                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mearcode thread`   | Script threads on the host (`start`, `send`, `queue`, `show`, `configure`, `settle`, `unsettle`, `list`; supports `--wait`, `--json`, `--worktree`, `--local`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-t3-thread). |
| `mearcode project`  | Manage projects on the host (e.g. `mearcode project add <path> --track <folder>`).                                                                                                                                                                                   |
| `mearcode workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                                               |

## Environments, auth, themes, and policy

| Command                | Description                                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mearcode environment` | Name this environment on every device (`mearcode environment name "Big Box"`, `--reset`), show its fingerprint (`fingerprint`, `--json`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `mearcode auth`        | Manage pairing codes, sessions, and T3 Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                                                                                      |
| `mearcode theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                                                                         |
| `mearcode policy`      | Validate, inspect, sign, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`, `sign`).                                                                                     |

## Diagnostics and maintenance

| Command                  | Description                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `mearcode import`        | Copy another product's threads and settings to read them here (`--from`). See [Import](./import.md).       |
| `mearcode doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names settings it cannot read.        |
| `mearcode permissions`   | List the folders and permissions the running server needs and cannot use, each with its fix (`--json`).    |
| `mearcode browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `mearcode browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `mearcode trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `mearcode triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the T3 triage playbook.                    |
| `mearcode feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
