/** The optional features that a server can be started with or without, as one server's options. */
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Struct from "effect/Struct";

import { configPath } from "../stock-decode/compare.ts";
import { FEATURES, type Feature } from "../stock-decode/features.ts";

/** A value the server must report, at its place in the server config. */
export interface FeatureValue {
  readonly path: ReadonlyArray<string>;
  readonly value: unknown;
}

export interface FeatureRun {
  readonly name: string;
  /** What a MearCode client keeps on its device; none leaves its defaults. */
  readonly clientSettings: Record<string, unknown>;
  readonly settings: Record<string, unknown>;
  /** `T3CODE_FEATURE_FLAGS`. */
  readonly featureFlags: string;
  readonly reported: ReadonlyArray<FeatureValue>;
}

interface Switched {
  readonly name: string;
  readonly feature: Feature;
}

/** The optional features that a device switches on for itself. */
const CLIENT_SETTINGS_ON = { saveThreadsAhead: true, lowDataMode: "on" };

/** What turns each server flag on in `T3CODE_FEATURE_FLAGS`. Leaving it out turns it off. */
const FLAGS_ON = {
  secretProviders: "secret_providers",
  homeWidgets: "home_widgets",
  // No GitHub app has this ID. The server sends it only to sign in or to renew a sign-in.
  githubAppClientId: "github_app_client_id=stock-client-check",
} satisfies Record<keyof FeatureFlags.FeatureFlagValues, string>;

/**
 * The server's flags that `list` leaves at their default, by the server's own parser. A flag that is missing from `FLAGS_ON`, or named wrongly there, is one of them. The server's config does not report every flag, so reading it back cannot show this.
 */
export const flagsLeftOff = Effect.fn("flagsLeftOff")(function* (list: string) {
  const defaults = yield* FeatureFlags.resolve("");
  const values = yield* FeatureFlags.resolve(list);
  return Struct.keys(values).filter((key) => Equal.equals(values[key], defaults[key]));
});

/** A record that the server's own migration has run. The server sets it at startup. */
const SET_BY_SERVER = "settings.providerDisplayNamesMigrated";

/**
 * The runs that give every setting among `features` its value for off, or each of its values for on, and turn every server flag off or on. There are as many runs as the feature with the most values needs, and one with fewer keeps its last.
 *
 * A new setting needs an entry in `features` before `stock:check` passes, and `flagsLeftOff` finds a new flag, so none can be left out here. Capabilities and config fields are not switched: this build advertises them, or leaves them out, whatever its options. Some depend on how the server was launched, such as `serverSelfUpdate`, `serverUpdateStaging` and `desktopAppUpdate`, which need the service launcher or the desktop app, so no run has them.
 */
export function featureRuns(
  state: "on" | "off",
  features: Readonly<Record<string, Feature>> = FEATURES,
): ReadonlyArray<FeatureRun> {
  const switched = Object.entries(features).flatMap(([name, feature]): ReadonlyArray<Switched> => {
    const [source, key] = name.split(".");
    if (source === "settings") {
      return name === SET_BY_SERVER ? [] : [{ name, feature }];
    }
    if (source !== "featureFlags") return [];
    if (key === undefined || !Object.hasOwn(FLAGS_ON, key)) {
      throw new Error(`${name} needs an entry in FLAGS_ON.`);
    }
    // The config reports such a flag also when it is off.
    return [{ name, feature: { off: false, on: feature.on } }];
  });
  const count = state === "off" ? 1 : Math.max(...switched.map(({ feature }) => feature.on.length));
  return Array.from({ length: count }, (_, index) => {
    const values = switched.map(({ name, feature }) => ({
      path: configPath(name),
      value: state === "off" ? feature.off : (feature.on[index] ?? feature.on.at(-1)),
    }));
    const settings = nested(values).settings;
    return {
      name: count === 1 ? state : `${state}-${index + 1}`,
      clientSettings: state === "off" ? {} : CLIENT_SETTINGS_ON,
      settings: isRecord(settings) ? settings : {},
      featureFlags: state === "off" ? "" : Object.values(FLAGS_ON).join(","),
      reported: values,
    };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One object that holds every value at its path. */
function nested(values: ReadonlyArray<FeatureValue>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const { path, value } of values) {
    let place = root;
    for (const key of path.slice(0, -1)) {
      const existing = place[key];
      const next = isRecord(existing) ? existing : {};
      place[key] = next;
      place = next;
    }
    place[path.at(-1)!] = value;
  }
  return root;
}

export function valueAt(config: unknown, path: ReadonlyArray<string>): unknown {
  return path.reduce<unknown>((place, key) => (isRecord(place) ? place[key] : undefined), config);
}
