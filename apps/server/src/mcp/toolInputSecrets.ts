import {
  OrchestratorMcpRequestSecretInput,
  OrchestratorMcpSaveScheduledTaskInput,
} from "@t3tools/contracts/orchestratorMcp";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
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
/** After any server prefix, or `Run`. Other text with spaces is the title of something else. */
const SECRET_TOOL =
  /^(?:Run(?:ning)?\s+)?(?:.*\.|.*\s·\s*|(?:mcp[-_]{1,2})?t3[-_ ]?code\s|\S*[^A-Za-z0-9\s])?(tool_call|request_secret|t3_mcp_server_update|t3_mcp_servers_read|update_scheduled_task|schedule_task)(?:\s+completed?)?\??\s*$/i;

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
  SECRET_TOOL.exec(resolveT3McpToolId(toolName) ?? toolName ?? "")?.[1]?.toLowerCase();

/** Where threads saved before can keep the input of a call, in the report of an agent. */
const WRAPPER_FIELDS = ["arguments", "Arguments", "tool_input"];

/**
 * The T3 tool that a `tool_call` calls. A thread saved before can hold only what was sent to that
 * tool, and a `name` there can be that of a tool server.
 */
const calledToolOf = (input: Readonly<Record<string, unknown>>) => {
  const onlyNames = Object.keys(input).every((key) => key === "name" || key === "toolSummary");
  return typeof input.name === "string" && ("arguments" in input || onlyNames)
    ? resolveT3McpToolId(input.name.trim())
    : null;
};

type Rule = (value: unknown) => unknown;

const withhold: Rule = (value) => (value == null ? value : WITHHELD);
const onlyText: Rule = (value) => (typeof value === "string" ? value : withhold(value));

/** Shows the fields that `rules` names, each by its rule. An object still, as a model's API takes no other input. */
const onlyFields = (
  input: Readonly<Record<string, unknown>>,
  rules: ReadonlyMap<string, Rule>,
): Readonly<Record<string, unknown>> =>
  Object.fromEntries(
    Object.entries(input).map(([field, value]) => [
      field,
      holdsSecret(field, value) ? WITHHELD : (rules.get(field) ?? withhold)(value),
    ]),
  );

const withoutScheduleSecrets: Rule = (schedule) => {
  const shown = withoutNamedSecrets(schedule);
  return isRecord(shown) && typeof shown.signature === "string"
    ? { ...shown, signature: alsoInText(shown.signature, withoutNamedSecrets) }
    : shown;
};

const SECRET_FIELD_RULES = new Map<string, Rule>(
  ["name", "label", "placeholder", "secret", "optional"].map((field) => [
    field,
    withoutNamedSecrets,
  ]),
);

const SCHEDULE_RULES = new Map<string, Rule>([
  ...Object.keys(OrchestratorMcpSaveScheduledTaskInput.fields).map(
    (field) => [field, withoutNamedSecrets] as const,
  ),
  ["schedule", (value) => alsoInText(value, withoutScheduleSecrets)],
]);

/** The fields of each tool that can be shown. Any other can hold a secret, also by mistake. */
const SHOWN_FIELDS: ReadonlyMap<string, ReadonlyMap<string, Rule>> = new Map([
  ["schedule_task", SCHEDULE_RULES],
  ["update_scheduled_task", SCHEDULE_RULES],
  [
    "request_secret",
    new Map<string, Rule>([
      ...Object.keys(OrchestratorMcpRequestSecretInput.fields).map(
        (field) => [field, withoutNamedSecrets] as const,
      ),
      ["value", withhold],
      [
        "fields",
        (value) =>
          Array.isArray(value)
            ? value.map((field) =>
                isRecord(field) ? onlyFields(field, SECRET_FIELD_RULES) : withhold(field),
              )
            : withhold(value),
      ],
    ]),
  ],
  [
    "t3_mcp_server_update",
    new Map<string, Rule>([
      ["name", onlyText],
      ["projectId", onlyText],
      ["environmentId", onlyText],
    ]),
  ],
]);

/**
 * A tool call's input as it may be read elsewhere, with its secrets withheld: values under a name
 * that means one, and all that T3's own tools with secrets do not list as shown. `toolName` may
 * carry a server prefix. A secret inside other text, such as a shell command, cannot be told apart
 * and stays.
 */
export const withoutToolInputSecrets = (toolName: string | null, input: unknown): unknown => {
  const tool = secretToolOf(toolName);
  if (tool === undefined || tool === "t3_mcp_servers_read") return withoutNamedSecrets(input);
  // Some agents send objects as text, and a call that was refused for it is in the history too.
  if (typeof input === "string") {
    return alsoInText(input, (decoded) => withoutToolInputSecrets(toolName, decoded));
  }
  if (!isRecord(input)) return withhold(input);
  const called = tool === "tool_call" ? calledToolOf(input) : null;
  if (called !== null) {
    return onlyFields(
      input,
      new Map<string, Rule>([
        ["name", onlyText],
        ["arguments", (value) => withoutToolInputSecrets(called, value)],
      ]),
    );
  }
  return onlyFields(
    input,
    new Map<string, Rule>([
      ...(SHOWN_FIELDS.get(tool) ?? []),
      ...WRAPPER_FIELDS.map(
        (field) => [field, (value: unknown) => withoutToolInputSecrets(toolName, value)] as const,
      ),
    ]),
  );
};

/** Whether the result of this call shows tool servers, whose definitions can hold credentials. */
export const showsToolServers = (toolName: string | null, input: unknown): boolean => {
  const tool = secretToolOf(toolName);
  if (tool === "tool_call") {
    const call = typeof input === "string" ? Option.getOrUndefined(decodeJson(input)) : input;
    const called = isRecord(call) ? calledToolOf(call) : null;
    // Without the name of the tool there is no telling what it shows.
    return !isRecord(call) || called === null || showsToolServers(called, call.arguments);
  }
  return tool === "t3_mcp_server_update" || tool === "t3_mcp_servers_read";
};

/** A tool call's output as it may be read elsewhere. */
export const withoutToolOutputSecrets = (
  toolName: string | null,
  input: unknown,
  output: unknown,
): unknown => (output !== undefined && showsToolServers(toolName, input) ? WITHHELD : output);
