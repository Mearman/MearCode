/** The optional features the contracts define, by where each is declared. */
import { ExecutionEnvironmentCapabilities } from "@t3tools/contracts/environment";
import { ServerConfig, ServerFeatureFlags } from "@t3tools/contracts/server";
import { ServerSettings } from "@t3tools/contracts/settings";
import type * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

/** The one member of `T | null | undefined`, or the AST itself. */
function present(ast: SchemaAST.AST): SchemaAST.AST {
  if (ast._tag !== "Union") return ast;
  const members = ast.types.filter((type) => type._tag !== "Null" && type._tag !== "Undefined");
  return members.length === 1 ? members[0]! : ast;
}

function fieldsOf(schema: Schema.Top): ReadonlyArray<SchemaAST.PropertySignature> {
  const ast = SchemaAST.toType(schema.ast);
  return ast._tag === "Objects" ? ast.propertySignatures : [];
}

/** Every value reachable through nested structs; a record or a list is one value. */
function leaves(ast: SchemaAST.AST, path: string): string[] {
  const type = present(ast);
  if (type._tag !== "Objects" || type.propertySignatures.length === 0) return [path];
  return type.propertySignatures.flatMap((property) =>
    leaves(property.type, `${path}.${String(property.name)}`),
  );
}

/**
 * Everything an optional feature could be declared as: capabilities, server flags, server config
 * fields that are boolean or optional, and server settings down to nested fields. Each is a feature
 * in `features.ts` or listed in `notFeatures.ts`.
 */
export function featureNames(
  definitions = {
    capabilities: ExecutionEnvironmentCapabilities as Schema.Top,
    featureFlags: ServerFeatureFlags as Schema.Top,
    config: ServerConfig as Schema.Top,
    settings: ServerSettings as Schema.Top,
  },
): string[] {
  return [
    ...fieldsOf(definitions.capabilities).map(({ name }) => `capabilities.${String(name)}`),
    ...fieldsOf(definitions.featureFlags).map(({ name }) => `featureFlags.${String(name)}`),
    ...fieldsOf(definitions.config)
      .filter(({ type }) => SchemaAST.isOptional(type) || present(type)._tag === "Boolean")
      .map(({ name }) => `config.${String(name)}`),
    ...fieldsOf(definitions.settings).flatMap(({ name, type }) =>
      leaves(type, `settings.${String(name)}`),
    ),
  ];
}
