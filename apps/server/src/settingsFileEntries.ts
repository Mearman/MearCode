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
  defaultInstanceIdForDriver,
  isProviderDriverKind,
} from "@t3tools/contracts/providerInstance";
import {
  keepUnknownOverrideKeys,
  ProjectSettingsOverrides,
  ResponseStreamingMode,
  ServerSettings,
} from "@t3tools/contracts/settings";
import { UsageModelFilter } from "@t3tools/contracts/usage";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type * as SchemaAST from "effect/SchemaAST";
import * as SchemaTransformation from "effect/SchemaTransformation";

type EntryPath = ReadonlyArray<string | number>;

/** A setting, or one member of a map or list, that does not decode, with its value as the file has it. */
export interface SkippedEntry {
  readonly path: EntryPath;
  readonly raw: unknown;
}

/** A value a migration at load could not move, because its `target` is a skipped entry. */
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

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  Predicate.isObject(value) && !Array.isArray(value);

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

const mapKeys = (fields: Schema.Struct.Fields): ReadonlySet<string> =>
  new Set(
    Object.entries(fields).flatMap(([key, field]) =>
      isMap(Schema.toEncoded(field).ast) ? [key] : [],
    ),
  );
/** Each speech service's key stands alone too, though the setting is not a map. */
const SETTING_MAPS = new Set([
  ...mapKeys(PersistedServerSettings.fields),
  "cloudSpeechCredentials",
]);
const PROJECT_SETTING_MAPS = mapKeys(PersistedProjectOverrides.fields);

/** The maps that held project settings before `projectSettingsOverrides`, and the key each has there. */
const OLD_PROJECT_MAPS: ReadonlyMap<unknown, keyof ProjectSettingsOverrides> = new Map([
  ["projectAgentBrowserAccessOverrides", "enableAgentBrowserAccess"],
  ["projectAutoPullOverrides", "defaultAutoPull"],
  ["projectScriptOverrides", "defaultProjectScripts"],
] as const);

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
    const driver = isPlainRecord(raw) && isProviderDriverKind(raw.driver) ? raw.driver : id;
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

export const entryName = (path: EntryPath) => path.join(".");

const isListItem = (path: EntryPath) => typeof path.at(-1) === "number";
const isWithin = (path: EntryPath, parent: EntryPath) =>
  path.length > parent.length && parent.every((key, index) => key === path[index]);
const pathKey = (path: EntryPath) => JSON.stringify(path);
const isAtOrWithin = (path: EntryPath, parent: EntryPath) =>
  isWithin(path, parent) || pathKey(path) === pathKey(parent);

/**
 * Moves what does not decode in the old project maps to `projectSettingsOverrides`, where a value
 * is skipped, read strictly and, once corrected, used. The old maps are read only once and are
 * copies of the overrides afterwards, so there a correction would be ignored.
 */
function moveOldProjectEntries(
  file: unknown,
  issuePaths: ReadonlyArray<EntryPath>,
): {
  readonly file: unknown;
  readonly moved: ReadonlyArray<{ readonly from: EntryPath; readonly to: EntryPath }>;
} {
  const moved = new Map<string, { readonly from: EntryPath; readonly to: EntryPath }>();
  let next = file;
  for (const [map, project] of issuePaths) {
    const key = OLD_PROJECT_MAPS.get(map);
    if (map === undefined || key === undefined) continue;
    if (project === undefined || !isPlainRecord(getPath(file, [map]))) {
      if (getPath(file, ["projectSettingsFolded"]) === true) next = setPath(next, [map], undefined);
      continue;
    }
    const from = [map, project];
    const to = [PROJECTS, project, key];
    // Below a value that is not a record there is no place to move to.
    if (
      moved.has(pathKey(from)) ||
      [[PROJECTS], [PROJECTS, project]].some((parent) => {
        const value = getPath(next, parent);
        return value !== undefined && !isPlainRecord(value);
      })
    ) {
      continue;
    }
    if (!isIn(next, to)) next = setPath(next, to, getPath(file, from));
    next = setPath(next, from, undefined);
    moved.set(pathKey(from), { from, to });
  }
  return { file: next, moved: [...moved.values()] };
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
  readonly skipped: ReadonlyArray<SkippedEntry>;
  /** The skipped entries as `original` names them. */
  readonly names: ReadonlyArray<string>;
  /** `skipped` has entries that are elsewhere in `original`, so the file needs a write. */
  readonly moved: boolean;
} {
  const { file, moved } = moveOldProjectEntries(original, issuePaths(original));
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
  return {
    file: current,
    skipped: [...skipped.values()].map(({ path }) => ({ path, raw: getPath(file, path) })),
    names: [
      ...[...skipped.values()].map(({ path }) => {
        const move = moved.find(({ to }) => isAtOrWithin(path, to) && !isIn(original, to));
        return entryName(move ? [...move.from, ...path.slice(move.to.length)] : path);
      }),
      ...moved.filter(({ to }) => isIn(original, to)).map(({ from }) => entryName(from)),
    ],
    moved: moved.length > 0,
  };
}

