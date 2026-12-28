/**
 * T3's own paging and field choice over a case's list. The case writes every row whole, with the
 * fields an agent has to ask for, and `listHere` decides what this call gets, as on a real server.
 */
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import { listHere, listPolicies, offsetOf } from "../../apps/server/src/mcp/listTools.ts";

type Reply = Readonly<Record<string, unknown>>;

/** An agent in a thread here, the only caller that gets pages without asking for them. */
const scope = {
  thread: {
    threadId: ThreadId.make("mcp-tool-use-eval"),
    providerSessionId: "mcp-tool-use-eval",
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  },
  client: undefined,
};

/**
 * What T3 answers a call of the list tool `name` with, where `whole` is its reply with every row.
 * A call that lists nothing, such as a cancel, gets `whole` back. Fails as T3 does, for one on an
 * unknown field.
 */
export const pagedList = (name: string, input: Reply, whole: Reply) => {
  const policy = listPolicies.get(name);
  if (policy === undefined || (policy.paging !== "slice" && policy.paging !== "offset"))
    return Effect.die(new Error(`T3 does not page ${name} from a whole list.`));
  return listHere(name, scope, input, (params) =>
    Effect.sync(() => {
      const all = whole[policy.rows];
      if (!Array.isArray(all)) return whole;
      if (policy.paging === "offset") {
        const start = offsetOf(params.cursor);
        const end = typeof params.limit === "number" ? start + params.limit : all.length;
        return {
          ...whole,
          [policy.rows]: all.slice(start, end),
          nextCursor: end < all.length ? end : null,
        };
      }
      const key = policy.oneRowBy;
      const named = key === undefined ? undefined : params[key];
      if (key === undefined || named === undefined) return whole;
      return {
        ...whole,
        [policy.rows]: all.filter((row: Readonly<Record<string, unknown>>) => row[key] === named),
      };
    }),
  );
};
