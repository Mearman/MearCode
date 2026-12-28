import {
  DisabledSkillsProjectOverride,
  McpServerName,
  McpServerProjectOverrides,
} from "@t3tools/contracts/agentTools";
import { ProjectId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  EnvironmentMachineKind,
  ThreadEnvMode,
  WorktreeSubmodules,
} from "@t3tools/contracts/environment";
import {
  isProviderDriverKind,
  ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import {
  keepUnknownOverrideKeys,
  ProjectSettingsOverrides,
  ResponseStreamingMode,
  ServerSettings,
} from "@t3tools/contracts/settings";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import { UsageModelFilter } from "@t3tools/contracts/usage";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type * as SchemaAST from "effect/SchemaAST";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { isRawNumber, withPlainNumbers } from "./settingsFileJson.ts";
import {
  keepsSecretAddress,
  PROVIDER_SECRET_SHAPES,
  type SecretFieldShapes,
  SOURCE_CONTROL_SECRET_SHAPES,
} from "./settingsSecrets.ts";
import { isReadableHostField } from "./sourceControl/sourceControlHostSecrets.ts";

type EntryPath = ReadonlyArray<string | number>;

/** A setting, or one member of a map or list, that does not decode, with its value as the file has it. */
export interface SkippedEntry {
  readonly path: EntryPath;
  readonly raw: unknown;
}

/** A value that is not in use, but belongs in `target`: that entry is skipped, or has another spelling of the same key. */
export interface WaitingEntry extends SkippedEntry {
  readonly target: EntryPath;
}

// Accept retired token delivery only on load so one old value cannot reset all settings.
const PersistedResponseStreamingMode = Schema.Union([
  ResponseStreamingMode,
  Schema.Literal("token"),
]).pipe(
  Schema.decodeTo(
    ResponseStreamingMode,
    SchemaTransformation.transform({
      decode: (mode) => (mode === "token" ? "paragraph" : mode),
      encode: (mode) => mode,
    }),
  ),
);

/**
 * The project overrides as the file holds them. The wire schema silently drops what it cannot read
 * in some fields; here they fail, so the file's reader can skip, name and keep the entry.
 */
const PersistedProjectOverrides = Schema.Struct({
  ...ProjectSettingsOverrides.fields,
  responseStreamingMode: Schema.optionalKey(PersistedResponseStreamingMode),
  worktreeSubmodules: Schema.optionalKey(WorktreeSubmodules),
  mcpServers: Schema.optionalKey(McpServerProjectOverrides),
  disabledSkills: Schema.optionalKey(DisabledSkillsProjectOverride),
});

/** The settings file. As strict as `PersistedProjectOverrides`, for the same reason. */
export const PersistedServerSettings = Schema.Struct({
  ...ServerSettings.fields,
  responseStreamingMode: PersistedResponseStreamingMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("paragraph" as const)),
  ),
  hiddenThreadTags: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  environmentIcon: Schema.NullOr(EnvironmentMachineKind).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  defaultThreadEnvMode: Schema.NullOr(ThreadEnvMode).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  worktreeSubmodules: Schema.NullOr(WorktreeSubmodules).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  usageModelFilter: Schema.optionalKey(UsageModelFilter),
  disabledSkills: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  projectSettingsOverrides: Schema.Record(
    ProjectId,
    keepUnknownOverrideKeys(PersistedProjectOverrides),
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});

const PROJECTS = "projectSettingsOverrides";
/** Only in the file: by project, the old settings that wait for its overrides to be corrected. */
export const WAITING_PROJECT_SETTINGS = "projectSettingsWaiting";
/** Only in the file: by instance id, what the `providers` migration still has to do for a skipped instance. */
const WAITING_PROVIDERS = "providerSettingsWaiting";

const readDriver = Schema.decodeUnknownOption(ProviderDriverKind);

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  Predicate.isObject(value) && !Array.isArray(value) && !isRawNumber(value);

const getPath = (tree: unknown, path: EntryPath): unknown =>
  path.reduce<unknown>(
    (node, key) =>
      Array.isArray(node)
        ? node[Number(key)]
        : isPlainRecord(node) && Object.hasOwn(node, key)
          ? node[key]
          : undefined,
    tree,
  );

const isIn = (tree: unknown, path: EntryPath) => getPath(tree, path) !== undefined;

/** Sets `path` below nested records, or removes it for `undefined`. */
function setPath(tree: unknown, path: EntryPath, value: unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return value;
  const entries = new Map(Object.entries(isPlainRecord(tree) ? tree : {}));
  const next = setPath(entries.get(String(key)), rest, value);
  if (next === undefined) entries.delete(String(key));
  else entries.set(String(key), next);
  return Object.fromEntries(entries);
}

const isMap = (ast: SchemaAST.AST): boolean =>
  ast._tag === "Union"
    ? ast.types.some(isMap)
    : ast._tag === "Objects" &&
      ast.indexSignatures.length > 0 &&
      ast.propertySignatures.length === 0;

type KeyReader = (key: string) => string;

const keyParameter = (ast: SchemaAST.AST): SchemaAST.AST | undefined =>
  ast._tag === "Union"
    ? ast.types.map(keyParameter).find((parameter) => parameter !== undefined)
    : ast._tag === "Objects"
      ? ast.indexSignatures[0]?.parameter
      : undefined;

/** The settings that are maps, and how each reads its keys: many trim them. A key it cannot read stays as it is. */
const mapKeys = (fields: Schema.Struct.Fields): ReadonlyMap<string, KeyReader> =>
  new Map(
    Object.entries(fields).flatMap(([setting, field]) => {
      if (!isMap(Schema.toEncoded(field).ast)) return [];
      const parameter = keyParameter(field.ast) ?? Schema.String.ast;
      const read = Schema.decodeUnknownOption(Schema.make<Schema.Codec<unknown>>(parameter));
      return [[setting, (key: string) => String(Option.getOrElse(read(key), () => key))]];
    }),
  );
