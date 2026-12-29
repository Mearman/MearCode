import { importedSessionId } from "@t3tools/provider-core/server/sessionFileMove";
import {
  encodeJson,
  isObject,
  type Json,
  parseObject,
  pick,
  type SessionSecrets,
  unfinishedCallText,
} from "@t3tools/provider-core/server/sessionTranscript";

export type OpenCodeGeneration = "v1" | "v2";

/** Where an imported session goes, and what makes its ids its own. */
export interface OpenCodeTarget {
  readonly sessionId: string;
  readonly cwd: string;
  readonly newId: (id: string) => string;
}

// The machine a session comes from counts its tokens.
const NO_TOKENS = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
/** An id starts with its kind and, unless T3 Code made it, a time by which OpenCode sorts. */
const ID = /^((?:msg|prt)_)([0-9a-f]{12}(?=[0-9A-Za-z]+$))?/;

/** `length` characters that are the same for the same `source`. */
const stableCharacters = (length: number, source: string) =>
  importedSessionId("opencode-session", source).replaceAll("-", "").slice(0, length);

export const makeOpenCodeTarget = (threadId: string, cwd: string): OpenCodeTarget => ({
  sessionId: `ses_${stableCharacters(26, threadId)}`,
  cwd,
  newId: (id) => {
    const [, kind = "msg_", time = ""] = ID.exec(id) ?? [];
    return `${kind}${time}${stableCharacters(26 - time.length, `${threadId}\n${id}`)}`;
  },
});

const objects = (value: unknown): ReadonlyArray<Json> =>
  Array.isArray(value) ? value.filter(isObject) : [];
const isInline = (url: unknown) => typeof url === "string" && url.startsWith("data:");

interface Message {
  readonly id: string;
  readonly value: Json;
}

/** Rewrites the messages of one generation. A message that has nothing left stays out. */
type PortableMessage = (message: Json, target: OpenCodeTarget | undefined) => Json | undefined;

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const toolNameOf = (name: unknown) => (typeof name === "string" ? name : "tool");

const makeV1Message = (secrets: SessionSecrets): PortableMessage => {
  const portablePart = (part: Json, target: OpenCodeTarget | undefined): Json | undefined => {
    const newId = target?.newId ?? ((id: string) => id);
    switch (part.type) {
      case "text":
        return pick(part, ["type", "text", "synthetic", "ignored", "time"]);
      case "file":
        return isInline(part.url) ? pick(part, ["type", "mime", "filename", "url"]) : undefined;
      case "step-start":
        return { type: "step-start" };
      case "step-finish":
        return { ...pick(part, ["type", "reason"]), cost: 0, tokens: NO_TOKENS };
      case "compaction":
        return {
          ...pick(part, ["type", "auto", "overflow"]),
          ...(typeof part.tail_start_id === "string"
            ? { tail_start_id: newId(part.tail_start_id) }
            : {}),
        };
      case "tool": {
        const name = toolNameOf(part.tool);
        const state = isObject(part.state) ? part.state : {};
        const input = secrets.toolInput(name, state.input);
        const rule = secrets.toolOutput(name, state.input);
        const call = { ...pick(part, ["type", "callID"]), tool: name };
        if (state.status === "completed") {
          return {
            ...call,
            state: {
              ...pick(state, ["status", "time"]),
              input,
              output: rule(state.output),
              title: "",
              metadata: {},
            },
          };
        }
        return state.status === "error"
          ? {
              ...call,
              state: { ...pick(state, ["status", "time"]), input, error: rule(state.error) },
            }
          : { type: "text", text: unfinishedCallText(name) };
      }
      default:
        return undefined;
    }
  };

  return (message, target) => {
    const info = isObject(message.info) ? message.info : {};
    if (typeof info.id !== "string" || (info.role !== "user" && info.role !== "assistant")) {
      return undefined;
    }
    const newId = target?.newId ?? ((id: string) => id);
    const messageID = newId(info.id);
    const place = target === undefined ? {} : { sessionID: target.sessionId };
    const parts = objects(message.parts).flatMap((part): ReadonlyArray<Json> => {
      const portable = typeof part.id === "string" ? portablePart(part, target) : undefined;
      return portable === undefined || typeof part.id !== "string"
        ? []
        : [{ id: newId(part.id), messageID, ...place, ...portable }];
    });
    if (parts.every(({ type }) => type === "step-start" || type === "step-finish")) {
      return undefined;
    }
    return {
      info: {
        id: messageID,
        ...place,
        ...(info.role === "user"
          ? pick(info, ["role", "time", "agent", "model"])
          : {
              ...pick(info, ["role", "time", "modelID", "providerID", "mode", "agent"]),
              ...pick(info, ["summary", "finish", "variant"]),
              ...(typeof info.parentID === "string" ? { parentID: newId(info.parentID) } : {}),
              ...(target === undefined ? {} : { path: { cwd: target.cwd, root: target.cwd } }),
              cost: 0,
              tokens: NO_TOKENS,
            }),
      },
      parts,
    };
  };
};

