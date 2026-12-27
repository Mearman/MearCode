import * as Context from "effect/Context";

import packageJson from "../../package.json" with { type: "json" };

/** Names the build that reads the stored records. Another one can read the same row differently. */
export const ReadingBuild = Context.Reference<string>("t3/persistence/ReadingBuild", {
  defaultValue: () => packageJson.version,
});
