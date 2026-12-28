import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { T3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Struct from "effect/Struct";
import type * as Tool from "effect/ai/Tool";

import type { McpInvocationScope } from "./McpInvocationContext.ts";
import type { DeviceStandardToolkit } from "./toolkits/device/tools.ts";
import type { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import type { HomeWidgetToolkit } from "./toolkits/homeWidgets/tools.ts";
import type { IssuesToolkit } from "./toolkits/issues/tools.ts";
import type { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import type { PreviewControlsToolkit } from "./toolkits/previewControls/tools.ts";
import type { ProjectToolkit } from "./toolkits/project/tools.ts";
import type { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
import type { ThreadToolkit } from "./toolkits/thread/tools.ts";
import type { WorktreeToolkit } from "./toolkits/worktree/tools.ts";

type Reply = Readonly<Record<string, unknown>>;

/**
 * What an agent's row does with a field when the call names no `fields`. `always` is in every row,
 * whatever the call names. `shown` is there, `set` only when it is not null, false, zero or empty,
 * and `asked` only when named. A function gives what to show, or undefined for nothing. `withheld`
 * is never listed.
 */
type FieldDecision =
  | "always"
  | "shown"
  | "set"
  | "asked"
  | "withheld"
  | ((value: unknown, reply: Reply, row: object) => unknown);

interface ListPolicy {
  /** The field of the reply with the rows: an array, or a record of them by name. */
  readonly rows: string;
  /** Undefined for rows that are plain ids. */
  readonly fields?: Readonly<Record<string, FieldDecision>> | undefined;
  /**
   * `slice`: the handler gives every row, and is cut here. A caller that names no page gets them all.
   * `offset`: it pages by row number. `counted`: so too, over rows it may not return, so it also cuts.
   * `own`: it pages by a cursor only it can move.
   */
  readonly paging: "slice" | "offset" | "counted" | "own";
  /**
   * The fields that together name a row, for a cursor to name the last one given. A `slice` without
   * them has rows that are plain ids, or named by the record.
   */
  readonly keyedBy?: ReadonlyArray<string>;
  /** The fields to order the pages of a `slice` by, where its rows change places between calls. */
  readonly pagedInOrderOf?: ReadonlyArray<string>;
  /** The page of an agent in a thread here that names no `limit`. */
  readonly agentLimit: number;
  /** The longest page any release of an `offset` or `counted` tool gives: one refuses a longer. */
  readonly maximum?: number;
  /** Took `limit` before it had a cursor, so a `limit` alone does not say the caller can page. */
  readonly limitAloneIsOneReply?: true;
  /** The `action` that lists, for a tool with others. */
  readonly action?: string;
  /** An argument that names one row, which is then shown whole. */
  readonly oneRowBy?: string;
}

type Tools = typeof DeviceStandardToolkit.tools &
  typeof EnvironmentToolkit.tools &
  typeof HomeWidgetToolkit.tools &
  typeof IssuesToolkit.tools &
  typeof OrchestratorToolkit.tools &
  typeof PreviewControlsToolkit.tools &
  typeof ProjectToolkit.tools &
  typeof PullRequestsToolkit.tools &
  typeof ThreadToolkit.tools &
  typeof WorktreeToolkit.tools;

/** The named keys of each member of `T`: a tool without parameters takes a record of nothing. */
type KeyOf<T> = T extends unknown ? (string extends keyof T ? never : keyof T & string) : never;
type ParameterOf<Name> = Name extends keyof Tools ? KeyOf<Tool.Parameters<Tools[Name]>> : never;
type ReplyOf<Name> = Name extends keyof Tools ? Tool.Success<Tools[Name]> : never;
type RowOf<Replies, Rows> = Replies extends unknown
  ? Rows extends keyof Replies
    ? Replies[Rows] extends ReadonlyArray<infer Row>
      ? Row
      : Replies[Rows] extends Readonly<Record<string, infer Row>>
        ? Row
        : never
    : never
  : never;

type PolicyFor<Name, Rows extends string, Row> = [Row] extends [never]
  ? never
  : [Row] extends [string]
    ? ListPolicy & { readonly rows: Rows; readonly fields?: undefined }
    : "fields" extends ParameterOf<Name>
      ? ListPolicy & {
          readonly rows: Rows;
          // Every field of a row, so one added later does not compile until it is decided here. One
          // the result schema needs is in every row, or a reply without it could not be encoded.
          readonly fields: {
            readonly [Field in KeyOf<Row>]: Row extends { readonly [Key in Field]: unknown }
              ? "always"
              : FieldDecision;
          };
        }
      : never;

const NOT_A_LIST = "not a list";

/** The models of a provider that cannot run a child task would only crowd out one that can. */
const ofRunnable = (value: unknown, _reply: Reply, row: object) =>
  Predicate.hasProperty(row, "canRunChildTask") && row.canRunChildTask === false
    ? undefined
    : value;

/** A tool that takes `fields` lists, and one that takes no page cannot be said to. */
type DecisionFor<Name> =
  "limit" extends ParameterOf<Name>
    ? | {
          [Rows in KeyOf<ReplyOf<Name>>]: PolicyFor<Name, Rows, RowOf<ReplyOf<Name>, Rows>>;
        }[KeyOf<ReplyOf<Name>>]
      | ("fields" extends ParameterOf<Name> ? never : typeof NOT_A_LIST)
    : typeof NOT_A_LIST;

/**
 * Every tool, and how it lists or that it does not. An agent in a thread here gets the page and
 * the fields decided here. A linked environment, the CLI and outside clients may decode a reply
 * with an older schema, so they get neither unless they name `limit`, `cursor` or `fields`.
 */
const LIST_TOOLS = {
  list_scheduled_tasks: {
    rows: "tasks",
    paging: "slice",
    keyedBy: ["scheduledTaskId"],
    agentLimit: 20,
    oneRowBy: "scheduledTaskId",
    fields: {
      scheduledTaskId: "always",
      title: "always",
      prompt: "asked",
      enabled: "shown",
      projectId: "asked",
      boundThreadId: "set",
      freshSession: "set",
      sendMode: (mode) => (mode === "queue" ? undefined : mode),
      schedule: "shown",
      nextRunAt: "shown",
      lastRunStatus: "shown",
      lastRunQueued: "set",
      // A bearer URL.
      webhookUrl: "withheld",
      webhookSignature: "shown",
      blockedByPolicy: "shown",
    },
  },
  orchestrator_capabilities: {
    rows: "providers",
    paging: "slice",
    keyedBy: ["providerInstanceId"],
    agentLimit: 10,
    fields: {
      providerInstanceId: "always",
      driverKind: "always",
      displayName: "set",
      models: ofRunnable,
      omittedModels: ofRunnable,
      runtimeModes: "shown",
      canRunChildTask: "always",
      canRunCrossProviderChildTask: "asked",
      constraints: "set",
    },
  },
  t3_environment_links: {
    rows: "links",
    paging: "slice",
    keyedBy: ["environmentId"],
    agentLimit: 20,
    fields: {
      environmentId: "always",
      label: "always",
      status: "shown",
      access: "shown",
      expiresAt: "asked",
      lastError: "set",
    },
  },
  t3_thread_list: {
    rows: "threads",
    paging: "counted",
    keyedBy: ["threadId"],
    maximum: 100,
    agentLimit: 10,
    fields: {
      threadId: "always",
      title: "always",
      status: "always",
      // The list already names its project, unless it lists all of them.
      projectId: (projectId, reply) => (projectId === reply.projectId ? undefined : projectId),
      link: "shown",
      createdBy: "shown",
      creationSource: "shown",
      latestRunId: "asked",
      providerInstanceId: "shown",
      model: "shown",
      runtimeMode: "shown",
      interactionMode: (mode) => (mode === "default" ? undefined : mode),
      linkedPullRequest: "set",
      pullRequests: "set",
      pullRequestCount: "set",
      openPullRequestCount: "set",
      // `settledAt` and `snoozedUntil` say the same, and are null when it is neither.
      settled: "asked",
      settledAt: "shown",
      snoozed: "asked",
      snoozedUntil: "shown",
      pinned: "set",
      group: "shown",
      blockedOnThreadWait: "set",
      pendingBackgroundTasks: "set",
      liveness: "set",
      waitingForInput: "set",
      parentThreadId: "set",
      relationshipToParent: "set",
      readOnly: "shown",
      movedTo: "shown",
      delegatedFrom: "shown",
      archivedAt: "shown",
      itemCount: "shown",
      createdAt: "shown",
      updatedAt: "shown",
    },
  },
  t3_project_list: {
    rows: "projects",
    paging: "offset",
    keyedBy: ["id"],
    maximum: 100,
    agentLimit: 20,
    fields: {
      id: "always",
      title: "always",
      workspaceRoot: "always",
      repositoryIdentity: (identity) =>
        Predicate.hasProperty(identity, "canonicalKey")
          ? { canonicalKey: identity.canonicalKey }
          : undefined,
      faviconPath: "asked",
      projectIcon: "asked",
      defaultModelSelection: "asked",
      defaultThreadEnvMode: "asked",
      autoPull: "asked",
      scripts: "asked",
      trackedFolders: "set",
      pinnedAt: "set",
      archivedAt: "set",
      createdAt: "asked",
      updatedAt: "asked",
      deletedAt: "asked",
      unreadableFields: "set",
    },
  },
  t3_queue: {
    rows: "items",
    paging: "offset",
    keyedBy: ["queuedRunId"],
    maximum: 100,
    agentLimit: 10,
    action: "list",
    fields: {
      queuedRunId: "always",
      text: "shown",
      truncated: "set",
      position: "shown",
      waitReason: "shown",
      holdCause: "shown",
      sender: "shown",
      queuedAt: "shown",
      noticesAhead: "set",
    },
  },
  t3_pending_request: {
    rows: "requestIds",
    paging: "slice",
    agentLimit: 50,
    action: "list",
  },
  t3_thread_transfer: {
    rows: "transfers",
    paging: "slice",
    keyedBy: ["id"],
    agentLimit: 20,
    action: "status",
    fields: {
      id: "always",
      sourceThreadId: "shown",
      targetThreadId: "shown",
      status: "shown",
    },
  },
  t3_thread_search: {
    rows: "matches",
    paging: "slice",
    keyedBy: ["threadId"],
    // As many as a search finds, so only size cuts the page.
    agentLimit: 50,
    limitAloneIsOneReply: true,
    fields: {
      threadId: "always",
      title: "always",
      projectId: "asked",
      link: "shown",
      source: "shown",
      snippet: "set",
      messageCreatedAt: "asked",
    },
  },
  t3_mcp_servers_read: {
    rows: "servers",
    paging: "slice",
    agentLimit: 20,
    // `t3_mcp_server_update` replaces a server whole, so a field left out here would be lost there.
    fields: {
      enabled: "shown",
      command: "shown",
      args: "shown",
      eager: "shown",
      env: "shown",
      url: "shown",
      headers: "shown",
      oauth: "shown",
    },
  },
  t3_widget_list: {
    rows: "widgets",
    paging: "slice",
    keyedBy: ["id"],
    // The one changed last comes first.
    pagedInOrderOf: ["createdAt", "id"],
    agentLimit: 10,
    fields: {
      id: "always",
      title: "always",
      elements: "shown",
      threadId: "asked",
      createdAt: "asked",
      updatedAt: "asked",
    },
  },
  t3_preview_list: {
    rows: "sessions",
    paging: "offset",
    keyedBy: ["tabId"],
    maximum: 50,
    agentLimit: 20,
    fields: {
      tabId: "always",
      // Says whether an agent can automate the tab.
      runtime: "always",
      navStatus: "shown",
      threadId: "asked",
      canGoBack: "asked",
      canGoForward: "asked",
      viewport: "asked",
      colorScheme: "asked",
      zoomFactor: "asked",
      profileId: "asked",
      headless: "asked",
      automationOwner: "asked",
      reveal: "asked",
      revealRequest: "asked",
      openerTabId: "set",
      updatedAt: "asked",
    },
  },
  t3_worktree_list: {
    rows: "refs",
    paging: "offset",
    keyedBy: ["name"],
    maximum: 200,
    agentLimit: 50,
    fields: {
      name: "always",
      isRemote: "set",
      remoteName: "set",
      upstreamRef: "asked",
      current: "set",
      isDefault: "set",
      worktreePath: "set",
    },
  },
  device_list: {
    rows: "devices",
    paging: "slice",
    keyedBy: ["hostId", "id"],
    // Each host's come after the others' once it is listed again.
    pagedInOrderOf: ["hostId", "platform", "name", "id"],
    agentLimit: 50,
    fields: {
      hostId: "always",
      id: "always",
      platform: "shown",
      name: "shown",
      version: "shown",
      booted: "shown",
      physical: "shown",
    },
  },
  list_thread_pull_requests: {
    rows: "pullRequests",
    paging: "own",
    agentLimit: 20,
    fields: {
      url: "always",
      number: "always",
      repository: "shown",
      host: "asked",
      source: "asked",
      watching: "set",
      state: "shown",
      title: "shown",
      headBranch: "shown",
      baseBranch: "shown",
      isDraft: "set",
      stack: "set",
    },
  },
  pull_request_list: {
    rows: "pullRequests",
    paging: "own",
    agentLimit: 15,
    fields: {
      url: "always",
      number: "always",
      title: "shown",
      author: "set",
      headBranch: "shown",
      baseBranch: "shown",
      state: "shown",
      isDraft: "set",
      reviewDecision: "set",
      checksState: "set",
      updatedAt: "shown",
    },
  },
  list_issues: {
    rows: "issues",
    paging: "own",
    agentLimit: 15,
    fields: {
      url: "always",
      key: "always",
      title: "shown",
      state: "shown",
      author: "set",
      assignees: "set",
      labels: "set",
      updatedAt: "shown",
      commentCount: "set",
      displayKey: "shown",
      projectId: "asked",
      tracker: "asked",
      host: "asked",
      scope: "asked",
    },
  },
  list_thread_issues: {
    rows: "issues",
    paging: "slice",
    keyedBy: ["url"],
    agentLimit: 20,
    fields: {
      url: "always",
      key: "always",
      title: "shown",
      projectId: "shown",
      source: "asked",
      displayKey: "shown",
      tracker: "asked",
      host: "asked",
      scope: "asked",
    },
  },

  // Pages its runs itself, and no thread's agent is offered it.
  t3_workflow: NOT_A_LIST,
  // These page through one thing, not a list of them.
  t3_thread_read: NOT_A_LIST,
  pull_request_read: NOT_A_LIST,
  ci_logs: NOT_A_LIST,

  link_pull_request: NOT_A_LIST,
  link_pull_requests: NOT_A_LIST,
  unlink_pull_request: NOT_A_LIST,
  unlink_pull_requests: NOT_A_LIST,
  watch_pull_request: NOT_A_LIST,
  unwatch_pull_request: NOT_A_LIST,
  write_pull_request_guides: NOT_A_LIST,
  read_pull_request_guide: NOT_A_LIST,
  read_issue: NOT_A_LIST,
  create_issue: NOT_A_LIST,
  comment_on_issue: NOT_A_LIST,
  set_issue_state: NOT_A_LIST,
  link_issue: NOT_A_LIST,
  unlink_issue: NOT_A_LIST,
  pull_request_create: NOT_A_LIST,
  pull_request_update: NOT_A_LIST,
  pull_request_respond: NOT_A_LIST,
  pull_request_review: NOT_A_LIST,
  ci_rerun: NOT_A_LIST,
  pull_request_merge: NOT_A_LIST,
  delegate_task: NOT_A_LIST,
  task_status: NOT_A_LIST,
  task_cancel: NOT_A_LIST,
  schedule_task: NOT_A_LIST,
  update_scheduled_task: NOT_A_LIST,
  delete_scheduled_task: NOT_A_LIST,
  request_secret: NOT_A_LIST,
  create_threads: NOT_A_LIST,
  t3_thread_start: NOT_A_LIST,
  t3_thread_send: NOT_A_LIST,
  t3_thread_wait: NOT_A_LIST,
  t3_workflow_stop: NOT_A_LIST,
  t3_background_wait: NOT_A_LIST,
  t3_thread_interrupt: NOT_A_LIST,
  t3_thread_force_stop: NOT_A_LIST,
  t3_worktree_handoff: NOT_A_LIST,
  t3_worktree_status: NOT_A_LIST,
  preview_status: NOT_A_LIST,
  preview_open: NOT_A_LIST,
  preview_navigate: NOT_A_LIST,
  preview_dialog: NOT_A_LIST,
  preview_snapshot: NOT_A_LIST,
  preview_act: NOT_A_LIST,
  preview_click: NOT_A_LIST,
  preview_press: NOT_A_LIST,
  preview_type: NOT_A_LIST,
  preview_hover: NOT_A_LIST,
  preview_select: NOT_A_LIST,
  preview_drag: NOT_A_LIST,
  preview_upload: NOT_A_LIST,
  preview_scroll: NOT_A_LIST,
  preview_resize: NOT_A_LIST,
  preview_evaluate: NOT_A_LIST,
  preview_wait_for: NOT_A_LIST,
  preview_set_appearance: NOT_A_LIST,
  preview_recording_start: NOT_A_LIST,
  preview_recording_stop: NOT_A_LIST,
  device_open: NOT_A_LIST,
  device_screenshot: NOT_A_LIST,
  device_close: NOT_A_LIST,
  run_scheduled_task_now: NOT_A_LIST,
  t3_submit_output: NOT_A_LIST,
  t3_queue_list: NOT_A_LIST,
  t3_queue_read: NOT_A_LIST,
  t3_queue_edit: NOT_A_LIST,
  t3_queue_cancel: NOT_A_LIST,
  t3_queue_reorder: NOT_A_LIST,
  t3_queue_promote_to_steer: NOT_A_LIST,
  t3_pending_request_list: NOT_A_LIST,
  t3_pending_request_read: NOT_A_LIST,
  t3_pending_request_respond: NOT_A_LIST,
  t3_pending_request_relay: NOT_A_LIST,
  t3_thread_configuration: NOT_A_LIST,
  t3_thread_configure: NOT_A_LIST,
  t3_thread_fork: NOT_A_LIST,
  t3_thread_merge_back: NOT_A_LIST,
  t3_thread_transfers: NOT_A_LIST,
  t3_thread_organize: NOT_A_LIST,
  t3_thread_group: NOT_A_LIST,
  t3_thread_update: NOT_A_LIST,
  t3_preview_close: NOT_A_LIST,
  t3_environment_read: NOT_A_LIST,
  t3_thread_handoff: NOT_A_LIST,
  t3_environment_link: NOT_A_LIST,
  t3_environment_unlink: NOT_A_LIST,
  t3_environment_preferences_update: NOT_A_LIST,
  t3_theme_read: NOT_A_LIST,
  t3_theme_set: NOT_A_LIST,
  t3_widget_set: NOT_A_LIST,
  t3_widget_delete: NOT_A_LIST,
  t3_mcp_server_update: NOT_A_LIST,
  t3_thread_launch: NOT_A_LIST,
  t3_thread_import: NOT_A_LIST,
  t3_project_read: NOT_A_LIST,
  t3_project_create: NOT_A_LIST,
  t3_project_update: NOT_A_LIST,
  t3_project_delete: NOT_A_LIST,
  t3_project_clone: NOT_A_LIST,
  t3_attachment_prepare_upload: NOT_A_LIST,
  t3_attachment_discard: NOT_A_LIST,
  t3_thread_send_attachments: NOT_A_LIST,
  html_preview: NOT_A_LIST,
  html_render: NOT_A_LIST,
  send_to_user: NOT_A_LIST,
  t3_feedback: NOT_A_LIST,
  tool_search: NOT_A_LIST,
} satisfies { readonly [Name in T3McpToolId]: DecisionFor<Name> };

const decisions: Readonly<Record<string, ListPolicy | typeof NOT_A_LIST>> = LIST_TOOLS;

/** The policy of each tool that lists, by name. */
export const listPolicies: ReadonlyMap<string, ListPolicy> = new Map(
  Object.entries(decisions).flatMap(([name, decision]) =>
    decision === NOT_A_LIST ? [] : [[name, decision] as const],
  ),
);

/** The largest list reply an agent in a thread here gets, unless its first row alone is larger. */
export const AGENT_LIST_MAX_BYTES = 12_000;

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");

/** How many leading rows fit `maxBytes` beside `envelope`. Never zero while there is a row, so paging moves on. */
export const rowsWithinBytes = (
  envelope: object,
  rows: ReadonlyArray<unknown>,
  maxBytes: number,
) => {
  let bytes = jsonBytes(envelope);
  let count = 0;
  for (const row of rows) {
    bytes += jsonBytes(row) + 1;
    if (count > 0 && bytes > maxBytes) break;
    count += 1;
  }
  return count;
};

const isUnset = (value: unknown) =>
  !value || (typeof value === "object" && Object.keys(value).length === 0);

const shownValue = (decision: FieldDecision, value: unknown, reply: Reply, row: object) => {
  if (typeof decision === "function") return decision(value, reply, row);
  if (decision === "asked" || (decision === "set" && isUnset(value))) return undefined;
  return value;
};

/** `row` with the fields named, or without any the ones an agent gets by default. */
const rowFor = (
  decided: Readonly<Record<string, FieldDecision>>,
  named: ReadonlyArray<string> | undefined,
  row: object,
  reply: Reply,
) =>
  Object.fromEntries(
    Object.entries(row).flatMap(([name, value]) => {
      const decision = decided[name] ?? "shown";
      if (decision === "withheld") return [];
      if (decision === "always") return [[name, value]];
      const shown =
        named === undefined
          ? shownValue(decision, value, reply, row)
          : named.includes(name)
            ? value
            : undefined;
      return shown === undefined ? [] : [[name, shown]];
    }),
  );

type ListScope = Pick<McpInvocationScope, "thread" | "client">;

/** The page and fields a call names. */
interface ListArguments {
  readonly limit?: number | undefined;
  readonly cursor?: unknown;
  readonly fields?: ReadonlyArray<string> | undefined;
}

// An empty list is no choice: clients that fill every optional field send `[]`.
const namedFields = ({ fields }: ListArguments) =>
  fields === undefined || fields.length === 0 ? undefined : fields;

/** `rows` of the tool `name` for this caller, whose `reply` is what surrounds them. */
export const listRowsFor = <Row extends object>(
  name: string,
  scope: ListScope,
  input: ListArguments,
  reply: Reply,
  rows: ReadonlyArray<Row>,
): ReadonlyArray<Row> => {
  const decided = listPolicies.get(name)?.fields;
  const named = namedFields(input);
  return decided === undefined || (scope.thread === undefined && named === undefined)
    ? rows
    : // Only drops fields the tool's result schema has as optional; the reply is encoded with it.
      rows.map((row) => rowFor(decided, named, row, reply) as Row);
};

const policyOf = (name: string, params: Reply) => {
  const policy = listPolicies.get(name);
  return policy === undefined || (policy.action !== undefined && params.action !== policy.action)
    ? undefined
    : policy;
};

/** Refuses a field `name` does not list. A linked environment may be newer, so its are passed over. */
const checkFields = (
  name: string,
  { fields = {} }: ListPolicy,
  scope: ListScope,
  named: ReadonlyArray<string> | undefined,
) => {
  if (named === undefined || scope.client?.linked === true) return Effect.void;
  const offered = Object.keys(fields).filter((field) => fields[field] !== "withheld");
  const unknown = named.filter((field) => !offered.includes(field));
  return unknown.length === 0
    ? Effect.void
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `${name} has no field ${unknown.map((field) => `"${field}"`).join(", ")}. Fields: ${offered.join(", ")}.`,
        }),
      );
};

type Entry = readonly [key: string, row: unknown];

/** What a cursor calls a row. */
const rowKey = ({ keyedBy }: ListPolicy, [key, row]: Entry) => {
  if (typeof row === "string") return row;
  return keyedBy === undefined || !Predicate.isObject(row)
    ? key
    : keyedBy.map((field) => String(row[field])).join(" ");
};

// By number, so an iPhone 9 comes before an iPhone 17.
const text = new Intl.Collator("en", { numeric: true });

const inPageOrder = ({ pagedInOrderOf }: ListPolicy, rows: ReadonlyArray<Entry>) =>
  pagedInOrderOf === undefined
    ? rows
    : rows.toSorted(([, left], [, right]) => {
        if (!Predicate.isObject(left) || !Predicate.isObject(right)) return 0;
        for (const field of pagedInOrderOf) {
          const order = text.compare(String(left[field]), String(right[field]));
          if (order !== 0) return order;
        }
        return 0;
      });

/** Without a row number to move, a page is the handler's to cut. */
const cutsItsOwn = ({ paging }: ListPolicy) => paging === "own" || paging === "counted";

const cursorAfter = (policy: ListPolicy, page: ReadonlyArray<Entry>) => {
  const last = page.at(-1);
  return last === undefined ? null : rowKey(policy, last);
};

const rowGone = (name: string) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: `The list changed at the row this cursor names. Call ${name} again without a cursor.`,
  });