/**
 * A summary that only the account that made it can read. OpenCode sends the messages themselves
 * where it cannot use one, so it stays out.
 */
const isNativeCompaction = ({ native, providerContext }: Json) =>
  isObject(providerContext) || (isObject(native) && native.messages !== undefined);

const makeV2Message = (secrets: SessionSecrets): PortableMessage => {
  // The first message that is kept from each id on.
  const firstKept = new Map<string, string>();
  let waiting: Array<string> = [];

  /**
   * Where the messages start that OpenCode sends beside a summary, which it reads from them again.
   * The copy of them as text, which older versions stored, is dropped: it can quote a withheld one.
   */
  const besideSummary = (metadata: Json, target: OpenCodeTarget | undefined): Json => {
    const first =
      typeof metadata.keepID === "string" ? firstKept.get(metadata.keepID) : undefined;
    return first === undefined
      ? {}
      : { keepID: target === undefined ? first : target.newId(first) };
  };

  const portableOutput = (content: unknown) =>
    objects(content).flatMap((block): ReadonlyArray<Json> => {
      if (block.type === "text") return [pick(block, ["type", "text"])];
      return block.type === "file" && isInline(block.uri)
        ? [pick(block, ["type", "uri", "mime", "name"])]
        : [];
    });

  const portableTool = (tool: Json): Json => {
    const name = toolNameOf(tool.name);
    const state = isObject(tool.state) ? tool.state : {};
    if (state.status !== "completed" && state.status !== "error") {
      return { type: "text", text: unfinishedCallText(name) };
    }
    const input = secrets.toolInput(name, state.input);
    const rule = secrets.toolOutput(name, state.input);
    const shown = rule(state.content);
    const content =
      typeof shown === "string" ? [{ type: "text", text: shown }] : portableOutput(shown);
    const error = isObject(state.error) ? state.error : {};
    return {
      ...pick(tool, ["type", "id", "executed", "time"]),
      name,
      state:
        state.status === "completed"
          ? {
              status: "completed",
              input,
              content: content.length === 0 ? [{ type: "text", text: "" }] : content,
            }
          : {
              status: "error",
              input,
              error: { ...pick(error, ["type"]), message: rule(error.message) },
              ...(content.length === 0 ? {} : { content }),
            },
    };
  };

  const portableBody = (message: Json, target: OpenCodeTarget | undefined): Json | undefined => {
    switch (message.type) {
      case "user":
        return {
          text: message.text,
          files: objects(message.files).map((file) => ({
            ...pick(file, ["data", "mime", "name", "description"]),
            source: { type: "inline" },
          })),
        };
      case "synthetic":
        return pick(message, ["text", "description"]);
      case "skill":
        return pick(message, ["skill", "name", "text"]);
      case "shell":
        return message.status === "running"
          ? undefined
          : pick(message, ["shellID", "command", "status", "exit", "output"]);
      case "assistant": {
        const content = objects(message.content).flatMap((part): ReadonlyArray<Json> => {
          if (part.type === "text") return [pick(part, ["type", "text"])];
          return part.type === "tool" ? [portableTool(part)] : [];
        });
        return content.length === 0
          ? undefined
          : { ...pick(message, ["agent", "model", "finish"]), content };
      }
      case "compaction":
        return message.status === "completed" && !isNativeCompaction(message)
          ? {
              ...pick(message, ["status", "reason", "summary"]),
              metadata: besideSummary(isObject(message.metadata) ? message.metadata : {}, target),
            }
          : undefined;
      case "idle":
        return pick(message, ["outcome"]);
      default:
        return undefined;
    }
  };

  return (message, target) => {
    const { id } = message;
    if (typeof id !== "string") return undefined;
    const body = portableBody(message, target);
    waiting.push(id);
    if (body !== undefined) {
      for (const earlier of waiting) firstKept.set(earlier, id);
      waiting = [];
    }
    return body === undefined
      ? undefined
      : {
          id: target === undefined ? id : target.newId(id),
          ...pick(message, ["type", "time"]),
          ...body,
        };
  };
};

