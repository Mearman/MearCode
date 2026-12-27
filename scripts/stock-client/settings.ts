/** The optional features that are server settings, as the settings of one server. */
import { ABSENT, FEATURES, type Feature } from "../stock-decode/features.ts";

export interface FeatureSetting {
  readonly path: ReadonlyArray<string>;
  readonly value: unknown;
}

const PREFIX = "settings.";

/** A record that the server's own migration has run. The server sets it at startup. */
const SET_BY_SERVER = "settings.providerDisplayNamesMigrated";

/**
 * Every setting among `features` that a person can switch, with the value that turns it on or off. A new one needs an entry there before `stock:check` passes, so it cannot be left out here. Capabilities and server flags are not here: a build either has one or it does not.
 */
export function featureSettings(
  state: "on" | "off",
  features: Readonly<Record<string, Feature>> = FEATURES,
): ReadonlyArray<FeatureSetting> {
  return Object.entries(features).flatMap(([name, feature]) => {
    if (!name.startsWith(PREFIX) || name === SET_BY_SERVER) return [];
    const value = state === "off" ? feature.off : feature.on.at(-1);
    if (value === ABSENT) throw new Error(`${name} is a setting, so it needs a value when off.`);
    return [{ path: name.slice(PREFIX.length).split("."), value }];
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One settings object that holds every value at its path. */
export function nested(settings: ReadonlyArray<FeatureSetting>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const { path, value } of settings) {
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

export function valueAt(settings: unknown, path: ReadonlyArray<string>): unknown {
  return path.reduce<unknown>((place, key) => (isRecord(place) ? place[key] : undefined), settings);
}
