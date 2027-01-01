/** The two passes of the check, over one root each. */
import * as SchemaAST from "effect/SchemaAST";

import { encode, read, type Side } from "./check.ts";
import type { Exception } from "./exceptions.ts";
import { ABSENT, type Feature } from "./features.ts";
import { variants } from "./variants.ts";

/**
 * Writes a value for every literal and union member this build can send and asks the other side to
 * read each. It must accept the message and keep what this build reads in it: a forward-compatible
 * field or list that drops a new value fails too. A field the other side never reads is new to it,
 * and no failure.
 */
export function sweep(
  root: string,
  ours: Side,
  theirs: Side,
  exceptions: ReadonlyArray<Exception>,
): string[] {
  const applicable = exceptions.filter((exception) => exception.root === root);
  const used = new Set<Exception>();
  const problems = new Set<string>();
  const report = (value: unknown, problem: string) => {
    const exception = applicable.find((candidate) => candidate.matches(value, problem));
    if (exception) used.add(exception);
    else problems.add(`${root}: ${problem}\n  for ${JSON.stringify(value)?.slice(0, 600)}`);
  };
  const kept = new Set<string>();
  const missing = new Map<string, unknown>();
  for (const value of variants(SchemaAST.toType(ours.root.ast))) {
    try {
      const result = read(ours, theirs, encode(ours, value));
      if (result.rejected !== undefined) report(value, result.rejected);
      for (const change of result.changed) report(value, change);
      for (const field of result.kept) kept.add(field);
      for (const field of result.missing) missing.set(field, value);
    } catch (error) {
      report(value, `This build cannot encode its own value: ${String(error)}`);
    }
  }
  for (const [field, value] of missing) {
    if (kept.has(field)) report(value, `${field}: written here and dropped on reading`);
  }
  for (const exception of applicable) {
    if (!used.has(exception)) {
      problems.add(`${root}: an exception matches no failing message: ${exception.reason}`);
    }
  }
  return [...problems];
}

/** Sets or, for `ABSENT`, leaves out the value at a dotted path, without touching the input. */
export function withValue(
  target: Readonly<Record<string, unknown>>,
  path: ReadonlyArray<string>,
  value: unknown,
): Record<string, unknown> {
  const [key, ...rest] = path as [string, ...string[]];
  const result = { ...target };
  if (rest.length > 0) {
    result[key] = withValue((target[key] ?? {}) as Record<string, unknown>, rest, value);
  } else if (value === ABSENT) {
    delete result[key];
  } else {
    result[key] = value;
  }
  return result;
}

/** Where a feature lives in the server config. */
export function configPath(name: string): string[] {
  const [source, ...rest] = name.split(".") as [string, ...string[]];
  switch (source) {
    case "capabilities":
      return ["environment", "capabilities", ...rest];
    case "featureFlags":
    case "settings":
      return [source, ...rest];
    case "config":
      return rest;
    default:
      throw new Error(`Unknown feature source in ${name}.`);
  }
}

export interface Message {
  readonly root: string;
  readonly ours: Side;
  readonly theirs: Side;
  /** The part of the server config this message carries. */
  readonly part: (config: Record<string, unknown>) => unknown;
}

/**
 * Encodes each message with every feature off, then with each feature on by itself. With all off,
 * the other side must read every shared field as written; with one on, it must still read the
 * message the same way, and the message must have changed.
 */
export function featureCases(
  base: Readonly<Record<string, unknown>>,
  features: Readonly<Record<string, Feature>>,
  messages: ReadonlyArray<Message>,
): string[] {
  const allOff = Object.entries(features).reduce<Record<string, unknown>>(
    (config, [name, feature]) => withValue(config, configPath(name), feature.off),
    { ...base },
  );
  const problems: string[] = [];
  const written = new Set<string>();
  // A fault of the base config shows in every case, so it is reported for the first only.
  const seen = new Set<string>();
  const check = (label: string, config: Record<string, unknown>) =>
    messages.map(({ root, ours, theirs, part }) => {
      const json = encode(ours, part(config));
      const { rejected, changed } = read(ours, theirs, json);
      for (const problem of rejected === undefined ? changed : [rejected]) {
        if (!seen.has(`${root}: ${problem}`)) problems.push(`${label}, ${root}: ${problem}`);
        seen.add(`${root}: ${problem}`);
      }
      return JSON.stringify(json);
    });

  const off = check("all features off", allOff);
  for (const [name, feature] of Object.entries(features)) {
    for (const value of feature.on) {
      const on = check(
        `${name} on (${JSON.stringify(value)})`,
        withValue(allOff, configPath(name), value),
      );
      if (on.some((json, index) => json !== off[index])) written.add(name);
    }
    if (!written.has(name)) {
      problems.push(`${name} on changes no message, so its cases test nothing.`);
    }
  }
  return problems;
}
