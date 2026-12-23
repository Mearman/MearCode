// oxlint-disable effecttsgo/node-builtin-import -- Reads the committed locale catalogues from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { renameProduct } from "@t3tools/shared/productName";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { loadGtHashSource } from "../../../../scripts/lib/gt-hash.ts";
import {
  CATALOG_DATA_FORMATS,
  renameCatalog,
  type HashSource,
} from "../../../../scripts/lib/product-name-transform.ts";

const DIRECTORY = NodePath.join(import.meta.dirname, "translations");
const LOCALES = NodeFS.readdirSync(DIRECTORY)
  .filter((file) => file.endsWith(".json") && file !== "en.json")
  .map((file) => file.slice(0, -".json".length));
const read = (locale: string) =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(DIRECTORY, `${locale}.json`), "utf8")) as Record<
    string,
    string | ReadonlyArray<unknown>
  >;

let hashSource: HashSource;
beforeAll(async () => {
  hashSource = await loadGtHashSource(import.meta.url);
});

// Every string in an entry, renamed as the build renames it: product name, command and data names.
const renamedEntry = (value: unknown): string =>
  JSON.stringify(value, (_key, part: unknown) =>
    typeof part === "string" ? renameProduct(part, "MearCode") : part,
  );
const namesUpstream = (value: unknown) => renamedEntry(value) !== JSON.stringify(value);

describe("renaming the product in the locale catalogues, with GT's own hash", () => {
  it("reproduces the committed key of every English entry that names the product", () => {
    const english = read("en");
    const unreproduced = Object.entries(english).filter(
      ([key, source]) =>
        namesUpstream(source) &&
        !CATALOG_DATA_FORMATS.some((dataFormat) => hashSource({ source, dataFormat }) === key),
    );
    expect(unreproduced.map(([key]) => key)).toEqual([]);
  });

  it.each(LOCALES)(
    "keeps every %s translation, each under the key of its renamed source",
    (locale) => {
      const english = read("en");
      const translated = read(locale);
      const renamed = renameCatalog({ english, translated, name: "MearCode", hashSource });
      // Nothing is dropped, and no two entries collapse onto one key.
      expect(Object.keys(renamed)).toHaveLength(Object.keys(translated).length);
      for (const [key, source] of Object.entries(english)) {
        if (!namesUpstream(source) || translated[key] === undefined) continue;
        const renamedSource = JSON.parse(renamedEntry(source)) as string | ReadonlyArray<unknown>;
        const dataFormat = CATALOG_DATA_FORMATS.find(
          (format) => hashSource({ source, dataFormat: format }) === key,
        )!;
        const renamedKey = hashSource({ source: renamedSource, dataFormat });
        expect(
          renamed[renamedKey],
          `${locale}: ${JSON.stringify(source).slice(0, 60)}`,
        ).toBeDefined();
        expect(namesUpstream(renamed[renamedKey])).toBe(false);
      }
    },
  );
});
