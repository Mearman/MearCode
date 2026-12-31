/** One of the two linked machines: a server, a thread of its own agent, and a person signed in to it. */
import { AuthAccessWriteScope, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { unsetInheritedGitRepositoryEnv } from "@t3tools/shared/testing/gitRepositoryEnv";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { mcpToolSession } from "../../apps/server/src/mcp/AcpMcpStdioBridge.ts";
import type * as Topology from "../../apps/server/testkit/topology/Topology.ts";
import {
  connect,
  startThread,
  STEP_LIMIT,
  StockCheckError,
  within,
} from "../stock-client/servers.ts";

const Lent = Schema.fromJsonString(
  Schema.Struct({
    endpoint: Schema.String,
    authorization: Schema.String,
    folder: Schema.String,
  }),
);
const decodeLent = Schema.decodeUnknownEffect(Lent);

const ToolResult = Schema.Struct({
  isError: Schema.optional(Schema.Boolean),
  structuredContent: Schema.optional(Schema.Unknown),
  content: Schema.optional(Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) }))),
});
const decodeToolResult = Schema.decodeUnknownEffect(ToolResult);

/** Repeats `look` until it finds something. Give it a limit with `within`. */
export const until = <A, E, R>(look: Effect.Effect<A, E, R>) =>
  look.pipe(
    Effect.repeat({
      until: Predicate.isNotUndefined,
      schedule: Schedule.spaced("200 millis"),
    }),
    Effect.filterOrElse(Predicate.isNotUndefined, () => Effect.never),
  );

/** The T3 tools of the thread whose agent was sent `check:lend <word>`, as that agent has them. */
export const lentTools = Effect.fn("lentTools")(function* (agent: string, word: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(agent, `lent-${word}`);
  const { endpoint, authorization, folder } = yield* until(
    fs
      .exists(file)
      .pipe(Effect.flatMap((exists) => (exists ? fs.readFileString(file) : Effect.undefined))),
  ).pipe(Effect.flatMap(decodeLent), within(STEP_LIMIT, `waiting for the agent to lend ${word}`));
  const session = yield* mcpToolSession({
    endpoint,
    authorization,
    clientName: "stock-link-check",
  });
  const answer = Effect.fn("answer")(function* (tool: string, args: Record<string, unknown>) {
    const { isError, structuredContent, content } = yield* session
      .call(tool, args)
      .pipe(Effect.flatMap(decodeToolResult), within(STEP_LIMIT, `calling ${tool}`));
    const text = content?.map((part) => part.text ?? "").join("\n") ?? "";
    return { refused: isError === true, structuredContent, text };
  });
  return {
    /** Where the thread works. */
    folder,
    call: Effect.fn("lentTools.call")(function* <S extends Schema.Decoder<unknown>>(
      tool: string,
      args: Record<string, unknown>,
      schema: S,
    ) {
      const { refused, structuredContent, text } = yield* answer(tool, args);
      if (refused) return yield* new StockCheckError({ message: `${tool} was refused: ${text}` });
      return yield* Schema.decodeUnknownEffect(schema)(structuredContent);
    }),
    /** What the tool says when it refuses, or a failure if it does not. */
    refusal: Effect.fn("lentTools.refusal")(function* (
      tool: string,
      args: Record<string, unknown>,
    ) {
      const { refused, text } = yield* answer(tool, args);
      if (!refused) {
        return yield* new StockCheckError({ message: `${tool} was not refused: ${text}` });
      }
      return text;
    }),
    /** Lets the agent end its turn. The tools go on working only as long as the server lets them. */
    giveBack: fs.writeFileString(path.join(agent, `returned-${word}`), ""),
  };
});

const gitOnce = Effect.fn("git")(function* (folder: string, ...args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make("git", args, {
      cwd: folder,
      extendEnv: true,
      env: {
        ...unsetInheritedGitRepositoryEnv(
          yield* HostProcess.Environment,
          yield* HostProcess.Platform,
        ),
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    }),
  );
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(child.stdout)),
      Stream.mkString(Stream.decodeText(child.stderr)),
      child.exitCode,
    ],
    { concurrency: "unbounded" },
  );
  if (Number(exitCode) !== 0) {
    return yield* new StockCheckError({
      message: `git ${args.join(" ")} ended with ${exitCode}: ${stderr.trim()}`,
    });
  }
  return stdout.trim();
}, Effect.scoped);

/** Runs git in `folder`, without the settings or the repository of whoever runs the check, which a git hook hands on. Waits while the server that owns the folder holds its index, and otherwise fails unless git succeeds. */
export const git = (folder: string, ...args: ReadonlyArray<string>) =>
  gitOnce(folder, ...args).pipe(
    Effect.retry({
      while: (error) => error._tag === "StockCheckError" && error.message.includes("index.lock"),
      schedule: Schedule.spaced("200 millis"),
      times: 50,
    }),
  );

/** A bare repository in `root` with one commit on `main`, which every machine clones. */
export const sharedRepository = Effect.fn("sharedRepository")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const seed = path.join(root, "seed");
  const shared = path.join(root, "shared.git");
  yield* fs.makeDirectory(seed);
  yield* git(seed, "init", "--initial-branch=main");
  yield* identify(seed);
  yield* fs.writeFileString(path.join(seed, "edited.txt"), "original\n");
  yield* git(seed, "add", "edited.txt");
  yield* git(seed, "commit", "--message=shared");
  yield* git(root, "clone", "--bare", seed, shared);
  return shared;
});

const identify = Effect.fn("identify")(function* (folder: string) {
  yield* git(folder, "config", "user.name", "Stock link check");
  yield* git(folder, "config", "user.email", "check@example.com");
});

const PROJECT = "Shared project";
const HOME_THREAD = "Home thread";
const ThreadPlace = Schema.Struct({
  threads: Schema.Array(Schema.Struct({ threadId: Schema.String, title: Schema.String })),
});
const ProjectPlaces = Schema.Struct({
  projects: Schema.Array(Schema.Struct({ id: ProjectId, title: Schema.String })),
});

export const makeMachine = Effect.fn("makeMachine")(function* (
  server: Topology.TopologyEnvironment,
  agent: string,
  repository: string,
) {
  yield* git(server.workspace, "clone", repository, ".");
  yield* identify(server.workspace);
  yield* startThread(server, {
    project: PROJECT,
    title: HOME_THREAD,
    message: "check:lend home",
  });
  const tools = yield* lentTools(agent, "home");
  const person = yield* connect(server, {
    scopes: [...AuthStandardClientScopes, AuthAccessWriteScope],
  });
  const { environmentId } = yield* person.api.metadata.descriptor();
  const { threads } = yield* tools.call(
    "t3_thread_list",
    { allProjects: true, titleContains: HOME_THREAD },
    ThreadPlace,
  );
  const { projects } = yield* tools.call("t3_project_list", {}, ProjectPlaces);
  const homeThread = threads.find(({ title }) => title === HOME_THREAD);
  const project = projects.find(({ title }) => title === PROJECT);
  if (homeThread === undefined || project === undefined) {
    return yield* new StockCheckError({ message: `${server.name} lost its thread or project.` });
  }
  return {
    server,
    agent,
    environmentId,
    projectId: project.id,
    /** In it the agent was sent `check:lend home`. Its turn lasts until the check is over. */
    homeThreadId: homeThread.threadId,
    /** The tools of that thread's agent. */
    tools,
    /** What a client signed in to this machine can do. */
    person,
  };
});

export type Machine = Effect.Success<ReturnType<typeof makeMachine>>;
