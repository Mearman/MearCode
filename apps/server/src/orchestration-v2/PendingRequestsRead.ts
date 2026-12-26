import type { RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2PendingRequests,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { requestsAwaitingCard } from "@t3tools/shared/waitingCards";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import type * as ThreadManagement from "./ThreadManagementService.ts";

/** UTF-16 units one text field of a request keeps in a reply that names no request. */
export const PENDING_REQUEST_TEXT_LIMIT = 4_000;

/**
 * Characters the cards of one listing may encode to. A card past it is sent without its content and
 * named in `cut`; what each of those still costs is a fixed small amount.
 */
const PENDING_REQUESTS_LISTING_LIMIT = 64_000;

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** `item` with everything whose size its author chose left out. */
function withoutContent(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (item.type === "approval_request") {
    const kept = Struct.omit(item, [
      "prompt",
      "reason",
      "appName",
      "pushHooks",
      "options",
      "fullAccessOverride",
    ]);
    return { ...kept, title: null };
  }
  if (item.type === "user_input_request") return { ...item, title: null, questions: [] };
  if (item.type === "secret_request") {
    return { ...Struct.omit(item, ["url", "placeholder", "fields"]), title: null, reason: "" };
  }
  if (item.type === "link_request") {
    return { ...Struct.omit(item, ["url", "hint"]), title: null, reason: "" };
  }
  return item;
}

const cutText = (text: string): string => {
  if (text.length <= PENDING_REQUEST_TEXT_LIMIT) return text;
  const last = text.charCodeAt(PENDING_REQUEST_TEXT_LIMIT - 1);
  // A cut never splits a surrogate pair.
  const end =
    last >= 0xd800 && last <= 0xdbff ? PENDING_REQUEST_TEXT_LIMIT - 1 : PENDING_REQUEST_TEXT_LIMIT;
  return text.slice(0, end);
};

/** Option labels, values and initial answers are what gets sent back, so they are never cut. */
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
 * whole; without it, every pending one with long text or content past the listing's limit left out
 * and named in `cut`, as is a request whose card is not stored yet. Provider-native
 * references are dropped: nothing decides from them.
 */
export const readPendingRequests = Effect.fn("PendingRequestsRead.read")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getPendingRequestRecords">,
  input: { readonly threadId: ThreadId; readonly requestId?: RuntimeRequestId | undefined },
) {
  const records = yield* threads.getPendingRequestRecords(input.threadId);
  const wanted = (id: string) => input.requestId === undefined || input.requestId === id;
  const cut: RuntimeRequestId[] = [];
  let listed = 0;
  const turnItems = records.turnItems
    .filter((item) => wanted(requestIdOf(item)))
    .map((item) => {
      const whole = { ...item, nativeItemRef: null };
      if (input.requestId !== undefined) return whole;
      const result = cutItem(whole);
      const size = encodeJson(result.item).length;
      const fits = listed + size <= PENDING_REQUESTS_LISTING_LIMIT;
      if (fits) listed += size;
      if (result.cut || !fits) cut.push(requestIdOf(item) as RuntimeRequestId);
      return fits ? result.item : withoutContent(result.item);
    });
  // A request whose card is not stored yet is no more whole than one whose text was cut.
  cut.push(...requestsAwaitingCard(records).filter(wanted));
  return {
    snapshotSequence: records.snapshotSequence,
    runtimeRequests: records.runtimeRequests
      .filter((request) => wanted(request.id))
      .map((request) => ({ ...request, nativeRequestRef: null })),
    turnItems,
    cut,
  } satisfies OrchestrationV2PendingRequests;
});