const SETTING_KEYS = mapKeys(PersistedServerSettings.fields);
const PROJECT_SETTING_KEYS = mapKeys(PersistedProjectOverrides.fields);
/** Each speech service's key stands alone too, though the setting is not a map. */
const SETTING_MAPS = new Set([...SETTING_KEYS.keys(), "cloudSpeechCredentials"]);
const PROJECT_SETTING_MAPS = new Set(PROJECT_SETTING_KEYS.keys());

/** The maps that held project settings before `projectSettingsOverrides`, and the key each has there. */
const OLD_PROJECT_MAPS: ReadonlyMap<unknown, keyof ProjectSettingsOverrides> = new Map([
  ["projectAgentBrowserAccessOverrides", "enableAgentBrowserAccess"],
  ["projectAutoPullOverrides", "defaultAutoPull"],
  ["projectScriptOverrides", "defaultProjectScripts"],
] as const);

/** Whether there is no value anywhere in `raw` that a save could lose. */
const holdsNothing = (raw: unknown): boolean =>
  raw === null ||
  raw === "" ||
  (Array.isArray(raw)
    ? raw.every(holdsNothing)
    : isPlainRecord(raw) && Object.values(raw).every(holdsNothing));

/** The secret fields of a provider's `config` that hold neither text nor a reference, so the server cannot keep them. */
const unreadableSecrets = (
  config: unknown,
  shapes: SecretFieldShapes = new Map(),
): ReadonlyArray<string> =>
  [...shapes.keys()].filter((field) => {
    const value = getPath(config, [field]) ?? null;
    return typeof value !== "string" && !isSecretReference(value) && !holdsNothing(value);
  });

/**
 * Where a secret has a type the server cannot keep, in the providers, whose schema leaves their
 * config to the driver. It has to be skipped here: storing the secrets would erase it.
 */
export function unreadableSecretPaths(file: unknown): ReadonlyArray<EntryPath> {
  const instances = getPath(file, ["providerInstances"]);
  return Object.entries(isPlainRecord(instances) ? instances : {}).flatMap(([id, instance]) => {
    const driver = Option.getOrUndefined(readDriver(getPath(instance, ["driver"])));
    const shapes = driver === undefined ? undefined : PROVIDER_SECRET_SHAPES.get(driver);
    return unreadableSecrets(getPath(instance, ["config"]), shapes).map((field) => [
      "providerInstances",
      id,
      "config",
      field,
    ]);
  });
}

const HOSTS = "sourceControlHosts";

/**
 * Takes the secrets that cannot be read out of the settings of a source control host, each alone:
 * with one left in, none of the settings are read, and a host the user turned off is on again.
 * Two spellings of one server host share one stored secret, so if they disagree neither is used.
 */
function splitHostSecrets(
  kind: string,
  settings: Readonly<Record<string, unknown>>,
): {
  readonly settings: Readonly<Record<string, unknown>>;
  /** With paths as if `settings` were in `sourceControlHosts`. */
  readonly unread: ReadonlyArray<SkippedEntry | WaitingEntry>;
} {
  let next: unknown = settings;
  const unread: Array<SkippedEntry | WaitingEntry> = [];
  for (const [field, shape] of SOURCE_CONTROL_SECRET_SHAPES.get(kind) ?? []) {
    const value = getPath(settings, [field]);
    if (value === undefined) continue;
    const path = [HOSTS, kind, field];
    const isReference = isIn(value, ["provider"]) && isIn(value, ["reference"]);
    if (shape === "value" || !isPlainRecord(value) || isReference) {
      if (isReadableHostField(kind, field, value)) continue;
      next = setPath(next, [field], undefined);
      if (!holdsNothing(value)) unread.push({ path, raw: value });
      continue;
    }
    const held = Object.entries(value).filter(([, raw]) => !holdsNothing(raw));
    const readable: Record<string, unknown> = {};
    for (const [host, spellings] of Map.groupBy(held, ([key]) => key.trim().toLowerCase())) {
      const [first, ...others] = spellings.map(([, raw]) => raw);
      if (others.some((other) => !Equal.equals(first, other))) {
        for (const [key, raw] of spellings) {
          const target = key === host ? {} : { target: [...path, host] };
          unread.push({ path: [...path, key], raw, ...target });
        }
      } else if (isReadableHostField(kind, field, { [host]: first })) {
        readable[host] = first;
      } else {
        unread.push({ path: [...path, host], raw: first });
      }
    }
    next = setPath(next, [field], readable);
  }
  return { settings: isPlainRecord(next) ? next : {}, unread };
}

function splitAllHostSecrets(file: unknown): {
  readonly file: unknown;
  readonly unread: ReadonlyArray<SkippedEntry | WaitingEntry>;
} {
  const hosts = getPath(file, [HOSTS]);
  const unread: Array<SkippedEntry | WaitingEntry> = [];
  let next = file;
  for (const [kind, settings] of Object.entries(isPlainRecord(hosts) ? hosts : {})) {
    if (!isPlainRecord(settings)) continue;
    const split = splitHostSecrets(kind, settings);
    next = setPath(next, [HOSTS, kind], split.settings);
    unread.push(...split.unread);
  }
  return { file: next, unread };
}

