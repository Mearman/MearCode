import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Predicate from "effect/Predicate";

import { entryName, WAITING_PROJECT_SETTINGS } from "../settingsFileEntries.ts";
import { isRawNumber } from "../settingsFileJson.ts";

type Json = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Json =>
  Predicate.isObject(value) && !Array.isArray(value) && !isRawNumber(value);

/**
 * Written out whatever the source says, because some defaults act by themselves. Nothing here may
 * resume, clean up, pull or share on behalf of threads the source home still owns.
 */
export const NEUTRAL_SETTINGS = {
  continueThreadsAfterServerUpdate: false,
  autoResumeLimitedThreads: false,
  snoozeLimitedThreads: false,
  sidebarAutoSettleOnMerge: false,
  sidebarAutoSettleAfterDays: null,
  worktreeCleanup: { mode: "off" },
  storageCleanup: {
    worktreeKeepWhen: "uncommitted-changes",
    worktreeAfterDays: null,
    worktreeSettledAfterDays: null,
    worktreeOnMerge: false,
    worktreeOnDelete: false,
    worktreeUnchanged: false,
    browserArtifactsAfterDays: null,
    logsAfterDays: null,
  },
  deleteOldToolCalls: false,
  defaultAutoPull: false,
  autoUpdateProviders: false,
  workflowsEnabled: false,
  guestSharingEnabled: false,
} satisfies Partial<ServerSettings>;

/** Where the source keeps its worktrees, and settings each project can override. */
const DROPPED_SETTINGS: ReadonlySet<string> = new Set([
  "worktreesDirectory",
  "previousWorktreesDirectories",
  "projectAutoPullOverrides",
]);

/** The settings that hold a record of overrides for each project. */
const PROJECT_OVERRIDES = ["projectSettingsOverrides", WAITING_PROJECT_SETTINGS];

const withoutSettleTrigger = (scripts: unknown): unknown =>
  Array.isArray(scripts)
    ? scripts.map((script: unknown) => {
        if (!isRecord(script)) return script;
        const { runOnSettle: _runOnSettle, ...rest } = script;
        return rest;
      })
    : scripts;

const mapEntries = (record: Json, map: (value: unknown) => unknown): Json =>
  Object.fromEntries(Object.entries(record).map(([key, value]) => [key, map(value)]));

/** Without an override of a neutral setting, a project follows that setting. */
const projectOverrides = (overrides: unknown): unknown => {
  if (!isRecord(overrides)) return overrides;
  const kept = Object.fromEntries(
    Object.entries(overrides).filter(([key]) => !Object.hasOwn(NEUTRAL_SETTINGS, key)),
  );
  return "defaultProjectScripts" in kept
    ? { ...kept, defaultProjectScripts: withoutSettleTrigger(kept.defaultProjectScripts) }
    : kept;
};

/** Text anywhere in `value`, keys included, that `matches`. */
const contains = (value: unknown, matches: (text: string) => boolean): boolean =>
  typeof value === "string"
    ? matches(value)
    : Array.isArray(value)
      ? value.some((entry) => contains(entry, matches))
      : isRecord(value) &&
        Object.entries(value).some(([key, entry]) => matches(key) || contains(entry, matches));

/**
 * `settings` without anything that names the source home. A whole entry goes, not one field of it:
 * a provider without its home folder would sign in as another account.
 */
export function withoutHomeReferences(
  settings: Json,
  mentionsHome: (text: string) => boolean,
  parent: ReadonlyArray<string> = [],
): { readonly settings: Json; readonly dropped: ReadonlyArray<string> } {
  const kept: Record<string, unknown> = {};
  const dropped: Array<string> = [];
  for (const [key, value] of Object.entries(settings)) {
    const path = [...parent, key];
    if (!contains(value, mentionsHome)) {
      kept[key] = value;
    } else if (Array.isArray(value)) {
      kept[key] = value.filter((entry) => !contains(entry, mentionsHome));
      dropped.push(entryName(path));
    } else if (isRecord(value) && PROJECT_OVERRIDES.includes(key)) {
      const projects: Record<string, unknown> = {};
      for (const [projectId, overrides] of Object.entries(value)) {
        if (!isRecord(overrides)) {
          if (contains(overrides, mentionsHome)) dropped.push(entryName([...path, projectId]));
          else projects[projectId] = overrides;
          continue;
        }
        const cleaned = withoutHomeReferences(overrides, mentionsHome, [...path, projectId]);
        projects[projectId] = cleaned.settings;
        dropped.push(...cleaned.dropped);
      }
      kept[key] = projects;
    } else if (isRecord(value)) {
      const entries = Object.entries(value).filter(
        ([entryKey, entry]) => !mentionsHome(entryKey) && !contains(entry, mentionsHome),
      );
      kept[key] = Object.fromEntries(entries);
      for (const entryKey of Object.keys(value)) {
        if (!entries.some(([keptKey]) => keptKey === entryKey))
          dropped.push(entryName([...path, entryKey]));
      }
    } else {
      dropped.push(entryName(path));
    }
  }
  return { settings: kept, dropped };
}

/** The settings an imported home starts with, and the names of those left out for naming the source. */
export function rewriteImportedSettings(
  source: Json,
  mentionsHome: (text: string) => boolean,
): { readonly settings: Json; readonly dropped: ReadonlyArray<string> } {
  const inherited = Object.fromEntries(
    Object.entries(source).filter(([key]) => !DROPPED_SETTINGS.has(key)),
  );
  const { settings, dropped } = withoutHomeReferences(inherited, mentionsHome);
  const rewritten: Record<string, unknown> = { ...settings };
  if ("defaultProjectScripts" in rewritten) {
    rewritten.defaultProjectScripts = withoutSettleTrigger(rewritten.defaultProjectScripts);
  }
  if (isRecord(rewritten.projectScriptOverrides)) {
    rewritten.projectScriptOverrides = mapEntries(
      rewritten.projectScriptOverrides,
      withoutSettleTrigger,
    );
  }
  for (const key of PROJECT_OVERRIDES) {
    const projects = rewritten[key];
    if (isRecord(projects)) rewritten[key] = mapEntries(projects, projectOverrides);
  }
  return { settings: { ...rewritten, ...NEUTRAL_SETTINGS }, dropped };
}