/** The server writes these itself; restoring a bad one would run its migration on every load. */
const SERVER_OWNED_SETTINGS: ReadonlySet<unknown> = new Set([
  "projectSettingsFolded",
  "providerDisplayNamesMigrated",
]);

type LegacyBlock = Readonly<Record<string, unknown>> | undefined;

/**
 * Splits the legacy blocks into what the migrations at load may move now and what has to wait,
 * because the entry it belongs in was skipped: writing there would replace the user's value. What
 * waits stays in the file and moves at the first load after that entry is corrected.
 */
export function holdBlockedMigrations<
  Legacy extends {
    readonly providers?: LegacyBlock;
    readonly bitbucket?: LegacyBlock;
    readonly github?: LegacyBlock;
  },
>(
  legacy: Legacy,
  skipped: ReadonlyArray<SkippedEntry>,
): {
  readonly legacy: {
    readonly providers: LegacyBlock;
    readonly bitbucket: LegacyBlock;
    readonly github: LegacyBlock;
  };
  readonly waiting: ReadonlyArray<WaitingEntry>;
} {
  const waiting: Array<WaitingEntry> = [];
  const isHeld = (path: EntryPath, raw: unknown, target: EntryPath) => {
    if (raw === undefined || !skipped.some((entry) => isAtOrWithin(target, entry.path))) {
      return false;
    }
    waiting.push({ path, raw, target });
    return true;
  };
  const host = (kind: "bitbucket" | "github") =>
    isHeld([kind], legacy[kind], ["sourceControlHosts", kind]) ? undefined : legacy[kind];
  const providers = Object.entries(legacy.providers ?? {}).filter(
    ([kind, raw]) =>
      !isProviderDriverKind(kind) ||
      !isHeld(["providers", kind], raw, ["providerInstances", defaultInstanceIdForDriver(kind)]),
  );
  const held = waiting.length > 0;
  return {
    legacy: {
      providers:
        legacy.providers === undefined || (held && providers.length === 0)
          ? undefined
          : Object.fromEntries(providers),
      bitbucket: host("bitbucket"),
      github: host("github"),
    },
    waiting,
  };
}

/**
 * Puts skipped entries back into `written`, the settings about to be saved, so a save cannot erase
 * what the server could not read. An entry the user changed in this save (`before` to `after`)
 * keeps the new value. List items always return, since a list can keep them beside the user's. A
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
  const withEntries = kept
    .filter(({ path }) => !isListItem(path))
    .reduce<unknown>((tree, entry) => {
      const { path, raw } = entry;
      const keeps =
        "target" in entry
          ? getPath(before, entry.target) === undefined ||
            getPath(after, entry.target) !== undefined
          : Equal.equals(getPath(before, path), getPath(after, path));
      return keeps ? setPath(tree, path, raw) : tree;
    }, written);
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

/** `skipped` without the entries in the overrides of the projects a save clears. */
export const withoutClearedProjects = (
  skipped: ReadonlyArray<SkippedEntry | WaitingEntry>,
  patch: Readonly<Record<string, unknown>> | undefined,
) =>
  skipped.filter(({ path }) => path[0] !== PROJECTS || getPath(patch, path.slice(1, 2)) !== null);
