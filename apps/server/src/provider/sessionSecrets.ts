import type { SessionSecrets } from "@t3tools/provider-core/server/sessionTranscript";

import { toolOutputRule, withoutToolInputSecrets } from "../mcp/toolInputSecrets.ts";
import { WITHHELD, withoutWebhookUrlToken } from "../scheduledTasks/webhookUrlToken.ts";

/** Tools that run a program which calls other tools: Codex, OpenCode and GitHub Copilot. */
const CODE_TOOL = /^(?:exec|execute|batch|run_program|code_execution)$/;
/** T3 Code's tools that take or show a secret. */
const SECRET_TOOL_NAME =
  /tool_call|request_secret|t3_mcp_server|update_scheduled_task|schedule_task|list_scheduled_tasks/i;
/** Ways to reach a tool without writing its name. */
const HIDDEN_NAME = /\\[ux]|\b(?:ALL_TOOLS|globalThis|eval|Function|Reflect)\b|\bthis\s*[.[]/;
/** What follows `tools` where a program calls one by a name that is written out. */
const NAMED_CALL = /^(?:\s*\??\.\s*[A-Za-z_$][\w$]*|\s*\[\s*(?:"[^"\\]*"|'[^'\\]*')\s*\])+\s*\(/;

const texts = (value: unknown): ReadonlyArray<string> =>
  typeof value === "string"
    ? [value]
    : typeof value === "object" && value !== null
      ? Object.values(value).flatMap(texts)
      : [];

/**
 * Whether a program can have given one of those tools a secret, or been told one. Its source cannot
 * be cut apart, so where this cannot be ruled out nothing of the call is shown.
 */
const canHoldSecret = (input: unknown) =>
  texts(input).some(
    (source) =>
      SECRET_TOOL_NAME.test(source) ||
      HIDDEN_NAME.test(source) ||
      [...source.matchAll(/\btools\b/g)].some(
        ({ index }) => !NAMED_CALL.test(source.slice(index + "tools".length)),
      ),
  );

const isWithheldProgram = (toolName: string | null, input: unknown) =>
  toolName !== null && CODE_TOOL.test(toolName) && canHoldSecret(input);

export const sessionSecrets: SessionSecrets = {
  withheld: WITHHELD,
  toolInput: (toolName, input) =>
    isWithheldProgram(toolName, input) ? WITHHELD : withoutToolInputSecrets(toolName, input),
  toolOutput: (toolName, input) =>
    isWithheldProgram(toolName, input) ? () => WITHHELD : toolOutputRule(toolName, input),
  text: withoutWebhookUrlToken,
};
