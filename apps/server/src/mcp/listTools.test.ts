import { assert, describe, it } from "@effect/vitest";
import { NonNegativeInt, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DeviceToolListResult } from "@t3tools/contracts/device";
import { VcsListRefsResult } from "@t3tools/contracts/git";
import { HomeWidget } from "@t3tools/contracts/homeWidget";
import { OrchestrationV2ContextTransfer } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpCapabilitiesResult,
  OrchestratorMcpEnvironmentLink,
  OrchestratorMcpEnvironmentLinksResult,
  OrchestratorMcpProviderCapability,
  OrchestratorMcpScheduledTask,
  OrchestratorMcpThreadListItem,
  OrchestratorMcpThreadListResult,
  OrchestratorMcpThreadMoved,
} from "@t3tools/contracts/orchestratorMcp";
import { PreviewListResult } from "@t3tools/contracts/preview";
import { Project } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  PullRequestChecksState,
  PullRequestReviewDecision,
  PullRequestState,
} from "@t3tools/contracts/pullRequest";
import { OrchestrationThreadSearchMatch } from "@t3tools/contracts/threadSearch";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as Struct from "effect/Struct";
import * as Tool from "effect/ai/Tool";

import { variants } from "../../../../scripts/stock-decode/variants.ts";
import { AGENT_LIST_MAX_BYTES, listHere, listPolicies, listThere } from "./listTools.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import { DeviceStandardToolkit } from "./toolkits/device/tools.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import { HomeWidgetToolkit } from "./toolkits/homeWidgets/tools.ts";
import {
  IssueEntry,
  IssuesToolkit,
  ListIssuesResult,
  ListThreadIssuesResult,
  ThreadIssueEntry,
} from "./toolkits/issues/tools.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { PreviewControlsToolkit } from "./toolkits/previewControls/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import {
  ListPullRequestsResult,
  ListThreadPullRequestsResult,
  PullRequestsToolkit,
  ThreadPullRequestEntry,
} from "./toolkits/pullRequests/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { WorktreeToolkit } from "./toolkits/worktree/tools.ts";

const tools: Readonly<Record<string, Tool.Any>> = {
  ...DeviceStandardToolkit.tools,
  ...EnvironmentToolkit.tools,
  ...HomeWidgetToolkit.tools,
  ...IssuesToolkit.tools,
  ...OrchestratorToolkit.tools,
  ...PreviewControlsToolkit.tools,
  ...ProjectToolkit.tools,
  ...PullRequestsToolkit.tools,
  ...ThreadToolkit.tools,
  ...WorktreeToolkit.tools,
};

