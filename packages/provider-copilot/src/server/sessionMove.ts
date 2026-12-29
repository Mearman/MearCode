import {
  type ProviderAdapterSessionMove,
  ProviderSessionMoveError,
} from "@t3tools/provider-core/server/ProviderAdapter";
import {
  forEachLine,
  importedSessionId,
  incompleteSession,
  makeSessionFiles,
  missingSession,
  sessionMoveFailed,
  untilSaved,
} from "@t3tools/provider-core/server/sessionFileMove";
import {
  encodeJson,
  isObject,
  type Json,
  makeToolCalls,
  parseObject,
  pick,
  type SessionSecrets,
  unfinishedCallText,
} from "@t3tools/provider-core/server/sessionTranscript";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

import { EVENT_TURN_PREFIX } from "./turnIds.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const START_FIELDS = ["version", "producer", "copilotVersion", "startTime"];
const TURN_FIELDS = ["turnId", "interactionId"];
const USER_FIELDS = ["content", "clientTurnId", "interactionId", "messageId", "turnId"];
const ASSISTANT_FIELDS = ["messageId", "model", "phase", "interactionId", "turnId"];
const CALL_FIELDS = ["toolCallId", "turnId", "interactionId", "success"];
const MCP_FIELDS = ["mcpServerName", "mcpToolName"];
const COMPACTION_FIELDS = [
  "success",
  "summaryContent",
  // Copilot reads these to word the summary as it did where it was made.
  "behaviorModelId",
  "execution",
  "messagesRemoved",
  "preCompactionMessagesLength",
  "preCompactionTokens",
  "postCompactionTokens",
  "tokensRemoved",
];

interface CopilotEvent extends Json {
  readonly id: string;
  readonly type: unknown;
  readonly data: Json;
}

/** An event of the main agent. Those of a subagent name it. */
const parseEvent = (line: string): CopilotEvent | undefined => {
  const event = parseObject(line);
  return typeof event?.id === "string" && isObject(event.data) && event.agentId === undefined
    ? { ...event, id: event.id, type: event.type, data: event.data }
    : undefined;
};

const toolRequests = (data: Json): ReadonlyArray<Json> =>
  Array.isArray(data.toolRequests) ? data.toolRequests.filter(isObject) : [];

/** Whether this event started the turn that T3 Code knows by `turnId`. */
const startsTurn = (event: CopilotEvent, turnId: string) =>
  `${EVENT_TURN_PREFIX}${event.id}` === turnId ||
  (event.type === "user.message" && event.data.clientTurnId === turnId);

/**
 * Whether all of that turn is in the file. Each step of a turn ends on its own, so its end is the
 * end of a step that asked for no tool. A compaction is a turn only where someone asked for it.
 */
const makeTurnEnd = (turnId: string) => {
  let started = false;
  let compaction = false;
  let answered = false;
  let ended = false;
  return {
    add: (event: CopilotEvent) => {
      if (startsTurn(event, turnId)) {
        started = true;
        compaction = event.type === "session.compaction_start";
      }
      if (!started) return;
      switch (event.type) {
        case "assistant.turn_start":
          [answered, ended] = [false, false];
          break;
        case "assistant.message":
          answered = toolRequests(event.data).length === 0;
          break;
        case "assistant.turn_end":
          ended = answered;
          break;
        case "session.compaction_complete":
          ended ||= compaction;
          break;
        case "abort":
        case "session.error":
        case "session.task_complete":
          ended = true;
          break;
      }
    },
    saved: () => ended,
  };
};

const SESSION_KIND = "copilot-session";

/** Whether another machine's conversation is in this thread's session, from before its first turn here. */
export const isMovedCopilotSession = (thread: {
  readonly appThreadId: string | null;
  readonly nativeThreadRef: { readonly nativeId: string | null } | null;
}) =>
  thread.appThreadId !== null &&
  thread.nativeThreadRef?.nativeId === importedSessionId(SESSION_KIND, thread.appThreadId);

