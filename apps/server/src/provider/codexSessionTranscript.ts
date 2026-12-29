import type { PortableLine } from "@t3tools/provider-core/server/sessionFileMove";
import {
  encodeJson,
  isObject,
  type Json,
  makeToolCalls,
  parseObject,
  pick,
  type SessionSecrets,
  type ToolCalls,
  unfinishedCallText,
} from "@t3tools/provider-core/server/sessionTranscript";

/** The first line of a rollout, as far as a move needs it. */
export interface CodexSessionMeta {
  readonly timestamp: string;
  readonly payload: Json;
  readonly historyMode: "legacy" | "paginated";
}

const META_FIELDS = ["timestamp", "originator", "cli_version", "history_mode"];
const TURN_FIELDS = ["type", "turn_id", "reason", "started_at", "completed_at", "duration_ms"];
const COMPACTION_FIELDS = [
  "message",
  "window_number",
  "first_window_id",
  "previous_window_id",
  "window_id",
];
/** What Codex tells the model about the folder, its instructions and its plugins. It says so again here. */
const PLACE_CONTEXT =
  /^\s*(?:<(?:environment_context|user_instructions|INSTRUCTIONS|recommended_plugins)[\s>]|# AGENTS\.md instructions\b)/;

const contentBlocks = (content: unknown): ReadonlyArray<Json> =>
  Array.isArray(content) ? content.filter(isObject) : [];

export const parseCodexSessionMeta = (line: string): CodexSessionMeta | undefined => {
  const record = parseObject(line);
  if (record?.type !== "session_meta" || !isObject(record.payload)) return undefined;
  const { payload } = record;
  const historyMode = payload.history_mode ?? "legacy";
  if (typeof payload.timestamp !== "string") return undefined;
  if (historyMode !== "legacy" && historyMode !== "paginated") return undefined;
  return { timestamp: payload.timestamp, payload, historyMode };
};

/** An event's own turn, when the line is the event that ends it. */
export const endedCodexTurnId = (line: string) => {
  const record = parseObject(line);
  const event = record?.type === "event_msg" && isObject(record.payload) ? record.payload : {};
  return event.type === "task_complete" || event.type === "turn_aborted"
    ? event.turn_id
    : undefined;
};

const toolName = (item: Json) => {
  if (item.type === "local_shell_call") return "local_shell";
  const name = typeof item.name === "string" ? item.name : "tool";
  return typeof item.namespace === "string" ? `${item.namespace}__${name}` : name;
};

/** The field of a call that holds its input, or undefined for what is not a call. */
const inputField = (item: Json) => {
  switch (item.type) {
    case "function_call":
      return "arguments";
    case "custom_tool_call":
      return "input";
    case "local_shell_call":
      return "action";
    default:
      return undefined;
  }
};

/** The input as an object where it is one in JSON text, which is how a model sends it. */
const readInput = (input: unknown) =>
  typeof input === "string" ? (parseObject(input) ?? input) : input;

const isOutput = (item: Json) =>
  item.type === "function_call_output" || item.type === "custom_tool_call_output";

/** Keeps the text and images of a message or an output. */
const portableContent = (content: unknown) =>
  contentBlocks(content).flatMap((block): ReadonlyArray<Json> => {
    if (block.type === "input_text" || block.type === "output_text") {
      return typeof block.text === "string" ? [pick(block, ["type", "text"])] : [];
    }
    return block.type === "input_image" ? [pick(block, ["type", "image_url", "detail"])] : [];
  });

/**
 * Collects what the lines of a session say about each other, and rewrites them. Only the
 * conversation and the turns it was in pass, since Codex takes a folder, a mode and settings up again from
 * other records. Used on both sides, as the receiver cannot rely on the sender.
 */
export const makeCodexTranscript = (secrets: SessionSecrets) => {
  const calls: ToolCalls = makeToolCalls(secrets);
  let newestCompaction: Json | undefined;
  let rolledBack = false;
  const turnIds = new Set<string>();
  // A program that went on in the background answers a later `wait` call.
  const waits = new Set<string>();
  let hidProgram = false;

  const collectItem = (item: Json) => {
    if (typeof item.call_id !== "string") return;
    const field = inputField(item);
    if (field !== undefined) {
      const name = toolName(item);
      const input = readInput(item[field]);
      calls.called(item.call_id, name, input);
      if (name === "wait") waits.add(item.call_id);
      hidProgram ||= name === "exec" && secrets.toolInput(name, input) === secrets.withheld;
    }
    if (isOutput(item)) calls.answered(item.call_id);
  };
  const replacementHistory = (compaction: Json) => contentBlocks(compaction.replacement_history);

  const collect = (line: string) => {
    const record = parseObject(line);
    if (record === undefined || !isObject(record.payload)) return;
    const { payload } = record;
    if (record.type === "response_item") collectItem(payload);
    if (record.type === "compacted") {
      newestCompaction = payload;
      replacementHistory(payload).forEach(collectItem);
    }
    if (record.type === "event_msg") {
      rolledBack ||= payload.type === "thread_rolled_back";
      if (payload.type === "task_started" && typeof payload.turn_id === "string") {
        turnIds.add(payload.turn_id);
      }
    }
  };

  const portableItem = (item: Json): Json | undefined => {
    if (item.type === "message") {
      // Codex writes the mode and the instructions as `developer`.
      if (item.role !== "user" && item.role !== "assistant") return undefined;
      const content = portableContent(item.content).filter(
        (block) =>
          item.role !== "user" || typeof block.text !== "string" || !PLACE_CONTEXT.test(block.text),
      );
      return content.length === 0
        ? undefined
        : { ...pick(item, ["type", "role", "phase"]), content };
    }
    const callId = item.call_id;
    if (typeof callId !== "string") return undefined;
    const field = inputField(item);
    if (field !== undefined) {
      const name = toolName(item);
      if (calls.result(callId) === undefined) {
        return {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: unfinishedCallText(name) }],
        };
      }
      const input = readInput(item[field]);
      const shown = secrets.toolInput(name, input);
      return {
        ...pick(item, ["type", "name", "namespace", "status", "call_id"]),
        [field]: typeof item[field] === "string" && isObject(shown) ? encodeJson(shown) : shown,
      };
    }
    if (!isOutput(item) || calls.result(callId) === undefined) return undefined;
    const shown =
      hidProgram && waits.has(callId) ? secrets.withheld : calls.output(callId, item.output);
    return {
      ...pick(item, ["type", "call_id"]),
      output: Array.isArray(shown) ? portableContent(shown) : shown,
    };
  };

  const portableEvent = (event: Json): Json | undefined => {
    switch (event.type) {
      case "task_started":
      case "task_complete":
      case "turn_aborted":
        return typeof event.turn_id === "string" ? pick(event, TURN_FIELDS) : undefined;
      // What Codex lists of a session: `user_message` and `agent_message` in the older history.
      case "user_message":
      case "agent_message":
        return typeof event.message === "string"
          ? pick(event, ["type", "message", "phase"])
          : undefined;
      case "item_completed": {
        const { item } = event;
        if (!isObject(item) || (item.type !== "UserMessage" && item.type !== "AgentMessage")) {
          return undefined;
        }
        return {
          ...pick(event, ["type", "turn_id", "started_at_ms", "completed_at_ms"]),
          item: {
            ...pick(item, ["type", "id", "phase"]),
            content: contentBlocks(item.content)
              .filter((block) => typeof block.text === "string")
              .map((block) => pick(block, ["type", "text"])),
          },
        };
      }
      default:
        return undefined;
    }
  };

  const portablePayload = (type: unknown, payload: Json) => {
    switch (type) {
      case "response_item":
        return portableItem(payload);
      case "event_msg":
        return portableEvent(payload);
      case "compacted":
        // Codex goes on from the newest one alone.
        return Array.isArray(payload.replacement_history)
          ? {
              ...pick(payload, COMPACTION_FIELDS),
              replacement_history: replacementHistory(payload).flatMap(
                (item) => portableItem(item) ?? [],
              ),
            }
          : pick(payload, COMPACTION_FIELDS);
      default:
        return undefined;
    }
  };

  return {
    collect,
    hasTurn: (turnId: string) => turnIds.has(turnId),
    /** Why the conversation cannot be told from what the file shows, or undefined when it can. */
    unreadable: () => {
      if (rolledBack) return "Its session was rewound in a way that only its own machine can read.";
      return newestCompaction !== undefined &&
        replacementHistory(newestCompaction).some(
          ({ type }) => type === "compaction" || type === "context_compaction",
        )
        ? "It was compacted, and the summary is encrypted for the machine it came from."
        : undefined;
    },
    header: (meta: CodexSessionMeta, as?: Json) =>
      encodeJson({
        timestamp: meta.timestamp,
        ...(meta.historyMode === "paginated" ? { ordinal: 0 } : {}),
        type: "session_meta",
        payload: { ...pick(meta.payload, META_FIELDS), ...as },
      }),
    /** The line for another machine's copy. `ordinal` is its place there, if the session counts them. */
    portable: (
      line: string,
      ordinal: number | undefined,
      threadId: string | undefined,
    ): (PortableLine & { readonly conversation: boolean }) | undefined => {
      const record = parseObject(line);
      if (record === undefined || !isObject(record.payload)) return undefined;
      const payload = portablePayload(record.type, record.payload);
      if (payload === undefined) return undefined;
      const place =
        payload.type === "item_completed" && threadId !== undefined ? { thread_id: threadId } : {};
      return {
        line: secrets.text(
          encodeJson({
            ...pick(record, ["timestamp"]),
            ...(ordinal === undefined ? {} : { ordinal }),
            type: record.type,
            payload: { ...payload, ...place },
          }),
        ),
        // The field without the braces of its object, after a comma.
        targetBytes: "thread_id" in place ? Buffer.byteLength(encodeJson(place)) - 1 : 0,
        conversation: record.type !== "event_msg",
      };
    },
  };
};