/** The row number a handler is called with: `readOffset` takes an agent's cursor apart before. */
export const offsetOf = (cursor: unknown) => (typeof cursor === "number" ? cursor : 0);

/** An agent's cursor into a list paged by row number: how many rows came before, and the last. */
export const offsetCursor = (offset: number, last: string) => `${offset}:${last}`;

/** Takes a cursor apart. One without `after` is a plain number, as links and clients have. */
export const readOffset = (name: string, cursor: unknown) => {
  if (typeof cursor !== "string" || cursor === "")
    return Effect.succeed({ start: offsetOf(cursor), after: undefined });
  const [, digits, after] = /^(\d+)(?::(.+))?$/s.exec(cursor) ?? [];
  const start = Number(digits);
  return Number.isSafeInteger(start) && (start > 0 || after === undefined)
    ? Effect.succeed({ start, after })
    : Effect.fail(rowGone(name));
};

/** Refuses a page whose first row is not `after`, the last one given, since rows have moved. */
export const checkResumed = (name: string, after: string | undefined, first: string | undefined) =>
  after === undefined || first === after ? Effect.void : Effect.fail(rowGone(name));

/** The reply with this caller's fields, and for an agent no more rows than fit its budget. */
const fitReply = (
  policy: ListPolicy,
  scope: ListScope,
  input: ListArguments & Reply,
  reply: Reply,
): Reply => {
  const listed = reply[policy.rows];
  if (!Predicate.isObjectOrArray(listed)) return reply;
  const isRecord = !Array.isArray(listed);
  const named = namedFields(input);
  const agent = scope.thread !== undefined;
  const wholeRow = policy.oneRowBy !== undefined && input[policy.oneRowBy] !== undefined;
  const { fields } = policy;
  const shaped = (row: unknown) =>
    fields === undefined ||
    !Predicate.isObject(row) ||
    (named === undefined && (!agent || wholeRow))
      ? row
      : rowFor(fields, named, row, reply);
  const rows = Object.entries(listed).map(([key, row]) => [key, shaped(row)] as const);
  const withRows = (kept: typeof rows) => ({
    ...reply,
    [policy.rows]: isRecord ? Object.fromEntries(kept) : kept.map(([, row]) => row),
  });
  // Without a cursor to continue from, as from a linked environment that cannot page, all stay.
  if (!agent || cutsItsOwn(policy) || reply.nextCursor === undefined) return withRows(rows);
  const start = offsetOf(input.cursor);
  const widest = rows.reduce((widest, entry) => {
    const key = rowKey(policy, entry);
    return key.length > widest.length ? key : widest;
  }, "");
  const kept = rowsWithinBytes(
    { ...reply, [policy.rows]: [], nextCursor: offsetCursor(start + rows.length, widest) },
    isRecord ? rows : rows.map(([, row]) => row),
    AGENT_LIST_MAX_BYTES,
  );
  if (kept === rows.length) return withRows(rows);
  const page = rows.slice(0, kept);
  return {
    ...withRows(page),
    nextCursor: policy.paging === "slice" ? cursorAfter(policy, page) : start + kept,
  };
};