type ListScope = Pick<McpInvocationScope, "thread" | "client">;
const agent: ListScope = {
  thread: {
    threadId: ThreadId.make("thread:agent"),
    providerSessionId: "session:agent",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
};
const client = { sessionId: "session:client", label: "Client", access: "full-access" } as const;
const link: ListScope = { thread: undefined, client: { ...client, linked: true } };
const outside: ReadonlyArray<ListScope> = [link, { thread: undefined, client }];

type Reply = Readonly<Record<string, unknown>>;
type Policy = NonNullable<ReturnType<(typeof listPolicies)["get"]>>;

const ROWS = 300;
/** As long as a title or a path usually is. */
const VALUE = "a usual value of ";
const listing = ({ action }: Policy): Reply => (action === undefined ? {} : { action });

/** A tool's whole list, with every field of each row set. */
const fixture = (name: string, policy: Policy) => {
  const fields = policy.fields;
  const rows = Array.from({ length: ROWS }, (_, index) =>
    fields === undefined
      ? `${name}:${index}`
      : Object.fromEntries(
          Object.keys(fields).map((field) => [field, `${VALUE}${field} ${index}`]),
        ),
  );
  const servers = name === "t3_mcp_servers_read";
  const entries = rows.map((row, index) => [`server-${index}`, row] as const);
  const listed = (kept: typeof entries) =>
    servers ? Object.fromEntries(kept) : kept.map(([, row]) => row);
  /** Answers as the tool's handler does: with every row, or with a page of them. */
  const answering =
    (kept: typeof entries) =>
    (params: Reply): Effect.Effect<Reply> => {
      if (policy.paging === "slice") return Effect.succeed({ [policy.rows]: listed(kept) });
      const start = typeof params.cursor === "number" ? params.cursor : 0;
      const end = start + (typeof params.limit === "number" ? params.limit : ROWS);
      return Effect.succeed({
        [policy.rows]: listed(kept.slice(start, end)),
        nextCursor: end < kept.length ? end : null,
      });
    };
  return {
    reply: { [policy.rows]: listed(entries) },
    handle: answering(entries),
    without: (index: number) => answering(entries.toSpliced(index, 1)),
  };
};

const objectOf = (value: unknown) =>
  Predicate.isObjectOrArray(value) ? value : assert.fail("not an object");
const rowsOf = (policy: Policy, reply: unknown): ReadonlyArray<unknown> =>
  Object.values(
    objectOf(Object.entries(objectOf(reply)).find(([key]) => key === policy.rows)?.[1]),
  );
const nextCursorOf = (reply: unknown) =>
  Predicate.hasProperty(reply, "nextCursor") ? reply.nextCursor : null;

const lists = Array.from(listPolicies, ([name, policy]) => ({
  name,
  policy,
  ...fixture(name, policy),
}));
const listsWithFields = lists.flatMap((list) => {
  const { fields } = list.policy;
  return fields === undefined ? [] : [{ ...list, fields }];
});

const [queuePage] = ThreadToolkit.tools.t3_queue.successSchema.members;
/** What a release from before `fields` decodes each list's reply with, where every field is required. */
const olderResults: Readonly<Record<string, Schema.Top>> = {
  list_scheduled_tasks: Schema.Struct({ tasks: Schema.Array(OrchestratorMcpScheduledTask) }),
  orchestrator_capabilities: Schema.Struct({
    ...Struct.omit(OrchestratorMcpCapabilitiesResult.fields, ["nextCursor"]),
    providers: Schema.Array(OrchestratorMcpProviderCapability),
  }),
  t3_environment_links: Schema.Struct({
    ...Struct.omit(OrchestratorMcpEnvironmentLinksResult.fields, ["nextCursor"]),
    links: Schema.Array(OrchestratorMcpEnvironmentLink),
  }),
  t3_thread_list: Schema.Struct({
    ...OrchestratorMcpThreadListResult.fields,
    threads: Schema.Array(OrchestratorMcpThreadListItem),
  }),
  t3_project_list: Schema.Struct({
    projects: Schema.Array(Project),
    nextCursor: Schema.NullOr(NonNegativeInt),
  }),
  t3_queue: Schema.Struct({
    ...queuePage.fields,
    items: Schema.Array(
      queuePage.fields.items.value.mapFields((fields) => ({
        ...fields,
        text: Schema.String,
        truncated: Schema.Boolean,
      })),
    ),
  }),
  t3_pending_request: Schema.Struct({
    moved: OrchestratorMcpThreadMoved,
    requestIds: Schema.Array(Schema.String),
  }),
  t3_thread_transfer: Schema.Struct({
    moved: OrchestratorMcpThreadMoved,
    transfers: Schema.Array(
      Schema.Struct(
        Struct.pick(OrchestrationV2ContextTransfer.fields, [
          "id",
          "sourceThreadId",
          "targetThreadId",
          "status",
        ]),
      ),
    ),
  }),
  t3_thread_search: Schema.Struct({
    currentThreadId: Schema.optional(Schema.NullOr(ThreadId)),
    matches: Schema.Array(
      Schema.Struct({
        ...Struct.pick(OrchestrationThreadSearchMatch.fields, ["threadId", "projectId"]),
        title: Schema.String,
        link: Schema.optional(Schema.String),
        source: Schema.Literals(["title", "user", "assistant"]),
        snippet: Schema.optional(OrchestrationThreadSearchMatch.fields.snippet),
        messageCreatedAt: Schema.optional(OrchestrationThreadSearchMatch.fields.messageCreatedAt),
      }),
    ),
  }),
  t3_mcp_servers_read: Schema.Struct(
    Struct.omit(EnvironmentToolkit.tools.t3_mcp_servers_read.successSchema.fields, ["nextCursor"]),
  ),
  t3_widget_list: Schema.Struct({ widgets: Schema.Array(HomeWidget) }),
  t3_preview_list: Schema.Struct({
    ...PreviewListResult.fields,
    nextCursor: Schema.NullOr(NonNegativeInt),
  }),
  t3_worktree_list: Schema.Struct({
    ...VcsListRefsResult.fields,
    moved: OrchestratorMcpThreadMoved,
  }),
  device_list: DeviceToolListResult,
  list_thread_pull_requests: Schema.Struct({
    ...ListThreadPullRequestsResult.fields,
    pullRequests: Schema.Array(ThreadPullRequestEntry),
  }),
  pull_request_list: Schema.Struct({
    ...ListPullRequestsResult.fields,
    pullRequests: Schema.Array(
      Schema.Struct({
        ...Struct.pick(ThreadPullRequestEntry.fields, ["number", "url"]),
        title: Schema.String,
        author: Schema.NullOr(Schema.String),
        headBranch: Schema.String,
        baseBranch: Schema.String,
        state: PullRequestState,
        isDraft: Schema.Boolean,
        reviewDecision: Schema.NullOr(PullRequestReviewDecision),
        checksState: Schema.NullOr(PullRequestChecksState),
        updatedAt: Schema.String,
      }),
    ),
  }),
  list_issues: Schema.Struct({ ...ListIssuesResult.fields, issues: Schema.Array(IssueEntry) }),
  list_thread_issues: Schema.Struct({
    ...Struct.omit(ListThreadIssuesResult.fields, ["nextCursor"]),
    issues: Schema.Array(ThreadIssueEntry),
  }),
};
const olderLists = lists.flatMap(({ name, policy }) => {
  const older = olderResults[name];
  return older === undefined ? [] : [{ name, policy, older }];
});

/** `schema` as it goes over the wire. */
const jsonCodec = ({ ast }: Schema.Top) =>
  Schema.toCodecJson(Schema.make<Schema.Codec<unknown>>(ast));

describe("listTools", () => {
  it.effect.each(lists)(
    "$name gives an agent short pages that hold every row once",
    ({ name, policy, handle }) =>
      Effect.gen(function* () {
        const seen: Array<string> = [];
        let cursor: unknown;
        let pages = 0;
        do {
          const page = yield* listHere(
            name,
            agent,
            { ...listing(policy), ...(cursor === undefined ? {} : { cursor }) },
            handle,
          );
          // `listThreads` cuts its own pages, by rows of which some fields are never all set.
          if (name !== "t3_thread_list")
            assert.isAtMost(Buffer.byteLength(JSON.stringify(page)), AGENT_LIST_MAX_BYTES);
          const rows = rowsOf(policy, page);
          assert.isAtLeast(rows.length, 1);
          assert.isAtMost(rows.length, policy.agentLimit);
          seen.push(
            ...rows.map(
              (row) => /\d+(?=")/.exec(JSON.stringify(row))?.[0] ?? "a row without its id",
            ),
          );
          cursor = nextCursorOf(page);
          pages += 1;
        } while (cursor !== null && pages <= ROWS);
        assert.deepEqual(
          seen,
          Array.from({ length: ROWS }, (_, index) => `${index}`),
        );
      }),
  );

  it.effect.each(lists.filter(({ policy }) => policy.paging === "slice"))(
    "$name finds the next page after a row of the last one is gone",
    ({ name, policy, handle, without }) =>
      Effect.gen(function* () {
        const page = (params: Reply, answer: typeof handle) =>
          listHere(name, agent, { ...listing(policy), limit: 2, ...params }, answer);
        const cursor = nextCursorOf(yield* page({}, handle));
        const second = rowsOf(policy, yield* page({ cursor }, handle));
        assert.deepEqual(rowsOf(policy, yield* page({ cursor }, without(0))), second);
        // The row the cursor names is gone, so nothing says where to go on.
        const refused = yield* page({ cursor }, without(1)).pipe(Effect.asVoid, Effect.flip);
        assert.include(refused.message, "without a cursor");
      }),
  );

  it.effect.each(lists.filter(({ policy }) => policy.paging === "offset"))(
    "$name refuses the next page once a row of the last one is gone",
    ({ name, policy, reply, handle, without }) =>
      Effect.gen(function* () {
        const page = (params: Reply, answer: typeof handle) =>
          listHere(name, agent, { ...listing(policy), limit: 2, ...params }, answer);
        const rows = rowsOf(policy, yield* listHere(name, agent, listing(policy), handle));
        const cursor = nextCursorOf(yield* page({}, handle));
        assert.deepEqual(rowsOf(policy, yield* page({ cursor }, handle)), rows.slice(2, 4));
        // The rows after it moved up, so the next page would pass one over.
        for (const index of [0, 1]) {
          const refused = yield* page({ cursor }, without(index)).pipe(Effect.asVoid, Effect.flip);
          assert.include(refused.message, "without a cursor");
        }
        // Older releases and outside clients know the number of a row alone.
        for (const scope of outside) {
          const numbered = yield* listHere(
            name,
            scope,
            { ...listing(policy), limit: 2, cursor: 2 },
            handle,
          );
          assert.deepEqual(rowsOf(policy, numbered), rowsOf(policy, reply).slice(2, 4));
          assert.equal(nextCursorOf(numbered), 4);
        }
      }),
  );

  it.effect.each(
    lists.filter(({ name }) =>
      ["t3_thread_list", "t3_project_list", "t3_queue", "t3_worktree_list"].includes(name),
    ),
  )(
    "$name pages a linked environment by row number, and refuses once a row is gone",
    ({ name, policy, handle, without }) =>
      Effect.gen(function* () {
        const page = Effect.fn("page")(function* (params: Reply, answer: typeof handle) {
          const there = yield* listThere(name, agent, { ...listing(policy), limit: 2, ...params });
          if (there === undefined) return assert.fail("not a list");
          const sent: Reply = there.params;
          assert.notTypeOf(sent.cursor, "string");
          return { sent, answered: yield* there.shape(yield* answer(sent)) };
        });
        const first = yield* page({}, handle);
        const cursor = nextCursorOf(first.answered);
        const rows = rowsOf(policy, (yield* page({ limit: 4 }, handle)).answered);
        const second = yield* page({ cursor }, handle);
        assert.deepEqual(rowsOf(policy, second.answered), rows.slice(2, 4));
        for (const index of [0, 1]) {
          const refused = yield* page({ cursor }, without(index)).pipe(Effect.asVoid, Effect.flip);
          assert.include(refused.message, "without a cursor");
        }
        // The other environment refuses a page longer than its longest.
        const longest = policy.maximum;
        assert.isDefined(longest);
        assert.equal((yield* page({ cursor, limit: longest }, handle)).sent.limit, longest);
      }),
  );

  // The source puts the widget changed last first, and the devices of a host just refreshed last.
  it.effect.each(lists.filter(({ name }) => name === "t3_widget_list" || name === "device_list"))(
    "$name keeps to its pages when the rows change places",
    ({ name, policy, reply }) =>
      Effect.gen(function* () {
        const page = (params: Reply, listed: Reply) =>
          listHere(name, agent, { limit: 2, ...params }, () => Effect.succeed(listed));
        const cursor = nextCursorOf(yield* page({}, reply));
        const moved = { ...reply, [policy.rows]: [...rowsOf(policy, reply)].reverse() };
        assert.deepEqual(
          rowsOf(policy, yield* page({ cursor }, moved)),
          rowsOf(policy, yield* page({ cursor }, reply)),
        );
      }),
  );

  it.effect.each(lists.filter(({ policy }) => policy.action !== undefined))(
    "$name sends another action to a linked environment without page or fields",
    ({ name }) =>
      Effect.gen(function* () {
        const there = yield* listThere(name, agent, {
          action: "not-the-listing-one",
          threadId: "thread:there",
          cursor: 0,
          limit: 20,
          fields: ["status"],
        });
        assert.deepEqual(there?.params, {
          action: "not-the-listing-one",
          threadId: "thread:there",
        });
      }),
  );

  it.effect.each(lists)(
    "$name gives a caller that may not know of pages today's reply",
    ({ name, policy, reply, handle }) =>
      Effect.gen(function* () {
        for (const scope of outside) {
          const answered = yield* listHere(name, scope, listing(policy), handle);
          assert.deepEqual(answered, yield* handle(listing(policy)));
          if (policy.paging === "slice") assert.deepEqual(answered, reply);
        }
      }),
  );

  it.effect.each(listsWithFields)(
    "$name returns each field a call names",
    ({ name, policy, fields, handle }) =>
      Effect.gen(function* () {
        const refusal = (params: Reply) =>
          listHere(name, agent, params, handle).pipe(Effect.asVoid, Effect.flip);
        for (const [field, decision] of Object.entries(fields)) {
          const params = { ...listing(policy), fields: [field], limit: 1 };
          if (decision === "withheld") {
            assert.equal((yield* refusal(params)).code, "invalid_request");
            const [row] = rowsOf(policy, yield* listHere(name, link, params, handle));
            assert.notProperty(row, field);
            continue;
          }
          for (const scope of [agent, ...outside]) {
            const [row] = rowsOf(policy, yield* listHere(name, scope, params, handle));
            assert.propertyVal(row, field, `${VALUE}${field} 0`);
          }
        }
        const unknown = { ...listing(policy), fields: ["no-such-field"] };
        assert.include((yield* refusal(unknown)).message, '"no-such-field"');
        // A linked environment may be newer and know more fields.
        yield* listHere(name, link, unknown, handle);
      }),
  );

  it.each(listsWithFields)(
    "$name names only fields an agent has to ask for",
    ({ name, fields }) => {
      const schema = JSON.stringify(Tool.getJsonSchema(tools[name]!));
      const examples =
        /Only these row fields, e\.g\. ([^."]+)\./.exec(schema)?.[1]?.split(", ") ?? [];
      const asked = Object.keys(fields).filter((field) => fields[field] === "asked");
      assert.includeMembers(asked, examples);
      assert.equal(examples.length > 0, asked.length > 0);
    },
  );

  it.effect.each(olderLists)(
    "$name gives an older release its whole reply, as that release decodes it",
    ({ name, policy, older }) =>
      Effect.gen(function* () {
        const written = jsonCodec(tools[name]!.successSchema);
        const read = jsonCodec(older);
        const encode = Schema.encodeUnknownEffect(written);
        const decode = Schema.decodeUnknownEffect(read);
        const replies = variants(SchemaAST.toType(older.ast));
        assert.isNotEmpty(replies);
        for (const reply of replies) {
          for (const scope of outside) {
            const answered = yield* listHere(name, scope, listing(policy), () =>
              Effect.succeed(reply),
            );
            assert.deepEqual(yield* decode(yield* encode(answered)), reply);
          }
        }
      }),
  );
});
