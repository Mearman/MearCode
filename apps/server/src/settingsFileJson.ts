import { stripLenientJson } from "@t3tools/shared/schemaJson";

// TypeScript's lib does not yet type JSON.rawJSON or the reviver's source-text context (Node 22+).
const RawJson = JSON as unknown as {
  rawJSON(text: string): object;
  isRawJSON(value: unknown): value is { readonly rawJSON: string };
};
export const isRawNumber = (value: unknown): value is { readonly rawJSON: string } =>
  RawJson.isRawJSON(value);

const keepNumberText = (_key: string, value: unknown, context?: { source?: string }) =>
  typeof value === "number" &&
  context?.source !== undefined &&
  JSON.stringify(value) !== context.source
    ? RawJson.rawJSON(context.source)
    : value;

/**
 * Parses text that `fromLenientJson` accepts. A number that would be written back with other digits, such as an integer above 2^53, is raw JSON, which `JSON.stringify` writes as it was.
 */
export const parseKeepingNumbers = (text: string): unknown =>
  JSON.parse(stripLenientJson(text), keepNumberText);

/** `value` with every number that `parseKeepingNumbers` kept as text read as JavaScript reads it. */
export function withPlainNumbers(value: unknown): unknown {
  if (isRawNumber(value)) return Number(value.rawJSON);
  if (Array.isArray(value)) return value.map(withPlainNumbers);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, withPlainNumbers(entry)]),
  );
}
