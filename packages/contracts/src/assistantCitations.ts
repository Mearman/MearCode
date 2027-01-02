import * as Schema from "effect/Schema";
import {
  EnvironmentId,
  MessageId,
  NonNegativeInt,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { GUEST_NAME_MAX_LENGTH } from "./guestShare.ts";

export const ASSISTANT_CITATION_MAX_TEXT_LENGTH = 8_000;
export const ASSISTANT_CITATION_MAX_COMMENT_LENGTH = 8_000;
export const ASSISTANT_CITATION_CONTEXT_LENGTH = 32;
// Provider message IDs nest and re-encode their thread and turn IDs, so they outgrow a few hundred characters.
export const ASSISTANT_CITATION_MAX_ID_LENGTH = 4_096;

const BoundedThreadId = ThreadId.check(Schema.isMaxLength(ASSISTANT_CITATION_MAX_ID_LENGTH));
const BoundedEnvironmentId = EnvironmentId.check(
  Schema.isMaxLength(ASSISTANT_CITATION_MAX_ID_LENGTH),
);

/** Who sent a cited message that is not the agent's own response. */
export const CitedMessageAuthor = Schema.Union([
  Schema.Struct({ type: Schema.Literal("user") }),
  Schema.Struct({
    type: Schema.Literal("agent"),
    /** Absent when the message came through the product's tools and named no thread. */
    threadId: Schema.optional(BoundedThreadId),
    /** Set when that thread is on a linked environment. */
    environmentId: Schema.optional(BoundedEnvironmentId),
    /** What an agent outside any thread connected as. */
    client: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("guest"),
    name: TrimmedNonEmptyString.check(Schema.isMaxLength(GUEST_NAME_MAX_LENGTH)),
  }),
  Schema.Struct({
    type: Schema.Literal("automation"),
    scheduledTaskId: Schema.optional(
      ScheduledTaskId.check(Schema.isMaxLength(ASSISTANT_CITATION_MAX_ID_LENGTH)),
    ),
  }),
  Schema.Struct({ type: Schema.Literal("app") }),
]);
export type CitedMessageAuthor = typeof CitedMessageAuthor.Type;

/** Positions are UTF-16 offsets, not Markdown offsets. */
export const AssistantCitation = Schema.Struct({
  version: Schema.Literal(1),
  environmentId: BoundedEnvironmentId,
  threadId: BoundedThreadId,
  messageId: MessageId.check(Schema.isMaxLength(ASSISTANT_CITATION_MAX_ID_LENGTH)),
  /** Absent when the cited text is an assistant response. */
  author: Schema.optional(CitedMessageAuthor),
  text: Schema.String.check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(ASSISTANT_CITATION_MAX_TEXT_LENGTH),
  ),
  comment: Schema.optional(
    Schema.String.check(Schema.isMaxLength(ASSISTANT_CITATION_MAX_COMMENT_LENGTH)),
  ),
  start: NonNegativeInt.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
  end: NonNegativeInt.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
  prefix: Schema.String.check(Schema.isMaxLength(ASSISTANT_CITATION_CONTEXT_LENGTH)),
  suffix: Schema.String.check(Schema.isMaxLength(ASSISTANT_CITATION_CONTEXT_LENGTH)),
}).check(
  Schema.makeFilter((citation) => citation.end > citation.start && citation.text.trim().length > 0),
);
export type AssistantCitation = typeof AssistantCitation.Type;
