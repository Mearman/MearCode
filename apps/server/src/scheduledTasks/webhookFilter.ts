import type {
  ScheduledTaskSchedule,
  ScheduledTaskUpsertSchedule,
  ScheduledTaskWebhookFilter,
} from "@t3tools/contracts/scheduledTask";

import {
  hasWebhookWildcard,
  isWebhookRawNumber,
  webhookExpressionResolver,
  type WebhookRequest,
} from "./webhookTemplate.ts";
import { WITHHELD } from "./webhookUrlToken.ts";

export interface FailedWebhookFilter {
  readonly index: number;
  readonly path: string;
}

function scalarText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (isWebhookRawNumber(value)) return value.rawJSON;
  return undefined;
}

function matchesScalar(filter: ScheduledTaskWebhookFilter, text: string): boolean {
  switch (filter.op) {
    case "equals":
      return text === filter.value;
    case "notEquals":
      return text !== filter.value;
    case "in":
      return filter.value.includes(text);
    case "startsWith":
      return text.startsWith(filter.value);
    case "exists":
      return true;
  }
}

/**
 * Placeholders render null as missing, so filters treat it the same way. A
 * path with a `[]` wildcard resolves to a list: `equals`, `in` and
 * `startsWith` match when any element does, `notEquals` only when none equals
 * the value, and `exists` when the list has an element.
 */
function matchesWebhookFilter(filter: ScheduledTaskWebhookFilter, value: unknown): boolean {
  if (Array.isArray(value) && hasWebhookWildcard(filter.path)) {
    if (filter.op === "exists")
      return value.some((element) => element !== null && element !== undefined);
    const texts = value.map(scalarText).filter((text): text is string => text !== undefined);
    if (filter.op === "notEquals") return texts.every((text) => text !== filter.value);
    return texts.some((text) => matchesScalar(filter, text));
  }
  if (filter.op === "exists") return value !== undefined && value !== null;
  const text = scalarText(value);
  if (text === undefined) return false;
  return matchesScalar(filter, text);
}

/** The first filter the request fails, or null when every filter matches. */
export function findFailedWebhookFilter(
  filters: ReadonlyArray<ScheduledTaskWebhookFilter>,
  request: WebhookRequest,
): FailedWebhookFilter | null {
  if (filters.length === 0) return null;
  const resolve = webhookExpressionResolver(request);
  for (const [index, filter] of filters.entries()) {
    if (!matchesWebhookFilter(filter, resolve(filter.path))) return { index, path: filter.path };
  }
  return null;
}

/** Filters are numbered from 1, in the order the settings form lists them. */
export function describeFailedWebhookFilter(failed: FailedWebhookFilter): string {
  return `Filter ${failed.index + 1} (${failed.path}) did not match.`;
}

const CREDENTIAL_NAME =
  /token|secret|signature|sig(?![nh])|key|password|passwd|passphrase|passcode|pwd|auth|credential|cookie|bearer|hmac|jwt|assertion|clientstate/;
/** Too short to look for inside other words. */
const SHORT_CREDENTIAL_WORD = /(?:^|-)t?otp|otps?(?:-|$)|(?:^|-)sig(?:-|$)/;
/** Whole words that only look like a credential. */
const ORDINARY_WORDS =
  /(?<=^|-)(?:(?:co)?authors?|authored|authority|authorities|secretary|secretaries|keyboards?|keywords?|monkeys?)(?=-|$)/g;
/** A key that identifies a thing. Any other qualifier, known or not, makes it a credential. */
const ORDINARY_KEY =
  /^(?:(?:issue|project|epic|parent|subtask|sprint|board|ticket|incident|component|space|object|group|sort|foreign|partition|idempotency|dedup|cache|public)s?)*key$/;

/** The words of a name such as `x-api-key` or `accessToken`, with a hyphen between them. */
const wordsOf = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^\p{L}]+/gu, "-")
    .replace(/^-|-$/g, "");
const lettersOf = (name: string) => name.toLowerCase().replace(/[^\p{L}]+/gu, "");

