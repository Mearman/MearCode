import type {
  OrchestratorMcpRequestSecretInput,
  OrchestratorMcpSaveScheduledTaskInput,
  OrchestratorMcpUpdateScheduledTaskInput,
} from "@t3tools/contracts/orchestratorMcp";
import type {
  ScheduledTaskUpsertSchedule,
  ScheduledTaskWebhookFilter,
} from "@t3tools/contracts/scheduledTask";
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
/** After any server prefix, or the start of a title that agents give their calls. Other text with spaces is the title of something else. */
const SECRET_TOOL =
  /^(?:(?:Run(?:ning)?|MCP Tool)\s+)?(?:.*\.|.*\s·\s*|(?:mcp[-_]{1,2})?t3[-_ ]?code\s|\S*[^A-Za-z0-9\s])?(tool_call|request_secret|t3_mcp_server_update|t3_mcp_servers_read|update_scheduled_task|schedule_task|list_scheduled_tasks)(?:\s+completed?)?\??\s*$/i;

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
type Rules = Readonly<Record<string, Rule>>;
/** Every field that a call can send, so that a new one is decided on before it is shown. */
type FieldsOf<T> = T extends unknown ? keyof T : never;

const withhold: Rule = (value) => (value == null ? value : WITHHELD);
const onlyText: Rule = (value) => (typeof value === "string" ? value : withhold(value));
/** Text, a number or a yes or no: what holds other fields needs a rule for each of them. */
const onlyPlain: Rule = (value) => (typeof value === "object" ? withhold(value) : value);
const eachOf =
  (rule: Rule): Rule =>
  (value) =>
    Array.isArray(value) ? value.map(rule) : withhold(value);
const onlyRecord =
  (rules: Rules): Rule =>
  (value) =>
    isRecord(value) ? onlyFields(value, rules) : withhold(value);

/** Shows the fields that `rules` names, each by its rule. An object still, as a model's API takes no other input. */
const onlyFields = (
  input: Readonly<Record<string, unknown>>,
  rules: Rules,
): Readonly<Record<string, unknown>> =>
  Object.fromEntries(
    Object.entries(input).map(([field, value]) => [
      field,
      holdsSecret(field, value)
        ? WITHHELD
        : ((Object.hasOwn(rules, field) ? rules[field] : undefined) ?? withhold)(value),
    ]),
  );

type WebhookSchedule = Extract<ScheduledTaskUpsertSchedule, { readonly type: "webhook" }>;

/** A webhook can be told from others by a password in any part of its request, whatever its name. */
const FILTERS_RULE = eachOf(
  onlyRecord({ path: onlyText, op: onlyText, value: withhold } satisfies Record<
    FieldsOf<ScheduledTaskWebhookFilter>,
    Rule
  >),
);

const SIGNATURE_RULE = onlyRecord({
  header: onlyText,
  encoding: onlyText,
  prefix: onlyText,
  secret: withhold,
  secretRef: withhold,
} satisfies Record<FieldsOf<NonNullable<WebhookSchedule["signature"]>>, Rule>);

const SCHEDULE_RULE = onlyRecord({
  type: onlyText,
  everyMs: onlyPlain,
  timeOfDay: onlyText,
  weekdays: eachOf(onlyPlain),
  runAt: onlyText,
  signature: (value) => alsoInText(value, SIGNATURE_RULE),
  maxDeliveryAgeMinutes: onlyPlain,
  dedupe: onlyRecord({
    replayKey: onlyText,
    coalesceKey: onlyText,
    coalesceWindowSeconds: onlyPlain,
  } satisfies Record<FieldsOf<NonNullable<WebhookSchedule["dedupe"]>>, Rule>),
  filters: FILTERS_RULE,
} satisfies Record<FieldsOf<ScheduledTaskUpsertSchedule>, Rule>);

const SCHEDULED_TASK_RULES = {
  environmentId: onlyText,
  projectId: onlyText,
  scheduledTaskId: onlyText,
  title: onlyText,
  prompt: onlyText,
  schedule: (value) => alsoInText(value, SCHEDULE_RULE),
  enabled: onlyPlain,
  bindToCurrentThread: onlyPlain,
  freshSession: onlyPlain,
  sendMode: onlyText,
  clientRequestId: onlyText,
} satisfies Record<
  FieldsOf<OrchestratorMcpSaveScheduledTaskInput | OrchestratorMcpUpdateScheduledTaskInput>,
  Rule
>;

