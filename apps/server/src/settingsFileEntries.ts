import { ProjectSettingsOverrides, ServerSettings } from "@t3tools/contracts/settings";
import { isProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Equal from "effect/Equal";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type * as SchemaAST from "effect/SchemaAST";

type EntryPath = ReadonlyArray<string | number>;

/** A setting, or one member of a map or list, that does not decode, with its value as the file has it. */
export interface SkippedEntry {
  readonly path: EntryPath;
  readonly raw: unknown;
}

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
const SETTING_MAPS = mapKeys(ServerSettings.fields);
const PROJECT_SETTING_MAPS = mapKeys(ProjectSettingsOverrides.fields);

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
  // These maps hold only restrictions, so without the whole map there is nothing safe to assume.
  const isRestrictionMap = inProject
    ? setting.length === 3 && setting[2] === "providerInstances"
    : setting[0] === "projectAgentBrowserAccessOverrides";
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

/** What an entry reads as when its absence would inherit or default to something less strict. */
function standInFor(path: EntryPath, raw: unknown, restrictive: Readonly<Record<string, unknown>>) {
  const [setting, id, projectSetting, member] = path;
  if (path.length === 1) return restrictive[String(setting)];
  if (setting === "providerInstances") {
    const driver = isPlainRecord(raw) && isProviderDriverKind(raw.driver) ? raw.driver : id;
    return { driver, enabled: false };
  }
  if (setting === "projectAgentBrowserAccessOverrides") return false;
  if (setting !== PROJECTS) return undefined;
  if (member !== undefined) {
    return projectSetting === "providerInstances" ? { enabled: false } : undefined;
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

/**
 * Takes out of a parsed settings file the entries that do not decode, so the others still load.
 * `issuePaths` decodes a candidate and returns where it failed. An entry whose absence would grant
 * more than it may have allowed reads as its `restrictive` value instead. A failure that is in no
 * single entry stays in `file`, which then does not decode.
 */
export function skipUndecodableEntries(
  file: unknown,
  issuePaths: (candidate: unknown) => ReadonlyArray<EntryPath>,
  restrictive: Readonly<Record<string, unknown>>,
): { readonly file: unknown; readonly skipped: ReadonlyArray<SkippedEntry> } {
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
        : standInFor(path, getPath(file, path), restrictive);
      for (const [other, entry] of skipped) if (isWithin(entry.path, path)) skipped.delete(other);
      skipped.set(key, { path, standIn });
    }
    current = candidate();
  }
  return {
    file: current,
    skipped: [...skipped.values()].map(({ path }) => ({ path, raw: getPath(file, path) })),
  };
}

/** The server writes these itself; restoring a bad one would run its migration on every load. */
const SERVER_OWNED_SETTINGS: ReadonlySet<unknown> = new Set([
  "projectSettingsFolded",
  "providerDisplayNamesMigrated",
]);

/**
 * The skipped entries to keep after the migrations at load, which remove the legacy blocks they
 * read. What a migration moved from there into a skipped entry joins it, or replaces a value that
 * cannot hold it.
 */
export function keepMigratedValues(
  skipped: ReadonlyArray<SkippedEntry>,
  before: unknown,
  migrated: unknown,
): ReadonlyArray<SkippedEntry> {
  return skipped.flatMap((entry) => {
    const { path, raw } = entry;
    if (path[0] !== "providerInstances" && path[0] !== "sourceControlHosts") return [entry];
    const value = getPath(migrated, path);
    if (value === undefined || Equal.equals(getPath(before, path), value)) return [entry];
    if (!isPlainRecord(raw)) return [];
    const config = getPath(value, ["config"]);
    return [
      config === undefined || raw.config !== undefined || raw.binaryPath !== undefined
        ? entry
        : { path, raw: { ...raw, config } },
    ];
  });
}

/**
 * Puts skipped entries back into `written`, the settings about to be saved, so a save cannot erase
 * what the server could not read. An entry the user changed in this save (`before` to `after`)
 * keeps the new value. List items always return, since a list can keep them beside the user's.
 */
export function restoreSkippedEntries(
  written: unknown,
  skipped: ReadonlyArray<SkippedEntry>,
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
    .reduce<unknown>(
      (tree, { path, raw }) =>
        Equal.equals(getPath(before, path), getPath(after, path)) ? setPath(tree, path, raw) : tree,
      written,
    );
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
