import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2AppThreadJson,
  OrchestrationV2CheckpointJson,
  OrchestrationV2CheckpointScopeJson,
  OrchestrationV2ContextHandoffJson,
  OrchestrationV2ContextTransferJson,
  OrchestrationV2ConversationMessageJson,
  OrchestrationV2ExecutionNodeJson,
  OrchestrationV2PlanArtifact,
  OrchestrationV2ProviderSessionJson,
  OrchestrationV2ProviderThreadJson,
  OrchestrationV2ProviderTurnJson,
  OrchestrationV2RunAttemptJson,
  OrchestrationV2RunJson,
  OrchestrationV2RuntimeRequestJson,
  OrchestrationV2SubagentJson,
  OrchestrationV2TurnItemJson,
} from "@t3tools/contracts/orchestrationV2";
import type * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";

/** What happens to a record that will not decode and that its events cannot rebuild. */
type SetAsideResult =
  /** The row stays in its table and is read field by field. */
  | "read-in-part"
  /** Only that record leaves the thread. */
  | "record"
  /** The run leaves the thread with everything that belongs to it. */
  | "run"
  /** The provider conversation leaves the thread, so that the next message starts a new one. */
  | "conversation";

interface StoredRecordTable {
  readonly id: string;
  /** Names a kind of record to a person, as one and as several. */
  readonly noun: readonly [one: string, several: string];
  readonly decode: (payload: string) => Effect.Effect<unknown, Schema.SchemaError>;
  readonly setAside: SetAsideResult;
  /** SQL for the run a row belongs to, over its own table's columns. */
  readonly run?: string;
  /** Events whose payload is the whole record, for a table whose finished rows can be rebuilt. */
  readonly rebuiltFrom?: ReadonlyArray<string>;
  /** SQL that is true of a finished row, over its own table's columns. Unfinished rows never return. */
  readonly finished: string;
}

const isThreadId = Schema.is(ThreadId);

const json = <S extends Schema.Decoder<unknown>>(schema: S) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema));

/** SQL that is true of a row whose work is over and whose result stands. */
export const ENDED = "status IN ('completed', 'interrupted', 'failed', 'cancelled')";
const ENDED_OR_ROLLED_BACK =
  "status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')";

