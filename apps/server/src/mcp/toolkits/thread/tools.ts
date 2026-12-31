import {
  ScheduledTaskId,
  TrimmedNonEmptyString,
  RuntimeRequestId,
  IsoDateTime,
  ThreadId,
  NodeId,
  RunId,
  RunAttemptId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
} from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  OrchestrationV2ThreadForkSourcePoint,
  OrchestrationV2ContextTransfer,
  OrchestrationV2DispatchCommandResult,
  OrchestrationV2RunStatus,
  ThreadGroup,
} from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  OrchestratorMcpModelSelection,
  orchestratorMcpKeyedListPage,
  orchestratorMcpListFields,
  orchestratorMcpListPage,
  OrchestratorMcpRowCursor,
  OrchestratorMcpAddedNextCursor,
  OrchestratorMcpThreadMoved,
} from "@t3tools/contracts/orchestratorMcp";
import {
  RuntimeMode,
  ProviderInteractionMode,
  ProviderUserInputAnswers,
} from "@t3tools/contracts/providerPolicy";
import { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import {
  OrchestrationSearchThreadsInput,
  OrchestrationThreadSearchMatch,
} from "@t3tools/contracts/threadSearch";
import * as FileSystem from "effect/FileSystem";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as RemoteDelegation from "../../../peer/RemoteDelegation.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ThreadOrganizeTool = Tool.make("t3_thread_organize", {
  description:
    "Pin, snooze, settle, archive, or mark a thread unread. Omit `threadId` for this thread, `snoozedUntil` to never wake. This thread settles or archives at turn end; a failed turn or queued message cancels it. To settle another thread that is busy, set `ifBusy`: `finish` settles it once its work ends, `stop` stops the work first; `unsettle` cancels.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    action: Schema.Literals([
      "pin",
      "unpin",
      "snooze",
      "unsnooze",
      "settle",
      "unsettle",
      "archive",
      "unarchive",
      "mark_unread",
    ]),
    snoozedUntil: Schema.optional(IsoDateTime),
    ifBusy: Schema.optional(Schema.Literals(["finish", "stop"])),
  }),
  success: Schema.Union([
    OrchestrationV2DispatchCommandResult,
    Schema.Struct({ settlesWhenTurnEnds: Schema.Literal(true) }),
    Schema.Struct({ archivesWhenTurnEnds: Schema.Literal(true) }),
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Organize a thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true);

const commandTool = {
  success: OrchestrationV2DispatchCommandResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
};
// Its own tool, so a machine with Labs → Thread groups off advertises nothing about groups.
const ThreadGroupTool = Tool.make("t3_thread_group", {
  ...commandTool,
  description:
    'Put a thread in a group, or take it out. Omit `threadId` for this thread. `group` needs `group` {id, name, icon?}: threads that share an id form one group across projects and machines. Reuse a group by passing its id, name and icon exactly as `t3_thread_list` shows them, or use a new UUID and a short topic name. For a new group, set `icon` {kind: "lucide", name, color}: the Lucide name that best fits the work (any name on lucide.dev, such as credit-card, flask-conical or rocket) and a color other groups do not use. Changing a group\'s name or icon updates one thread: apply it to every member. To organize loose threads, list with `allProjects` and group only threads that have no group. A thread in another group needs `ungroup` first.',
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    action: Schema.Literals(["group", "ungroup"]),
    group: Schema.optional(ThreadGroup),
  }),
})
  .annotate(Tool.Title, "Group a thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileThreadGroupsOff);

// Everything after `truncated` is optional: a linked environment on an older release omits it.
const queueEntry = Schema.Struct({
  queuedRunId: RunId,
  text: Schema.String,
  truncated: Schema.Boolean,
  /** From 1, counting automatic notices too. */
  position: Schema.optionalKey(PositiveInt),
  waitReason: Schema.optionalKey(Schema.String),
  /** Why it is held, when `waitReason` is "held" and the cause was recorded. */
  holdCause: Schema.optionalKey(Schema.String),
  sender: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.String,
      name: Schema.optionalKey(Schema.String),
      threadId: Schema.optionalKey(ThreadId),
      environmentId: Schema.optionalKey(Schema.String),
      title: Schema.optionalKey(Schema.String),
      scheduledTaskId: Schema.optionalKey(Schema.String),
    }),
  ),
  queuedAt: Schema.optionalKey(Schema.String),
  noticesAhead: Schema.optionalKey(
    Schema.Array(Schema.Struct({ kind: Schema.String, summary: Schema.NullOr(Schema.String) })),
  ),
});
// An agent can see a hold but not end it: what a person queued waits for that person.
const queueHold = Schema.Struct({
  reason: Schema.String,
  /** Why it is held, when a cause was recorded. */
  cause: Schema.optionalKey(Schema.String),
  messageCount: NonNegativeInt,
  /** What a person has to do in the app before the queue goes on. */
  personMust: Schema.String,
});
const QUEUE_READ_ACTIONS = ["list", "read"] as const;
const QueueTool = Tool.make("t3_queue", {
  ...commandTool,
  description:
    "Manage a thread's queued messages. Omit `threadId` for this thread. list: send order, with why each waits and who sent it, paged by `cursor` and `limit`. read: up to 16,000 chars of one. edit: replace its `text`; attachments stay. cancel. reorder: before `beforeRunId` (null: end). promote_to_steer: steer with it now. Only if asked to interrupt for a skill, pass list's `targetRunId` and `restartForSkillAttemptId`. Writes fail after it leaves the queue.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...QUEUE_READ_ACTIONS,
      "edit",
      "cancel",
      "reorder",
      "promote_to_steer",
    ]),
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    queuedRunId: Schema.optional(RunId),
    text: Schema.optional(Schema.String.check(Schema.isMaxLength(100000))),
    beforeRunId: Schema.optional(Schema.NullOr(RunId)).annotateKey({ advertiseNull: true }),
    targetRunId: Schema.optional(RunId),
    restartForSkillAttemptId: Schema.optional(RunAttemptId),
    ...orchestratorMcpListPage([]),
  }),
  success: Schema.Union([
    Schema.Struct({
      moved: OrchestratorMcpThreadMoved,
      items: Schema.Array(
        queueEntry.mapFields(Struct.mapPick(["text", "truncated"], Schema.optional)),
      ),
      /** Set while nothing runs and the queue waits for a person. */
      hold: Schema.optionalKey(queueHold),
      nextCursor: Schema.NullOr(OrchestratorMcpRowCursor),
      targetRunId: Schema.optional(RunId),
      restartForSkillAttemptId: Schema.optional(RunAttemptId),
    }),
    Schema.Struct({ ...queueEntry.fields, moved: OrchestratorMcpThreadMoved }),
    OrchestrationV2DispatchCommandResult,
    Schema.Struct({ delivery: Schema.Literal("steered") }),
  ]),
  dependencies: [
    ...commandTool.dependencies,
    FileSystem.FileSystem,
    ProjectService.ProjectService,
    ProviderRegistry.ProviderRegistry,
    ServerSettings.ServerSettingsService,
  ],
}).annotate(Tool.Destructive, true);