/** The setting, map member or list item of `file` an issue at `path` is in. */
function entryAt(file: unknown, path: EntryPath): EntryPath | undefined {
  const inProject = path[0] === PROJECTS;
  // Without the project overrides as a whole, no project's restrictions are known.
  if (inProject && (path.length < 2 || !isPlainRecord(getPath(file, [PROJECTS])))) return undefined;
  const setting =
    inProject && isPlainRecord(getPath(file, path.slice(0, 2)))
      ? path.slice(0, 3)
      : path.slice(0, inProject ? 2 : 1);
  const value = getPath(file, setting);
  // Without the whole map its restrictions are unknown, so there is nothing safe to assume.
  const isRestrictionMap = inProject
    ? setting.length === 3 && setting[2] === "providerInstances"
    : OLD_PROJECT_MAPS.has(setting[0]);
  if (isRestrictionMap && !isPlainRecord(value)) return undefined;
  if (setting.length === 0 || value === undefined) return undefined;
  const hasMembers =
    Array.isArray(value) ||
    (isPlainRecord(value) &&
      (inProject ? PROJECT_SETTING_MAPS : SETTING_MAPS).has(String(setting.at(-1))));
  const member = path.slice(0, setting.length + 1);
  return hasMembers && getPath(value, member.slice(setting.length)) !== undefined
    ? member
    : setting;
}

/**
 * Spells every map key as the schema reads it, so an entry, what it reads as and its place in a
 * save have one path. Of two spellings of one key the exact one is used, and the other is `aside`.
 */
function withReadKeys(original: unknown): {
  readonly file: unknown;
  readonly aside: ReadonlyArray<WaitingEntry>;
} {
  const aside: Array<WaitingEntry> = [];
  const respell = (tree: unknown, path: EntryPath, readKey: KeyReader): unknown => {
    const map = getPath(tree, path);
    if (!isPlainRecord(map)) return tree;
    const keys = Object.keys(map);
    if (keys.every((key) => readKey(key) === key)) return tree;
    const taken = new Set(keys.filter((key) => readKey(key) === key));
    const next = Object.entries(map).flatMap(([key, raw]) => {
      const read = readKey(key);
      if (read !== key && taken.has(read)) {
        // An old map is only read to fill in what a project lacks, so its other spelling is not needed.
        if (!OLD_PROJECT_MAPS.has(path[0])) {
          aside.push({ path: [...path, key], raw, target: [...path, read] });
        }
        return [];
      }
      taken.add(read);
      return [[read, raw] as const];
    });
    return setPath(tree, path, Object.fromEntries(next));
  };
  let file = original;
  for (const [setting, readKey] of SETTING_KEYS) file = respell(file, [setting], readKey);
  const projects = getPath(file, [PROJECTS]);
  for (const project of isPlainRecord(projects) ? Object.keys(projects) : []) {
    for (const [setting, readKey] of PROJECT_SETTING_KEYS) {
      file = respell(file, [PROJECTS, project, setting], readKey);
    }
  }
  return { file, aside };
}

const isMcpServerName = Schema.is(McpServerName);

/** What an entry reads as when its absence would inherit or default to something less strict. */
function standInFor(
  path: EntryPath,
  raw: unknown,
  restrictive: Readonly<Record<string, unknown>>,
  file: unknown,
) {
  const [setting, id, projectSetting, member] = path;
  if (path.length === 1) return restrictive[String(setting)];
  if (setting === "providerInstances") {
    const driver = Option.getOrElse(readDriver(getPath(raw, ["driver"])), () => id);
    return { driver, enabled: false };
  }
  if (setting !== PROJECTS) return undefined;
  if (member !== undefined) {
    if (projectSetting === "disabledSkills") return true;
    return projectSetting === "providerInstances" || projectSetting === "mcpServers"
      ? { enabled: false }
      : undefined;
  }
  if (projectSetting === "mcpServers") {
    const inherited = getPath(file, ["mcpServers"]);
    return Object.fromEntries(
      (isPlainRecord(inherited) ? Object.keys(inherited) : [])
        .filter(isMcpServerName)
        .map((name) => [name, { enabled: false }]),
    );
  }
  return projectSetting === undefined
    ? Object.fromEntries(
        Object.keys(ProjectSettingsOverrides.fields).flatMap((key) =>
          key in restrictive ? [[key, restrictive[key]]] : [],
        ),
      )
    : restrictive[String(projectSetting)];
}

const UNSEEN = /[\p{C}\p{Z}\s\p{Default_Ignorable_Code_Point}]/u;
/** All but the plain space, which quotes show well enough. */
const UNSEEN_IN_QUOTES = /(?! )[\p{C}\p{Z}\s\p{Default_Ignorable_Code_Point}]/gu;
const escapeUnits = (character: string) =>
  character
    .split("")
    .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .join("");

/** The path as users read it. A key that is empty or holds what nobody can see is quoted as in JSON. */
export const entryName = (path: EntryPath) =>
  path
    .map((key) =>
      typeof key === "string" && (key === "" || UNSEEN.test(key))
        ? JSON.stringify(key).replace(UNSEEN_IN_QUOTES, escapeUnits)
        : key,
    )
    .join(".");

const isListItem = (path: EntryPath) => typeof path.at(-1) === "number";
const isWithin = (path: EntryPath, parent: EntryPath) =>
  path.length > parent.length && parent.every((key, index) => key === path[index]);
const pathKey = (path: EntryPath) => JSON.stringify(path);
const isAtOrWithin = (path: EntryPath, parent: EntryPath) =>
  isWithin(path, parent) || pathKey(path) === pathKey(parent);

/** Whether `target` is, or is part of, an entry that was skipped. */
export const isBlocked = (skipped: ReadonlyArray<SkippedEntry>, target: EntryPath) =>
  skipped.some(({ path }) => isAtOrWithin(target, path));

/** Whether a project's overrides can take a value: they are a record, or not there yet. */
const isOpenProject = (file: unknown, project: string | number) =>
  [[PROJECTS], [PROJECTS, project]].every((path) => {
    const value = getPath(file, path);
    return value === undefined || isPlainRecord(value);
  });