const portableInfo = (
  generation: OpenCodeGeneration,
  info: Json,
  target: OpenCodeTarget | undefined,
) => {
  const time = isObject(info.time) ? pick(info.time, ["created", "updated"]) : undefined;
  const shared = { ...pick(info, ["title", "projectID"]), time };
  if (generation === "v1") {
    return {
      ...pick(info, ["slug"]),
      version:
        typeof info.version === "string" && VERSION.test(info.version) ? info.version : "0.0.0",
      ...shared,
      // OpenCode takes both as they are, so neither is the sender's to choose here.
      ...(target === undefined
        ? {}
        : {
            id: target.sessionId,
            directory: target.cwd,
            slug: `moved-${target.sessionId.slice(4, 16)}`,
          }),
    };
  }
  return {
    ...shared,
    cost: 0,
    tokens: NO_TOKENS,
    ...(target === undefined ? {} : { id: target.sessionId, location: { directory: target.cwd } }),
  };
};

const messageOf = (generation: OpenCodeGeneration, value: Json): ReadonlyArray<Message> => {
  const id = generation === "v2" ? value.id : isObject(value.info) ? value.info.id : undefined;
  return typeof id === "string" ? [{ id, value }] : [];
};

/** Drops what a rewind that is not carried out yet will take back, or undefined if it cannot be told. */
const beforeRevert = (messages: ReadonlyArray<Message>, revert: unknown) => {
  if (!isObject(revert)) return messages;
  const at = messages.findIndex(({ id }) => id === revert.messageID);
  if (at < 0) return undefined;
  const message = messages[at];
  const parts = objects(message?.value.parts);
  const part = parts.findIndex(({ id }) => id === revert.partID);
  return message === undefined || part <= 0
    ? messages.slice(0, at)
    : [
        ...messages.slice(0, at),
        { ...message, value: { ...message.value, parts: parts.slice(0, part) } },
      ];
};

export interface PortableOpenCodeSession {
  readonly line: string;
  /** The message that `headId` stands for in it. */
  readonly headId?: string;
}

/**
 * What `opencode export` wrote, as another machine may have it: only the conversation, also on the
 * way in, as OpenCode takes permissions, an agent and snapshots of the project up from the rest.
 * Undefined when it does not hold the message it goes on from, or the prompt of the last turn.
 */
export const portableOpenCodeSession = (input: {
  readonly generation: OpenCodeGeneration;
  readonly exported: string;
  readonly headId?: string | undefined;
  readonly lastPromptId?: string | undefined;
  /** Nothing ran since a rewind to that turn. */
  readonly rewound?: boolean | undefined;
  readonly secrets: SessionSecrets;
  readonly target?: OpenCodeTarget | undefined;
}): PortableOpenCodeSession | undefined => {
  const { generation, exported, secrets, target, headId, lastPromptId } = input;
  const session = parseObject(exported);
  if (session === undefined || !isObject(session.info)) return undefined;
  const messages = beforeRevert(
    objects(session.messages).flatMap((value) => messageOf(generation, value)),
    session.info.revert,
  );
  if (messages === undefined) return undefined;
  const portable = (generation === "v1" ? makeV1Message : makeV2Message)(secrets);
  const kept = messages.flatMap(({ id, value }) => {
    const message = portable(value, target);
    return message === undefined ? [] : [{ id, value, message }];
  });
  if (kept.length === 0) return undefined;
  const has = (wanted: string) => messages.some(({ id }) => id === wanted);
  // A rewind of the first generation copies what is kept to a new session, so that the ids from
  // before it are in no session that goes on. The turn it went back to is then the last one too.
  const renamed = generation === "v1" && target === undefined && input.rewound === true;
  if (lastPromptId !== undefined && !has(lastPromptId) && !renamed) return undefined;
  const head =
    kept.find(({ id }) => id === headId) ??
    (renamed && headId !== undefined
      ? kept.findLast(({ value }) => isObject(value.info) && value.info.role === "user")
      : undefined);
  if (headId !== undefined && head === undefined) return undefined;
  return {
    line: secrets.text(
      encodeJson({
        info: portableInfo(generation, session.info, target),
        messages: kept.map(({ message }) => message),
      }),
    ),
    ...(head === undefined ? {} : { headId: head.id }),
  };
};