/**
 * One page of a list by row number. After a cursor of an agent it also asks for the last row that
 * agent got, at most `maximum` rows in all: `answer` checks that row, leaves it out, and gives an
 * agent such a cursor in turn. Any other caller gets a row number, as every release knows it.
 */
const offsetPage = Effect.fn("listTools.offsetPage")(function* (
  name: string,
  policy: ListPolicy,
  scope: ListScope,
  input: ListArguments & Reply,
  limit: number | undefined,
  maximum: number,
) {
  const { start, after } = yield* readOffset(name, input.cursor);
  const again = after === undefined ? 0 : 1;
  const answer = Effect.fn("listTools.offsetPage.answer")(function* (reply: unknown) {
    if (!Predicate.isObject(reply)) return reply;
    const listed = reply[policy.rows];
    if (!Array.isArray(listed)) return reply;
    const keyOf = (row: unknown) => (row === undefined ? undefined : rowKey(policy, ["", row]));
    yield* checkResumed(name, after, keyOf(listed[0]));
    const fitted = fitReply(
      policy,
      scope,
      { ...input, cursor: start },
      { ...reply, [policy.rows]: listed.slice(again) },
    );
    const given = fitted[policy.rows];
    const last = Array.isArray(given) ? keyOf(given.at(-1)) : undefined;
    const { nextCursor } = fitted;
    // Fewer rows than were counted leave it open which one the number stands after.
    const known =
      scope.thread !== undefined &&
      last !== undefined &&
      typeof nextCursor === "number" &&
      Array.isArray(given) &&
      given.length === nextCursor - start;
    return known ? { ...fitted, nextCursor: offsetCursor(nextCursor, last) } : fitted;
  });
  const params: Reply = {
    ...(input.cursor === undefined ? {} : { cursor: start - again }),
    ...(limit === undefined ? {} : { limit: Math.min(limit + again, maximum) }),
  };
  return { params, answer };
});