/** Collects what the events of a session say about each other, and rewrites them. */
const makeCopilotTranscript = (secrets: SessionSecrets) => {
  const calls = makeToolCalls(secrets);
  // The events that no rewind has taken back, and where each is among them.
  const live: Array<string> = [];
  const places = new Map<string, number>();
  const rewound = new Set<string>();
  let unresolved = false;

  let turnStart: string | undefined;

  const rewind = (data: Json) => {
    if (Array.isArray(data.eventIds)) {
      for (const id of data.eventIds) if (typeof id === "string") rewound.add(id);
      return;
    }
    const from = typeof data.upToEventId === "string" ? places.get(data.upToEventId) : undefined;
    if (from === undefined) {
      unresolved = true;
      return;
    }
    for (const id of live.splice(from)) {
      rewound.add(id);
      places.delete(id);
    }
  };

  /** `turnId` is the turn that the session has to hold. */
  const collect = (line: string, turnId: string | undefined) => {
    const event = parseEvent(line);
    if (event === undefined) return;
    if (turnId !== undefined && startsTurn(event, turnId)) turnStart = event.id;
    const { data } = event;
    if (event.type === "session.snapshot_rewind") rewind(data);
    places.set(event.id, live.length);
    live.push(event.id);
    for (const { toolCallId, name, arguments: input } of toolRequests(data)) {
      if (typeof toolCallId === "string") {
        calls.called(toolCallId, typeof name === "string" ? name : null, input);
      }
    }
    if (event.type === "tool.execution_complete" && typeof data.toolCallId === "string") {
      calls.answered(data.toolCallId);
    }
  };

  const portableData = ({ type, data }: CopilotEvent): Json | undefined => {
    switch (type) {
      case "assistant.turn_start":
      case "assistant.turn_end":
        return pick(data, TURN_FIELDS);
      case "abort":
        return pick(data, ["reason"]);
      case "session.context_cleared":
        return pick(data, ["messagesCleared", "initialMessage"]);
      case "session.compaction_complete":
        return data.success === true && typeof data.summaryContent === "string"
          ? pick(data, COMPACTION_FIELDS)
          : undefined;
      case "user.message":
        return typeof data.content === "string" ? pick(data, USER_FIELDS) : undefined;
      case "assistant.message": {
        const content = typeof data.content === "string" ? [data.content] : [];
        const finished: Array<Json> = [];
        for (const request of toolRequests(data)) {
          const name = typeof request.name === "string" ? request.name : "tool";
          if (
            typeof request.toolCallId === "string" &&
            calls.result(request.toolCallId) !== undefined
          ) {
            finished.push({
              ...pick(request, ["toolCallId", "name", "type", ...MCP_FIELDS]),
              arguments: secrets.toolInput(name, request.arguments),
            });
          } else content.push(unfinishedCallText(name));
        }
        const text = content.filter((part) => part.length > 0).join("\n\n");
        return text.length === 0 && finished.length === 0
          ? undefined
          : {
              ...pick(data, ASSISTANT_FIELDS),
              content: text,
              ...(finished.length === 0 ? {} : { toolRequests: finished }),
            };
      }
      case "tool.execution_start":
      case "tool.execution_complete": {
        const { toolCallId, toolName, result, error } = data;
        if (typeof toolCallId !== "string" || calls.result(toolCallId) === undefined)
          return undefined;
        if (type === "tool.execution_start") {
          return {
            ...pick(data, [...CALL_FIELDS, "toolName", ...MCP_FIELDS]),
            arguments: secrets.toolInput(
              typeof toolName === "string" ? toolName : null,
              data.arguments,
            ),
          };
        }
        return {
          ...pick(data, CALL_FIELDS),
          ...(isObject(result)
            ? { result: { content: calls.output(toolCallId, result.content) } }
            : {}),
          ...(isObject(error)
            ? { error: { message: calls.output(toolCallId, error.message) } }
            : {}),
        };
      }
      default:
        return undefined;
    }
  };

  return {
    collect,
    /** Whether a rewind took back more than the file says. */
    unresolved: () => unresolved,
    hasTurn: () => turnStart !== undefined && !rewound.has(turnStart),
    /** The event for another machine's copy, or undefined when it stays out. */
    portable: (line: string) => {
      const event = parseEvent(line);
      if (event === undefined || rewound.has(event.id)) return undefined;
      const data = portableData(event);
      return data === undefined
        ? undefined
        : { event, portable: { ...pick(event, ["type", "id", "timestamp"]), data } };
    },
  };
};

/**
 * Moves a GitHub Copilot session as its events, `session-state/<id>/events.jsonl`. Copilot makes
 * the other files itself, and `rewind-file-snapshots` holds copies of the project's files. Only the
 * conversation passes, also on the way in, as Copilot takes permissions up from other events.
 */
