import * as Schema from "effect/Schema";
import { MessageId, ThreadId } from "./baseSchemas.ts";

export const AGENT_OUTPUT_SERVER = "mearcode-outputs";
export const AGENT_OUTPUT_COMMAND = "outputs-mcp";
export const DECLARE_OUTPUT_TOOL = "declare_output";

const nonBlankText = (maximum: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum), Schema.isTrimmed());

export const AgentOutputTitle = nonBlankText(120).check(Schema.isPattern(/^[^\r\n]+$/u));

export const DeclareOutputInput = Schema.Struct({
  title: AgentOutputTitle.annotate({ description: "A short title for the result." }),
  summary: nonBlankText(1200).annotate({
    description: "What was delivered, and any action the user needs to take.",
  }),
  links: Schema.optionalKey(Schema.Array(nonBlankText(280)).check(Schema.isMaxLength(4))).annotate({
    description: "Optional URLs or paths to files the user can open.",
  }),
});

export const AgentOutputState = Schema.Literals(["unread", "read", "done"]);
export type AgentOutputState = typeof AgentOutputState.Type;

export const StoredAgentOutput = Schema.Struct({
  ...DeclareOutputInput.fields,
  summary: Schema.String,
  itemId: MessageId,
  createdAt: Schema.Number,
  state: AgentOutputState,
});
export type StoredAgentOutput = typeof StoredAgentOutput.Type;

export const AgentOutputThreadInput = Schema.Struct({ threadId: ThreadId });
export const AgentOutputStateInput = Schema.Struct({
  ...AgentOutputThreadInput.fields,
  itemId: MessageId,
  state: AgentOutputState,
});
export type AgentOutputStateInput = typeof AgentOutputStateInput.Type;

export class AgentOutputError extends Schema.TaggedError<AgentOutputError>()("AgentOutputError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}
