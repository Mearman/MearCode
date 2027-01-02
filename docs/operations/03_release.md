# Release Runbook

Unified release workflow: `.github/workflows/release.yml`. Beta is a product label, not a release channel—channels remain `stable` and `nightly` (plus `preview` for maintainer test builds). Changing the label strands macOS installs older than `keepMacAppName` in `DesktopUpdates.ts`: they are renamed and do not relaunch, so wait until few remain.

## Channels and triggers

- **Stable (`channel=stable` on `main`, or pushing a `vX.Y.Z` tag):** Manual dispatch promotes the commit from the **highest published nightly version** using its base version unless overridden. Pushing a `vX.Y.Z` tag ships that exact commit. Finalization commits version bumps to `main` using `RELEASE_APP_ID` / `RELEASE_APP_PRIVATE_KEY`.
- **Nightly (scheduled every 30 min when new commits exist and >=6 h elapsed, or manual `channel=nightly` on `main`):** Publishes a GitHub prerelease, `nightly` desktop updater channel, `nightly` npm dist-tag, hosted `nightly` web alias, and marketing site. Does not bump versions on `main`.
  - Pause/resume automatic nightlies: `gh variable set PAUSE_NIGHTLY -b true -R pingdotgg/t3code` / `gh variable delete PAUSE_NIGHTLY -R pingdotgg/t3code`.