const question = Schema.Struct({
  id: Schema.String,
  header: Schema.String,
  question: Schema.String,
  options: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      description: Schema.String,
      value: Schema.optional(Schema.String),
      preview: Schema.optional(Schema.String),
    }),
  ),
  multiSelect: Schema.optional(Schema.Boolean),
  minSelections: Schema.optional(PositiveInt),
  maxSelections: Schema.optional(PositiveInt),
  allowCustomAnswer: Schema.optional(Schema.Boolean),
  initialAnswer: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
});
const PendingRequestTool = Tool.make("t3_pending_request", {
  ...commandTool,
  description:
    "Pending user questions in a thread. Omit `threadId` for this thread. list: their ids, paged; approvals are not listed. read: one by `requestId`. respond: answer one with `answers`; this cannot approve a permission request. relay: when the user must answer another thread's question, show them the original here instead of asking it yourself; their answer goes to that thread, not to you.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "read", "respond", "relay"]),
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    requestId: Schema.optional(RuntimeRequestId),
    answers: Schema.optional(ProviderUserInputAnswers),
    ...Struct.omit(orchestratorMcpKeyedListPage([]), ["fields"]),
  }),
  success: Schema.Union([
    Schema.Struct({
      moved: OrchestratorMcpThreadMoved,
      requestIds: Schema.Array(RuntimeRequestId),
      nextCursor: OrchestratorMcpAddedNextCursor,
    }),
    Schema.Struct({
      moved: OrchestratorMcpThreadMoved,
      requestId: RuntimeRequestId,
      questions: Schema.Array(question),
    }),
    Schema.Struct({ relayed: Schema.Literal(true), requestId: RuntimeRequestId }),
    Schema.Struct({
      ...OrchestrationV2DispatchCommandResult.fields,
      /** For a linked caller: the run the answer started or queued, unless a running turn took it. */
      started: Schema.optional(
        Schema.Struct({
          runId: RunId,
          status: OrchestrationV2RunStatus,
          message: Schema.String,
        }),
      ),
      /** The follow-up task recorded here for that run. */
      taskId: Schema.optional(NodeId),
    }),
  ]),
  dependencies: [...commandTool.dependencies, RemoteDelegation.RemoteDelegation],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const threadConfiguration = Schema.Struct({
  moved: OrchestratorMcpThreadMoved,
  threadId: ThreadId,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
});
const ThreadConfigureTool = Tool.make("t3_thread_configure", {
  ...commandTool,
  description:
    "Read a thread's provider, model, and modes, or set its provider, model, and options with `modelSelection`. Omit `threadId` for this thread. Permission modes stay. Values from `orchestrator_capabilities`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    modelSelection: Schema.optional(OrchestratorMcpModelSelection),
  }),
  success: Schema.Union([threadConfiguration, OrchestrationV2DispatchCommandResult]),
  dependencies: [...commandTool.dependencies, ProviderRegistry.ProviderRegistry],
}).annotate(Tool.Destructive, true);

