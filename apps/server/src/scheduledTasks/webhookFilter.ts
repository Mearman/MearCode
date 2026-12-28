import type {
  ScheduledTaskSchedule,
  ScheduledTaskUpsertSchedule,
  ScheduledTaskWebhookFilter,
} from "@t3tools/contracts/scheduledTask";

import {
  hasWebhookWildcard,
  isCredentialPath,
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

/** Whether `schedule` holds a value as it was read, which would replace the credential itself. */
export const hasWithheldFilter = (schedule: ScheduledTaskUpsertSchedule | undefined): boolean =>
  schedule?.type === "webhook" &&
  (schedule.filters ?? []).some(
    (filter) =>
      filter.op !== "exists" &&
      (filter.op === "in" ? filter.value.includes(WITHHELD) : filter.value === WITHHELD),
  );