/** The fields of each tool that can be shown. Any other can hold a secret, also by mistake. */
const SHOWN_FIELDS: ReadonlyMap<string, Rules> = new Map<string, Rules>([
  ["schedule_task", SCHEDULED_TASK_RULES],
  ["update_scheduled_task", SCHEDULED_TASK_RULES],
  [
    "request_secret",
    {
      label: onlyText,
      reason: onlyText,
      url: onlyText,
      placeholder: onlyText,
      delivery: onlyText,
      fields: eachOf(
        onlyRecord({
          name: onlyText,
          label: onlyText,
          placeholder: onlyText,
          secret: onlyPlain,
          optional: onlyPlain,
        } satisfies Record<
          FieldsOf<NonNullable<OrchestratorMcpRequestSecretInput["fields"]>[number]>,
          Rule
        >),
      ),
      value: withhold,
      timeoutMs: onlyPlain,
      clientRequestId: onlyText,
    } satisfies Record<FieldsOf<OrchestratorMcpRequestSecretInput>, Rule>,
  ],
  ["t3_mcp_server_update", { name: onlyText, projectId: onlyText, environmentId: onlyText }],
]);

/** T3 tools whose input holds no secret, though their output can. */
const PLAIN_INPUT_TOOLS: ReadonlySet<string> = new Set([
  "t3_mcp_servers_read",
  "list_scheduled_tasks",
]);

/**
 * A tool call's input as it may be read elsewhere, with its secrets withheld: values under a name
 * that means one, and all that T3's own tools with secrets do not list as shown. `toolName` may
 * carry a server prefix. A secret inside other text, such as a shell command, cannot be told apart
 * and stays.
 */
export const withoutToolInputSecrets = (toolName: string | null, input: unknown): unknown => {
  const tool = secretToolOf(toolName);
  if (tool === undefined || PLAIN_INPUT_TOOLS.has(tool)) return withoutNamedSecrets(input);
  // Some agents send objects as text, and a call that was refused for it is in the history too.
  if (typeof input === "string") {
    return alsoInText(input, (decoded) => withoutToolInputSecrets(toolName, decoded));
  }
  if (!isRecord(input)) return withhold(input);
  const called = tool === "tool_call" ? calledToolOf(input) : null;
  if (called !== null) {
    return onlyFields(input, {
      name: onlyText,
      arguments: (value) => withoutToolInputSecrets(called, value),
    });
  }
  const unwrapped: Rule = (value) => withoutToolInputSecrets(toolName, value);
  return onlyFields(input, {
    ...SHOWN_FIELDS.get(tool),
    ...Object.fromEntries(WRAPPER_FIELDS.map((field) => [field, unwrapped])),
  });
};

/** Withholds the filter values of every task in `output`, also in JSON text. */
const withoutFilterValues: Rule = (output) => {
  if (Array.isArray(output)) return output.map(withoutFilterValues);
  if (isRecord(output)) {
    return Object.fromEntries(
      Object.entries(output).map(([field, value]) => [
        field,
        (field === "filters" ? FILTERS_RULE : withoutFilterValues)(value),
      ]),
    );
  }
  if (typeof output !== "string" || !output.includes("filters")) return output;
  const decoded = Option.getOrUndefined(decodeJson(output));
  if (typeof decoded === "object") return encodeJson(withoutFilterValues(decoded));
  // JSON text that was cut off can still hold one.
  return /filters\\*"\s*:/.test(output) ? WITHHELD : output;
};

/** How the output of this call may be read elsewhere. */
export const toolOutputRule = (toolName: string | null, input: unknown): Rule => {
  const tool = secretToolOf(toolName);
  switch (tool) {
    case "tool_call": {
      const call = typeof input === "string" ? Option.getOrUndefined(decodeJson(input)) : input;
      const called = isRecord(call) ? calledToolOf(call) : null;
      // Without the name of the tool there is no telling what it shows.
      return isRecord(call) && called !== null
        ? toolOutputRule(called, call.arguments)
        : () => WITHHELD;
    }
    // They show tool servers, whose definitions can hold credentials.
    case "t3_mcp_server_update":
    case "t3_mcp_servers_read":
      return () => WITHHELD;
    case "schedule_task":
    case "update_scheduled_task":
    case "list_scheduled_tasks":
      return withoutFilterValues;
    default:
      return (output) => output;
  }
};

/** A tool call's output as it may be read elsewhere. */
export const withoutToolOutputSecrets = (
  toolName: string | null,
  input: unknown,
  output: unknown,
): unknown => (output === undefined ? output : toolOutputRule(toolName, input)(output));
