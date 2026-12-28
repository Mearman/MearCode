import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import {
  CLI_RELEASE_REPOSITORY,
  CLI_RELEASES_PAGE_URL,
  checksumsListArchive,
  type CliArchivePlatformKey,
  cliReleaseChannelOf,
  cliReleaseChecksumsUrl,
  cliReleaseIndexPageUrl,
} from "@t3tools/shared/cliRelease";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { m } from "../../i18n/messages.ts";
import { newerRelease, Release, releasesFromFeed } from "./environmentUpdate.logic.ts";

export class ReleaseNotFoundError extends Schema.TaggedError<ReleaseNotFoundError>()(
  "ReleaseNotFoundError",
  { channel: Schema.String },
) {
  override get message() {
    return m(msg`No ${{ channel: this.channel }} release was found.`);
  }
}

const get = (url: string, accept: string) =>
  HttpClient.get(url, { headers: { Accept: accept } }).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
  );

const publishesArchive = Effect.fn("NitroSettings.publishesArchive")(function* (
  version: string,
  archive: CliArchivePlatformKey,
) {
  const response = yield* HttpClient.get(cliReleaseChecksumsUrl(version, CLI_RELEASE_REPOSITORY));
  if (response.status === 404) return false;
  const checksums = yield* (yield* HttpClientResponse.filterStatusOk(response)).text;
  return checksumsListArchive(checksums, version, archive);
});

/**
 * The RN app's release lookup: public release pages first, which avoid the anonymous API quota
 * shared by devices on one network, then the API index when the feed holds no release on the channel.
 */
const findEnvironmentUpdate = Effect.fn("NitroSettings.findEnvironmentUpdate")(function* (
  currentVersion: string,
  archive: CliArchivePlatformKey | undefined,
) {
  const stable = cliReleaseChannelOf(currentVersion) === "stable";
  const first = stable
    ? [
        yield* get(`${CLI_RELEASES_PAGE_URL}/latest`, "application/json").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Release)),
        ),
      ]
    : releasesFromFeed(
        yield* get(`${CLI_RELEASES_PAGE_URL}.atom`, "application/atom+xml").pipe(
          Effect.flatMap((response) => response.text),
        ),
      );
  let result = newerRelease(currentVersion, first, archive);
  if (typeof result === "string" && archive !== undefined) {
    if (!(yield* publishesArchive(result, archive))) result = undefined;
  }
  for (let page = 1; result === undefined; page++) {
    const releases = yield* get(cliReleaseIndexPageUrl(page), "application/vnd.github+json").pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Release))),
    );
    result = newerRelease(currentVersion, releases, archive);
    if (releases.length < 100) break;
  }
  if (result === undefined) {
    return yield* new ReleaseNotFoundError({ channel: cliReleaseChannelOf(currentVersion) });
  }
  return result;
});

interface ServerRelease {
  readonly version: string;
  /** What the server installs, which a new release can still be waiting for. */
  readonly archive: CliArchivePlatformKey | undefined;
}

export const checkEnvironmentUpdate = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:settings:check-environment-update",
  concurrency: {
    mode: "singleFlight",
    key: ({ version, archive }: ServerRelease) => `${version}:${archive}`,
  },
  execute: ({ version, archive }: ServerRelease) =>
    findEnvironmentUpdate(version, archive).pipe(Effect.timeout("20 seconds")),
});