export const makeCopilotSessionMove = ({
  sessionsDir,
  secrets,
  fileSystem,
  path,
}: {
  readonly sessionsDir: string;
  readonly secrets: SessionSecrets;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}): ProviderAdapterSessionMove => {
  const files = makeSessionFiles({ fileSystem, path });
  const eventsOf = (sessionId: string) => path.join(sessionsDir, sessionId, "events.jsonl");

  const rewrite = Effect.fn("CopilotSessionMove.rewrite")(function* (input: {
    readonly source: string;
    readonly size: number;
    readonly target: string;
    readonly as?: { readonly sessionId: string; readonly cwd: string };
    readonly turnId?: string | undefined;
    readonly headId?: string | undefined;
    readonly maxBytes: number;
  }) {
    const transcript = makeCopilotTranscript(secrets);
    const lines = files.lines(input.source, input.size);
    yield* forEachLine(lines, (line) => transcript.collect(line, input.turnId));
    if (transcript.unresolved()) {
      return yield* new ProviderSessionMoveError({
        reason: "Its session was rewound in a way that only its own machine can read.",
      });
    }
    const as =
      input.as === undefined
        ? {}
        : { sessionId: input.as.sessionId, context: { cwd: input.as.cwd } };
    let parentId: string | null = null;
    let conversation = false;
    let hasHead = input.headId === undefined;
    const written = yield* files.rewrite({
      lines,
      target: input.target,
      maxBytes: input.maxBytes,
      portable: (line) => {
        if (parentId === null) {
          const start = parseEvent(line);
          if (start?.type !== "session.start") return undefined;
          const { data } = start;
          // Copilot takes both as they are, so a session that claims anything else stays.
          const { version, copilotVersion } = data;
          if (version !== 1 || typeof copilotVersion !== "string") return undefined;
          if (!VERSION.test(copilotVersion)) return undefined;
          parentId = start.id;
          return {
            line: encodeJson({
              ...pick(start, ["type", "id", "timestamp"]),
              parentId: null,
              data: { ...pick(data, START_FIELDS), ...as },
            }),
            targetBytes: input.as === undefined ? 0 : Buffer.byteLength(encodeJson(as)) - 1,
          };
        }
        const kept = transcript.portable(line);
        if (kept === undefined) return undefined;
        const { event, portable } = kept;
        const encoded = encodeJson({ ...portable, parentId });
        parentId = event.id;
        conversation ||= event.type === "user.message" || event.type === "assistant.message";
        hasHead ||= event.id === input.headId;
        return { line: secrets.text(encoded) };
      },
    });
    const hasTurn = input.turnId === undefined || transcript.hasTurn();
    if (!conversation || !hasTurn || !hasHead) return yield* incompleteSession();
    return written;
  });

  const exportSession: ProviderAdapterSessionMove["exportSession"] = Effect.fn(
    "CopilotSessionMove.exportSession",
  )(
    function* ({ nativeThreadId, lastNativeTurnId, headId, directory, maxBytes }) {
      if (!UUID.test(nativeThreadId)) return yield* missingSession();
      const source = eventsOf(nativeThreadId);
      // Read again only once Copilot has written more.
      let checked: { readonly saved: boolean; readonly size: number } | undefined;
      const { saved, size } = yield* untilSaved(
        Effect.gen(function* () {
          const info = yield* fileSystem
            .lstat(source)
            .pipe(Effect.catchTags({ PlatformError: () => Effect.undefined }));
          if (info?.type !== "File") return yield* missingSession();
          const size = Number(info.size);
          if (checked?.size === size) return checked;
          if (lastNativeTurnId === undefined) return { saved: true, size };
          const turn = makeTurnEnd(lastNativeTurnId);
          yield* forEachLine(files.lines(source, size), (line) => {
            const event = parseEvent(line);
            if (event !== undefined) turn.add(event);
          });
          checked = { saved: turn.saved(), size };
          return checked;
        }),
      );
      // Its last reply would be missing without a word.
      if (!saved) return yield* incompleteSession();
      const target = path.join(directory, "session.jsonl");
      const turnId = lastNativeTurnId;
      const written = yield* rewrite({ source, size, target, turnId, headId, maxBytes });
      return { path: target, ...written };
    },
    Effect.catchTags({ PlatformError: sessionMoveFailed("Its session file could not be read.") }),
  );

  const importSession: ProviderAdapterSessionMove["importSession"] = Effect.fn(
    "CopilotSessionMove.importSession",
  )(
    function* ({ threadId, path: source, sha256, headId, cwd, maxBytes }) {
      const size = yield* files.verify(source, sha256);
      const sessionId = importedSessionId(SESSION_KIND, threadId);
      const as = { sessionId, cwd: yield* fileSystem.realPath(cwd) };
      yield* files.place(eventsOf(sessionId), (target) =>
        rewrite({ source, size, target, as, headId, maxBytes }),
      );
      return {
        nativeThreadId: sessionId,
        // The folder is this session's own, with what Copilot has added to it since.
        undo: fileSystem
          .remove(path.join(sessionsDir, sessionId), { recursive: true, force: true })
          .pipe(Effect.ignore),
      };
    },
    Effect.catchTags({
      PlatformError: sessionMoveFailed("Its session could not be saved on this machine."),
    }),
  );

  return { format: "copilot-session-events", version: 1, exportSession, importSession };
};
