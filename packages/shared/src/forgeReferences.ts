/**
 * Issue, pull request and repository references, so that thread search matches the spellings of one item to each other: its URL, `owner/repo#12`, and the commands and tool calls that name it.
 */

export interface ForgeReference {
  /** Lower-case `owner/repo`, or `""` for a command that leaves the repository to its folder. */
  readonly repo: string;
  /** The item's number, or 0 for the repository as a whole. */
  readonly number: number;
  /** Where the text first names it. */
  readonly offset: number;
}

const NAME = "[A-Za-z0-9_.-]+";
// Hosts whose two-segment paths are repositories; elsewhere only an item route says so.
const FORGE_HOSTS = /^(?:www\.)?(?:github\.com|gitlab\.com|codeberg\.org|bitbucket\.org)$/i;
// First path segments of github.com that are pages, not owners.
const NOT_OWNERS = new Set(["orgs", "users", "settings", "marketplace", "sponsors", "apps"]);
const ITEM_ROUTE = "(?:issues|pulls?|merge_requests|pull-requests)";
const URL_REFERENCE = new RegExp(
  `(?:https?://|git@|ssh://git@)(?:[^\\s/@]+@)?([A-Za-z0-9.-]+\\.[A-Za-z]{2,})(?::\\d+)?[/:](${NAME})/(${NAME})(?:/(?:-/)?${ITEM_ROUTE}/(\\d+))?`,
  "g",
);
const API_REFERENCE = new RegExp(
  `(?<![A-Za-z0-9_./-])/?repos/(${NAME})/(${NAME})(?:/(?:issues|pulls)/(\\d+))?`,
  "g",
);
const SCOPED_REFERENCE = new RegExp(`(?<![A-Za-z0-9_./-])(${NAME})/(${NAME})#(\\d+)\\b`, "g");

function repositoryName(owner: string, name: string): string {
  return `${owner}/${name.replace(/(?:\.git)?\.*$/i, "")}`.toLowerCase();
}

function collector() {
  const found = new Map<string, ForgeReference>();
  return {
    add(repo: string, number: number, offset: number) {
      const key = `${repo}#${number}`;
      const known = found.get(key);
      if (known === undefined || offset < known.offset) found.set(key, { repo, number, offset });
    },
    list: (): ReadonlyArray<ForgeReference> => [...found.values()],
  };
}

type Collector = ReturnType<typeof collector>;

function addTextReferences(text: string, into: Collector): void {
  if (!text.includes("/")) return;
  for (const match of text.matchAll(URL_REFERENCE)) {
    const [, host, owner, name, number] = match;
    if (NOT_OWNERS.has(owner!.toLowerCase())) continue;
    if (number === undefined && !FORGE_HOSTS.test(host!)) continue;
    into.add(repositoryName(owner!, name!), Number(number ?? 0), match.index);
  }
  if (text.includes("#")) {
    for (const match of text.matchAll(SCOPED_REFERENCE)) {
      into.add(repositoryName(match[1]!, match[2]!), Number(match[3]), match.index);
    }
  }
}

/** The references a message's text names. */
export function textReferences(text: string): ReadonlyArray<ForgeReference> {
  const found = collector();
  addTextReferences(text, found);
  return found.list();
}

// One simple command: up to an unquoted separator. Quoted arguments may hold separators.
const SIMPLE_COMMAND = /(?:"(?:\\.|[^"\\])*"|'[^']*'|[^"';&|\n])+/g;
const WORD = /"((?:\\.|[^"\\])*)"|'([^']*)'|([^\s"']+)/g;
const REPO_ARGUMENT = new RegExp(`^(?:[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/)?(${NAME})/(${NAME})$`);
// `gh` options whose value is the next word, so that it is not read as the item's number.
const VALUE_OPTIONS =
  /^(?:-[RbtFlamLqSHBfXA]|--(?:repo|body|title|body-file|label|assignee|milestone|limit|jq|json|search|head|base|comment|reason|template|field|raw-field|method|author|state|add-label|remove-label))$/;

