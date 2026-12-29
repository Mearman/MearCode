import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export type Json = Readonly<Record<string, unknown>>;

/** What a session that leaves this machine may show. The host knows which tools hold secrets. */
export interface SessionSecrets {
  /** Stands in for what cannot be shown. */
  readonly withheld: string;
  readonly toolInput: (toolName: string | null, input: unknown) => unknown;
  /** How the output of a call with this input may be read. */
  readonly toolOutput: (toolName: string | null, input: unknown) => (output: unknown) => unknown;
  /** Text without the secret part of webhook addresses. JSON text stays JSON. */
  readonly text: (text: string) => string;
}

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const pick = (source: Json, keys: ReadonlyArray<string>) =>
  Object.fromEntries(keys.flatMap((key) => (key in source ? [[key, source[key]]] : [])));

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
export const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const parseObject = (text: string): Json | undefined => {
  const value = Option.getOrUndefined(decodeJson(text));
  return isObject(value) ? value : undefined;
};

/** Whether the API encrypted part of it, so that a secret in it could be neither seen nor withheld. */
export const isEncrypted = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.some(isEncrypted)
    : isObject(value) &&
      Object.entries(value).some(
        ([name, item]) => name.startsWith("encrypted_") || isEncrypted(item),
      );

/** What a moved session says in place of a call without a result. */
export const unfinishedCallText = (toolName: string) =>
  `[A call to ${toolName} here had not finished when this session moved to another machine. It was not run again.]`;

/** The tool calls of a session, by their ids, and how each may be read elsewhere. */
export const makeToolCalls = (secrets: SessionSecrets) => {
  const shown = new Map<string, (output: unknown) => unknown>();
  const results = new Map<string, "readable" | "encrypted">();
  return {
    called: (id: string, toolName: string | null, input: unknown) => {
      const rule = toolName === null ? () => secrets.withheld : secrets.toolOutput(toolName, input);
      const earlier = shown.get(id);
      shown.set(id, earlier === undefined ? rule : (output) => rule(earlier(output)));
    },
    answered: (id: string, result: "readable" | "encrypted" = "readable") =>
      void results.set(id, result),
    /** What became of a call. Undefined when it, or its result, is not in the session. */
    result: (id: string) => (shown.has(id) ? results.get(id) : undefined),
    /** A result whose call is not in the session cannot be judged. */
    output: (id: string, output: unknown) => {
      const rule = shown.get(id);
      return rule === undefined ? secrets.withheld : rule(output);
    },
  };
};
export type ToolCalls = ReturnType<typeof makeToolCalls>;
