import { defineRule, type ESTree } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { getPropertyName, unwrapExpression } from "../utils.ts";

const RESOLVER = "@t3tools/client-runtime/activation";

/** Functions that show a thread, draft, file or page, whatever the gesture asked for. */
const OPENERS = new Set([
  "openChatBeside",
  "openChatInNewTab",
  "openExternal",
  "openLinkedThreadRead",
  "openSideThread",
  "openThreadInNewWindow",
  "popOutThread",
]);

const OPENED_ROUTE = /^(?:\/\$environmentId\/\$threadId|\/draft\/|\/pull-requests|\/issues)/u;
const OPENED_SCREENS = new Set(["Thread", "PullRequest"]);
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

const routeOfOptions = (node: unknown): string | undefined => {
  const expression = unwrapExpression(node);
  if (Option.isNone(expression) || expression.value.type !== "ObjectExpression") return undefined;
  for (const property of expression.value.properties) {
    if (property.type !== "Property") continue;
    if (Option.getOrUndefined(getPropertyName(property.key)) === "to") {
      return literalString(property.value);
    }
  }
  return undefined;
};

const inEventHandler = (node: ESTree.Node): boolean => {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type !== "JSXAttribute") continue;
    return parent.name.type === "JSXIdentifier" && /^on[A-Z]/u.test(parent.name.name);
  }
  return false;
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
    // The mobile clients have no tab or split for a pull request, so its screen has one way to open.
    const screens = /[\\/]apps[\\/]mobile(?:-nitro)?[\\/]/u.test(context.filename)
      ? new Set(["Thread"])
      : OPENED_SCREENS;
    return {
      MemberExpression(node) {
        const property = Option.getOrUndefined(getPropertyName(node.property));
        if (property === "metaKey" || property === "ctrlKey") {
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
        if ((OPENERS.has(name) || isWindowOpen) && !inDestination(node)) {
          report(node, `\`${isWindowOpen ? "window.open" : name}\` opens without an intent`);
          return;
        }
        if (NAVIGATORS.has(name)) {
          const [first] = node.arguments;
          const route = routeOfOptions(first);
          const screen = literalString(first);
          const opens =
            (route !== undefined && OPENED_ROUTE.test(route)) ||
            (screen !== undefined && screens.has(screen));
          if (opens && !inDestination(node)) {
            report(node, `\`${name}\` opens ${route ?? screen} without an intent`);
          }
          return;
        }
        const intent = literalString(node.arguments[0]);
        if (intent !== undefined && INTENTS.has(intent) && /destination$/iu.test(name)) {
          if (inEventHandler(node)) report(node, `A fixed "${intent}" discards the event`);
        }
      },
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier" || node.name.name !== "Link") return;
        let route: string | undefined;
        for (const attribute of node.attributes) {
          if (attribute.type !== "JSXAttribute" || attribute.name.type !== "JSXIdentifier")
            continue;
          // A link that takes auxiliary clicks has wired the resolver's handlers.
          if (attribute.name.name === "onAuxClick") return;
          if (attribute.name.name === "to") route = literalString(attribute.value);
        }
        if (route !== undefined && OPENED_ROUTE.test(route)) {
          report(node, `A bare link to ${route} opens a browser tab rather than one of the app's`);
        }
      },
    };
  },
});