interface MovedEntry {
  readonly from: EntryPath;
  /** Where in the project overrides it is now, unless it waits or is no longer needed. */
  readonly to: EntryPath | undefined;
}

/** Moves each waiting value into its project's overrides if they can take it now. */
function applyWaitingProjectSettings(file: unknown): unknown {
  let next = file;
  for (const { path, raw, target } of waitingProjectSettings(file)) {
    const [, project] = target;
    if (project === undefined || !isOpenProject(next, project) || isIn(next, target)) continue;
    next = setPath(setPath(next, target, raw), path, undefined);
  }
  return next;
}

function waitingProjectSettings(file: unknown): ReadonlyArray<WaitingEntry> {
  const projects = getPath(file, [WAITING_PROJECT_SETTINGS]);
  return Object.entries(isPlainRecord(projects) ? projects : {}).flatMap(([project, settings]) =>
    Object.entries(isPlainRecord(settings) ? settings : {}).map(([key, raw]) =>
      waitingProjectSetting(project, key, raw),
    ),
  );
}

export const waitingProjectSetting = (
  project: string | number,
  key: string,
  raw: unknown,
): WaitingEntry => ({
  path: [WAITING_PROJECT_SETTINGS, project, key],
  raw,
  target: [PROJECTS, project, key],
});

/**
 * Moves what does not decode in the old project maps to `projectSettingsOverrides`, where a value
 * is skipped, read strictly and, once corrected, used. The old maps are read only once and are
 * copies of the overrides afterwards, so there a correction would be ignored.
 */
function moveOldProjectEntries(
  file: unknown,
  issuePaths: ReadonlyArray<EntryPath>,
): { readonly file: unknown; readonly moved: ReadonlyArray<MovedEntry> } {
  const moved = new Map<string, MovedEntry>();
  const isCopy = getPath(file, ["projectSettingsFolded"]) === true;
  let next = file;
  for (const [map, project] of issuePaths) {
    const key = OLD_PROJECT_MAPS.get(map);
    if (map === undefined || key === undefined) continue;
    if (project === undefined || !isPlainRecord(getPath(file, [map]))) {
      if (isCopy) next = setPath(next, [map], undefined);
      continue;
    }
    const from = [map, project];
    // Without the project overrides as a whole the file is rejected, so nothing may change in it.
    const projects = getPath(next, [PROJECTS]);
    if (moved.has(pathKey(from)) || (projects !== undefined && !isPlainRecord(projects))) continue;
    const raw = getPath(file, from);
    const waiting = waitingProjectSetting(project, key, raw);
    const isOpen = isOpenProject(next, project) && !isIn(next, waiting.target);
    if (isOpen) next = setPath(next, waiting.target, raw);
    else if (!isCopy && !isIn(next, waiting.path)) next = setPath(next, waiting.path, raw);
    next = setPath(next, from, undefined);
    moved.set(pathKey(from), { from, to: isOpen ? waiting.target : undefined });
  }
  return { file: next, moved: [...moved.values()] };
}

/**
 * Does the `providers` migration for old settings with a secret the server cannot keep, so that
 * they are skipped, named and kept as the provider instance they belong in. An instance with a
 * config of its own is left alone, as in that migration.
 */
function moveUnreadableProviders(file: unknown): {
  readonly file: unknown;
  readonly moved: ReadonlyArray<MovedEntry>;
} {
  const moved: Array<MovedEntry> = [];
  let next = file;
  const recordAt = (path: EntryPath) => {
    const value = getPath(file, path);
    return isPlainRecord(value) ? value : undefined;
  };
  const instances = getPath(file, ["providerInstances"]);
  if (instances !== undefined && !isPlainRecord(instances)) return { file, moved };
  for (const [id, shapes] of PROVIDER_SECRET_SHAPES) {
    const waiting = recordAt([WAITING_PROVIDERS, id]);
    const old = recordAt(["providers", id]) ?? {};
    const { enabled, ...config } = waiting === undefined ? old : addOldSettings(id, old, waiting);
    const instance = getPath(instances, [id]);
    const isOpen =
      instance === undefined ||
      (getPath(instance, ["driver"]) === id && !isIn(instance, ["config"]));
    if (!isOpen || unreadableSecrets(config, shapes).length === 0) continue;
    const to = ["providerInstances", id];
    next = setPath(next, to, {
      ...(isPlainRecord(instance)
        ? instance
        : { driver: id, ...(enabled === undefined ? {} : { enabled }) }),
      config,
    });
    if (isIn(next, ["providers", id])) next = setPath(next, ["providers", id], undefined);
    // What waits also says that the instance may have to be turned on again.
    if (waiting !== undefined) next = setPath(next, [WAITING_PROVIDERS, id], {});
    const isInWaiting = unreadableSecrets(waiting, shapes).length > 0;
    moved.push({ from: [isInWaiting ? WAITING_PROVIDERS : "providers", id], to });
  }
  return { file: next, moved };
}

/**
 * Takes out of a parsed settings file the entries that do not decode, so the others still load.
 * `issuePaths` decodes a candidate and returns where it failed. An entry whose absence would grant
 * more than it may have allowed reads as its `restrictive` value instead. A failure that is in no
 * single entry stays in `file`, which then does not decode.
 */