function addCommandReferences(command: string, into: Collector): void {
  addTextReferences(command, into);
  if (command.includes("repos/")) {
    for (const match of command.matchAll(API_REFERENCE)) {
      into.add(repositoryName(match[1]!, match[2]!), Number(match[3] ?? 0), match.index);
    }
  }
  if (!/\bgh\b/.test(command)) return;
  let exported: string | undefined;
  for (const segment of command.matchAll(SIMPLE_COMMAND)) {
    const words = Array.from(segment[0].matchAll(WORD), (word) => ({
      text: word[1] ?? word[2] ?? word[3]!,
      offset: segment.index + word.index,
    }));
    let repo: string | undefined;
    const assigned = words.find((word) => word.text.startsWith("GH_REPO="));
    if (assigned) {
      const value = REPO_ARGUMENT.exec(assigned.text.slice("GH_REPO=".length));
      if (value) {
        repo = repositoryName(value[1]!, value[2]!);
        if (words[0]?.text === "export" || words.length === 1) exported = repo;
      }
    }
    const gh = words.findIndex((word) => word.text === "gh" || word.text.endsWith("/gh"));
    if (gh === -1) continue;
    const args = words.slice(gh + 1);
    const positional: typeof words = [];
    for (let index = 0; index < args.length; index++) {
      const { text } = args[index]!;
      const flag = /^(?:--repo=|-R=?)(.*)$/.exec(text);
      if (flag || text === "--repo") {
        const value = REPO_ARGUMENT.exec(flag?.[1] || (args[++index]?.text ?? ""));
        if (value) repo = repositoryName(value[1]!, value[2]!);
      } else if (text.startsWith("-")) {
        if (VALUE_OPTIONS.test(text)) index++;
      } else {
        positional.push(args[index]!);
      }
    }
    repo ??= exported;
    const [group, verb, target] = positional;
    if (group?.text === "repo" && target) {
      const value = REPO_ARGUMENT.exec(target.text);
      if (value) into.add(repositoryName(value[1]!, value[2]!), 0, target.offset);
      continue;
    }
    if (group?.text !== "issue" && group?.text !== "pr") {
      if (repo !== undefined) into.add(repo, 0, words[gh]!.offset);
      continue;
    }
    // An item named by URL or `owner/repo#12` is already read from the text.
    const number = verb && target ? /^#?(\d+)$/.exec(target.text)?.[1] : undefined;
    if (number !== undefined) into.add(repo ?? "", Number(number), target!.offset);
    else if (repo !== undefined) into.add(repo, 0, words[gh]!.offset);
  }
}

/** The references a shell command reads or changes. */
export function commandReferences(command: string): ReadonlyArray<ForgeReference> {
  const found = collector();
  addCommandReferences(command, found);
  return found.list();
}

const NUMBER_KEYS = [
  "issue_number",
  "issueNumber",
  "pull_number",
  "pullNumber",
  "pull_request_number",
  "pullRequestNumber",
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The text of a tool's input that search reads and quotes. */
export function toolInputText(input: unknown): string {
  if (typeof input === "string") return input;
  if (isRecord(input) && typeof input.command === "string") return input.command;
  return JSON.stringify(input) ?? "";
}

/** The references a tool call's input names. */
export function toolReferences(input: unknown): ReadonlyArray<ForgeReference> {
  const found = collector();
  const text = toolInputText(input);
  addCommandReferences(text, found);
  const visit = (value: unknown, depth: number): void => {
    if (depth > 3 || !isRecord(value)) return;
    const owner = typeof value.owner === "string" ? value.owner : undefined;
    const name = typeof value.repo === "string" ? value.repo : undefined;
    const full = [value.repository, value.repo].find(
      (field): field is string => typeof field === "string" && REPO_ARGUMENT.test(field),
    );
    const pair = full === undefined ? undefined : REPO_ARGUMENT.exec(full)!;
    const repo =
      owner !== undefined && name !== undefined
        ? repositoryName(owner, name)
        : pair
          ? repositoryName(pair[1]!, pair[2]!)
          : undefined;
    if (repo !== undefined) {
      const key = NUMBER_KEYS.find((candidate) => Number(value[candidate]) > 0);
      const number = Number(value[key ?? "number"] ?? 0);
      found.add(repo, Number.isInteger(number) && number > 0 ? number : 0, 0);
    }
    for (const field of Object.values(value)) visit(field, depth + 1);
  };
  visit(input, 0);
  return found.list();
}

/** What a whole search query names, or null when it is not a reference. */
export interface ReferenceQuery {
  /** Lower-case `owner/repo`. */
  readonly repo: string;
  /** Null for a repository. */
  readonly number: number | null;
  /** A bare `owner/repo`, which may as well be a folder path, so text matches still count. */
  readonly bare: boolean;
}

const QUERY_URL = new RegExp(
  `^(?:https?://)?(?:www\\.)?([A-Za-z0-9.-]+\\.[A-Za-z]{2,})/(${NAME})/(${NAME})(?:/(?:-/)?${ITEM_ROUTE}/(\\d+)(?:/[^\\s?#]*)?)?/?(?:[?#]\\S*)?$`,
);
const QUERY_SCOPED = new RegExp(`^(${NAME})/(${NAME})(?:#(\\d+))?$`);

export function parseReferenceQuery(query: string): ReferenceQuery | null {
  const trimmed = query.trim();
  const url = QUERY_URL.exec(trimmed);
  if (url && (url[4] !== undefined || FORGE_HOSTS.test(url[1]!))) {
    return {
      repo: repositoryName(url[2]!, url[3]!),
      number: url[4] === undefined ? null : Number(url[4]),
      bare: false,
    };
  }
  const scoped = QUERY_SCOPED.exec(trimmed);
  if (!scoped) return null;
  return {
    repo: repositoryName(scoped[1]!, scoped[2]!),
    number: scoped[3] === undefined ? null : Number(scoped[3]),
    bare: scoped[3] === undefined,
  };
}
