import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";

import { WITHHELD } from "../scheduledTasks/webhookUrlToken.ts";

/** How the name of a secret ends, without its separators: `GITHUB_TOKEN`, `x-api-key`. */
const SECRET_NAME =
  /(?:secret|password|passwd|passphrase|privatekey|secretkey|accesskey|apikey|token|authorization)$/;
/** A place in a list, not a secret. */
const CURSOR_NAME = /(?:page|next|continuation)token$/;
/** Names an environment variable, and is no secret itself. */
const REFERENCE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
const SECRET_TOOL =
  /(?:^|[^A-Za-z0-9])(tool_call|request_secret|t3_mcp_server_update|t3_mcp_servers_read|update_scheduled_task|schedule_task)(?:\s+completed?)?\s*$/i;

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const holdsSecret = (name: string, value: unknown) => {
  if (typeof value !== "string" || REFERENCE.test(value)) return false;
  const plain = name.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
  return SECRET_NAME.test(plain) && !CURSOR_NAME.test(plain);
};

const withoutNamedSecrets = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutNamedSecrets);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      name,
      holdsSecret(name, item) ? WITHHELD : withoutNamedSecrets(item),
    ]),
  );
};

/** Applies `rule` to an object, also in JSON text. Text that holds no object is withheld. */
const alsoInText = (value: unknown, rule: (value: unknown) => unknown): unknown => {
  if (typeof value !== "string") return rule(value);
  const decoded = Option.getOrUndefined(decodeJson(value));
  return isRecord(decoded) ? encodeJson(rule(decoded)) : WITHHELD;
};

/** Which of T3's tools with secrets this is, whatever server prefix the name carries. */
const secretToolOf = (toolName: string | null) =>
  SECRET_TOOL.exec(toolName ?? "")?.[1]?.toLowerCase();

/** Where threads saved before keep what an agent sent: its report of the call, a file or a command. */
const WRAPPER_FIELDS = ["arguments", "Arguments", "tool_input", "content", "command", "args"];

/**
 * The tool that a `tool_call` calls. A thread saved before can hold only what was sent to that tool,
 * and a `name` there can be that of a tool server.
 */
const calledToolOf = (input: Readonly<Record<string, unknown>>) =>
  typeof input.name === "string" &&
  ("arguments" in input ||
    (Object.keys(input).length === 1 && resolveT3McpToolId(input.name.trim()) !== null))
    ? input.name
    : undefined;

const withoutScheduleSecrets = (schedule: unknown) => {
  const shown = withoutNamedSecrets(schedule);
  return isRecord(shown) && typeof shown.signature === "string"
    ? { ...shown, signature: alsoInText(shown.signature, withoutNamedSecrets) }
    : shown;
};

/** The fields of a T3 tool's own input whose names do not say that they hold a secret. */
const withheldFields = (
  tool: string,
  input: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> => {
  switch (tool) {
    case "tool_call":
      return "arguments" in input && typeof input.name === "string"
        ? { arguments: withoutToolInputSecrets(input.name, input.arguments) }
        : {};
    case "schedule_task":
    case "update_scheduled_task":
      return "schedule" in input
        ? { schedule: alsoInText(input.schedule, withoutScheduleSecrets) }
        : {};
    case "request_secret":
      return input.value === undefined ? {} : { value: WITHHELD };
    // An address, an argument or a variable of a tool server can each be its credential.
    case "t3_mcp_server_update":
      return input.server == null ? {} : { server: WITHHELD };
    default:
      return {};
  }
};

/**
 * A tool call's input as it may be read elsewhere, with its secrets withheld: values under a name
 * that means one, and T3's own inputs whose names do not say so. `toolName` may carry a server
 * prefix. A secret inside other text, such as a shell command, cannot be told apart and stays.
 */
export const withoutToolInputSecrets = (toolName: string | null, input: unknown): unknown => {
  const tool = secretToolOf(toolName);
  // Some agents send objects as text, and a call that was refused for it is in the history too.
  if (typeof input === "string" && tool !== undefined) {
    return alsoInText(input, (decoded) => withoutToolInputSecrets(toolName, decoded));
  }
  // A command can be a list of its words.
  if (Array.isArray(input) && tool !== undefined) return WITHHELD;
  if (!isRecord(input)) return input;
  const shown = withoutNamedSecrets(input);
  if (!isRecord(shown) || tool === undefined) return shown;
  const isNamed = tool === "tool_call" && calledToolOf(input) !== undefined;
  const wrapped = isNamed ? [] : WRAPPER_FIELDS.filter((field) => field in input);
  if (tool === "tool_call" && !isNamed && wrapped.length === 0) {
    // An object still, as a model's API takes no other input.
    return Object.fromEntries(Object.keys(input).map((field) => [field, WITHHELD]));
  }
  return {
    ...shown,
    ...withheldFields(tool, input),
    ...Object.fromEntries(
      wrapped.map((field) => [field, withoutToolInputSecrets(toolName, input[field])]),
    ),
  };
};

/** Whether the result of this call shows tool servers, whose definitions can hold credentials. */
export const showsToolServers = (toolName: string | null, input: unknown): boolean => {
  const tool = secretToolOf(toolName);
  if (tool === "tool_call") {
    const call = typeof input === "string" ? Option.getOrUndefined(decodeJson(input)) : input;
    const called = isRecord(call) ? calledToolOf(call) : undefined;
    // Without the name of the tool there is no telling what it shows.
    return !isRecord(call) || called === undefined || showsToolServers(called, call.arguments);
  }
  return tool === "t3_mcp_server_update" || tool === "t3_mcp_servers_read";
};

/** A tool call's output as it may be read elsewhere. */
export const withoutToolOutputSecrets = (
  toolName: string | null,
  input: unknown,
  output: unknown,
): unknown => (output !== undefined && showsToolServers(toolName, input) ? WITHHELD : output);
