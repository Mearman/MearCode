/** A published upstream build: the pinned release, or the newest one there is. */
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as HttpClient from "effect/http/HttpClient";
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

const Releases = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.Boolean,
    assets: Schema.Array(
      Schema.Struct({ name: Schema.String, digest: Schema.NullOr(Schema.String) }),
    ),
  }),
);

/** The newest release or prerelease that has finished publishing an archive for `target`. */
export const newestArchive = Effect.fn("newestArchive")(function* (target: string) {
  const token = yield* Config.option(Config.Redacted("GH_TOKEN"));
  const request = HttpClientRequest.get(
    `${repository.replace("https://github.com/", "https://api.github.com/repos/")}/releases`,
  );
  const releases = yield* HttpClient.execute(
    Option.isSome(token) ? HttpClientRequest.bearerToken(request, token.value) : request,
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Releases)),
  );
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

/**
 * Returns the executable of `archive`, downloaded and unpacked under `cache` unless it is there.
 * Fails if the bytes are not those the checksum names: nothing unverified is unpacked.
 */
export const unpackedRelease = Effect.fn("unpackedRelease")(function* (
  cache: string,
  archive: Archive,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(cache, archive.sha256);
  const executable = path.join(directory, "t3");
  if (yield* fs.exists(executable)) return executable;

  yield* Effect.log(`Downloading ${archive.name}.`);
  const bytes = yield* HttpClient.get(
    `${repository}/releases/download/${archive.tag}/${archive.name}`,
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.arrayBuffer),
    Effect.map((buffer) => new Uint8Array(buffer)),
  );
  const digest = yield* Digest.Digest;
  const sha256 = Hex.encode(yield* digest.digest(Digest.sha256, bytes));
  if (sha256 !== archive.sha256) {
    return yield* new StockReleaseError({
      message: `${archive.name} has the checksum ${sha256}, not the expected ${archive.sha256}.`,
    });
  }
  yield* fs.makeDirectory(cache, { recursive: true });
  // Unpacked beside its place and then renamed, so that an interrupted run leaves nothing half done.
  const partial = yield* fs.makeTempDirectoryScoped({ directory: cache, prefix: "partial-" });
  const file = path.join(partial, archive.name);
  const unpacked = path.join(partial, "unpacked");
  yield* fs.writeFile(file, bytes);
  yield* fs.makeDirectory(unpacked);
  // Everything is in one folder, whose name has the version in some archives and not in others.
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner.exitCode(
    ChildProcess.make("tar", ["-xzf", file, "-C", unpacked, "--strip-components=1"]),
  );
  if (Number(exitCode) !== 0) {
    return yield* new StockReleaseError({ message: `tar could not unpack ${archive.name}.` });
  }
  yield* fs.rename(unpacked, directory);
  return executable;
}, Effect.scoped);