export function skipUndecodableEntries(
  original: unknown,
  issuePaths: (candidate: unknown) => ReadonlyArray<EntryPath>,
  restrictive: Readonly<Record<string, unknown>>,
): {
  readonly file: unknown;
  readonly skipped: ReadonlyArray<SkippedEntry | WaitingEntry>;
  /** Old settings of projects whose overrides are skipped. */
  readonly waiting: ReadonlyArray<WaitingEntry>;
  /** The skipped entries as `original` names them. */
  readonly names: ReadonlyArray<string>;
  /** An entry is elsewhere in `original`, or waits there for no reason, so the file needs a write. */
  readonly moved: boolean;
} {
  const { file: read, aside } = withReadKeys(original);
  const applied = applyWaitingProjectSettings(read);
  const projects = moveOldProjectEntries(applied, issuePaths(applied));
  const providers = moveUnreadableProviders(projects.file);
  const { file, unread } = splitAllHostSecrets(providers.file);
  const moved = [...projects.moved, ...providers.moved];
  const skipped = new Map<string, { readonly path: EntryPath; readonly standIn: unknown }>();
  const removedFrom = (list: EntryPath) =>
    new Set(
      [...skipped.values()].flatMap(({ path }) =>
        isListItem(path) && isWithin(path, list) ? [Number(path.at(-1))] : [],
      ),
    );
  /** The entry in the original file, whose list items the candidate no longer numbers the same. */
  const inFile = (path: EntryPath): EntryPath => {
    if (!isListItem(path)) return path;
    const list = path.slice(0, -1);
    const removed = removedFrom(list);
    const items = getPath(file, list);
    const kept = Array.isArray(items) ? [...items.keys()].filter((at) => !removed.has(at)) : [];
    return [...list, kept[Number(path.at(-1))] ?? Number(path.at(-1))];
  };
  const candidate = () => {
    let next = file;
    for (const { path, standIn } of skipped.values()) {
      if (!isListItem(path)) next = setPath(next, path, standIn);
    }
    const lists = new Map(
      [...skipped.values()]
        .filter(({ path }) => isListItem(path))
        .map(({ path }) => [pathKey(path.slice(0, -1)), path.slice(0, -1)]),
    );
    for (const list of lists.values()) {
      const removed = removedFrom(list);
      const items = getPath(file, list);
      if (Array.isArray(items)) {
        next = setPath(
          next,
          list,
          items.filter((_, at) => !removed.has(at)),
        );
      }
    }
    return next;
  };

  let current = file;
  // Each pass takes out at least one more entry, or replaces a stand-in that does not decode either.
  while (true) {
    const found = new Map(
      issuePaths(current).flatMap((issuePath) => {
        const entry = entryAt(current, issuePath);
        if (entry === undefined) return [];
        const path = inFile(entry);
        return [[pathKey(path), path] as const];
      }),
    );
    if (found.size === 0) break;
    for (const [key, path] of found) {
      if ([...found.values()].some((other) => isWithin(path, other))) continue;
      const standIn = skipped.has(key)
        ? undefined
        : standInFor(path, getPath(file, path), restrictive, file);
      for (const [other, entry] of skipped) if (isWithin(entry.path, path)) skipped.delete(other);
      skipped.set(key, { path, standIn });
    }
    current = candidate();
  }
  const entries = [...skipped.values()].map(({ path }) => ({ path, raw: getPath(file, path) }));
  const stored = waitingProjectSettings(file);
  const waiting = stored.filter(({ target }) => isBlocked(entries, target));
  return {
    file: current,
    skipped: [...entries, ...aside, ...unread],
    waiting,
    names: [
      ...entries.map(({ path }) => {
        const move = moved.find(({ to }) => to !== undefined && isAtOrWithin(path, to));
        return entryName(
          move?.to === undefined ? path : [...move.from, ...path.slice(move.to.length)],
        );
      }),
      ...moved.filter(({ to }) => to === undefined).map(({ from }) => entryName(from)),
      ...[...aside, ...unread].map(({ path }) => entryName(path)),
    ],
    moved: moved.length > 0 || applied !== read || waiting.length < stored.length,
  };
}

/** The server writes these itself; restoring a bad one would run its migration on every load. */
const SERVER_OWNED_SETTINGS: ReadonlySet<unknown> = new Set([
  "projectSettingsFolded",
  "providerDisplayNamesMigrated",
]);

const isWaitingProvider = ({ path: [block], target: [setting] }: WaitingEntry) =>
  setting === "providerInstances" && (block === "providers" || block === WAITING_PROVIDERS);

type LegacyBlock = Readonly<Record<string, unknown>> | undefined;

/**
 * Splits the legacy blocks into what the migrations at load may move now and what has to wait,
 * because the entry it belongs in was skipped: writing there would replace the user's value.
 * `resumed` is what waited for provider instances that are corrected now, by instance id. `unread`
 * are the secrets of an old source control block that cannot be read, where that block moves to.
 */