- **Preview (`channel=preview`, any branch—default dispatch channel):** Exercises build, signing, notarization, and smoke tests into a **draft** GitHub release and skips npm, web, AUR, and announcements. **Never publish a preview draft or push a test tag**—there is no dry-run tag path (any non-nightly `v*` tag publishes stable), and published preview tags hide nightlies from the update feed. Rebase onto `main` before dispatching `preview`.
- **PR macOS previews:** Applying the `preview:mac` label triggers a two-workflow split (`desktop-macos-preview.yml` builds the untrusted JS bundle; `desktop-macos-preview-publish.yml` checks author trust against `main`'s `.github/VOUCHED.td`, packages/signs using `main`, and publishes to rolling `desktop-preview`). One-shot per commit; label is removed automatically.

## Critical release invariants

- **Server self-update ordering:** Connected servers update to the exact client version by downloading the GitHub Release CLI archive. Keep the release graph order strictly: `release` (CLI archives + `SHA256SUMS` + desktop installers) → `publish_cli` (`mearcode` npm launcher) → `deploy_web` (hosted channel alias). Never publish clients before the archives and npm launcher exist.
- **Publishing is all or nothing:** `.github/scripts/publish-release.cjs` uploads every file to a draft, then makes it public. A re-run reuses the draft a failed attempt left. A release that is already public is never changed; to replace its files, delete the release first.
- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there; x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to verify forward migrations on packaged builds—never regenerate it on schema changes.
- **Managed policy fixtures:** `apps/server/src/policy/fixtures/v*.json` are frozen policy snapshots from shipped releases—never edit or delete their keys on schema changes. On each stable release, copy `apps/server/src/policy/fixtures/current.json` to `vX.Y.Z.json` and freeze any new Windows Group Policy names in `apps/server/src/policy/policyTemplates.test.ts`.
- **Hosted web & marketing:** Vercel Git auto-deployments stay disabled (`apps/{web,marketing}/vercel.ts`). Releases build with `--skip-domain` and alias `app.t3.codes` / `latest.app.t3.codes` (stable) or `nightly.app.t3.codes` + marketing (nightly) only after publication.

## Update feed

The desktop updater takes the higher version from GitHub's `releases.atom` and the `update-feed` release's `nightly.json`. It can also scan the GitHub API if Atom has no nightly. **Never delete the `update-feed` release.**

- **Retrying a release.** Once a higher nightly ships, start a fresh run on `main`. Retrying an older run can use an old workflow that predates the rollback check.
- **Pointer failure.** Each nightly and unpaused scheduled run checks `nightly.json` against the highest published nightly version and verifies repairs at the public download URL. Check the download and the GitHub release assets if verification fails. The next scheduled run retries the repair.
- **Atom warning.** Older installs rely on the first nightly among GitHub's ten most recent tags. GitHub can lag just after publication. If the warning persists, inspect the tags in the job log. Only remove confirmed stray tags. Converting a release to a draft leaves its tag in place.
- **To pull a bad nightly:** delete its release and tag, run `gh release delete-asset update-feed nightly.json` (so installs fall back until the next tick rewrites it), and move npm's `nightly` dist-tag back with `npm dist-tag add t3@<last-good> nightly`.

## T3 Connect relay deployment

`.github/workflows/deploy-relay.yml` deploys Alchemy stage `prod` on every push to `main`. See [infra/relay/README.md](../../infra/relay/README.md#deployment-ci) for required variables/secrets. Keep `.env.example` in sync with `production` public identifiers so preview builds work off non-`main` branches. After editing a secret/variable, manually run **Deploy T3 Connect relay** (with `force` unchecked).

Labeling a same-repo PR `relay:preview` deploys stage `pr-<number>` (cleaned up on unlabel/close).

### Managed tunnel cleanup rollout

`RELAY_TUNNEL_CLEANUP_MODE` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` accept `off` (default), `dry-run`, or `enabled` and take effect on the next relay deploy (without `force`). Monitor `relay.managed_endpoint_reaper.sweep` spans in Axiom. To stop cleanup during an incident, set the mode to `off` and redeploy the relay.

## Mobile releases

- **iOS TestFlight / App Store:** Merges to `main` publish compatible OTAs and build TestFlight prereleases (`testflight` profile at `3.0.0`). To cut an App Store build, dispatch **Mobile EAS Production** (`mode=build`, `profile=production`, `platform=ios`, explicit version). Before shipping `3.0.0` to the App Store, advance `build.testflight.env.T3CODE_MOBILE_VERSION` in `apps/mobile/eas.json` to the next unreleased major.
- **Android APK mirror:** `.github/workflows/mobile-android-apk.yml` polls Google Play Alpha hourly and mirrors new Play-signed universal APKs to `android-beta-<build-number>` prereleases (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`). Nightlies attach the latest internal-testing APK when available.

## Windows payload topology and update validation

Windows packages the bundled server in `resources/server.asar`, with native modules and large web assets in `server.asar.unpacked` (updates reuse the assets when they did not change), and embeds the matching-architecture Linux CLI archive as `resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded). `scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at build time.

## One-time credentials setup

### npm OIDC trusted publishing

Configure `mearcode` on npm with GitHub Actions Trusted Publishing for `.github/workflows/release.yml` (the workflow publishes only the `mearcode` launcher tarball via `npm publish --provenance`). Set the publisher's environment to `production`, which `publish_cli` declares.

### Apple signing and notarization (macOS)

- **Secrets:** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64 profile for `com.t3tools.t3code` with Associated Domains).
- **Variables:** `APPLE_TEAM_ID`, optional `CLERK_PASSKEY_RP_DOMAINS`.
- The packager only enables passkey entitlements (`keychain-access-groups`, `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile; regenerate and re-upload `MACOS_PROVISIONING_PROFILE` after Apple approves managed capabilities. Complete Clerk AASA setup per [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Set secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing permissions.

## Ongoing stable release checklist

1. Verify the latest nightly (desktop launch, `npm view t3@<version> version`, remote server update + DB migration smoke test).
2. Dispatch **Release** on `main` with `channel=stable` (leave `version` blank unless overriding the nightly's base version).
3. Confirm the commit `Preflight` reports matches the verified nightly, then verify `release` → `publish_cli` → `deploy_web` all succeed.
4. Smoke-test the published artifacts.

## MearCode

`release.yml` above is upstream's. MearCode releases with semantic-release (`release.config.ts`, tools locked in `packaging/release-tools`) from `mearcode-release.yml`, once CI passes on a push to `main`. `feat` releases a minor version, `fix`, `perf` and `revert` a patch, and a breaking change a major; other types release nothing. The Linux and Windows assets are built first, then tagged and published together, with CLI archives, desktop installers, `install.sh` and `SHA256SUMS`. The macOS assets and Android APK each follow in a separate run. A dispatch with `dry_run` builds everything and publishes nothing. Notes too long for a GitHub release are cut short and link to the full comparison.

- **macOS assets come later:** macOS runners are scarce and GitHub has no job priorities, so a published release starts `mearcode-release-macos.yml`, which builds each architecture when a runner is free and adds its files to that release. It is a separate workflow because a waiting job would otherwise hold the release concurrency group, and with it the next release. It takes one release at a time, so releases use at most two macOS runners.
  - **When a macOS job fails:** its run, named after the version, is red, and the release simply lacks those files. The bot starts the run, so GitHub emails nobody. Use **Re-run failed jobs** on it, which repeats only that architecture. GitHub fails a job that waits a day for a runner; re-run that the same way. Without a run to repeat, start one with `gh workflow run mearcode-release-macos.yml -f version=<version> -f bundle_run=<id of the MearCode Release run>`. It builds only what the release lacks, from the JS bundle that run keeps for 30 days.
  - **Clients in the meantime:** a Mac must never be sent to a release without its files. `install.sh`, `mearcode update`, the background service and the mobile apps' update check use the newest release that has the machine's archive. Anything new that looks up the latest release has to do the same.
- **Android APK comes later:** `mearcode-release-android.yml` builds `apps/mobile-nitro` on GitHub-hosted Linux from the release tag. It attaches `MearCode-<version>-android.apk` with application ID `uk.mearman.mearcode`. The Android version code is derived from the stable release version, so timing and retries do not affect upgrade order. Use **Re-run failed jobs** on the Android run. If dispatch failed, start it with `gh workflow run mearcode-release-android.yml -f version=<version>`. An Android dry run signs like a release and keeps the APK as a workflow artifact.
- **Release assets and checksums:** the Android and macOS attachment jobs take turns in the same concurrency group. [The shared script](../../scripts/mearcode-release-assets.ts) verifies the tag against the build commit, keeps uploaded files intact and rebuilds `SHA256SUMS` from GitHub's asset digests. The release keeps its place in the release list even if a newer version was published first. Between the two checksum renames, the file briefly returns 404.

- **Which commit is released:** the newest commit on `main` whose own CI run passed, even if `main` has moved on since. `scripts/mearcode-release-commit.ts` chooses it, and checks it again before publishing. Release runs take turns, so one release can cover several merges. A cancelled CI run releases nothing: if every run on `main` is cancelled when the next merge lands, nothing is released.
- **Workflow changes:** GitHub refuses the run's token a tag on a commit whose `.github/workflows` differs from `main`'s. A change there holds releases until that commit or a later one passes CI.
- **The `mearcode-release` branch:** semantic-release refuses to release a branch that is behind its remote, so each run recreates this branch at the chosen commit and releases from it. Never commit to it, and keep branch rules off it.
- **T3 Connect:** on, with the public identifiers in `.env.example`, against upstream's hosted service. Desktop and mobile sign in by email code only: a provider sign-in returns to upstream's link scheme, and passkeys need upstream's signing. Mobile shows its own form for that, because Clerk's native screen always offers every method. The web client a MearCode server serves cannot sign in, because Clerk accepts only upstream's browser origins. `mearcode connect` signs in a host from the command line.
- **Signing:** macOS is signed with MearCode's own certificate ([macOS signing](#macos-signing)) and publishes no update feed. Windows is unsigned. Android is signed with MearCode's own private key ([Android signing](#android-signing)).

- **Homebrew and Scoop:** `scripts/mearcode-push-package-manifests.sh` commits `Formula/`, `Casks/` and `bucket/` to `main` after a release is published and again after each architecture's macOS files are added. Each platform's part names the newest release that has that platform's files, so Linux and Windows move on without waiting for macOS, and a late run cannot take one back. That push starts no CI, so its commit is released only as part of a later one. Branch rules on `main` must let it through.

### macOS signing

`mearcode-release-macos.yml` signs with the self-signed certificate in two repository secrets: `CSC_LINK`, the `.p12` as base64, and `CSC_KEY_PASSWORD`, its password. macOS ties a privacy grant such as Full Disk Access to the app's signature. An ad-hoc signature is different in every build, so each update would lose those grants; this certificate is the same in all of them. It does not satisfy Gatekeeper, and macOS still asks for the keychain password after an update unless keychain encryption is off in Settings.

Keep the certificate. A build signed with a different one counts as a different app, so everyone would have to grant access again, and anything that checks the certificate's fingerprint would refuse it. Without the two secrets a build is signed ad hoc and its log says so. With them, the job fails unless the finished app carries that certificate. A dry run signs in the same way.

### Android signing

`mearcode-release-android.yml` signs with a private key in two repository secrets: `MEARCODE_ANDROID_KEYSTORE`, a PKCS#12 keystore as base64 with the key under the alias `mearcode`, and `MEARCODE_ANDROID_KEYSTORE_PASSWORD`, the one password for the keystore and its key. A run without them fails before it builds, because the build action would otherwise sign with the public debug key. The job also fails unless the APK carries the certificate whose SHA-256 fingerprint the workflow pins. A dry run signs in the same way, so only dispatch one for a commit you trust with the key.

Keep the key, and a copy of it outside GitHub, which never shows a secret again. Android refuses an update signed with a different key, so replacing it makes every user uninstall first, and that deletes the app's saved connections. A new key also needs a new fingerprint in the workflow and in [the install guide](../user/install.md#android).
