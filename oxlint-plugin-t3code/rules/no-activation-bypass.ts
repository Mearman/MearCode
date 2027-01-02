import { defineRule, type ESTree } from "@oxlint/plugins";
import * as Option from "effect/Option";

import exemptions from "../activation-exemptions.json" with { type: "json" };
import { getPropertyName, unwrapExpression } from "../utils.ts";

const RESOLVER = "@t3tools/client-runtime/activation";

/**
 * Functions that show a thread or page whatever the gesture asked for. Openers that take the intent
 * as an argument are not here: their type already requires it.
 */
const OPENERS = new Set([
  "openChatBeside",
  "openChatInNewTab",
  "openExternal",
  "openThreadInNewWindow",
  "popOutThread",
]);

// The web app answers a modifier on navigation itself (activation/modifiedNavigation); the mobile
// clients have no such place, and no tab or split for anything but a thread.
const MOBILE_APP = /[\\/]apps[\\/]mobile(?:-nitro)?[\\/]/u;
const NAVIGATORS = new Set(["navigate", "push"]);
const INTENTS = new Set(["open", "background", "beside", "window"]);

const literalString = (node: unknown): string | undefined => {
  const expression = unwrapExpression(node);
  return Option.isSome(expression) &&
    expression.value.type === "Literal" &&
    typeof expression.value.value === "string"
    ? expression.value.value
    : undefined;
};

const calleeName = (node: ESTree.CallExpression): string | undefined => {
  const callee = unwrapExpression(node.callee);
  if (Option.isNone(callee)) return undefined;
  if (callee.value.type === "Identifier") return callee.value.name;
  if (callee.value.type !== "MemberExpression") return undefined;
  return Option.getOrUndefined(getPropertyName(callee.value.property));
};

/** A push of an unsent draft, which the mobile clients have no tab or split for. */
const opensDraft = (params: unknown): boolean => {
  const expression = unwrapExpression(params);
  return (
    Option.isSome(expression) &&
    expression.value.type === "ObjectExpression" &&
    expression.value.properties.some(
      (property) =>
        property.type === "Property" &&
        Option.getOrUndefined(getPropertyName(property.key)) === "draft",
    )
  );
};

const inEventHandler = (node: ESTree.Node): boolean => {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type !== "JSXAttribute") continue;
    return parent.name.type === "JSXIdentifier" && /^on[A-Z]/u.test(parent.name.name);
  }
  return false;
};

/** Whether a file is one `exemptions` lists, by its path from the repository root. */
const isListed = (filename: string, files: ReadonlyArray<string>): boolean => {
  const path = filename.replaceAll("\\", "/");
  return files.some((file) => path === file || path.endsWith(`/${file}`));
};

/** Inside the openers a destination is declared with, which run only as the resolver asked. */
const inDestination = (node: ESTree.Node): boolean => {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (parent.type !== "CallExpression" || !parent.arguments.some((value) => value === child)) {
      continue;
    }
    const name = calleeName(parent);
    if (name !== undefined && /destination$/iu.test(name)) return true;
  }
  return false;
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Require clickable items to ask the activation resolver where to open, so a held modifier is never ignored.",
    },
  },
  create(context) {
    const report = (node: ESTree.Node, what: string) =>
      context.report({
        node,
        message: `${what}. Ask \`${RESOLVER}\` where to open and give a destination the intent (apps/web/src/activation).`,
      });
    const isMobile = MOBILE_APP.test(context.filename);
    // Each list excuses one thing only, so a file on one is still held to the other.
    const ownsModifiers = isListed(context.filename, exemptions.ownModifiers);
    const ownsOpeners = isListed(context.filename, exemptions.ownOpeners);
    return {
      MemberExpression(node) {
        const property = Option.getOrUndefined(getPropertyName(node.property));
        if (!ownsModifiers && (property === "metaKey" || property === "ctrlKey")) {
          report(
            node,
            `Reading \`.${property}\` decides what a gesture means outside the resolver`,
          );
        }
      },
      CallExpression(node) {
        const name = calleeName(node);
        if (name === undefined) return;
        const callee = unwrapExpression(node.callee);
        const isWindowOpen =
          name === "open" &&
          Option.isSome(callee) &&
          callee.value.type === "MemberExpression" &&
          callee.value.object.type === "Identifier" &&
          callee.value.object.name === "window";
        if (!ownsOpeners && (OPENERS.has(name) || isWindowOpen) && !inDestination(node)) {
          report(node, `\`${isWindowOpen ? "window.open" : name}\` opens without an intent`);
          return;
        }
        if (NAVIGATORS.has(name)) {
          const screen = literalString(node.arguments[0]);
          if (
            isMobile &&
            screen === "Thread" &&
            !opensDraft(node.arguments[1]) &&
            !inDestination(node)
          ) {
            report(node, `\`${name}\` opens a thread without an intent`);
          }
          return;
        }
        const intent = literalString(node.arguments[0]);
        if (intent !== undefined && INTENTS.has(intent) && /destination$/iu.test(name)) {
          if (inEventHandler(node)) report(node, `A fixed "${intent}" discards the event`);
        }
      },
    };
  },
});