/**
 * Whether `path`, such as `headers.x-gitlab-token`, may name a credential. In a header or a query
 * every key does; in a body, every key but that of a thing such as an issue, which its own name or
 * that of its parent says.
 */
const isCredentialPath = (path: string): boolean => {
  const [root, ...segments] = path.split(".").map((name) => name.trim());
  const names = segments.filter((name) => !/^[\d[\]]*$/.test(name));
  return names.some((name, index) => {
    const letters = lettersOf(name);
    if (root !== "body" && letters.includes("key")) return true;
    if (root === "query" && letters === "code") return true;
    const qualified = letters === "key" ? lettersOf(names[index - 1] ?? "") + letters : letters;
    if (ORDINARY_KEY.test(qualified)) return false;
    const words = wordsOf(name);
    return (
      CREDENTIAL_NAME.test(words.replace(ORDINARY_WORDS, "/").replaceAll("-", "")) ||
      SHORT_CREDENTIAL_WORD.test(words) ||
      /^x-t3-relay-/i.test(name)
    );
  });
};

/** `schedule` as an agent may read it: a filter on a credential keeps the value to itself. */
export const withoutFilterCredentials = (schedule: ScheduledTaskSchedule): ScheduledTaskSchedule =>
  schedule.type !== "webhook" || schedule.filters === undefined
    ? schedule
    : {
        ...schedule,
        filters: schedule.filters.map((filter) => {
          if (filter.op === "exists" || !isCredentialPath(filter.path)) return filter;
          return filter.op === "in"
            ? { ...filter, value: [WITHHELD] }
            : { ...filter, value: WITHHELD };
        }),
      };

const isWholeWithheld = (filter: ScheduledTaskWebhookFilter): boolean =>
  filter.op === "in" ? filter.value.every((value) => value === WITHHELD) : isWithheld(filter);

const isWithheld = (filter: ScheduledTaskWebhookFilter): boolean =>
  filter.op !== "exists" &&
  (filter.op === "in" ? filter.value.includes(WITHHELD) : filter.value === WITHHELD);

/**
 * `schedule` with each filter value that was sent back as it was shown taken from the filter in
 * `stored` with the same path and op. Undefined where there is none, or where there are several and
 * no telling which one is meant: then all must come back, and as they were shown.
 */
export const withStoredFilterValues = (
  schedule: ScheduledTaskUpsertSchedule,
  stored: ScheduledTaskSchedule | undefined,
): ScheduledTaskUpsertSchedule | undefined => {
  if (schedule.type !== "webhook" || schedule.filters === undefined) return schedule;
  const { filters } = schedule;
  const storedFilters = (stored?.type === "webhook" ? (stored.filters ?? []) : []).filter(
    (filter) => !isWithheld(filter),
  );
  const resolved: Array<ScheduledTaskWebhookFilter> = [];
  for (const filter of filters) {
    if (!isWithheld(filter)) {
      resolved.push(filter);
      continue;
    }
    const isSame = ({ path, op }: ScheduledTaskWebhookFilter) =>
      path === filter.path && op === filter.op;
    const asked = filters.filter(isSame);
    const candidates = storedFilters.filter(isSame);
    // Those with one path and op keep their order.
    const match =
      candidates.length === 1 && asked.filter(isWithheld).length === 1
        ? candidates[0]
        : candidates.length === asked.length && asked.every(isWholeWithheld)
          ? candidates[asked.indexOf(filter)]
          : undefined;
    if (match === undefined) return undefined;
    resolved.push(
      match.op === "in" && filter.op === "in"
        ? {
            ...match,
            value: [
              ...new Set(
                filter.value.flatMap((value) => (value === WITHHELD ? match.value : [value])),
              ),
            ],
          }
        : match,
    );
  }
  return { ...schedule, filters: resolved };
};

/** Whether `schedule` sends back the marker for a signing secret, which would replace the secret. */
export const hasWithheldSecret = (schedule: ScheduledTaskUpsertSchedule): boolean =>
  schedule.type === "webhook" && schedule.signature?.secret === WITHHELD;
