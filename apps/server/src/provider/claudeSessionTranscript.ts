import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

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
const MESSAGE_FIELDS = [
  "id",
  "type",
  "role",
  "model",
  "content",
  "stop_reason",
  "stop_sequence",
  "usage",
];

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeLine = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const parseRecord = (line: string): Json | undefined => {
  const value = Option.getOrUndefined(decodeLine(line));
  return isObject(value) ? value : undefined;
};

const contentBlocks = (record: Json): ReadonlyArray<Json> =>
  isObject(record.message) && Array.isArray(record.message.content)
    ? record.message.content.filter(isObject)
    : [];

/** Adds the ids of the tool calls whose result `line` holds. */
export const collectFinishedToolCalls = (line: string, finished: Set<string>) => {
  const record = parseRecord(line);
  if (record === undefined) return;
  for (const { tool_use_id: id } of contentBlocks(record)) {
    if (typeof id === "string") finished.add(id);
  }
};

const portableBlock = (block: Json, finished: ReadonlySet<string>): ReadonlyArray<Json> => {
  // Thinking is signed or encrypted, so an address in it could be neither seen nor withheld.
  if (block.type === "thinking" || block.type === "redacted_thinking") return [];
  if (
    (block.type === "tool_use" || block.type === "server_tool_use") &&
    !(typeof block.id === "string" && finished.has(block.id))
  ) {
    const name = typeof block.name === "string" ? block.name : "tool";
    return [
      {
        type: "text",
        text: `[A ${name} call here had not finished when this session moved to another machine. It was not run again.]`,
      },
    ];
  }
  return [block];
};

const portableMessage = (record: Json, finished: ReadonlySet<string>) => {
  if (record.type !== "user" && record.type !== "assistant") return undefined;
  if (record.isSidechain === true || !isObject(record.message)) return undefined;
  const { message } = record;
  if (message.role !== record.type) return undefined;
  const content = Array.isArray(message.content)
    ? contentBlocks(record).flatMap((block) => portableBlock(block, finished))
    : message.content;
  if (typeof content !== "string" && !(Array.isArray(content) && content.length > 0)) {
    return undefined;
  }
  return {
    type: record.type,
    ...pick(record, MESSAGE_RECORD_FIELDS),
    message: { ...pick(message, MESSAGE_FIELDS), content },
  };
};

const portableEntry = (record: Json, finished: ReadonlySet<string>): Json => {
  const message = portableMessage(record, finished);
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
  readonly uuid: string;
  /** Whether it holds part of the conversation, not only a place in the chain. */
  readonly conversation: boolean;
}

/**
 * A line of a Claude session as it may stand in another machine's copy, or undefined for one that
 * stays out. Only the conversation is let through: Claude restores the mode, folder, worktree,
 * agent, goal and queued prompts of a session from other records and fields, and keeps copies of
 * edited files in them. Used on both sides, since the receiver cannot rely on the sender.
 *
 * @param finished ids of the tool calls that have a result in the session
 * @param target the session and folder the line is for, left out while it is between machines
 */
export const portableClaudeLine = (
  line: string,
  finished: ReadonlySet<string>,
  target?: { readonly sessionId: string; readonly cwd: string },
): PortableClaudeLine | undefined => {
  const record = parseRecord(line);
  if (record === undefined || typeof record.uuid !== "string") return undefined;
  const entry = portableEntry(record, finished);
  return {
    line: withoutWebhookUrlToken(
      encodeLine({ ...pick(record, LINK_FIELDS), isSidechain: false, ...entry, ...target }),
    ),
    uuid: record.uuid,
    conversation: entry.type === "user" || entry.type === "assistant",
  };
};
