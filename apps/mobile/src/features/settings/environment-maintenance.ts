import {
  AuthEnvironmentMaintainScope,
  sessionGrantsScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import type { ExecutionEnvironmentCapabilities } from "@t3tools/contracts/environment";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  cliChannelPointerUrl,
  checksumsListArchive,
  type CliArchivePlatformKey,
  cliReleaseChannelOf,
  cliReleaseChecksumsUrl,
  cliReleaseIndexPageUrl,
  cliReleasesPageUrl,
  isUpstreamReleaseRepository,
  newestCliReleaseVersion,
} from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { getMessages, msg } from "gt-react-native";
import * as Schema from "effect/Schema";

export function canMaintainEnvironment(session: AuthSessionState | null, connected: boolean) {
  return (
    connected &&
    session?.authenticated === true &&
    sessionGrantsScope(session, AuthEnvironmentMaintainScope)
  );
}

export function supportsEnvironmentUpdate(
  capabilities: Pick<ExecutionEnvironmentCapabilities, "serverSelfUpdate" | "desktopAppUpdate">,
) {
  return (
    capabilities.serverSelfUpdate !== undefined &&
    (capabilities.serverSelfUpdate !== "desktop-managed" || capabilities.desktopAppUpdate === true)
  );
}

export function canUpdateEnvironmentProvider(provider: ServerProvider) {
  const compatibility = provider.compatibilityAdvisory?.latestVersionStatus;
  return (
    provider.installed &&
    provider.availability !== "unavailable" &&
    provider.versionAdvisory?.status === "behind_latest" &&
    provider.versionAdvisory.canUpdate &&
    provider.versionAdvisory.latestVersion !== null &&
    compatibility !== "broken" &&
    compatibility !== "unsupported" &&
    provider.updateState?.status !== "running" &&
    provider.updateState?.status !== "queued"
  );
}

const Release = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.optionalKey(Schema.Boolean),
  assets: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Schema.String }))),
});
const decodeRelease = Schema.decodeUnknownSync(Release);
const decodeReleases = Schema.decodeUnknownSync(Schema.Array(Release));

async function releaseCheckFailed(status: number) {
  return new Error(
    (await getMessages())(msg`Could not check releases (${{ status }}). Try again.`),
  );
}

async function fetchReleases(url: string, accept: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, headers: { Accept: accept } });
  if (!response.ok) throw await releaseCheckFailed(response.status);
  return response;
}

async function readChannelReleases(
  channel: ReturnType<typeof cliReleaseChannelOf>,
  repository: string,
  signal: AbortSignal,
): Promise<ReadonlyArray<typeof Release.Type>> {
  const releasesPage = cliReleasesPageUrl(repository);
  if (channel === "stable") {
    const response = await fetchReleases(`${releasesPage}/latest`, "application/json", signal);
    return [decodeRelease(await response.json())];
  }
  if (!isUpstreamReleaseRepository(repository)) {
    // Another repository's feed can list upstream's tags, which have no release there.
    const response = await fetch(cliChannelPointerUrl(channel, repository), {
      signal,
      headers: { Accept: "application/json" },
    });
    if (response.status === 404) return [];
    if (!response.ok) throw await releaseCheckFailed(response.status);
    return [decodeRelease(await response.json())];
  }
  const response = await fetchReleases(`${releasesPage}.atom`, "application/atom+xml", signal);
  return Array.from(
    (await response.text()).matchAll(/<id>tag:github\.com,2008:Repository\/\d+\/([^<]+)<\/id>/g),
    ([, tag_name = ""]) => ({ tag_name }),
  );
}

async function publishesArchive(
  version: string,
  repository: string,
  archive: CliArchivePlatformKey,
  signal: AbortSignal,
) {
  const response = await fetch(cliReleaseChecksumsUrl(version, repository), { signal });
  if (response.status === 404) return false;
  if (!response.ok) throw await releaseCheckFailed(response.status);
  return checksumsListArchive(await response.text(), version, archive);
}

/**
 * The newest release of `repository` on `currentVersion`'s channel, when newer than it. `archive`
 * is the one the server installs, which a new release can still be waiting for.
 */
export async function findEnvironmentUpdate(
  currentVersion: string,
  repository: string,
  archive: CliArchivePlatformKey | undefined,
  signal: AbortSignal,
) {
  const channel = cliReleaseChannelOf(currentVersion);
  // Public release pages avoid the anonymous API quota shared by devices on the same network.
  const releases = await readChannelReleases(channel, repository, signal);
  let version = newestCliReleaseVersion(releases, channel);
  if (
    version !== undefined &&
    archive !== undefined &&
    compareSemverVersions(version, currentVersion) > 0 &&
    !(await publishesArchive(version, repository, archive, signal))
  )
    version = undefined;
  // A pointer offering nothing newer may lag its newest release (a failed workflow step).
  const pointerMayLag =
    channel !== "stable" &&
    !isUpstreamReleaseRepository(repository) &&
    version !== undefined &&
    compareSemverVersions(version, currentVersion) <= 0;

  // The feed only includes ten releases, so later nightlies can displace a published preview.
  if (version === undefined || pointerMayLag) {
    for (let page = 1; ; page++) {
      const response = await fetchReleases(
        cliReleaseIndexPageUrl(page, undefined, repository),
        "application/vnd.github+json",
        signal,
      );
      const releases = decodeReleases(await response.json());
      const listed = newestCliReleaseVersion(releases, channel, { archive });
      if (
        listed !== undefined &&
        (version === undefined || compareSemverVersions(listed, version) > 0)
      )
        version = listed;
      if (listed !== undefined || releases.length < 100) break;
    }
  }

  if (version === undefined)
    throw new Error((await getMessages())(msg`No ${{ channel }} release was found.`));
  return compareSemverVersions(version, currentVersion) > 0 ? version : null;
}
