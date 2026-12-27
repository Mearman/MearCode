/** A published upstream build: the pinned release, or the newest one there is. */
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import pin from "../stock-decode/pin.json" with { type: "json" };

export class StockReleaseError extends Schema.TaggedError<StockReleaseError>()(
  "StockReleaseError",
  { message: Schema.String },
) {}

interface Archive {
  readonly tag: string;
  readonly name: string;
  readonly sha256: string;
}

const repository = pin.repository.replace(/\.git$/, "");

/**
 * Reads the whole answer to `request`, again after a failure that may pass. A connection lost partway through the body is a `DecodeError`, which `HttpClient.retryTransient` does not repeat.
 */
const fetchBytes = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.arrayBuffer),
    Effect.map((buffer) => new Uint8Array(buffer)),
    Effect.timeout("2 minutes"),
    Effect.tapError((error) => Effect.logWarning(`${request.url}: ${error.message}`)),
    Effect.retry({
      times: 4,
      schedule: Schedule.exponential("2 seconds"),
      while: (error) =>
        HttpClient.isTransientError(error) ||
        (HttpClientError.isHttpClientError(error) && error.reason._tag === "DecodeError"),
    }),
  );

const archiveName = (tag: string, target: string) => `t3-${tag.replace(/^v/, "")}-${target}.tar.gz`;

export const pinnedArchive = Effect.fn("pinnedArchive")(function* (target: string) {
  const checksum = Object.entries(pin.archives).find(([name]) => name === target)?.[1];
  if (checksum === undefined) {
    return yield* new StockReleaseError({
      message: `pin.json has no archive for ${target}, only for ${Object.keys(pin.archives).join(", ")}.`,
    });
  }
  return { tag: pin.tag, name: archiveName(pin.tag, target), sha256: checksum } satisfies Archive;
});

const Releases = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      tag_name: Schema.String,
      draft: Schema.Boolean,
      assets: Schema.Array(
        Schema.Struct({ name: Schema.String, digest: Schema.NullOr(Schema.String) }),
      ),
    }),
  ),
);
const decodeReleases = Schema.decodeUnknownEffect(Releases);

/** The newest release or prerelease that has finished publishing an archive for `target`. */
export const newestArchive = Effect.fn("newestArchive")(function* (target: string) {
  const token = yield* Config.option(Config.Redacted("GH_TOKEN"));
  const request = HttpClientRequest.get(
    `${repository.replace("https://github.com/", "https://api.github.com/repos/")}/releases`,
  );
  const releases = yield* fetchBytes(
    Option.isSome(token) ? HttpClientRequest.bearerToken(request, token.value) : request,
  ).pipe(Effect.flatMap((bytes) => decodeReleases(new TextDecoder().decode(bytes))));
  for (const { tag_name: tag, draft, assets } of releases) {
    const name = archiveName(tag, target);
    const digest = assets.find((asset) => asset.name === name)?.digest;
    if (!draft && digest?.startsWith("sha256:")) {
      return { tag, name, sha256: digest.slice("sha256:".length) } satisfies Archive;
    }
  }
  return yield* new StockReleaseError({ message: `No recent release has a ${target} archive.` });
});

export const hostTarget = Effect.gen(function* () {
  return `${yield* HostProcess.Platform}-${yield* HostProcess.Architecture}`;
});

const checksumOf = Effect.fn("checksumOf")(function* (bytes: Uint8Array) {
  const digest = yield* Digest.Digest;
  return Hex.encode(yield* digest.digest(Digest.sha256, bytes));
});

/**
 * Returns the executable of `archive`, unpacked in the current scope from `<checksum>.tar.gz` in `cache`, which is downloaded unless it is there with that checksum. The bytes are checked every time, so a cache restored from elsewhere is trusted no more than a download, and nothing unverified is unpacked.
 */
export const unpackedRelease = Effect.fn("unpackedRelease")(function* (
  cache: string,
  archive: Archive,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(cache, `${archive.sha256}.tar.gz`);
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "stock-release-" });

  const cached =
    (yield* fs.exists(file)) && (yield* checksumOf(yield* fs.readFile(file))) === archive.sha256;
  yield* Effect.log(`${cached ? "Using the cached" : "Downloading"} ${archive.name}.`);
  if (!cached) {
    const bytes = yield* fetchBytes(
      HttpClientRequest.get(`${repository}/releases/download/${archive.tag}/${archive.name}`),
    );
    const sha256 = yield* checksumOf(bytes);
    if (sha256 !== archive.sha256) {
      return yield* new StockReleaseError({
        message: `${archive.name} has the checksum ${sha256}, not the expected ${archive.sha256}.`,
      });
    }
    yield* fs.makeDirectory(cache, { recursive: true });
    // Written beside its place and then renamed, so that an interrupted run leaves nothing half done.
    const partial = yield* fs.makeTempFileScoped({ directory: cache, prefix: "partial-" });
    yield* fs.writeFile(partial, bytes);
    yield* fs.rename(partial, file);
  }
  // Everything is in one folder, whose name has the version in some archives and not in others.
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner.exitCode(
    ChildProcess.make("tar", ["-xzf", file, "-C", directory, "--strip-components=1"]),
  );
  if (Number(exitCode) !== 0) {
    return yield* new StockReleaseError({ message: `tar could not unpack ${archive.name}.` });
  }
  return path.join(directory, "t3");
});
