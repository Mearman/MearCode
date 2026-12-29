import * as Context from "effect/Context";

import packageJson from "../../package.json" with { type: "json" };

declare const __T3CODE_SOURCE_REVISION__: string | undefined;

/**
 * Names the build that reads the stored records. Another one can read the same row differently,
 * also one of the same version made from other source. A server run from source has no revision.
 */
export const ReadingBuild = Context.Reference<string>("t3/persistence/ReadingBuild", {
  defaultValue: () =>
    typeof __T3CODE_SOURCE_REVISION__ === "undefined" || __T3CODE_SOURCE_REVISION__ === ""
      ? packageJson.version
      : `${packageJson.version}+${__T3CODE_SOURCE_REVISION__}`,
});
