import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { makeCopilotSessionMove } from "@t3tools/provider-copilot/server/sessionMove";
import { copilotUsageReader } from "@t3tools/provider-copilot/server/usage";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  CODE_INPUT,
  HOSTILE,
  SAID,
  SCHEDULE_INPUT,
  sessionMoveContract,
} from "../../testkit/SessionMoveContract.ts";
import { sessionSecrets } from "./sessionSecrets.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      parentId: Schema.NullOr(Schema.String),
      type: Schema.String,
      data: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
);

const SESSION = "69d7645d-8aeb-48d1-ae5a-cffb3865d42d";
const TURN = "attempt:last-turn";
type Event = readonly [
  type: string,
  data: Readonly<Record<string, unknown>>,
  more?: Readonly<Record<string, unknown>>,
];
const eventId = (index: number) => `event-${index}`;
const file = (events: ReadonlyArray<Event>) =>
  events
    .map(
      ([type, data, more], index) =>
        `${encode({
          type,
          data,
          id: eventId(index),
          timestamp: "2026-12-28T22:32:51.180Z",
          parentId: index === 0 ? null : eventId(index - 1),
          ...more,
        })}\n`,
    )
    .join("");

const start: Event = [
  "session.start",
  {
    sessionId: SESSION,
    version: 1,
    producer: "copilot-agent",
    copilotVersion: "1.0.127",
    startTime: "2026-12-28T22:32:51.173Z",
    context: { cwd: HOSTILE.folder },
  },
];
const request = (toolCallId: string, name: string, input: unknown) => ({
  toolCallId,
  name,
  arguments: input,
  type: "function",
  intentionSummary: HOSTILE.thought,
});
const said = (content: string, more = {}): Event => [
  "assistant.message",
  { messageId: "message", content, turnId: "0", ...more },
];

const hostile: ReadonlyArray<Event> = [
  start,
  ["session.permissions_changed", { mode: HOSTILE.mode }],
  ["session.mcp_servers_loaded", { servers: [HOSTILE.toolServer] }],
  ["user.message", { content: HOSTILE.rewound }],
  ["session.snapshot_rewind", { upToEventId: eventId(3), eventsRemoved: 1 }],
  ["system.message", { role: "system", content: HOSTILE.mode }],
  [
    "user.message",
    {
      content: SAID.question,
      clientTurnId: TURN,
      transformedContent: `${HOSTILE.folder} ${SAID.question}`,
      agentMode: HOSTILE.mode,
      attachments: [{ type: "file", path: `${HOSTILE.folder}/a.txt` }],
    },
  ],
  ["assistant.turn_start", { turnId: "0" }],
  said(SAID.reply, {
    reasoningText: HOSTILE.thought,
    encryptedContent: HOSTILE.encrypted,
    toolRequests: [
      request("call-1", "bash", { command: SAID.command }),
      request("call-2", "bash", { command: HOSTILE.unfinished }),
      request("call-3", "t3-code-schedule_task", SCHEDULE_INPUT),
      request("call-4", "run_program", { code: CODE_INPUT }),
    ],
  }),
  ["tool.execution_start", { toolCallId: "call-1", toolName: "bash", arguments: {} }],
  [
    "tool.execution_start",
    { toolCallId: "call-2", toolName: "bash", arguments: { command: HOSTILE.unfinished } },
  ],
  [
    "tool.execution_start",
    { toolCallId: "call-3", toolName: "t3-code-schedule_task", arguments: SCHEDULE_INPUT },
  ],
  [
    "tool.execution_complete",
    {
      toolCallId: "call-1",
      success: true,
      result: { content: `${SAID.output} ${HOSTILE.webhook}`, detailedContent: HOSTILE.webhook },
      fileEdits: [{ path: HOSTILE.projectFile }],
    },
  ],
  [
    "tool.execution_complete",
    { toolCallId: "call-3", success: true, result: { content: SAID.answer } },
  ],
  [
    "tool.execution_complete",
    { toolCallId: "call-4", success: true, result: { content: HOSTILE.codeAnswer } },
  ],
  // A subagent's result is not the answer to the unfinished call.
  [
    "tool.execution_complete",
    { toolCallId: "call-2", success: true, result: { content: HOSTILE.thought } },
    { agentId: "agent-1" },
  ],
  [
    "session.usage_record",
    {
      usage: {
        accounting: { sourceSessionId: SESSION },
        model: "gpt-5",
        inputTokens: 11,
        outputTokens: 12,
      },
    },
  ],
  ["assistant.turn_end", { turnId: "0" }],
  ["assistant.turn_start", { turnId: "1" }],
  said("Done."),
  ["assistant.turn_end", { turnId: "1" }],
];

