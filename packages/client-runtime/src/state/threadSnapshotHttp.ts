import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadDetailSnapshot } from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type { PreparedConnection } from "../connection/model.ts";

export type ThreadSnapshotHistoryMeta = {
  readonly historyCursor: string | null;
  readonly hasMoreHistory: boolean;
  readonly latestLocalTurnOrdinal?: number | null;
  readonly historyGapCursor?: string;
};

export type ThreadSnapshotLoadResult =
  | {
      readonly _tag: "present";
      readonly snapshot: OrchestrationV2ThreadDetailSnapshot;
      readonly history?: ThreadSnapshotHistoryMeta;
    }
  | { readonly _tag: "missing" }
  | { readonly _tag: "unavailable" };

export type ThreadSnapshotLoadOptions = {
  readonly deferTurns?: boolean;
  /** Ask for `historyGapCursor`; see `TimelineHistoryGaps`. */
  readonly historyGap?: boolean;
  /** How long the whole page may take to arrive. A load that nobody waits for can take longer. */
  readonly timeoutMs?: number;
  /** Told as each response begins, before its body. */
  readonly onResponse?: () => void;
  /**
   * Told the size of each response body once decompressed, so never less than the link carried,
   * also for a load that fails afterwards.
   */
  readonly onBytes?: (bytes: number) => void;
};

export class ThreadSnapshotLoader extends Context.Service<
  ThreadSnapshotLoader,
  {
    readonly load: (
      prepared: PreparedConnection,
      threadId: ThreadId,
      options?: ThreadSnapshotLoadOptions,
    ) => Effect.Effect<ThreadSnapshotLoadResult>;
  }
>()("@t3tools/client-runtime/state/threadSnapshotHttp/ThreadSnapshotLoader") {}
