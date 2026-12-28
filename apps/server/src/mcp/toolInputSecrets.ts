import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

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

const WRAPPER_FIELDS = ["arguments", "Arguments", "tool_input"];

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
      return typeof input.name === "string" && "arguments" in input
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
  if (!isRecord(input)) return input;
  const shown = withoutNamedSecrets(input);
  if (!isRecord(shown) || tool === undefined) return shown;
  // Threads saved before keep the wrapper that some agents report a call in.
  const wrapped = tool === "tool_call" && typeof input.name === "string" ? [] : WRAPPER_FIELDS;
  return {
    ...shown,
    ...withheldFields(tool, input),
    ...Object.fromEntries(
      wrapped.flatMap((field) =>
        field in input ? [[field, withoutToolInputSecrets(toolName, input[field])]] : [],
      ),
    ),
  };
};

/** Whether the result of this call shows tool servers, whose definitions can hold credentials. */
export const showsToolServers = (toolName: string | null, input: unknown): boolean => {
  const tool = secretToolOf(toolName);
  if (tool === "tool_call") {
    const call = typeof input === "string" ? Option.getOrUndefined(decodeJson(input)) : input;
    // Without the name of the tool there is no telling what it shows.
    return (
      !isRecord(call) ||
      typeof call.name !== "string" ||
      showsToolServers(call.name, call.arguments)
    );
  }
  return tool === "t3_mcp_server_update" || tool === "t3_mcp_servers_read";
};

/** A tool call's output as it may be read elsewhere. */
export const withoutToolOutputSecrets = (
  toolName: string | null,
  input: unknown,
  output: unknown,
): unknown => (output !== undefined && showsToolServers(toolName, input) ? WITHHELD : output);
