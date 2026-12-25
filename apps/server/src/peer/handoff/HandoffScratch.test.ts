import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Tar from "tar";

import * as HandoffScratch from "./HandoffScratch.ts";

const header = (path: string, type: "Directory" | "File") => {
  const block = Buffer.alloc(512);
  new Tar.Header({ path, type, size: 0, mode: 0o644 }).encode(block);
  return block;
};

// An archive opens with "./" and ends with two empty blocks.
const archive = (...names: ReadonlyArray<string>) =>
  Buffer.concat([
    header("./", "Directory"),
    ...names.map((name) => header(name, "File")),
    Buffer.alloc(1024),
  ]);

it.layer(NodeServices.layer)("HandoffScratch.unpack", (it) => {
  it.effect.each([
    { position: "first", names: ["./x\0\ny"] },
    { position: "after a valid entry", names: ["./a", "./x\0\ny"] },
  ])("rejects an invalid entry name $position", ({ names }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-handoff-unpack-" });
      const file = path.join(root, "scratch.tar");
      const folder = path.join(root, "folder");
      yield* fs.makeDirectory(folder);
      yield* fs.writeFile(file, archive(...names));

      const failure = yield* HandoffScratch.unpack(file, folder).pipe(Effect.flip);

      expect(failure).toMatchObject({ code: "invalid_request" });
    }),
  );
});
