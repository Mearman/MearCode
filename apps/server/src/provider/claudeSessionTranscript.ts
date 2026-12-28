import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { withoutToolInputSecrets } from "../mcp/toolInputSecrets.ts";
import { withoutWebhookUrlToken } from "../scheduledTasks/webhookUrlToken.ts";

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pick = (source: Json, keys: ReadonlyArray<string>) =>
  Object.fromEntries(keys.flatMap((key) => (key in source ? [[key, source[key]]] : [])));

const LINK_FIELDS = ["uuid", "parentUuid", "logicalParentUuid", "timestamp", "version", "userType"];
const MESSAGE_RECORD_FIELDS = [
  "isMeta",
  "isCompactSummary",
  "isVisibleInTranscriptOnly",
  "isApiErrorMessage",
];
const MESSAGE_FIELDS = ["id", "type", "role", "model", "stop_reason", "stop_sequence"];
// The machine a session comes from counts its tokens. Claude also sizes a resumed session by them,
// and its next response records the real size.
const NO_USAGE = {
  input_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: 0,
};

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeLine = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const parseRecord = (line: string): Json | undefined => {
  const value = Option.getOrUndefined(decodeLine(line));
  return isObject(value) ? value : undefined;
};

const isMessageRecord = (record: Json): record is Json & { readonly message: Json } =>
  typeof record.uuid === "string" &&
  (record.type === "user" || record.type === "assistant") &&
  isObject(record.message) &&
  record.message.role === record.type;

const contentBlocks = (record: Json): ReadonlyArray<Json> =>
  isObject(record.message) && Array.isArray(record.message.content)
    ? record.message.content.filter(isObject)
    : [];

/** A subagent's own chain. As the newest entry it could be taken for the end of the conversation. */
const isSubagentRecord = (record: Json) => record.isSidechain === true;

const isToolCall = (block: Json) =>
  block.type === "tool_use" || block.type === "server_tool_use" || block.type === "mcp_tool_use";

/** Whether the API encrypted part of it, so that a secret in it could be neither seen nor withheld. */
const isEncrypted = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.some(isEncrypted)
    : isObject(value) &&
      Object.entries(value).some(
        ([name, item]) => name.startsWith("encrypted_") || isEncrypted(item),
      );

/** What became of each tool call, by its id. One without an entry has no result. */
export type ClaudeToolResults = Map<string, "readable" | "encrypted">;

/** Adds the results that `line` holds. */
export const collectToolResults = (line: string, results: ClaudeToolResults) => {
  const record = parseRecord(line);
  if (record === undefined || isSubagentRecord(record) || !isMessageRecord(record)) return;
  for (const block of contentBlocks(record)) {
    if (typeof block.tool_use_id !== "string") continue;
    results.set(block.tool_use_id, isEncrypted(block) ? "encrypted" : "readable");
  }
};

const portableBlock = (block: Json, results: ClaudeToolResults): ReadonlyArray<Json> => {
  // Thinking is signed or encrypted too.
  if (block.type === "thinking" || block.type === "redacted_thinking") return [];
  if (isToolCall(block)) {
    const name = typeof block.name === "string" ? block.name : "tool";
    const result = typeof block.id === "string" ? results.get(block.id) : undefined;
    if (result === "readable") {
      return [{ ...block, input: withoutToolInputSecrets(name, block.input) }];
    }
    return [
      {
        type: "text",
        text:
          result === "encrypted"
            ? `[A call to ${name} here has an encrypted result, which stayed on the machine this session came from.]`
            : `[A call to ${name} here had not finished when this session moved to another machine. It was not run again.]`,
      },
    ];
  }
  // The text of an answer stays without its encrypted references.
  if (block.type === "text") return [pick(block, ["type", "text"])];
  return isEncrypted(block) ? [] : [block];
};

const portableMessage = (record: Json, results: ClaudeToolResults) => {
  if (!isMessageRecord(record)) return undefined;
  const { message } = record;
  const content = Array.isArray(message.content)
    ? contentBlocks(record).flatMap((block) => portableBlock(block, results))
    : message.content;
  if (typeof content !== "string" && !(Array.isArray(content) && content.length > 0)) {
    return undefined;
  }
  return {
    type: record.type,
    ...pick(record, MESSAGE_RECORD_FIELDS),
    message: {
      ...pick(message, MESSAGE_FIELDS),
      content,
      ...(isObject(message.usage) ? { usage: NO_USAGE } : {}),
    },
  };
};

const portableEntry = (record: Json, results: ClaudeToolResults): Json => {
  const message = portableMessage(record, results);
  if (message !== undefined) return message;
  if (record.type === "system" && record.subtype === "compact_boundary") {
    return {
      type: "system",
      ...pick(record, ["subtype", "content", "level", "isMeta", "compactMetadata"]),
    };
  }
  // What the person wrote while a turn ran is stored only as an attachment.
  if (
    record.type === "attachment" &&
    isObject(record.attachment) &&
    record.attachment.type === "queued_command"
  ) {
    return {
      type: "attachment",
      attachment: pick(record.attachment, ["type", "prompt", "commandMode"]),
    };
  }
  // Later records and compactions name this one by id, so its place in the chain stays.
  return { type: "system", subtype: "informational", content: "", level: "info", isMeta: true };
};

export interface PortableClaudeLine {
  readonly line: string;
  /** How much of the line, in bytes, is only its new session and folder. */
  readonly targetBytes: number;
  readonly uuid: string;
  /** The id the entry had in the session that this one was copied from. */
  readonly copyOf: unknown;
  /** Whether it holds part of the conversation, not only a place in the chain. */
  readonly conversation: boolean;
}

/**
 * A line of a Claude session for another machine's copy, or undefined when it stays out. Only the
 * conversation passes: from the rest Claude takes up a worktree folder, an agent and scheduled jobs
 * again. Used on both sides, since the receiver cannot rely on the sender. `results` covers
 * the whole session, and `target` is left out while the copy is between machines.
 */
export const portableClaudeLine = (
  line: string,
  results: ClaudeToolResults,
  target?: { readonly sessionId: string; readonly cwd: string },
): PortableClaudeLine | undefined => {
  const record = parseRecord(line);
  if (record === undefined || typeof record.uuid !== "string") return undefined;
  if (isSubagentRecord(record)) return undefined;
  const entry = portableEntry(record, results);
  return {
    line: withoutWebhookUrlToken(
      encodeLine({ ...pick(record, LINK_FIELDS), isSidechain: false, ...entry, ...target }),
    ),
    // `,"sessionId":"…","cwd":"…"`: the object without its braces, after a comma.
    targetBytes: target === undefined ? 0 : Buffer.byteLength(encodeLine(target)) - 1,
    uuid: record.uuid,
    copyOf: isObject(record.forkedFrom) ? record.forkedFrom.messageUuid : undefined,
    conversation: entry.type === "user" || entry.type === "assistant",
  };
};