/**
 * Runs a call of the tool `name` here as `handle` answers it, with the page and the fields its
 * caller gets. Any other call goes through as it is.
 */
export const listHere = <E, R>(
  name: string,
  scope: ListScope,
  params: Reply,
  handle: (params: Reply) => Effect.Effect<unknown, E, R>,
): Effect.Effect<unknown, E | OrchestratorMcpFailure, R> => {
  const policy = policyOf(name, params);
  if (policy === undefined) return handle(params);
  const input: ListArguments & Reply = params;
  const limit = input.limit ?? (scope.thread === undefined ? undefined : policy.agentLimit);
  const checked = checkFields(name, policy, scope, namedFields(input));
  if (policy.paging === "offset") {
    return checked.pipe(
      Effect.andThen(offsetPage(name, policy, scope, input, limit, Number.MAX_SAFE_INTEGER)),
      Effect.flatMap((page) => Effect.flatMap(handle({ ...params, ...page.params }), page.answer)),
    );
  }
  if (policy.paging !== "slice") {
    return checked.pipe(
      Effect.andThen(handle(limit === undefined ? params : { ...params, limit })),
      Effect.map((reply) =>
        Predicate.isObject(reply) ? fitReply(policy, scope, input, reply) : reply,
      ),
    );
  }
  const paged =
    scope.thread !== undefined ||
    input.cursor !== undefined ||
    (input.limit !== undefined && policy.limitAloneIsOneReply !== true);
  // Clients that fill every optional field send "", which names no row.
  const after = input.cursor ?? "";
  const { limit: _limit, ...unpaged } = params;
  return checked.pipe(
    Effect.andThen(handle(paged ? { ...unpaged, cursor: after } : params)),
    Effect.flatMap((answer): Effect.Effect<unknown, OrchestratorMcpFailure> => {
      if (!Predicate.isObject(answer)) return Effect.succeed(answer);
      const listed = answer[policy.rows];
      if (!paged || !Predicate.isObjectOrArray(listed))
        return Effect.succeed(fitReply(policy, scope, input, answer));
      const all = inPageOrder(policy, Object.entries(listed));
      const last = after === "" ? -1 : all.findIndex((entry) => rowKey(policy, entry) === after);
      if (after !== "" && last === -1) {
        return Effect.fail(rowGone(name));
      }
      const start = last + 1;
      const end = limit === undefined ? all.length : start + limit;
      const page = all.slice(start, end);
      return Effect.succeed(
        fitReply(policy, scope, input, {
          ...answer,
          [policy.rows]: Array.isArray(listed)
            ? page.map(([, row]) => row)
            : Object.fromEntries(page),
          nextCursor: end < all.length ? cursorAfter(policy, page) : null,
        }),
      );
    }),
  );
};

