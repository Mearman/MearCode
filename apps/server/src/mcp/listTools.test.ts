import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Tool from "effect/ai/Tool";

import { AGENT_LIST_MAX_BYTES, listHere, listPolicies } from "./listTools.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import { DeviceStandardToolkit } from "./toolkits/device/tools.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import { HomeWidgetToolkit } from "./toolkits/homeWidgets/tools.ts";
import { IssuesToolkit } from "./toolkits/issues/tools.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { PreviewControlsToolkit } from "./toolkits/previewControls/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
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
  const listed = (page: typeof rows, from = 0) =>
    servers ? Object.fromEntries(page.map((row, index) => [`server-${from + index}`, row])) : page;
  return {
    reply: { [policy.rows]: listed(rows) },
    /** Answers as the tool's handler does: with every row, or with a page of them. */
    handle: (params: Reply): Effect.Effect<Reply> => {
      if (policy.paging === "slice") return Effect.succeed({ [policy.rows]: listed(rows) });
      const start = typeof params.cursor === "number" ? params.cursor : 0;
      const end = start + (typeof params.limit === "number" ? params.limit : ROWS);
      return Effect.succeed({
        [policy.rows]: rows.slice(start, end),
        nextCursor: end < ROWS ? end : null,
      });
    },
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
});