export function holdBlockedMigrations(
  legacy: {
    readonly providers?: LegacyBlock;
    readonly bitbucket?: LegacyBlock;
    readonly github?: LegacyBlock;
  },
  file: unknown,
  skipped: ReadonlyArray<SkippedEntry>,
): {
  readonly legacy: {
    readonly providers: LegacyBlock;
    readonly resumed: LegacyBlock;
    readonly bitbucket: LegacyBlock;
    readonly github: LegacyBlock;
  };
  readonly waiting: ReadonlyArray<WaitingEntry>;
  readonly unread: ReadonlyArray<SkippedEntry | WaitingEntry>;
  /** The entries in `unread` as the file names them. */
  readonly unreadNames: ReadonlyArray<string>;
} {
  const waiting: Array<WaitingEntry> = [];
  const unread: Array<SkippedEntry | WaitingEntry> = [];
  const host = (kind: "bitbucket" | "github") => {
    const target = [HOSTS, kind];
    const block = legacy[kind];
    if (block === undefined || isIn(file, target)) return block;
    if (isBlocked(skipped, target)) {
      waiting.push({ path: [kind], raw: block, target });
      return undefined;
    }
    const split = splitHostSecrets(kind, block);
    unread.push(...split.unread);
    return split.settings;
  };
  const waitFor = (block: string, id: string, raw: unknown) => {
    waiting.push({ path: [block, id], raw, target: ["providerInstances", id] });
  };

  let { providers } = legacy;
  const isMapBlocked = isBlocked(skipped, ["providerInstances"]);
  const stored = getPath(file, [WAITING_PROVIDERS]);
  // What waits was read before the old block that is there now, which only adds what it lacks.
  const held = Object.entries(isPlainRecord(stored) ? stored : {}).map(([id, raw]) => {
    const old = isMapBlocked ? undefined : getPath(providers, [id]);
    return [
      id,
      isPlainRecord(old) && isPlainRecord(raw) ? addOldSettings(id, old, raw) : raw,
    ] as const;
  });
  const resumed = held.filter(([id, raw]) => {
    if (!isBlocked(skipped, ["providerInstances", id])) return true;
    waitFor(WAITING_PROVIDERS, id, raw);
    return false;
  });
  if (providers !== undefined && isMapBlocked) {
    // Which instances there are is unknown, so the block stays, and an empty one still has a use.
    const entries = Object.entries(providers);
    for (const [kind, raw] of entries.length > 0 ? entries : [["cursor", {}] as const]) {
      waitFor("providers", kind, raw);
    }
    providers = undefined;
  } else if (providers !== undefined) {
    const blocked = new Set(
      skipped.flatMap(({ path: [setting, id] }) =>
        setting === "providerInstances" && typeof id === "string" ? [id] : [],
      ),
    );
    const waits = new Set(held.map(([id]) => id));
    // Without old settings of its own, an instance may still have to be turned on again.
    for (const id of blocked) {
      if (!waits.has(id)) waitFor(WAITING_PROVIDERS, id, getPath(providers, [id]) ?? {});
    }
    providers = Object.fromEntries(
      Object.entries(providers).filter(([id]) => !blocked.has(id) && !waits.has(id)),
    );
  }
  return {
    legacy: {
      providers,
      resumed: resumed.length === 0 ? undefined : Object.fromEntries(resumed),
      bitbucket: host("bitbucket"),
      github: host("github"),
    },
    waiting,
    unread,
    unreadNames: unread.map(({ path }) => entryName(path.slice(1))),
  };
}

/**
 * Keeps a provider off everywhere while its settings are skipped or wait: a project that turns it
 * on would run it without them, on whatever account is the default. `kept` are the projects'
 * switches as the file has them.
 */
export function withUnreadProvidersOff(
  settings: ServerSettings,
  file: unknown,
  skipped: ReadonlyArray<SkippedEntry>,
  waiting: ReadonlyArray<WaitingEntry>,
): { readonly settings: ServerSettings; readonly kept: ReadonlyArray<SkippedEntry> } {
  // The kind of a driver is the id of its default instance.
  const waits = waiting.flatMap(({ target: [setting, driver] }) =>
    setting === "providerInstances" && isProviderDriverKind(driver) ? [driver] : [],
  );
  const kept: Array<SkippedEntry> = [];
  const projectSettingsOverrides = Object.fromEntries(
    Object.entries(settings.projectSettingsOverrides).map(([project, overrides]) => {
      const switches = Object.entries(overrides.providerInstances ?? {}).map(([id, override]) => {
        if (override.enabled !== true || !isBlocked(skipped, ["providerInstances", id])) {
          return [id, override];
        }
        const path = [PROJECTS, project, "providerInstances", id];
        kept.push({ path, raw: getPath(file, path) });
        return [id, {}];
      });
      return [
        project,
        switches.length === 0
          ? overrides
          : { ...overrides, providerInstances: Object.fromEntries(switches) },
      ];
    }),
  );
  return {
    settings: {
      ...settings,
      projectSettingsOverrides,
      providerInstances: {
        ...Object.fromEntries(waits.map((driver) => [driver, { driver, enabled: false }])),
        ...settings.providerInstances,
      },
    },
    kept,
  };
}

/** Settings that say the same thing for clients of different ages, so the server derives each from the others. */
const MIRRORED_SETTINGS = [
  ["idleCompaction", "compactIdleThreads"],
  [
    "backgroundActivity",
    "backgroundActivityProfile",
    "automaticGitFetchInterval",
    "providerHealthRefreshInterval",
  ],
];

/** What the server derives from a skipped setting must not reach the file and outrank the correction. */
export const derivedFromSkipped = (
  file: unknown,
  skipped: ReadonlyArray<SkippedEntry>,
): ReadonlyArray<SkippedEntry> => [
  ...MIRRORED_SETTINGS.filter((group) =>
    group.some((setting) => isBlocked(skipped, [setting])),
  ).flatMap((group) =>
    group
      .filter((setting) => !isBlocked(skipped, [setting]))
      .map((setting) => ({ path: [setting], raw: getPath(file, [setting]) })),
  ),
  // The old project maps are copies of the overrides. Until the flag that says so is saved, a load
  // would take a copy of what a skipped override reads as for an old setting of the user's.
  ...skipped.flatMap(({ path: [setting, project, key, ...rest] }) =>
    setting !== PROJECTS || project === undefined || rest.length > 0
      ? []
      : [...OLD_PROJECT_MAPS]
          .filter(([, overrideKey]) => key === undefined || key === overrideKey)
          .map(([map]) => ({ path: [String(map), project], raw: undefined })),
  ),
];

/**
 * The earlier worktrees folders, which the server adds to when the folder changes. No client shows
 * them, so an invalid value must not block that change. It is kept as the first item of the list.
 */
const SERVER_LIST = "previousWorktreesDirectories";

/**
 * Puts skipped entries back into `written`, the settings about to be saved. An entry the user changed
 * in this save (`before` to `after`) keeps the new value, but list items always return beside it. A
 * waiting value returns unless the user removed the entry it is for.
 */
