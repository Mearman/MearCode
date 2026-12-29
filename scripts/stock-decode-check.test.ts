import { ForwardCompatibleArray, ForwardCompatibleOptional } from "@t3tools/contracts/baseSchemas";
import * as PeerLink from "@t3tools/contracts/peerLink";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { describe, expect, it } from "vite-plus/test";

import type { Side } from "./stock-decode/check.ts";
import { featureCases, sweep } from "./stock-decode/compare.ts";
import { ABSENT, coverageProblems, FEATURES, type Feature } from "./stock-decode/features.ts";
import { featureNames } from "./stock-decode/names.ts";
import { variants } from "./stock-decode/variants.ts";

// The pinned release needs the network, so these stand in for it with schemas of their own.
const side = (root: Schema.Top): Side => ({ Schema, root });

describe("closed literals", () => {
  const released = side(PeerLink.PeerLinkSummary);

  it("fails when a value is added to one", () => {
    const widened = Schema.Struct({
      ...PeerLink.PeerLinkSummary.fields,
      status: Schema.Literals([...PeerLink.PeerLinkStatus.literals, "degraded"]),
    });

    const problems = sweep("peer link list", side(widened), released, []);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('"degraded"');
  });

  it("passes for the definitions the release has, and for a field it does not know", () => {
    const extended = Schema.Struct({
      ...PeerLink.PeerLinkSummary.fields,
      color: Schema.optionalKey(Schema.String),
    });

    expect(sweep("peer link list", side(extended), released, [])).toEqual([]);
  });

  it("fails when the release silently drops an entry this build sends", () => {
    const listed = (values: ReadonlyArray<string>) =>
      side(Schema.Struct({ editors: ForwardCompatibleArray(Schema.Literals(values)) }));

    const problems = sweep("config", listed(["a", "b"]), listed(["a"]), []);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("$.editors: 1 entries were written and 0 read");
  });

  it("fails when the release silently drops a field's new value", () => {
    const chosen = (values: ReadonlyArray<string>) =>
      side(Schema.Struct({ editor: ForwardCompatibleOptional(Schema.Literals(values)) }));

    const problems = sweep("config", chosen(["a", "b"]), chosen(["a"]), []);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("$.editor: written here and dropped on reading");
  });

  it("fails on an exception that no longer matches anything", () => {
    const stale = {
      kind: "never-sent" as const,
      root: "peer link list",
      matches: () => true,
      reason: "gone",
    };

    expect(sweep("peer link list", released, released, [stale])).toEqual([
      "peer link list: an exception matches no failing message: gone",
    ]);
  });

  it("keeps dependent fields together when a literal requires both", () => {
    const schema = Schema.Struct({
      owner: Schema.Literals(["proxy", "instance"]),
      project: Schema.optionalKey(Schema.String),
      enabled: Schema.Boolean,
    }).check(
      Schema.makeFilter(
        (value) =>
          !value.enabled ||
          (value.owner === "instance" && value.project !== undefined) ||
          "An enabled instance needs a project.",
      ),
    );

    const values = variants(SchemaAST.toType(schema.ast));

    expect(values.every(Schema.is(schema))).toBe(true);
    expect(values).toContainEqual(
      expect.objectContaining({ enabled: true, owner: "instance", project: expect.any(String) }),
    );
    expect(values).toContainEqual(expect.objectContaining({ enabled: false, owner: "proxy" }));
  });

  it("uses every literal and union member", () => {
    const schema = Schema.Struct({
      first: Schema.Literals(["a", "b", "c"]),
      second: Schema.optionalKey(Schema.Union([Schema.Null, Schema.Boolean])),
    });

    const values = variants(SchemaAST.toType(schema.ast)) as Array<Record<string, unknown>>;

    expect(new Set(values.map((value) => value.first))).toEqual(new Set(["a", "b", "c"]));
    expect(new Set(values.map((value) => value.second))).toEqual(
      new Set([null, true, false, undefined]),
    );
  });
});

describe("optional features", () => {
  it("has cases for every feature the contracts define", () => {
    expect(coverageProblems(featureNames())).toEqual([]);
  });

  const defined = (parts: Partial<Record<"capabilities" | "config" | "settings", Schema.Top>>) =>
    featureNames({
      capabilities: Schema.Struct({}),
      featureFlags: Schema.Struct({}),
      config: Schema.Struct({}),
      settings: Schema.Struct({}),
      ...parts,
    });

  it("fails for a new capability, optional config field or setting with no decision", () => {
    const names = defined({
      capabilities: Schema.Struct({ teleport: Schema.optionalKey(Schema.Boolean) }),
      config: Schema.Struct({ blockedPaths: Schema.optionalKey(Schema.Array(Schema.String)) }),
      settings: Schema.Struct({ relay: Schema.Struct({ mode: Schema.Literals(["off", "on"]) }) }),
    });

    expect(coverageProblems(names, {}, []).map((problem) => problem.split(" ")[0])).toEqual([
      "capabilities.teleport",
      "config.blockedPaths",
      "settings.relay.mode",
    ]);
  });

  it("fails for an entry whose feature is gone, or that is listed twice", () => {
    const entry = FEATURES["capabilities.triage"]!;

    expect(coverageProblems([], { "capabilities.gone": entry }, ["settings.gone"])).toEqual([
      "capabilities.gone is listed but the contracts no longer define it.",
      "settings.gone is listed but the contracts no longer define it.",
    ]);
    expect(coverageProblems(["a"], { a: entry }, ["a"])).toEqual([
      "a is listed both as a feature and as no feature.",
    ]);
  });

  const released = side(Schema.Struct({ mode: Schema.optionalKey(Schema.Literal("old")) }));
  const cases = (ours: Side, feature: Feature) =>
    featureCases({}, { "config.mode": feature }, [
      { root: "config", ours, theirs: released, part: (config) => config },
    ]);

  it("fails when a feature that is on sends a value the release rejects", () => {
    const ours = side(Schema.Struct({ mode: Schema.optionalKey(Schema.Literals(["old", "new"])) }));

    const problems = cases(ours, { off: ABSENT, on: ["new"] });

    expect(problems.join("\n")).toContain('config.mode on ("new"), config:');
  });

  it("fails when a feature's cases change no message", () => {
    const ours = side(Schema.Struct({ other: Schema.optionalKey(Schema.String) }));

    expect(cases(ours, { off: ABSENT, on: ["old"] })).toEqual([
      "config.mode on changes no message, so its cases test nothing.",
    ]);
  });
});
