# Install MearCode

[Download the desktop app](https://t3.codes/download) or install the CLI below on the computer with your code. For local use, choose **Skip for now** at T3 Connect sign-in. On the Welcome page choose **Set up** for one [provider](#providers), install it if needed and sign in. Choose **Start**, open a folder and select [New thread](./thread-sidebar.md#start-a-thread).

## Android

Download `MearCode-<version>-android.apk` from [GitHub Releases](https://github.com/Mearman/MearCode/releases). The APK supports Android 8.0 or later on arm64 and x86-64 devices. If the newest release is still building its APK, use the newest release that has one. Each APK has a corresponding line in that release's `SHA256SUMS`.

Open the downloaded APK and allow the browser or file manager to install it if Android prompts. The app appears as **MearCode** and can be installed alongside the upstream T3 Code app. To update MearCode, download the newer APK and open it over the existing installation.

If Android refuses the update, the installed copy may be an older MearCode signed with a different key. Uninstall it, then install the new APK. Uninstalling deletes the app's saved connections, so connect to your hosts again afterwards. This is needed once.

To check that an APK is MearCode's, run `apksigner verify --print-certs` from the Android SDK on it. The signing certificate's SHA-256 digest is `c7ce3846209e0f40725462539b39bfd73bea900421a87b515acd2bb409822ce0`.

Follow [Remote access](./remote-access.md) to connect to your host.

## Command line

Get MearCode from [GitHub Releases](https://github.com/Mearman/MearCode/releases) or the packages below. Upstream's installers and packages install T3 Code, not MearCode.

This repository is MearCode's own Homebrew tap and Scoop bucket. Both clone this whole repository, which is large.

```bash
# macOS (Apple silicon) and Linux
brew tap mearman/mearcode https://github.com/Mearman/MearCode
brew trust mearman/mearcode
brew install mearcode
```

```powershell
# Windows x64 and ARM64
scoop bucket add mearcode https://github.com/Mearman/MearCode
scoop install mearcode/mearcode
```

On macOS (Apple silicon) and Linux you can instead run the install script:

```bash
curl -fsSL https://github.com/Mearman/MearCode/releases/latest/download/install.sh | sh
```

If `T3CODE_HOME` is set (for example in a shell that an agent in T3 Code runs), run `unset T3CODE_HOME` first, or the script installs into the folder that variable names. <!-- product-name: keep -->

A release's macOS files can be added some hours after the rest. Until then, the script, `mearcode update` and Homebrew give a Mac the newest version that has them.

To pin a version, set `T3CODE_VERSION` on the `sh` side of the pipe:

```bash
curl -fsSL https://github.com/Mearman/MearCode/releases/latest/download/install.sh | T3CODE_VERSION=<ver> sh
```

If the desktop app already set up a newer `mearcode`, the script keeps it unless you set this.

Run `mearcode` to open the web app, `mearcode serve` for a headless server or [`mearcode up`](./remote-access.md) for remote access. If a server already owns this data directory, use `mearcode pair` to connect. See the [CLI reference](./cli.md).

The command-line archives on the Releases page are named `t3-<version>-<platform>`, and the executable inside is `t3`. The script and the packages install it as `mearcode`, though `mearcode --version` and some messages still call it `t3`. <!-- product-name: keep -->

Update a Homebrew or Scoop install with `brew upgrade` or `scoop update`, and a script install with `mearcode update`.

### Intel Macs

There is no standalone `mearcode` binary for Intel Macs. Use the desktop app, or build a server from source with `vp` ([development runbook](../operations/00_development.md#first-checkout)):

```bash
git clone https://github.com/Mearman/MearCode
cd MearCode && vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

## Desktop app

Download an installer from [GitHub Releases](https://github.com/Mearman/MearCode/releases) (`.dmg`, `.exe`, `.deb` or `.AppImage`), or on macOS and Linux use Homebrew:

```bash
brew tap mearman/mearcode https://github.com/Mearman/MearCode
brew trust mearman/mearcode
brew install --cask mearcode-app
```

If the newest release has no `.dmg` yet, take the one from the release before it. The macOS build is not notarised: after the first blocked launch, allow it in System Settings > Privacy & Security. It cannot update itself, so update it with `brew upgrade` or a new download. The Windows installer is unsigned, so SmartScreen asks before it runs.

### The `mearcode` command

The desktop app bundles `mearcode` and sets it up on first launch (manage anytime under **Settings → About → t3 command**, which is the app's label for `mearcode`). Use **Add to PATH** if needed, then open a new terminal.

- **Open a folder in the running desktop app**: Run `mearcode app` (or `mearcode app ../my-project`) from a terminal, or drag folders from your file manager onto the desktop sidebar.

### Windows Subsystem for Linux

Select a WSL distro in **Settings → Sharing & access** to run agents and projects inside WSL (install provider CLIs inside that distro). MearCode manages its own server runtime inside WSL automatically. With **WSL only** on, the `mearcode` command installs inside that distro, where it uses the same server and data as the app.

## Mobile app

Install from the [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code) (QR codes are also in **Settings → About → Mobile app**). The mobile app connects to a server on another machine via [remote access](./remote-access.md).

- Store builds work with MearCode servers. Optional Android beta APKs are under [Android beta releases](https://github.com/pingdotgg/t3code/releases?q=android-beta-).
- If the mobile app crashes on launch, open **Settings → Diagnostics** on the next launch to copy recent startup crash reports.

## Providers

In **Settings → Providers**, select the machine running your agents. Choose **Add provider** for another account. If the service can't find a working CLI, set **Command** to its absolute path on that machine.

| Provider           | Install and authenticate                                                                                                                | Guide                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**          | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)             |
| **Claude**         | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)           |
| **Grok Build**     | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                                     | [Grok Build](./providers-grok.md)         |
| **Antigravity**    | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md) |
| **OpenCode**       | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)       |
| **Kiro**           | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)               |
| **Pi**             | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                   |
| **Muse Code**      | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)          |
| **fx**             | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                   |
| **GitHub Copilot** | Install the [Copilot CLI](./providers-copilot.md) (`npm install -g @github/copilot`), then sign in from the Welcome page or Settings.   | [GitHub Copilot](./providers-copilot.md)  |
| **ACP Registry**   | Add other agents in **Settings → Providers → Add provider → More agents**.                                                              | [ACP](./providers-acp.md)                 |

### Provider check timeouts

If a working CLI times out, set `T3CODE_CODEX_PROBE_TIMEOUT_MS=60000` on the server or in [`service.env`](./background-service.md#configure-the-service-environment) and restart. Replace `CODEX` with `CLAUDE`, `CURSOR` (Grok Build), `ANTIGRAVITY`, `KIRO`, `FX`, `PI`, `MUSE`, `OPENCODE`, `COPILOT` or `ACP_REGISTRY`.

## Import projects and conversations

Open **Settings → Projects → Import projects and their threads** on the right environment, or **Settings → About → Welcome page → Open**. Choose **Review all** for Claude Code, Codex and Pi sessions active in the last 30 days. Enable Pi under **Add more agents** first. For your home, Downloads or temp directory, add the folder as a project first.

Repeat for more than 100 conversations or 4 GiB per project. Import skips duplicates and inactive sessions older than 30 days. It also skips sessions over 4 GiB, 100,000 records or 32 MiB of retained history. Imported threads keep the first prompt and recent messages (200 total), omitting attachments and tool activity. For an old T3 database, see [V1 recovery](./updating.md#recover-v1-threads).
