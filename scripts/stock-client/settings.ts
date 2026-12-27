/** The optional features that a server can be started with or without, as one server's options. */
import type { ServerFeatureFlags } from "@t3tools/contracts/server";

import { configPath } from "../stock-decode/compare.ts";
import { FEATURES, type Feature } from "../stock-decode/features.ts";

/** A value the server must report, at its place in the server config. */
export interface FeatureValue {
  readonly path: ReadonlyArray<string>;
  readonly value: unknown;
}

export interface FeatureRun {
  readonly name: string;
  readonly settings: Record<string, unknown>;
  /** `T3CODE_FEATURE_FLAGS`. */
  readonly featureFlags: string;
  readonly reported: ReadonlyArray<FeatureValue>;
}

interface Switched {
  readonly name: string;
  readonly feature: Feature;
  /** Its name in `T3CODE_FEATURE_FLAGS`, if it is a server flag. */
  readonly flag: string | undefined;
}

/** The name in `T3CODE_FEATURE_FLAGS` of each flag that the server reports. */
const FLAG_NAMES: Readonly<Record<string, string>> = {
  secretProviders: "secret_providers",
} satisfies Record<keyof ServerFeatureFlags, string>;

/** A record that the server's own migration has run. The server sets it at startup. */
const SET_BY_SERVER = "settings.providerDisplayNamesMigrated";

/**
 * The runs that give every setting and server flag among `features` its value for off, or each of its values for on. There are as many runs as the feature with the most values needs, and one with fewer keeps its last.
 *
 * A new feature needs an entry in `features` before `stock:check` passes, so none can be left out here. Capabilities and config fields are not switched: this build advertises them, or leaves them out, whatever its options. Some depend on how the server was launched, such as `serverSelfUpdate`, `serverUpdateStaging` and `desktopAppUpdate`, which need the service launcher or the desktop app, so no run has them.
 */
export function featureRuns(
  state: "on" | "off",
  features: Readonly<Record<string, Feature>> = FEATURES,
): ReadonlyArray<FeatureRun> {
  const switched = Object.entries(features).flatMap(([name, feature]): ReadonlyArray<Switched> => {
    const [source, key] = name.split(".");
    if (source === "settings") {
      return name === SET_BY_SERVER ? [] : [{ name, feature, flag: undefined }];
    }
    if (source !== "featureFlags") return [];
    const flag = key === undefined ? undefined : FLAG_NAMES[key];
    if (flag === undefined) {
      throw new Error(`${name} needs its T3CODE_FEATURE_FLAGS name in FLAG_NAMES.`);
    }
    // The config always reports a flag, also one that is off.
    return [{ name, feature: { off: false, on: feature.on }, flag }];
  });
  const count = state === "off" ? 1 : Math.max(...switched.map(({ feature }) => feature.on.length));
  return Array.from({ length: count }, (_, index) => {
    const values = switched.map(({ name, feature, flag }) => ({
      path: configPath(name),
      value: state === "off" ? feature.off : (feature.on[index] ?? feature.on.at(-1)),
      flag,
    }));
    const settings = nested(values.filter(({ flag }) => flag === undefined)).settings;
    return {
      name: count === 1 ? state : `${state}-${index + 1}`,
      settings: isRecord(settings) ? settings : {},
      featureFlags: values
        .flatMap(({ flag, value }) => (flag === undefined ? [] : [`${flag}=${String(value)}`]))
        .join(","),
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