/** Every `orchestration_v2_projection_*` table that holds a record as JSON, by the rest of its name. */
export const STORED_RECORD_TABLES = {
  threads: {
    id: "thread_id",
    noun: ["thread", "threads"],
    decode: json(OrchestrationV2AppThreadJson),
    setAside: "read-in-part",
    finished: "FALSE",
  },
  runs: {
    id: "run_id",
    noun: ["turn", "turns"],
    decode: json(OrchestrationV2RunJson),
    setAside: "run",
    run: "run_id",
    rebuiltFrom: ["run.created", "run.updated"],
    finished: ENDED_OR_ROLLED_BACK,
  },
  run_attempts: {
    id: "attempt_id",
    noun: ["turn", "turns"],
    decode: json(OrchestrationV2RunAttemptJson),
    setAside: "run",
    run: "run_id",
    finished: "status IN ('completed', 'interrupted', 'failed', 'cancelled', 'superseded')",
  },
  nodes: {
    id: "node_id",
    noun: ["step", "steps"],
    decode: json(OrchestrationV2ExecutionNodeJson),
    setAside: "record",
    run: "run_id",
    finished: ENDED_OR_ROLLED_BACK,
  },
  subagents: {
    id: "subagent_id",
    noun: ["delegated task", "delegated tasks"],
    decode: json(OrchestrationV2SubagentJson),
    setAside: "record",
    run: "run_id",
    finished: ENDED,
  },
  provider_sessions: {
    id: "provider_session_id",
    noun: ["agent session", "agent sessions"],
    decode: json(OrchestrationV2ProviderSessionJson),
    setAside: "conversation",
    finished: "FALSE",
  },
  provider_threads: {
    id: "provider_thread_id",
    noun: ["agent conversation", "agent conversations"],
    decode: json(OrchestrationV2ProviderThreadJson),
    setAside: "conversation",
    finished: "FALSE",
  },
  provider_turns: {
    id: "provider_turn_id",
    noun: ["agent turn", "agent turns"],
    decode: json(OrchestrationV2ProviderTurnJson),
    setAside: "record",
    run: `(SELECT run_id FROM orchestration_v2_projection_run_attempts AS attempt
      WHERE attempt.attempt_id = run_attempt_id)`,
    finished: ENDED,
  },
  runtime_requests: {
    id: "runtime_request_id",
    noun: ["request", "requests"],
    decode: json(OrchestrationV2RuntimeRequestJson),
    setAside: "record",
    run: `(SELECT run_id FROM orchestration_v2_projection_nodes AS node
      WHERE node.node_id = orchestration_v2_projection_runtime_requests.node_id)`,
    finished: "status IN ('resolved', 'expired', 'cancelled')",
  },
  messages: {
    id: "message_id",
    noun: ["message", "messages"],
    decode: json(OrchestrationV2ConversationMessageJson),
    setAside: "record",
    run: "run_id",
    rebuiltFrom: ["message.updated"],
    finished: "streaming = 0",
  },
  plans: {
    id: "plan_id",
    noun: ["plan", "plans"],
    decode: json(OrchestrationV2PlanArtifact),
    setAside: "record",
    run: "run_id",
    rebuiltFrom: ["plan.updated"],
    finished: "status IN ('completed', 'superseded')",
  },
  turn_items: {
    id: "turn_item_id",
    noun: ["step", "steps"],
    decode: json(OrchestrationV2TurnItemJson),
    setAside: "record",
    run: "run_id",
    rebuiltFrom: ["turn-item.updated"],
    finished: ENDED,
  },
  checkpoint_scopes: {
    id: "scope_id",
    noun: ["checkpoint", "checkpoints"],
    decode: json(OrchestrationV2CheckpointScopeJson),
    setAside: "record",
    run: "run_id",
    finished: "TRUE",
  },
  checkpoints: {
    id: "checkpoint_id",
    noun: ["checkpoint", "checkpoints"],
    decode: json(OrchestrationV2CheckpointJson),
    setAside: "record",
    run: "run_id",
    finished: "TRUE",
  },
  context_handoffs: {
    id: "context_handoff_id",
    noun: ["handoff", "handoffs"],
    decode: json(OrchestrationV2ContextHandoffJson),
    setAside: "record",
    run: "target_run_id",
    finished: "status IN ('ready', 'failed', 'superseded')",
  },
  context_transfers: {
    id: "context_transfer_id",
    noun: ["handoff", "handoffs"],
    decode: json(OrchestrationV2ContextTransferJson),
    setAside: "record",
    run: "target_run_id",
    finished: "status IN ('consumed', 'failed', 'superseded')",
  },
} as const satisfies Record<string, StoredRecordTable>;

export type StoredRecordName = keyof typeof STORED_RECORD_TABLES;

export const STORED_RECORD_NAMES = Object.keys(STORED_RECORD_TABLES).filter(
  (name): name is StoredRecordName => name in STORED_RECORD_TABLES,
);

export const storedRecordTable = (name: StoredRecordName): StoredRecordTable =>
  STORED_RECORD_TABLES[name];

export const storedRecordSqlName = (name: StoredRecordName): string =>
  `orchestration_v2_projection_${name}`;

/**
 * Whether a read of the projections failed on a stored value: one its contract refuses, or JSON
 * that will not parse, which SQLite reports without naming the row. No other database error is
 * about a record, and a value that a caller sent is refused outside the projections.
 */
export function isUndecodableRecord(error: unknown): boolean {
  let withinRead = false;
  let withinSql = false;
  let current = error;
  while (Predicate.isObject(current)) {
    if (Schema.isSchemaError(current)) return withinRead;
    withinRead ||=
      "_tag" in current &&
      typeof current._tag === "string" &&
      current._tag.startsWith("ProjectionStore");
    withinSql ||= withinRead && SqlError.isSqlError(current);
    if (withinSql && "message" in current && current.message === "malformed JSON") return true;
    if ("reason" in current && Predicate.isObject(current.reason)) current = current.reason;
    else current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

/** The threads that a failed read names, outermost first. */
export function threadsNamedBy(error: unknown): ReadonlyArray<ThreadId> {
  const threadIds = new Set<ThreadId>();
  let current = error;
  while (Predicate.isObject(current)) {
    if ("threadId" in current && isThreadId(current.threadId)) threadIds.add(current.threadId);
    current = "cause" in current ? current.cause : undefined;
  }
  return [...threadIds];
}