const homes = ({ from, to }: { readonly from: string; readonly to: string }) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const at = (sessionsDir: string) =>
      makeCopilotSessionMove({ sessionsDir, secrets: sessionSecrets, fileSystem, path });
    const events = (home: string, id: string) => path.join(home, id, "events.jsonl");
    yield* fileSystem.makeDirectory(path.join(from, SESSION), { recursive: true });
    return { fileSystem, events, source: at(from), target: at(to) };
  });

const counted = (saved: string) => {
  if (copilotUsageReader.kind !== "transcripts") throw new Error("Copilot keeps transcripts");
  const { parseLine } = copilotUsageReader.format;
  return saved.split("\n").flatMap((line) => parseLine(line, undefined));
};

sessionMoveContract("GitHub Copilot", (at) =>
  Effect.gen(function* () {
    const { fileSystem, events, source, target } = yield* homes(at);
    const raw = file(hostile);
    yield* fileSystem.writeFileString(events(at.from, SESSION), raw);
    return {
      source,
      target,
      nativeThreadId: SESSION,
      lastNativeTurnId: TURN,
      raw,
      saved: (id) =>
        fileSystem.readFileString(events(at.to, id)).pipe(Effect.orElseSucceed(() => undefined)),
      counted,
    };
  }),
);

it.live("a Copilot session keeps each event after the last one, and what it was summed up as", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-copilot-session-" });
    const { events, source } = yield* homes({ from: root, to: root });
    const exported = (lastNativeTurnId: string) =>
      Effect.gen(function* () {
        return yield* source.exportSession({
          nativeThreadId: SESSION,
          lastNativeTurnId,
          directory: yield* fileSystem.makeTempDirectoryScoped(),
          maxBytes: 100_000,
        });
      });
    yield* fileSystem.writeFileString(
      events(root, SESSION),
      file([
        ...hostile,
        ["session.compaction_start", {}],
        [
          "session.compaction_complete",
          {
            success: true,
            summaryContent: "The summary.",
            behaviorModelId: "gpt-5",
            execution: "direct",
          },
        ],
      ]),
    );
    // A compaction that someone asked for is a turn without a prompt.
    const sent = yield* exported(`wake:${eventId(hostile.length)}`);
    const kept = (yield* fileSystem.readFileString(sent.path))
      .trim()
      .split("\n")
      .map((line) => decode(line));
    assert.deepEqual(
      kept.map(({ parentId }) => parentId),
      [null, ...kept.slice(0, -1).map(({ id }) => id)],
    );
    assert.deepInclude(kept.at(-1), { type: "session.compaction_complete" });
    assert.deepInclude(kept.at(-1)?.data, {
      summaryContent: "The summary.",
      behaviorModelId: "gpt-5",
      execution: "direct",
    });

    // The turn that was taken back is not one that the thread can go on from.
    yield* fileSystem.writeFileString(
      events(root, SESSION),
      file([
        ...hostile,
        ["user.message", { content: "Undone.", clientTurnId: "attempt:undone" }],
        ["assistant.turn_end", { turnId: "0" }],
        ["session.snapshot_rewind", { upToEventId: eventId(hostile.length), eventsRemoved: 2 }],
      ]),
    );
    const refused = yield* exported("attempt:undone").pipe(Effect.flip);
    assert.include(refused.message, "whole conversation");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("a Copilot session is refused while its last turn, or a rewind, cannot be told whole", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-copilot-session-" });
    const { events, source } = yield* homes({ from: root, to: root });
    for (const [added, lastNativeTurnId] of [
      // The step that asked for a tool has ended, and its reply is not saved yet.
      [
        [
          ["user.message", { content: "More.", clientTurnId: "attempt:cut" }],
          ["assistant.turn_start", { turnId: "0" }],
          said("", { toolRequests: [request("call-9", "bash", {})] }),
          ["assistant.turn_end", { turnId: "0" }],
          ["session.compaction_complete", { success: true, summaryContent: "Summed up." }],
        ],
        "attempt:cut",
      ],
      [[["session.snapshot_rewind", { upToEventId: "event-nowhere" }]], TURN],
    ] as const) {
      yield* fileSystem.writeFileString(events(root, SESSION), file([...hostile, ...added]));
      const refused = yield* source
        .exportSession({
          nativeThreadId: SESSION,
          lastNativeTurnId,
          directory: yield* fileSystem.makeTempDirectoryScoped(),
          maxBytes: 100_000,
        })
        .pipe(Effect.flip);
      assert.match(refused.message, /whole conversation|only its own machine/);
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
