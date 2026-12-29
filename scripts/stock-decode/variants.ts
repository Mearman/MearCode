/**
 * Values of a schema that between them use every literal and every union member it allows.
 *
 * Each choice is covered once rather than every combination: the values of an object's fields are
 * zipped, so the number of values grows with the widest choice and not with their product.
 */
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

const ABSENT = Symbol("absent");

/**
 * `ast` must be a type-side AST (`SchemaAST.toType`), so that the values can be handed to the
 * schema's own encoder. Returns no values only where the schema recurses into itself.
 */
export function variants(
  ast: SchemaAST.AST,
  path = "$",
  seen = new Set<SchemaAST.AST>(),
): unknown[] {
  if (seen.has(ast)) return [];
  seen.add(ast);
  try {
    const values = variantsOf(ast, path, seen);
    if (ast._tag !== "Objects" || ast.checks === undefined || values.length === 0) return values;
    return passing(values, Schema.is(Schema.make<Schema.Codec<unknown>>(ast)), path);
  } finally {
    seen.delete(ast);
  }
}

/** Swap one field at a time in both directions. Repairing a refused row preserves dependent fields that would fail if moved into the accepted row separately. */
function passing(values: unknown[], accepts: (value: unknown) => boolean, path: string): unknown[] {
  const valid = values.filter(accepts);
  const refused = values.filter((value) => !accepts(value)) as Array<Record<string, unknown>>;
  const [base] = valid as Array<Record<string, unknown>>;
  if (base === undefined) throw new Error(`No value passes the check of ${path}.`);
  const moved = refused.flatMap((value) =>
    [
      ...Object.entries(value).map(([key, entry]) => ({ ...base, [key]: entry })),
      ...Object.entries(base).map(([key, entry]) => ({ ...value, [key]: entry })),
    ].filter(accepts),
  );
  const result = [...valid, ...moved];
  const kept = new Set(result.flatMap((value) => chosen(value)));
  const lost = refused.flatMap((value) => chosen(value)).filter((choice) => !kept.has(choice));
  if (lost.length > 0) {
    throw new Error(`The check of ${path} leaves ${[...new Set(lost)].join(", ")} untried.`);
  }
  return result;
}

/** The booleans, nulls and fixed words in a value, by path; generated text is not among them. */
function chosen(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((entry) => chosen(entry, `${path}[]`));
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([key, entry]) => chosen(entry, `${path}.${key}`));
  }
  if (typeof value === "number" || (typeof value === "string" && /^v\d+$/.test(value))) return [];
  return [`${path}=${String(value)}`];
}

function variantsOf(ast: SchemaAST.AST, path: string, seen: Set<SchemaAST.AST>): unknown[] {
  switch (ast._tag) {
    case "Literal":
      return [ast.literal];
    case "Enum":
      return ast.enums.map(([, value]) => value);
    case "Boolean":
      return [true, false];
    case "Null":
      return [null];
    case "Undefined":
      return [undefined];
    // Any JSON may be sent here; the arbitrary for these also makes values JSON cannot carry.
    case "Unknown":
    case "Any":
      return ["any"];
    case "Suspend":
      return variants(ast.thunk(), path, seen);
    case "Union":
      return ast.types.flatMap((member) => variants(member, path, seen));
    case "Arrays": {
      // One element per array keeps any length check satisfied.
      const elements = ast.elements.map((element, index) =>
        variants(element, `${path}[${index}]`, seen),
      );
      if (elements.length > 0) return zip(elements);
      // Forward-compatible arrays list `undefined` for entries they drop, and refuse to send it.
      const rest = ast.rest
        .flatMap((element) => variants(element, `${path}[]`, seen))
        .filter((value) => value !== undefined);
      return rest.length === 0 ? [[]] : rest.map((value) => [value]);
    }
    case "Objects": {
      const fields = ast.propertySignatures.map((property) => {
        const name = String(property.name);
        const values = variants(property.type, `${path}.${name}`, seen);
        const optional = SchemaAST.isOptional(property.type);
        if (values.length === 0 && !optional) return [name, []] as const;
        // An absent key says the same as an explicit `undefined`, which is not JSON.
        return [
          name,
          optional ? [...values.filter((value) => value !== undefined), ABSENT] : values,
        ] as const;
      });
      const objects =
        fields.length === 0
          ? [{}]
          : zip(fields.map(([, values]) => values)).map((row) =>
              Object.fromEntries(
                fields.flatMap(([name], index) =>
                  row[index] === ABSENT ? [] : [[name, row[index]]],
                ),
              ),
            );
      const records = ast.indexSignatures.flatMap((signature) => {
        const keys = variants(signature.parameter, `${path}{key}`, seen).map(String);
        return variants(signature.type, `${path}{}`, seen).map((value, index) => ({
          [keys[index % keys.length] ?? "key"]: value,
        }));
      });
      if (records.length === 0) return objects;
      return records.map((record, index) => ({ ...record, ...objects[index % objects.length] }));
    }
    case "Declaration": {
      // A schema class takes only its own instances, so build them from the class's fields.
      const fields = ast.typeParameters[0];
      if (ast.annotations?.["~constructor"] === undefined || fields === undefined) {
        return [sample(ast, path)];
      }
      const schema = Schema.make<Schema.Codec<unknown>>(ast);
      return variants(fields, path, seen).map((value) => schema.make(value as never));
    }
    default:
      return [sample(ast, path)];
  }
}

/** Rows that use every entry of every column; none when a column has no entry. */
function zip(columns: ReadonlyArray<ReadonlyArray<unknown>>): unknown[][] {
  if (columns.some((column) => column.length === 0)) return [];
  const length = Math.max(...columns.map((column) => column.length));
  return Array.from({ length }, (_, row) => columns.map((column) => column[row % column.length]));
}

/** Tried where a value cannot be generated, such as for a pattern with a lookahead. */
const CANDIDATES: ReadonlyArray<unknown> = [
  "a/a",
  "image/png",
  "https://a.example",
  "data:image/png;base64,AAAA",
  "https://accounts.google.com/signin/continue?a=a",
  "2026-01-01T00:00:00Z",
  "{{body.id}}",
];

/** Rises with each leaf, in field order, so that text is distinct and `start` precedes `end`. */
let leaves = 0;

function sample(ast: SchemaAST.AST, path: string): unknown {
  const schema = Schema.make<Schema.Codec<unknown>>(ast);
  if (ast._tag === "String" || ast._tag === "Number") {
    const counted = ast._tag === "String" ? `v${++leaves}` : ++leaves;
    if (Schema.is(schema)(counted)) return counted;
  }
  try {
    const arbitrary = Arbitrary.schema(schema);
    return Effect.runSync(Arbitrary.sampleEffect(arbitrary, { count: 1, seed: 1, size: 3 }))[0];
  } catch (cause) {
    const candidate = CANDIDATES.find(Schema.is(schema));
    if (candidate !== undefined) return candidate;
    throw new Error(`No value can be made for ${path} (${ast._tag}).`, { cause });
  }
}
