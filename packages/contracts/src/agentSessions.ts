import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const AgentSessionSource = Schema.Literals(["claudeAgent", "codex", "pi"]);
export type AgentSessionSource = typeof AgentSessionSource.Type;

export const AgentSessionImportSource = Schema.Struct({
  provider: AgentSessionSource,
  providerInstanceId: ProviderInstanceId,
  providerSessionId: TrimmedNonEmptyString,
  filePath: TrimmedNonEmptyString,
  size: NonNegativeInt,
  mtimeMs: Schema.NullOr(Schema.Number),
  device: Schema.Number,
  // A decimal string keeps file IDs above 2^53 (common on NTFS) exact. Older
  // records stored a number.
  inode: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
  birthtimeMs: Schema.NullOr(Schema.Number),
});
export type AgentSessionImportSource = typeof AgentSessionImportSource.Type;

export const AgentSessionScanInput = Schema.Struct({});
export type AgentSessionScanInput = typeof AgentSessionScanInput.Type;

export const AgentSessionProjectGit = Schema.Struct({
  remoteKey: Schema.NullOr(Schema.String),
  repository: Schema.NullOr(Schema.String),
});
export type AgentSessionProjectGit = typeof AgentSessionProjectGit.Type;

export const AgentSessionProjectCandidate = Schema.Struct({
  path: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  projectId: Schema.optional(ProjectId),
  sources: Schema.Array(AgentSessionSource),
  threadCount: NonNegativeInt,
  lastActiveAt: Schema.NullOr(IsoDateTime),
  alreadyImported: Schema.Boolean,
  git: Schema.optionalKey(Schema.NullOr(AgentSessionProjectGit)),
});
export type AgentSessionProjectCandidate = typeof AgentSessionProjectCandidate.Type;

export const AgentSessionScanResult = Schema.Struct({
  candidates: Schema.Array(AgentSessionProjectCandidate),
  scannedAt: IsoDateTime,
  truncated: Schema.optional(Schema.Boolean),
  /** A folder did not answer, such as one behind an unanswered macOS prompt. */
  unanswered: Schema.optional(Schema.Boolean),
});
export type AgentSessionScanResult = typeof AgentSessionScanResult.Type;

/** Explicit, bounded historical message batch for one existing thread. */
export const AgentSessionHistoryBackfill = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  before: IsoDateTime,
  dryRun: Schema.Boolean,
  messages: Schema.Array(
    Schema.Struct({
      sourceId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
      role: Schema.Literals(["user", "assistant"]),
      text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128_000)),
      createdAt: IsoDateTime,
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(250)),
});
export type AgentSessionHistoryBackfill = typeof AgentSessionHistoryBackfill.Type;

export const AgentSessionImportInput = Schema.Struct({
  projectId: ProjectId,
  expectedWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
});
export type AgentSessionImportInput = typeof AgentSessionImportInput.Type;

export class AgentSessionImportProjectNotFoundError extends Schema.TaggedError<AgentSessionImportProjectNotFoundError>()(
  "AgentSessionImportProjectNotFoundError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Project '${this.projectId}' does not exist.`;
  }
}

export class AgentSessionImportProjectChangedError extends Schema.TaggedError<AgentSessionImportProjectChangedError>()(
  "AgentSessionImportProjectChangedError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Project '${this.projectId}' changed directories. Scan for projects again before importing history.`;
  }
}

export class AgentSessionHistoryBackfillError extends Schema.TaggedError<AgentSessionHistoryBackfillError>()(
  "AgentSessionHistoryBackfillError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export const AgentSessionImportResult = Schema.Struct({
  importedCount: NonNegativeInt,
  skippedCount: NonNegativeInt,
});
export type AgentSessionImportResult = typeof AgentSessionImportResult.Type;

export const AgentSessionHistoryBackfillResult = Schema.Struct({
  dryRun: Schema.Boolean,
  missingMessageCount: NonNegativeInt,
  existingMessageCount: NonNegativeInt,
});

export class AgentSessionScanError extends Schema.TaggedError<AgentSessionScanError>()(
  "AgentSessionScanError",
  {
    operation: Schema.Literals(["read-settings", "read-projects"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to scan agent sessions during ${this.operation}.`;
  }
}

/** Recovery events extend the historical timeline without changing thread activity. */
export function isAgentSessionHistoryBackfillEvent(event: {
  readonly type: string;
  readonly id: string;
  readonly threadId?: string | null;
}): boolean {
  const kind =
    event.type === "message.updated"
      ? "message"
      : event.type === "turn-item.updated"
        ? "turn-item"
        : null;
  return (
    kind !== null &&
    event.threadId != null &&
    event.id.startsWith(`agent-session-import:v2:${kind}:${event.threadId}:recovered:`)
  );
}