const ThreadTransferTool = Tool.make("t3_thread_transfer", {
  ...commandTool,
  description:
    "Move context between threads. Omit `threadId` for this thread. fork: copy it from `sourcePoint` (default latest stable run) into a new thread with the same setup; no turn runs yet. merge_back: merge it from `sourcePoint` into a related `targetThreadId` in the same project. status: its context transfers, paged.",
  parameters: Schema.Struct({
    action: Schema.Literals(["fork", "merge_back", "status"]),
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    sourcePoint: Schema.optional(OrchestrationV2ThreadForkSourcePoint),
    targetThreadId: Schema.optional(ThreadId),
    title: Schema.optional(TrimmedNonEmptyString),
    ...orchestratorMcpKeyedListPage([]),
  }),
  success: Schema.Union([
    Schema.Struct({
      moved: OrchestratorMcpThreadMoved,
      sequence: NonNegativeInt,
      targetThreadId: ThreadId,
    }),
    Schema.Struct({
      moved: OrchestratorMcpThreadMoved,
      transfers: Schema.Array(
        Schema.Struct({
          id: OrchestrationV2ContextTransfer.fields.id,
          sourceThreadId: Schema.optional(OrchestrationV2ContextTransfer.fields.sourceThreadId),
          targetThreadId: Schema.optional(OrchestrationV2ContextTransfer.fields.targetThreadId),
          status: Schema.optional(OrchestrationV2ContextTransfer.fields.status),
        }),
      ),
      nextCursor: OrchestratorMcpAddedNextCursor,
    }),
  ]),
}).annotate(Tool.Destructive, true);

const ThreadSearchTool = Tool.make("t3_thread_search", {
  ...commandTool,
  description:
    "Search active non-subagent threads by title, branch, PR, project, then messages. `projectId` default: yours; all outside a thread. `limit`: 1-50. Not exhaustive.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...OrchestrationSearchThreadsInput.fields,
    projectId: Schema.optional(ProjectId),
    cursor: Schema.optional(Schema.String),
    fields: orchestratorMcpListFields(["projectId", "messageCreatedAt"]),
  }),
  success: Schema.Struct({
    currentThreadId: Schema.optional(Schema.NullOr(ThreadId)),
    matches: Schema.Array(
      Schema.Struct({
        threadId: OrchestrationThreadSearchMatch.fields.threadId,
        projectId: Schema.optional(OrchestrationThreadSearchMatch.fields.projectId),
        title: Schema.String,
        link: Schema.optional(Schema.String),
        source: Schema.optional(Schema.Literals(["title", "user", "assistant"])),
        snippet: Schema.optional(OrchestrationThreadSearchMatch.fields.snippet),
        messageCreatedAt: Schema.optional(OrchestrationThreadSearchMatch.fields.messageCreatedAt),
      }),
    ),
    nextCursor: OrchestratorMcpAddedNextCursor,
  }),
  dependencies: [...commandTool.dependencies, ThreadSearch.ThreadSearch],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const ScheduledTaskRunTool = Tool.make("run_scheduled_task_now", {
  ...commandTool,
  description:
    "Run one scheduled task now. Needs a full-access or default caller. Returns its thread, or null if not started. Success means started, not finished.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    taskId: ScheduledTaskId,
  }),
  success: Schema.Struct({
    taskId: ScheduledTaskId,
    threadId: ScheduledTask.fields.threadId,
    link: Schema.optional(Schema.String),
    lastRunStatus: ScheduledTask.fields.lastRunStatus,
    lastRunQueued: ScheduledTask.fields.lastRunQueued,
    lastRunError: ScheduledTask.fields.lastRunError,
    runCount: NonNegativeInt,
    nextRunAt: ScheduledTask.fields.nextRunAt,
  }),
  dependencies: [...commandTool.dependencies, ScheduledTaskService.ScheduledTaskService],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const SubmitOutputTool = Tool.make("t3_submit_output", {
  ...commandTool,
  description:
    "Return this turn's result as data, when the message asked for one. `json`: JSON text matching the schema it gave. A rejection says what did not fit; fix it and call again.",
  // Stored on the run, which every client of the thread holds.
  parameters: Schema.Struct({ json: Schema.String.check(Schema.isMaxLength(200000)) }),
  success: Schema.Struct({ runId: RunId }),
})
  // It writes only the caller's own run, so a read-only or plan-mode agent can still answer.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ThreadToolkit = Toolkit.make(
  ScheduledTaskRunTool,
  ThreadSearchTool,
  ThreadConfigureTool,
  ThreadTransferTool,
  ThreadOrganizeTool,
  ThreadGroupTool,
  PendingRequestTool,
  QueueTool,
  SubmitOutputTool,
);
