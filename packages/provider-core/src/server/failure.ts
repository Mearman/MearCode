import { graphemePrefix } from "@t3tools/shared/graphemes";
import { withoutRetryAdviceText } from "@t3tools/shared/orchestrationV2ThreadError";

import type {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  GoogleAccountVerificationUrl,
  ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderFailureClass,
  type OrchestrationV2ProviderRetry,
  type ProviderFailureKind,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";

import * as IdAllocator from "./IdAllocator.ts";
import type {
  ProviderAdapterFailureReason,
  ProviderAdapterTurnStartError,
} from "./ProviderAdapter.ts";
import * as Schema from "effect/Schema";

export class ContextHandoffBudgetError extends Schema.TaggedError<ContextHandoffBudgetError>()(
  "ContextHandoffBudgetError",
  {},
) {
  override get message() {
    return "The request leaves too little context for a provider handoff. Shorten the request or use a larger-context model; the current request has not been truncated.";
  }
}

export class ContextHandoffBackgroundWorkError extends Schema.TaggedError<ContextHandoffBackgroundWorkError>()(
  "ContextHandoffBackgroundWorkError",
  {},
) {
  override get message() {
    return "The target provider still has background work running. Wait for it to finish or stop it before retrying the handoff.";
  }
}

export const MAX_PROVIDER_FAILURE_MESSAGE_LENGTH = 4_096;
const MAX_PROVIDER_FAILURE_CODE_LENGTH = 128;

const DEFAULT_PROVIDER_FAILURE_MESSAGE = "Provider turn failed.";

// Gateways answer an oversized body with a 413 page; resending the same history fails identically.
const REQUEST_TOO_LARGE_STATUS = /^\s*(?:(?:API Error|Error|HTTP|status)(?:\s*:)?\s*)?413\b/iu;
const REQUEST_TOO_LARGE_REASON = /\b(?:Request Entity|Payload|Content) Too Large\b/u;
const REQUEST_TOO_LARGE_MESSAGE =
  "This thread's request is too large for the provider (HTTP 413), so retrying fails the same way. Start a fresh session with /clear, or continue in a new thread.";

// Codex's and Copilot's error kinds, OpenCode's error name and OpenAI's error code.
const CONTEXT_TOO_LARGE_CODES: ReadonlySet<string> = new Set([
  "contextWindowExceeded",
  "context_limit",
  "ContextOverflowError",
  "context_length_exceeded",
]);
// Most agents pass on only the model API's sentence: Anthropic's, OpenAI's, Gemini's and Codex's.
const CONTEXT_TOO_LARGE_MESSAGE =
  /\bprompt is too long\b|\bmaximum context length\b|\bcontext_length_exceeded\b|\bexceeds? (?:(?:the|this|your) )?(?:model's )?context (?:window|limit|length)\b|\binput token count\b[^\n]{0,40}\bexceeds\b|\bout of room in the model's context window\b/iu;

/** Whether a provider's words say that the conversation does not fit the model. */
export const isContextTooLargeMessage = (message: string) =>
  CONTEXT_TOO_LARGE_MESSAGE.test(message);

// Copilot's, Claude's and Pi's answers to compacting a thread that has too little to compact.
const NOTHING_TO_COMPACT_MESSAGE =
  /\bnothing to compact\b|\bnot enough messages to compact\b|^already compacted\b/iu;

export const isNothingToCompactMessage = (message: string) =>
  NOTHING_TO_COMPACT_MESSAGE.test(message);

// For an agent whose own text is not shown.
const CONTEXT_TOO_LARGE_EXPLANATION =
  "The conversation exceeds the model's context window. Compact it, start a fresh session with /clear, or continue in a new thread.";

const PROVIDER_FAILURE_CATEGORIES: Partial<
  Record<string, { readonly summary: string; readonly guidance: string }>
> = {
  ProviderAdapterTurnStartError: {
    summary: "The provider could not start this turn",
    guidance: "Retry the turn; if it keeps failing, check the provider setup and server logs.",
  },
  ProviderAdapterEventStreamError: {
    summary: "The provider event stream closed unexpectedly",
    guidance: "Retry the turn; if it keeps failing, check the provider and server logs.",
  },
  ProviderAdapterOpenSessionError: {
    summary: "The provider session could not be opened",
    guidance: "Check that the provider is installed and signed in, then retry the turn.",
  },
  ProviderAdapterResumeThreadError: {
    summary: "The provider conversation could not be resumed",
    guidance: "Retry the turn; if it keeps failing, check the provider and server logs.",
  },
};

// macOS privacy protection (TCC) refuses a CLI the project folder with EPERM.
const PERMISSION_DENIED_OUTPUT = /\bEPERM\b|Operation not permitted/u;

/**
 * What to do after a provider CLI exits on its own. Only recognises the
 * output; the output itself stays out of the message. `reason` is what the CLI
 * said through its protocol, if anything.
 */
export function providerProcessExitGuidance(output: unknown, reason?: string): string {
  return typeof output === "string" && PERMISSION_DENIED_OUTPUT.test(output)
    ? "It was denied access to a file or folder (EPERM). On macOS, allow T3 Code under System Settings > Privacy & Security > Files and Folders, or move the project out of Desktop, Documents, or Downloads, then retry the turn."
    : (reason ?? "Check the server logs for the provider's output, then retry the turn.");
}

// codex_protocol::protocol::validate_thread_goal_objective
const CODEX_GOAL_VALIDATION_MESSAGE =
  /^goal objective must (?:not be empty|be at most \d{1,6} characters)$/u;

// OpenCode's /goal command rejecting an objective longer than it accepts.
const OPENCODE_GOAL_LENGTH_REJECTION =
  /^A goal objective is limited to \d{1,6} characters \(got \d{1,9}\)\.$/u;

// codex_config::ConstraintError::InvalidValue for a managed requirements.toml or cloud policy.
const CODEX_ACCESS_REQUIREMENT_REJECTION =
  /invalid value for `(approval_policy|sandbox_mode)`: `([A-Za-z]{1,32})(?:\([^`]{0,512}\)| \{[^`]{0,512}\})?` is not in the allowed set /u;

// Codex 0.177+ checks access against managed `allowed_permission_profiles` instead.
const CODEX_PERMISSION_PROFILE_REJECTION =
  /managed requirements do not allow `(:?[A-Za-z][\w-]{0,63})`/u;

// ACP has no error code for an agent that refuses client MCP servers, only its wording:
// "mcpServers declarations are not supported", "does not support per-session MCP servers".
const ACP_MCP_SERVERS_REFUSAL =
  /\bmcp ?servers(?: \w+){0,3} (?:is|are) not supported\b|\bnot support(?: [\w-]+){0,3} mcp ?servers\b/iu;

const PROVIDER_FAILURE_REASONS: Record<ProviderAdapterFailureReason, string> = {
  previous_turn_active: "the previous turn is still running",
  attachment_unreadable: "an attachment could not be read",
};

/**
 * Failure codes of a provider process that ended by itself. The Claude SDK names the first two;
 * `makeProviderFailure` gives the last to an ACP or Codex process exit that has no code.
 */
export const PROVIDER_PROCESS_EXIT_CODES: ReadonlySet<string> = new Set([
  "process_killed_by_signal",
  "process_exited_nonzero",
  "process_exited",
]);

/**
 * Walks a cause chain for curated text without reading arbitrary provider
 * defect text. `known` is the message of a domain error T3 raised itself;
 * `category` is the generic message of the innermost provider wrapper seen.
 */
function curatedCauseMessages(cause: unknown): {
  readonly known: string | undefined;
  readonly category: string | undefined;
  readonly code?: string;
  readonly class?: OrchestrationV2ProviderFailureClass;
  readonly resetAt?: string | undefined;
} {
  const seen = new Set<unknown>();
  let category: (typeof PROVIDER_FAILURE_CATEGORIES)[string];
  let reason: string | undefined;
  const categoryMessage = () => {
    if (category === undefined) return undefined;
    return reason
      ? `${category.summary}: ${reason}. ${category.guidance}`
      : `${category.summary}. ${category.guidance}`;
  };
  for (let depth = 0; depth < 16 && cause != null && !seen.has(cause); depth++) {
    seen.add(cause);
    try {
      if (Cause.isCause(cause)) {
        cause = Cause.squash(cause);
        continue;
      }
      if (typeof cause !== "object") break;
      const tag = (cause as Record<string, unknown>)._tag;
      switch (tag) {
        case "ProviderAdapterTurnStartError": {
          const { usageLimit } = cause as ProviderAdapterTurnStartError;
          if (usageLimit === undefined) break;
          return {
            known:
              usageLimit.message ??
              "The provider's usage limit is reached, so it did not start this turn.",
            category: categoryMessage(),
            ...(usageLimit.code === undefined ? {} : { code: usageLimit.code }),
            class: "usage_limit",
            resetAt: usageLimit.resetAt ?? undefined,
          };
        }
        case "ContextHandoffBudgetError":
          return { known: new ContextHandoffBudgetError().message, category: categoryMessage() };
        case "ContextHandoffBackgroundWorkError":
          return {
            known: new ContextHandoffBackgroundWorkError().message,
            category: categoryMessage(),
            code: ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE,
          };
        case "ClaudeBackgroundWorkBlocksQueryReplacementError":
          return {
            known: stringField(cause, "message"),
            category: categoryMessage(),
            code: ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE,
          };
        case "ClaudeCodeLaunchQuotaError":
          return {
            known: stringField(cause, "message"),
            category: categoryMessage(),
            class: "usage_limit",
            resetAt: stringField(cause, "resetAt"),
          };
        case "AcpModelSelectionError":
        case "ClaudeAppendSystemPromptFileError":
        case "ClaudeAppendSystemPromptMissingValueError":
        case "ClaudeSettingsLaunchArgError":
        case "ClaudeMcpRegistrationTimeoutError":
        case "ClaudeCodeRootRefusalError":
        case "ClaudeCodeStartupExitError":
        case "ClaudeConversationNotFoundError":
        case "CursorModelUnavailableError":
        case "CursorSandboxUnavailableError":
        case "CopilotSdkError":
        case "CodexGoalObjectiveTooLongError":
        case "CodexAppServerUnresponsiveError":
        case "CodexAppServerRetiredError":
        case "ProviderSetupError":
        case "ProviderAdapterThreadInUseError":
        case "ProviderCompactionUnsupportedError":
          return { known: stringField(cause, "message"), category: categoryMessage() };
        case "CodexAppServerRequestError": {
          // Only Codex's fixed-shape goal validation and managed-requirements
          // text is actionable and safe to show; other request error text stays hidden.
          const rejection = stringField(cause, "message");
          if (
            (cause as Record<string, unknown>).method === "thread/goal/set" &&
            rejection !== undefined &&
            CODEX_GOAL_VALIDATION_MESSAGE.test(rejection)
          ) {
            return { known: `Codex rejected the goal: ${rejection}.`, category: categoryMessage() };
          }
          const access =
            rejection === undefined ? null : CODEX_ACCESS_REQUIREMENT_REJECTION.exec(rejection);
          if (access !== null) {
            return {
              known: `Codex's managed requirements do not allow \`${access[1]}\` \`${access[2]}\`, which this thread's access mode uses. Switch the thread to an access mode the policy allows.`,
              category: categoryMessage(),
            };
          }
          const profile =
            rejection === undefined ? null : CODEX_PERMISSION_PROFILE_REJECTION.exec(rejection);
          if (profile !== null) {
            return {
              known: `Codex's managed requirements do not allow the \`${profile[1]}\` permission profile, which this thread's access mode uses. Switch the thread to an access mode the policy allows.`,
              category: categoryMessage(),
            };
          }
          break;
        }
        case "CommandExecutionError": {
          // Only OpenCode's fixed-shape goal text is shown; other command output stays hidden.
          const rejection = stringField(cause, "message");
          if ((cause as Record<string, unknown>).command !== "goal" || rejection === undefined) {
            break;
          }
          if (OPENCODE_GOAL_LENGTH_REJECTION.test(rejection)) {
            return {
              known: `OpenCode rejected the goal: ${rejection} Shorten it and send /goal again.`,
              category: categoryMessage(),
            };
          }
          if (rejection === "No paused goal to resume.") {
            return { known: "OpenCode has no paused goal to resume.", category: categoryMessage() };
          }
          break;
        }
        case "AcpProcessExitedError":
        case "CodexAppServerProcessExitedError": {
          const exit = `provider process exited${processExitStatus(cause)}`;
          const stage = category === undefined ? `The ${exit}` : `${category.summary}: the ${exit}`;
          const guidance = providerProcessExitGuidance((cause as Record<string, unknown>).stderr);
          return {
            known: `${stage}. ${guidance}`,
            category: categoryMessage(),
            code: "process_exited",
          };
        }
        // ACP reserves -32000 for auth_required; the agent's own text is not shown.
        case "AcpRequestError": {
          const request = cause as Record<string, unknown>;
          const answered = [request.errorMessage, stringField(request.data, "details")];
          if (
            answered.some(
              (text) => typeof text === "string" && CONTEXT_TOO_LARGE_MESSAGE.test(text),
            )
          ) {
            return { known: CONTEXT_TOO_LARGE_EXPLANATION, category: categoryMessage() };
          }
          if (
            (request.code === -32602 || request.code === -32603) &&
            (request.method === "session/new" ||
              request.method === "session/load" ||
              request.method === "session/resume" ||
              request.method === "session/fork")
          ) {
            // The server name and diagnostic can contain private configuration.
            // Recognize the failure without echoing either into the thread.
            const details = stringField(request.data, "details");
            if (request.code === -32603 && details && /^MCP .+ initialize failed:/u.test(details)) {
              return {
                known:
                  "The agent could not initialize an MCP server. Check the agent's MCP server settings and reconnect.",
                category: categoryMessage(),
              };
            }
            if (
              [stringField(cause, "errorMessage"), details].some(
                (text) => text !== undefined && ACP_MCP_SERVERS_REFUSAL.test(text),
              )
            ) {
              return {
                known:
                  "This agent does not accept the MCP servers T3 Code sends, so T3 Code cannot open a session with it. The agent has to add support for them.",
                category: categoryMessage(),
              };
            }
          }
          if (request.code !== -32000) break;
          return {
            known:
              "The provider needs you to sign in. Sign in from its provider settings or with its own CLI or app, then retry the turn.",
            category: categoryMessage(),
          };
        }
        case "ContextHandoffDeliveryUncertainError":
          return {
            known:
              "T3 could not confirm whether conversation history reached the provider. Retry the turn to recover the session.",
            category: categoryMessage(),
          };
        case "ProviderAdapterProtocolError": {
          const typedReason = (cause as Record<string, unknown>).reason;
          if (
            category !== undefined &&
            typeof typedReason === "string" &&
            Object.hasOwn(PROVIDER_FAILURE_REASONS, typedReason)
          ) {
            reason ??= PROVIDER_FAILURE_REASONS[typedReason as ProviderAdapterFailureReason];
          }
          break;
        }
      }
      if (typeof tag === "string" && Object.hasOwn(PROVIDER_FAILURE_CATEGORIES, tag)) {
        category = PROVIDER_FAILURE_CATEGORIES[tag];
        reason = undefined;
      }
      cause = (cause as Record<string, unknown>).cause;
    } catch {
      break;
    }
  }
  return { known: undefined, category: categoryMessage() };
}

// Only the structured status; stderr and the spawner cause can carry provider output.
function processExitStatus(exited: object): string {
  const { signal, code } = exited as Record<string, unknown>;
  if (typeof signal === "string" && /^SIG[A-Z0-9]{1,16}$/u.test(signal)) {
    return ` after signal ${signal}`;
  }
  return typeof code === "number" && Number.isSafeInteger(code) ? ` with code ${code}` : "";
}

/**
 * The curated message of a domain error in a failure's cause chain, if any.
 * Callers that pass their own `message` to `makeProviderFailure` check it
 * first, so a known reason is not hidden behind a wrapper's text.
 */
export function knownProviderFailureMessage(cause: unknown): string | undefined {
  return curatedCauseMessages(cause).known;
}

function stringField(
  value: unknown,
  key: "message" | "errorMessage" | "code" | "details" | "resetAt",
): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  try {
    const candidate = (value as Record<string, unknown>)[key];
    return typeof candidate === "string" ? candidate : undefined;
  } catch {
    return undefined;
  }
}

function redactUrl(match: string): string {
  const trailing = /[),.;!?]+$/u.exec(match)?.[0] ?? "";
  const candidate = trailing.length === 0 ? match : match.slice(0, -trailing.length);
  try {
    const url = new URL(candidate);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return `${url.toString()}${trailing}`;
  } catch {
    return "[REDACTED_URL]";
  }
}

