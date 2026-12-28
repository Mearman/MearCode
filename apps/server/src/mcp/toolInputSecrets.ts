import { WITHHELD } from "../scheduledTasks/webhookUrlToken.ts";

const SECRET_NAMES: ReadonlySet<string> = new Set([
  "secret",
  "clientsecret",
  "signingsecret",
  "webhooksecret",
  "password",
  "passphrase",
  "privatekey",
  "apikey",
  "token",
  "accesstoken",
  "authtoken",
  "bearertoken",
  "refreshtoken",
  "authorization",
]);
/** Names an environment variable, and is no secret itself. */
const REFERENCE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const holdsSecret = (name: string, value: unknown) =>
  typeof value === "string" &&
  !REFERENCE.test(value) &&
  SECRET_NAMES.has(name.replace(/[_-]/g, "").toLowerCase());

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

/**
 * A tool call's input as it may be read elsewhere, with its secrets withheld: values under a name
 * that means one, and T3's own inputs whose names do not say so. `toolName` may carry a server
 * prefix. A secret inside other text, such as a shell command, cannot be told apart and stays.
 */
export const withoutToolInputSecrets = (toolName: string | null, input: unknown): unknown => {
  if (!isRecord(input)) return input;
  const tool = /(?:^|__|[./:])(tool_call|request_secret|t3_mcp_server_update)$/.exec(
    toolName?.trim() ?? "",
  )?.[1];
  const shown = withoutNamedSecrets(input);
  if (!isRecord(shown)) return shown;
  if (tool === "tool_call" && typeof input.name === "string") {
    return { ...shown, arguments: withoutToolInputSecrets(input.name, input.arguments) };
  }
  if (tool === "request_secret" && input.value !== undefined) return { ...shown, value: WITHHELD };
  // An address, an argument or a variable of a tool server can each be its credential.
  if (tool === "t3_mcp_server_update" && isRecord(input.server)) {
    return { ...shown, server: WITHHELD };
  }
  return shown;
};