export function restoreSkippedEntries(
  written: unknown,
  skipped: ReadonlyArray<SkippedEntry | WaitingEntry>,
  {
    before,
    after,
    complete,
  }: {
    readonly before: unknown;
    readonly after: unknown;
    /** `written` before values equal to the defaults were left out of it. */
    readonly complete: unknown;
  },
): unknown {
  const kept = skipped.filter(({ path }) => !SERVER_OWNED_SETTINGS.has(path[0]));
  const remove = (tree: unknown, path: EntryPath) =>
    isIn(tree, path) ? setPath(tree, path, undefined) : tree;
  const unread = kept.filter((entry) => !("target" in entry));
  // Saved, what an entry read as while it was skipped would outrank the value that waits for it.
  const withoutStandIns = kept.reduce<unknown>(
    (tree, entry) =>
      "target" in entry &&
      isBlocked(unread, entry.target) &&
      Equal.equals(getPath(before, entry.target), getPath(after, entry.target))
        ? remove(tree, entry.target)
        : tree,
    written,
  );
  const withEntries = kept
    .filter(({ path }) => !isListItem(path))
    .reduce<unknown>((tree, entry) => {
      const { path, raw } = entry;
      const keeps =
        "target" in entry
          ? getPath(before, entry.target) === undefined ||
            getPath(after, entry.target) !== undefined
          : Equal.equals(getPath(before, path), getPath(after, path));
      if (!keeps && path[0] === SERVER_LIST) {
        const items = getPath(after, path);
        return Array.isArray(items) && !holdsNothing(raw)
          ? setPath(tree, path, [raw, ...items])
          : tree;
      }
      if (!keeps) return tree;
      return raw === undefined ? remove(tree, path) : setPath(tree, path, raw);
    }, withoutStandIns);
  return kept
    .filter(({ path }) => isListItem(path))
    .toSorted((a, b) => Number(a.path.at(-1)) - Number(b.path.at(-1)))
    .reduce<unknown>((tree, { path, raw }) => {
      const list = path.slice(0, -1);
      const items = getPath(tree, list) ?? getPath(complete, list);
      return Array.isArray(items)
        ? setPath(tree, list, items.toSpliced(Number(path.at(-1)), 0, raw))
        : tree;
    }, withEntries);
}

const isSingleValue = (value: unknown) =>
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean" ||
  isRawNumber(value);

/**
 * Whether the edit from `before` to `after` gives a value for all that `raw` holds. A client is not
 * told what a skipped entry holds, only what it reads as in `before`. So without `isShown` the edit
 * cannot know of `raw`, and what it gives there is a default or belongs to another entry.
 */
function isCorrection(raw: unknown, before: unknown, after: unknown, isShown = true): boolean {
  if (holdsNothing(raw) || Equal.equals(raw, after)) return true;
  if (isPlainRecord(raw)) {
    return (
      isPlainRecord(after) &&
      Object.entries(raw).every(
        ([key, value]) =>
          holdsNothing(value) ||
          (isIn(after, [key]) &&
            isCorrection(
              value,
              getPath(before, [key]),
              getPath(after, [key]),
              isPlainRecord(before),
            )),
      )
    );
  }
  // A list or record only adds to what the entry read as, and a value that is as before is that.
  return (
    isShown &&
    isSingleValue(raw) &&
    isSingleValue(after) &&
    !Equal.equals(before, after) &&
    (before !== undefined || !holdsNothing(after))
  );
}

/**
 * Per provider driver, the config fields that together decide which account or endpoint it uses,
 * each with the value that says nothing about it. Launch arguments can name a sign-in or a model
 * provider. Drivers without such a field are left out.
 */
const PROVIDER_ACCOUNT_FIELDS: ReadonlyMap<string, Readonly<Record<string, unknown>>> = new Map<
  string,
  Readonly<Record<string, unknown>>
>([
  ["codex", { setupMode: "existing", homePath: "", shadowHomePath: "", launchArgs: "" }],
  ["claudeAgent", { homePath: "", launchArgs: "" }],
  ["antigravity", { authMethod: "oauth-personal", apiKey: "", gcpProject: "", gcpLocation: "" }],
  ["cursor", { apiEndpoint: "" }],
  ["opencode", { serverUrl: "", serverPassword: "" }],
  ["pi", { launchArgs: "" }],
  [
    "acpRegistry",
    {
      source: "registry",
      agentId: "",
      commandPath: "",
      commandArgs: [],
      authMethodId: "",
      distribution: "auto",
    },
  ],
]);

/**
 * Whether an edit that gives `instance` chooses an account or endpoint while `old` holds a part of
 * that choice the edit does not mention. Together they could run an account that neither names, or
 * send a new credential to an old address.
 */
function mixesAccounts(
  old: Readonly<Record<string, unknown>>,
  {
    driver,
    environment = [],
  }: {
    readonly driver: string;
    readonly environment?: ServerSettings["providerInstances"][ProviderInstanceId]["environment"];
  },
  config: Readonly<Record<string, unknown>>,
): boolean {
  const fields = Object.entries(PROVIDER_ACCOUNT_FIELDS.get(driver) ?? {});
  const isLeftOut = fields.some(
    ([field, unset]) =>
      !(field in config) && !holdsNothing(old[field] ?? null) && old[field] !== unset,
  );
  if (!isLeftOut) return false;
  // A variable can name an account folder, a key or an endpoint too, and an old config can outrank it.
  if (environment.length > 0) return true;
  return fields.some(
    ([field]) =>
      field in config &&
      // Set up on the welcome page only leaves the managed sign-in, and names no folder.
      !(field === "setupMode" && config[field] === "existing") &&
      !keepsSecretAddress(driver, field, old, config),
  );
}

