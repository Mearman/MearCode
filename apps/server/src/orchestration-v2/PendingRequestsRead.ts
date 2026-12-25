import type { RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2PendingRequests,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import type * as ThreadManagement from "./ThreadManagementService.ts";

/** UTF-16 units one text field of a request keeps in a reply that names no request. */
export const PENDING_REQUEST_TEXT_LIMIT = 4_000;

const cutText = (text: string): string => {
  if (text.length <= PENDING_REQUEST_TEXT_LIMIT) return text;
  const last = text.charCodeAt(PENDING_REQUEST_TEXT_LIMIT - 1);
  // A cut never splits a surrogate pair.
  const end =
    last >= 0xd800 && last <= 0xdbff ? PENDING_REQUEST_TEXT_LIMIT - 1 : PENDING_REQUEST_TEXT_LIMIT;
  return text.slice(0, end);
};

/** Option labels and values identify the answer, so they are never cut. */
function cutItem(item: OrchestrationV2TurnItem): {
  readonly item: OrchestrationV2TurnItem;
  readonly cut: boolean;
} {
  let cut = false;
  const text = (value: string) => {
    const next = cutText(value);
    cut ||= next !== value;
    return next;
  };
  const optional = <K extends string>(key: K, value: string | undefined) =>
    (value === undefined ? {} : { [key]: text(value) }) as { readonly [P in K]?: string };
  if (item.type === "approval_request") {
    const next = {
      ...item,
      ...optional("prompt", item.prompt),
      ...optional("reason", item.reason),
      ...(item.pushHooks === undefined
        ? {}
        : {
            pushHooks: {
              ...item.pushHooks,
              commands: item.pushHooks.commands.map((hook) => ({
                ...hook,
                command: text(hook.command),
              })),
            },
          }),
    };
    return { item: next, cut };
  }
  if (item.type === "user_input_request") {
    const next = {
      ...item,
      questions: item.questions.map((question) => ({
        ...question,
        question: text(question.question),
        ...optional("initialAnswer", question.initialAnswer),
        options: question.options.map((option) => ({
          ...option,
          description: text(option.description),
          ...optional("preview", option.preview),
        })),
      })),
    };
    return { item: next, cut };
  }
  return { item, cut };
}

const requestIdOf = (item: OrchestrationV2TurnItem): string =>
  item.type === "approval_request" || item.type === "user_input_request" ? item.requestId : item.id;

/**
 * The requests a thread waits on, without the thread. With `requestId`, that request alone and
 * whole; without it, every pending one with long text cut and named in `cut`. Provider-native
 * references are dropped: nothing decides from them.
 */
export const readPendingRequests = Effect.fn("PendingRequestsRead.read")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getPendingRequestRecords">,
  input: { readonly threadId: ThreadId; readonly requestId?: RuntimeRequestId | undefined },
) {
  const records = yield* threads.getPendingRequestRecords(input.threadId);
  const wanted = (id: string) => input.requestId === undefined || input.requestId === id;
  const cut: RuntimeRequestId[] = [];
  const turnItems = records.turnItems
    .filter((item) => wanted(requestIdOf(item)))
    .map((item) => {
      const whole = { ...item, nativeItemRef: null };
      if (input.requestId !== undefined) return whole;
      const result = cutItem(whole);
      if (result.cut) cut.push(requestIdOf(item) as RuntimeRequestId);
      return result.item;
    });
  return {
    snapshotSequence: records.snapshotSequence,
    runtimeRequests: records.runtimeRequests
      .filter((request) => wanted(request.id))
      .map((request) => ({ ...request, nativeRequestRef: null })),
    turnItems,
    cut,
  } satisfies OrchestrationV2PendingRequests;
});