function replaceUnsafeControlCharacters(value: string): string {
  const sanitized: Array<string> = [];
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    sanitized.push(
      codePoint <= 0x08 ||
        (codePoint >= 0x0b && codePoint <= 0x0c) ||
        (codePoint >= 0x0e && codePoint <= 0x1f) ||
        codePoint === 0x7f
        ? " "
        : character,
    );
  }
  return sanitized.join("");
}

function redactProviderFailureText(value: string): string {
  return replaceUnsafeControlCharacters(value)
    .replace(/\bhttps?:\/\/[^\s<>"']+/giu, redactUrl)
    .replace(/\b(Bearer|Basic)\s+[^\s,;]+/giu, "$1 [REDACTED]")
    .replace(
      /(["'][\w-]*(?:access[_-]?token|api[_-]?key|authorization|credential|password|secret|token)["']\s*:\s*["'])[^"']*(["'])/giu,
      "$1[REDACTED]$2",
    )
    .replace(
      /((?<![\w-])[\w-]*(?:access[_-]?token|api[_-]?key|authorization|credential|password|secret|token)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu,
      "$1[REDACTED]",
    )
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/gu, "[REDACTED]")
    .trim();
}

function boundedText(value: string, maxLength: number): string {
  const redacted = redactProviderFailureText(value);
  if (redacted.length <= maxLength) return redacted;
  return `${graphemePrefix(redacted, maxLength - 1)}…`;
}

const decodeVerificationUrl = Schema.decodeUnknownOption(GoogleAccountVerificationUrl);

const failsByContent = (failureClass: OrchestrationV2ProviderFailureClass) =>
  failureClass === "provider_error" ||
  failureClass === "validation_error" ||
  failureClass === "unknown";

/** What compacting cannot change, or did not try to. */
const NOT_A_FAILED_COMPACTION: ReadonlySet<string | undefined> = new Set<ProviderFailureKind>([
  "request_too_large",
  "nothing_to_compact",
]);

/** A failure that ended a compaction, or that came because one had failed before it. */
export const asCompactionFailure = (
  failure: OrchestrationV2ProviderFailure,
): OrchestrationV2ProviderFailure =>
  failsByContent(failure.class) && !NOT_A_FAILED_COMPACTION.has(failure.kind)
    ? { ...failure, kind: "compaction_failed" satisfies ProviderFailureKind }
    : failure;

const FAILURE_TITLES: Partial<Record<string, string>> = {
  context_too_large: "Context too large",
  request_too_large: "Context too large",
  compaction_failed: "Context compaction failed",
  nothing_to_compact: "Nothing to compact",
} satisfies Record<ProviderFailureKind, string>;

function failureTitle(failure: OrchestrationV2ProviderFailure): string {
  if (failure.class === "usage_limit") return "Usage limit reached";
  return FAILURE_TITLES[failure.kind ?? ""] ?? "Provider error";
}

export function makeProviderFailure(input: {
  readonly cause?: unknown;
  readonly message?: string | undefined;
  /** Names the CLI that wrote `message`, so its words don't read as T3's. */
  readonly quotedFrom?: string | undefined;
  readonly code?: string | null | undefined;
  readonly class?: OrchestrationV2ProviderFailureClass;
  /** For a provider that says so in its own way; its codes and usual sentences are recognised. */
  readonly kind?: ProviderFailureKind | undefined;
  readonly retryable?: boolean | null;
  readonly resetAt?: string | null;
  readonly verificationUrl?: unknown;
}): OrchestrationV2ProviderFailure {
  const curated = curatedCauseMessages(input.cause);
  const requestTooLarge =
    input.message !== undefined &&
    (REQUEST_TOO_LARGE_STATUS.test(input.message) || REQUEST_TOO_LARGE_REASON.test(input.message));
  const quoted =
    input.quotedFrom !== undefined && input.message?.trim()
      ? `${input.quotedFrom}: ${input.message.trim()}`
      : input.message;
  const rawMessage = requestTooLarge
    ? REQUEST_TOO_LARGE_MESSAGE
    : (quoted ?? curated.known ?? curated.category ?? DEFAULT_PROVIDER_FAILURE_MESSAGE);
  const message = boundedText(rawMessage, MAX_PROVIDER_FAILURE_MESSAGE_LENGTH);
  const rawCode = input.code ?? stringField(input.cause, "code") ?? curated.code ?? null;
  const code =
    rawCode === null ? null : boundedText(rawCode, MAX_PROVIDER_FAILURE_CODE_LENGTH) || null;
  // Callers name the stage that failed; a curated class names why it did.
  const failureClass = curated.class ?? input.class ?? "unknown";
  const resetAt = input.resetAt ?? curated.resetAt;
  const verificationUrl = Option.getOrUndefined(decodeVerificationUrl(input.verificationUrl));
  const kind =
    // An adapter can pass on this message after having it worded here.
    rawMessage === REQUEST_TOO_LARGE_MESSAGE
      ? "request_too_large"
      : (input.kind ??
        (isNothingToCompactMessage(message)
          ? "nothing_to_compact"
          : CONTEXT_TOO_LARGE_CODES.has(code ?? "") || isContextTooLargeMessage(message)
            ? "context_too_large"
            : undefined));

  return {
    class: failureClass,
    ...(kind !== undefined && failsByContent(failureClass) ? { kind } : {}),
    message: message || DEFAULT_PROVIDER_FAILURE_MESSAGE,
    code,
    retryable: requestTooLarge ? false : (input.retryable ?? null),
    ...(failureClass === "usage_limit" && resetAt != null && Number.isFinite(Date.parse(resetAt))
      ? { resetAt: DateTime.formatIso(DateTime.makeUnsafe(resetAt)) }
      : {}),
    ...(verificationUrl === undefined ? {} : { verificationUrl }),
  };
}

/**
 * The failure of a turn that is continued, without T3's own "retry the turn". Returns the same
 * object when it gives no such advice.
 */
export function withoutRetryAdvice(
  failure: OrchestrationV2ProviderFailure,
): OrchestrationV2ProviderFailure {
  const message = withoutRetryAdviceText(failure.message);
  return message === failure.message ? failure : { ...failure, message };
}

export function makeProviderFailureTurnItem(input: {
  // Defaults to the turn's single failure row.
  readonly id?: TurnItemId;
  readonly driver: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly nodeId: NodeId | null;
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
  readonly itemOrdinal: number;
  readonly failure: OrchestrationV2ProviderFailure;
  readonly retry?: OrchestrationV2ProviderRetry;
  readonly retryStartedAt?: DateTime.Utc;
  readonly occurredAt: DateTime.Utc;
}): Extract<OrchestrationV2TurnItem, { readonly type: "error" }> {
  return {
    id:
      input.id ??
      IdAllocator.derive.turnItemFromProviderItem({
        driver: input.driver,
        nativeItemId: `terminal-failure:${input.providerTurnId}`,
      }),
    threadId: input.threadId,
    runId: input.runId,
    nodeId: input.nodeId,
    providerThreadId: input.providerThreadId,
    providerTurnId: input.providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.itemOrdinal,
    status: "failed",
    title: failureTitle(input.failure),
    startedAt: input.retryStartedAt ?? input.occurredAt,
    completedAt: input.occurredAt,
    updatedAt: input.occurredAt,
    type: "error",
    failure: input.failure,
    ...(input.retry === undefined ? {} : { retry: input.retry }),
  };
}

/**
 * Longest a provider retry may run before the adapter fails the turn. Codex and
 * OpenCode 2 count the whole retry window; Claude counts silence since the latest
 * attempt, since a hung request can take minutes per attempt and its CLI bounds
 * quick failures.
 */
export const PROVIDER_RETRY_BUDGET_MS = 10 * 60 * 1000;

export function makeProviderRetryTurnItem(input: {
  readonly id?: TurnItemId;
  readonly driver: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly nodeId: NodeId | null;
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
  readonly itemOrdinal: number;
  readonly failure: OrchestrationV2ProviderFailure;
  readonly retry: OrchestrationV2ProviderRetry;
  readonly status: Extract<
    OrchestrationV2TurnItem["status"],
    "running" | "completed" | "failed" | "interrupted" | "cancelled"
  >;
  readonly startedAt: DateTime.Utc;
  readonly updatedAt: DateTime.Utc;
}): Extract<OrchestrationV2TurnItem, { readonly type: "error" }> {
  const completed = input.status !== "running";
  let title = "Provider retry";
  if (input.status === "completed") {
    title = "Provider recovered";
  } else if (input.status === "failed") {
    title = failureTitle(input.failure);
  } else if (input.status === "interrupted" || input.status === "cancelled") {
    title = "Provider retry stopped";
  }
  return {
    id:
      input.id ??
      IdAllocator.derive.turnItemFromProviderItem({
        driver: input.driver,
        nativeItemId: `terminal-failure:${input.providerTurnId}`,
      }),
    threadId: input.threadId,
    runId: input.runId,
    nodeId: input.nodeId,
    providerThreadId: input.providerThreadId,
    providerTurnId: input.providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.itemOrdinal,
    status: input.status,
    title,
    startedAt: input.startedAt,
    completedAt: completed ? input.updatedAt : null,
    updatedAt: input.updatedAt,
    type: "error",
    failure: input.failure,
    retry: input.retry,
  };
}