/**
 * What waits for a provider, with what only the old block for it has. Where the two could make up
 * an account or endpoint that neither names, the old block adds no part of one, so that a saved
 * secret goes only to the address it was saved for.
 */
function addOldSettings(
  driver: string,
  old: Readonly<Record<string, unknown>>,
  waiting: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (!mixesAccounts(old, { driver }, waiting)) return { ...old, ...waiting };
  const account = PROVIDER_ACCOUNT_FIELDS.get(driver) ?? {};
  const others = Object.entries(old).filter(([field]) => !Object.hasOwn(account, field));
  return { ...Object.fromEntries(others), ...waiting };
}

/**
 * Puts the old settings that wait for a provider instance under what an edit gives it, since the
 * migration that would do so leaves an instance with a config alone. `lost` names those that do not
 * fit the edited instance. A config the invalid entry had itself outranks its old settings, as in a
 * valid file.
 */
export function mergeWaitingProviderSettings(
  entries: ReadonlyArray<SkippedEntry | WaitingEntry>,
  before: ServerSettings["providerInstances"],
  after: ServerSettings["providerInstances"],
): {
  readonly providerInstances: ServerSettings["providerInstances"];
  readonly lost: ReadonlyArray<string>;
} {
  const merged = new Map(Object.entries(after));
  const lost: Array<string> = [];
  for (const entry of entries) {
    if (!("target" in entry) || !isWaitingProvider(entry)) continue;
    const { path, target } = entry;
    const raw = withPlainNumbers(entry.raw);
    const id = String(target[1]);
    const instance = merged.get(id);
    if (instance === undefined || Equal.equals(getPath(before, [id]), instance)) continue;
    const invalid = entries.find(
      (other) => !("target" in other) && isAtOrWithin(target, other.path),
    );
    const own = getPath(invalid?.raw, target.slice(invalid?.path.length));
    const ownDriver = Option.getOrElse(readDriver(getPath(own, ["driver"])), () => id);
    if (
      !isPlainRecord(raw) ||
      ownDriver !== id ||
      !holdsNothing(getPath(own, ["config"]) ?? null)
    ) {
      continue;
    }
    const { enabled, ...old } = raw;
    const config = instance.config ?? {};
    if (instance.driver !== id || !isPlainRecord(config) || mixesAccounts(old, instance, config)) {
      if (!holdsNothing(raw)) lost.push(entryName(path));
      continue;
    }
    // A client sends back the switch that an invalid entry reads as, which is no choice of the user.
    const isSwitchLeft =
      instance.enabled === undefined ||
      (instance.enabled === getPath(before, [id, "enabled"]) && !isIn(own, ["enabled"]));
    merged.set(id, {
      ...instance,
      ...(isSwitchLeft && typeof enabled === "boolean" ? { enabled } : {}),
      ...(Object.keys(old).length > 0 ? { config: { ...old, ...config } } : {}),
    });
  }
  return { providerInstances: Object.fromEntries(merged), lost };
}

/** Whether `items` has one with the id of `raw`. Two such items would share one stored secret. */
const hasItemLike = (raw: unknown, items: unknown) => {
  const id = getPath(raw, ["id"]);
  return (
    typeof id === "string" &&
    Array.isArray(items) &&
    items.some((item) => getPath(item, ["id"]) === id.trim())
  );
};

/**
 * The names of the invalid and waiting entries that `restoreSkippedEntries` would not put back, or
 * whose migration would find its place taken, though the edit from `before` to `after`, both encoded
 * settings, does not correct them. What waits for an edited provider instance is left to
 * `mergeWaitingProviderSettings`.
 */
export const entriesLostByEdit = (
  entries: ReadonlyArray<SkippedEntry | WaitingEntry>,
  before: unknown,
  after: unknown,
): ReadonlyArray<string> =>
  entries
    .filter((entry) => {
      const { path, raw } = entry;
      if (SERVER_OWNED_SETTINGS.has(path[0])) return false;
      if ("target" in entry) {
        const [was, is] = [getPath(before, entry.target), getPath(after, entry.target)];
        if (is === undefined) return was !== undefined && !holdsNothing(raw);
        // The other spelling of a key stays in the file beside the edited one.
        const isOtherSpelling = path[0] === entry.target[0];
        // Two spellings of a server host that disagree are both out of use, and so would the edit be.
        if (isOtherSpelling && path[0] === HOSTS) return !Equal.equals(was, is);
        if (isOtherSpelling || isWaitingProvider(entry)) return false;
        return !Equal.equals(was, is) && !isCorrection(raw, was, is);
      }
      if (path[0] === SERVER_LIST) return false;
      if (isListItem(path)) {
        const list = path.slice(0, -1);
        return (
          !holdsNothing(raw) &&
          (!Array.isArray(getPath(after, list)) ||
            (hasItemLike(raw, getPath(after, list)) && !hasItemLike(raw, getPath(before, list))))
        );
      }
      const [was, is] = [getPath(before, path), getPath(after, path)];
      return !Equal.equals(was, is) && !isCorrection(raw, was, is);
    })
    .map(({ path }) => entryName(path));

/**
 * `skipped` without what is in, or waits for, the overrides of the deleted projects in `patch`,
 * except an entry in a setting the patch keeps for its project.
 */
export const withoutDeletedProjects = (
  skipped: ReadonlyArray<SkippedEntry | WaitingEntry>,
  patch: Readonly<Record<string, unknown>>,
) =>
  skipped.filter((entry) => {
    const [setting, project, ...rest] = "target" in entry ? entry.target : entry.path;
    if (setting !== PROJECTS || project === undefined || !Object.hasOwn(patch, project))
      return true;
    return rest.length > 0 && isIn(patch, [project, ...rest]);
  });
