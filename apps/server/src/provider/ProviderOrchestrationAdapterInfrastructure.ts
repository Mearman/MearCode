import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ClaudeSecondWriterRuns from "../claudeSessions/ClaudeSecondWriterRuns.ts";
import * as ClaudeBridge from "../claudeSessions/ClaudeBridge.ts";
import { makeClaudeProcessTableReader } from "../claudeSessions/ClaudeProcessTable.ts";
import {
  ClaudeSpawnedProcesses,
  makeClaudeSpawnedProcesses,
} from "../claudeSessions/ClaudeSpawnedProcesses.ts";
import * as ClaudeAdapterSupport from "../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import * as CodexAdapterSupport from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { NativeTelemetryClient } from "../resourceTelemetry/NativeTelemetryClient.ts";
import * as ProviderProcesses from "../process/providerProcesses.ts";
import type * as CursorAgentSdk from "@t3tools/provider-cursor/server/CursorAgentSdk";
import * as CursorAgentSdkProcessRunner from "@t3tools/provider-cursor/server/CursorAgentSdkProcessRunner";
import * as CursorSdk from "@t3tools/provider-cursor/server/CursorSdk";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as HostProcess from "@t3tools/shared/HostProcess";

export type ProviderOrchestrationAdapterInfrastructure =
  | ClaudeAdapterSupport.ClaudeAgentSdkQueryRunner
  | ClaudeSecondWriterRuns.ClaudeSecondWriterRuns
  | ClaudeBridge.ClaudeBridge
  | ClaudeSpawnedProcesses
  | CodexAdapterSupport.CodexAppServerClientFactory
  | CursorAgentSdk.CursorAgentSdkRunner
  | CursorSdk.CursorSdk
  | IdAllocator.IdAllocatorV2;

// Subagent threads created before short ids keep their stored id when an adapter resumes them.
export const layerIdAllocator = Layer.unwrap(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly threadId: string }>`
      SELECT thread_id AS "threadId" FROM orchestration_v2_projection_threads
      WHERE thread_id LIKE 'thread:provider:%'
    `.pipe(
      Effect.catch((cause) =>
        Effect.logWarning("orchestration-v2.legacy-subagent-thread-ids-unavailable", {
          cause,
        }).pipe(Effect.as([])),
      ),
    );
    return IdAllocator.layerWithLegacySubagentThreads(new Set(rows.map((row) => row.threadId)));
  }),
);

const resolveCursorWorkerLaunch = Effect.gen(function* () {
  const path = yield* Path.Path;
  const command = yield* HostProcess.ExecutablePath;
  const isExecutable = yield* HostProcess.IsExecutable;
  const providerProcesses = yield* ProviderProcesses.ProviderProcesses;
  // In a bundle import.meta.url is bin.mjs; development and tests use this source module.
  const entry = yield* path
    .fromFileUrl(
      new URL(import.meta.url.endsWith(".ts") ? "../bin.ts" : "./bin.mjs", import.meta.url),
    )
    .pipe(Effect.orDie);
  return {
    command,
    args: [...(isExecutable ? [] : [entry]), "__cursor-sdk-worker"],
    ...(providerProcesses.register === undefined
      ? {}
      : { registerProcess: providerProcesses.register }),
  };
});

/** The Claude CLIs T3 Code spawned, which the query runner records and drivers read. */
const layerClaudeSpawnedProcesses = Layer.effect(
  ClaudeSpawnedProcesses,
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    const fileSystem = yield* FileSystem.FileSystem;
    const monitor = Option.getOrUndefined(yield* Effect.serviceOption(NativeTelemetryClient));
    const readProcesses = yield* makeClaudeProcessTableReader(
      platform,
      platform === "darwin" ? monitor?.processIdentities : undefined,
    );
    return makeClaudeSpawnedProcesses(readProcesses, fileSystem.realPath);
  }),
);

/** Reuse the continuation worker's exact layer reference so memoization shares one queue. */
export const layer = Layer.mergeAll(
  // The runner loads on first use, but drivers read the spawned CLIs as they are built, so the
  // registry is its own layer, merged into the runner's context so both see one instance.
  ClaudeAdapterSupport.layerQueryRunner.pipe(Layer.provideMerge(layerClaudeSpawnedProcesses)),
  ClaudeSecondWriterRuns.layer,
  ClaudeBridge.layer,
  CodexAdapterSupport.layerAppServerClientFactory,
  Layer.unwrap(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      return CursorAgentSdkProcessRunner.layer(
        resolveCursorWorkerLaunch.pipe(Effect.provideService(Path.Path, path)),
      );
    }),
  ),
  CursorSdk.layer,
  layerIdAllocator,
  ProviderContinuationRequests.layer,
);