/**
 * What a call of the tool `name` sends to a linked environment. For an agent here it names the
 * page, since the other machine answers a link that names none with every row or a longer page.
 * `droppable` are the arguments an older machine may refuse, each with those that go with it: the
 * call is then made again without them, and `shape` passes on the whole list it answers with.
 */
export const listThere = Effect.fn("listTools.listThere")(function* (
  name: string,
  scope: ListScope,
  params: Reply,
) {
  const policy = policyOf(name, params);
  if (policy === undefined) {
    if (!listPolicies.has(name)) return undefined;
    // Its other actions page nothing, and an older machine refuses a call that names a page.
    return {
      params: Struct.omit(params, ["limit", "cursor", "fields"]),
      droppable: undefined,
      shape: (reply: unknown) => Effect.succeed(reply),
    };
  }
  const input: ListArguments & Reply = params;
  yield* checkFields(name, policy, scope, namedFields(input));
  if (policy.paging === "offset" || policy.paging === "counted") {
    const limit = input.limit ?? (scope.thread === undefined ? undefined : policy.agentLimit);
    const longest = policy.maximum ?? policy.agentLimit;
    const { params: page, answer } = yield* offsetPage(name, policy, scope, input, limit, longest);
    const sent: Reply = { ...params, ...page };
    return {
      params: sent,
      droppable: [["limit"], ["fields"]],
      shape: answer,
    };
  }
  const paging =
    scope.thread === undefined
      ? {}
      : {
          limit: input.limit ?? policy.agentLimit,
          ...(policy.paging === "slice" ? { cursor: input.cursor ?? "" } : {}),
        };
  // A later page of a list the other machine cannot page does not exist, so that call fails.
  const firstPage = input.cursor === undefined || input.cursor === "";
  // An older machine took this `limit`, so only the cursor may be new to it.
  const page = policy.limitAloneIsOneReply === true ? ["cursor"] : ["limit", "cursor"];
  const droppable: ReadonlyArray<ReadonlyArray<string>> = [
    ...(policy.paging !== "slice" ? [["limit"]] : firstPage ? [page] : []),
    ["fields"],
  ];
  return {
    params: { ...params, ...paging },
    droppable,
    shape: (reply: unknown) =>
      Effect.succeed(Predicate.isObject(reply) ? fitReply(policy, scope, input, reply) : reply),
  };
});
