import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type {
  OrchestrationV2ProviderFailure,
  OrchestrationV2TurnItemStatus,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { formatModelSlugName, resolveSelectableModel } from "@t3tools/shared/model";
import { fileDisplayName } from "@t3tools/shared/path";
import { graphemeCutIndex, trimCutPrefix } from "@t3tools/shared/String";
import { resolveModelShortName } from "../providerClients.ts";
import { isTerminalSubagentStatus } from "./subagentRuntime.ts";
import { readableThreadPlace, shownThreadFolder } from "./threadPlace.ts";
import * as DateTime from "effect/DateTime";
import { mSource, msg, plural, part } from "gt-i18n";
import type { M } from "gt-i18n";

export function subagentGroupSummary(
  members: ReadonlyArray<{ readonly status: OrchestrationV2TurnItemStatus }>,
  resolve: M = mSource,
) {
  const active = members.some(
    ({ status }) => status === "pending" || status === "running" || status === "waiting",
  );
  return {
    label: active
      ? resolve(
          msg`${plural(
            { count: members.length },
            {
              one: part`Kicked off ${{ count: members.length }} subagent`,
              other: part`Kicked off ${{ count: members.length }} subagents`,
            },
          )}`,
        )
      : resolve(
          msg`${plural(
            { count: members.length },
            {
              one: part`Ran ${{ count: members.length }} subagent`,
              other: part`Ran ${{ count: members.length }} subagents`,
            },
          )}`,
        ),
    active,
    failed: members.some(({ status }) => status === "failed"),
  };
}

const SUBAGENT_STATUS_COUNTS = {
  working: ({ count }: { count: number }) => msg`${{ count }} working`,
  done: ({ count }: { count: number }) => msg`${{ count }} done`,
  failed: ({ count }: { count: number }) => msg`${{ count }} failed`,
  stopped: ({ count }: { count: number }) => msg`${{ count }} stopped`,
  idle: ({ count }: { count: number }) => msg`${{ count }} idle`,
};

export function summarizeSubagentStatuses(
  statuses: ReadonlyArray<OrchestrationV2TurnItemStatus>,
  resolve: M = mSource,
): string {
  const counts = { working: 0, done: 0, failed: 0, stopped: 0, idle: 0 };
  for (const status of statuses) {
    if (status === "pending" || status === "running" || status === "waiting") counts.working += 1;
    else if (status === "completed") counts.done += 1;
    else if (status === "failed") counts.failed += 1;
    else if (status === "idle") counts.idle += 1;
    else counts.stopped += 1;
  }
  return (Object.keys(counts) as Array<keyof typeof counts>)
    .filter((key) => counts[key] > 0)
    .map((key) => resolve(SUBAGENT_STATUS_COUNTS[key]({ count: counts[key] })))
    .join(" · ");
}

export function formatSubagentDisplayTitle(title: string): string {
  const displayTitle = title.replace(/^Subagent:\s*/i, "");
  const path = /^\/root\/(?:[^/]+\/)*([^/]+)\/?$/u.exec(displayTitle);
  if (path === null) return displayTitle;

  const name = path[1]!.replace(/[_\s]+/gu, " ").trim();
  return name.replace(/(^|\s)\S/gu, (letter) => letter.toUpperCase()) || displayTitle;
}

export function resolveSubagentMetadata(
  input: {
    readonly model: string | null;
    readonly modelSelection?: Pick<ModelSelection, "model"> | undefined;
    readonly provider?: Pick<ServerProvider, "driver" | "models"> | null | undefined;
    readonly parentThread?:
      | Pick<OrchestrationV2ThreadShell, "projectId" | "worktreePath" | "unreadableFields">
      | null
      | undefined;
    readonly childThread?:
      | Pick<OrchestrationV2ThreadShell, "branch" | "worktreePath" | "unreadableFields">
      | null
      | undefined;
    readonly parentProject?: Pick<OrchestrationProjectShell, "workspaceRoot"> | null | undefined;
    readonly childProject?:
      | Pick<OrchestrationProjectShell, "id" | "title" | "workspaceRoot">
      | null
      | undefined;
  },
  resolve: M = mSource,
) {
  const model = input.model?.trim() || input.modelSelection?.model.trim();
  // A reported ID outside the catalog (e.g. one encoding the effort) can still have a catalog selection.
  const slug = input.provider
    ? (resolveSelectableModel(input.provider.driver, model, input.provider.models) ??
      resolveSelectableModel(
        input.provider.driver,
        input.modelSelection?.model,
        input.provider.models,
      ))
    : model;
  const catalogModel = input.provider?.models.find((candidate) => candidate.slug === slug);
  const reportedLabel = catalogModel
    ? (resolveModelShortName(catalogModel, input.provider?.driver) ?? catalogModel.name)
    : model
      ? formatModelSlugName(model)
      : resolve(msg("Not reported"));
  const qualifier = catalogModel?.subProvider?.trim();
  const modelLabel = qualifier
    ? reportedLabel
        .replace(
          new RegExp(
            `^${qualifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s*[.:/-]\\s*|\\s+)`,
            "iu",
          ),
          "",
        )
        .trim() || reportedLabel
    : reportedLabel;
  const parentWorkspace = input.parentThread
    ? shownThreadFolder(input.parentThread, input.parentProject?.workspaceRoot)
    : input.parentProject?.workspaceRoot;
  const childWorkspace = input.childThread
    ? shownThreadFolder(input.childThread, input.childProject?.workspaceRoot)
    : input.childProject?.workspaceRoot;
  const childBranch = input.childThread && readableThreadPlace(input.childThread).branch;
  const workspace = [
    ...(input.parentThread &&
    input.childProject &&
    input.childProject.id !== input.parentThread.projectId
      ? [
          {
            label: resolve(msg({ context: "field label" })`Project`),
            value: input.childProject.title,
          },
        ]
      : []),
    ...(parentWorkspace && childWorkspace && parentWorkspace !== childWorkspace
      ? [
          {
            label: childBranch
              ? resolve(msg({ context: "field label" })`Branch`)
              : input.childThread?.worktreePath
                ? resolve(msg({ context: "field label" })`Worktree`)
                : resolve(msg({ context: "field label" })`Workspace`),
            value: childBranch ?? fileDisplayName(childWorkspace),
          },
        ]
      : []),
  ];
  return { modelLabel, modelSlug: slug ?? model ?? null, workspace };
}

interface SubagentFailureInput {
  readonly status: OrchestrationV2TurnItemStatus;
  readonly failure?: OrchestrationV2ProviderFailure | undefined;
}

const formatReset = (iso: string) =>
  DateTime.formatLocal(DateTime.makeUnsafe(iso), {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** The label for how a task failed, when that says more than that it did. */
export function subagentFailureLabel(
  { status, failure }: SubagentFailureInput,
  resolve: M = mSource,
): string | null {
  return status === "failed" && failure?.class === "usage_limit"
    ? resolve(msg("Usage limit reached"))
    : null;
}

/**
 * Why a delegated task failed. Null when it did not, from a server that does not say, and for a
 * failure of no known class, where the result says as much and also holds what the child wrote.
 */
export function subagentFailureText(
  { status, failure }: SubagentFailureInput,
  resolve: M = mSource,
  upcoming: (iso: string) => string = formatReset,
): string | null {
  if (status !== "failed" || failure === undefined || failure.class === "unknown") return null;
  return failure.class === "usage_limit" && failure.resetAt != null
    ? resolve(msg`Usage limit reached. Resets ${{ time: upcoming(failure.resetAt) }}`)
    : failure.message;
}

export function subagentDetailPreview(
  input: SubagentFailureInput & {
    readonly result?: string | null | undefined;
    readonly progress?: string | null | undefined;
  },
  resolve: M = mSource,
  upcoming?: (iso: string) => string,
): string | null {
  const failure = subagentFailureText(input, resolve, upcoming);
  if (failure !== null) {
    return subagentDetailPreview({ status: input.status, result: failure });
  }
  const terminal = isTerminalSubagentStatus(input.status);
  const preferred = terminal ? input.result : input.progress;
  const fallback = terminal ? input.progress : input.result;
  const detail = preferred?.trimStart() || fallback?.trimStart() || "";
  if (detail.length <= 280) return detail.trimEnd().replace(/\s+/gu, " ") || null;
  const whitespace = /\s+/uy;
  const characters: string[] = [];
  let units = 0;
  for (let index = 0; index < detail.length;) {
    whitespace.lastIndex = index;
    const gap = whitespace.exec(detail);
    if (gap) {
      index += gap[0].length;
      if (index === detail.length) break;
      if (characters.length > 0) {
        if (units + 1 > 280) {
          return `${trimCutPrefix(characters.join(""), " ")}…`;
        }
        characters.push(" ");
        units += 1;
      }
    }
    const character = String.fromCodePoint(detail.codePointAt(index) ?? 0);
    index += character.length;
    if (units + character.length > 280) {
      const end = characters.length;
      characters.push(character);
      const cut = graphemeCutIndex(characters, end);
      return `${trimCutPrefix(characters.slice(0, cut).join(""), characters[cut] ?? "")}…`;
    }
    characters.push(character);
    units += character.length;
  }
  return characters.join("") || null;
}

const CHILD_TASK_ENDED = /^Child task ended with status\b/i;

/**
 * Markdown as the text it stands for, lines kept. Headings and bullets are read per line, so this
 * runs before anything joins the lines: after that a `#` in a sentence looks like a heading.
 */
function markdownText(markdown: string): string {
  if (!/[[#*`_-]/.test(markdown)) return markdown;
  return (
    markdown
      // Brackets that are no link are matched and kept whole: retrying from each `[` is quadratic.
      .replace(
        /!?\[([^\]]+)(?:$|\](\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\))?)/g,
        (match, label: string, destination?: string) => (destination === undefined ? match : label),
      )
      .replace(/^[ \t]*[-*][ \t]+/gm, "")
      .replace(/^[ \t]{0,3}#{1,6}[ \t]+(?=\S)/gm, "")
      // Odd parts are code spans, where `*` and `_` are literal.
      .split(/(`[^`\n]+`)/)
      .map((part, index) =>
        index % 2 === 1
          ? part.slice(1, -1)
          : part
              .replace(/`/g, "")
              // Delimiters must hug words, which leaves globs, products and snake_case alone.
              .replace(/(?<![\w*\\/])(\*{2,3})(?=[^\s*/])([^\n]+?)(?<=[^\s*/])\1(?![\w*/])/g, "$2")
              .replace(
                /(?<![\w*\\/])([*_])(?=[\p{L}\p{N}"'(])([^*_\n]+?)(?<=[^\s*_/])\1(?![\w*/])/gu,
                "$2",
              ),
      )
      .join("")
  );
}

export function subagentCardDetail(detail: string | null | undefined): string | null {
  if (!detail || CHILD_TASK_ENDED.test(detail)) return null;
  return markdownText(detail).replace(/\s+/g, " ").trim() || null;
}

/** The one-line preview of a subagent's progress or result, as plain text. */
export function subagentCardPreview(
  input: Parameters<typeof subagentDetailPreview>[0],
  resolve: M = mSource,
  upcoming?: (iso: string) => string,
): string | null {
  const preview = subagentDetailPreview(
    {
      status: input.status,
      failure: input.failure,
      result: input.result && markdownText(input.result),
      progress: input.progress && markdownText(input.progress),
    },
    resolve,
    upcoming,
  );
  return preview === null || CHILD_TASK_ENDED.test(preview) ? null : preview;
}
