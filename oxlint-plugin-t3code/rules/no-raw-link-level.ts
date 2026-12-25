import { defineRule, type ESTree } from "@oxlint/plugins";

// The modes a managed policy can lower a link to or from. `read-only` is not one: no policy moves it.
const LEVELS = new Set(["approval-required", "auto-accept-edits", "auto", "full-access"]);
const RANKING = new Set(["isRuntimeModeAbove", "runtimeModeRank"]);

const message =
  "A link's level is not what it has here: a managed policy can lower it. Ask `linkHasFullAccessHere` or `linkAccessHere` (apps/server/src/policy/linkAccess.ts).";

/** `access` itself, or a `.access` property such as `origin.access` or `link.value.access`. */
const isAccess = (node: ESTree.Node): boolean => {
  if (node.type === "ChainExpression") return isAccess(node.expression);
  if (node.type === "Identifier") return node.name === "access";
  return (
    node.type === "MemberExpression" &&
    node.property.type === "Identifier" &&
    node.property.name === "access"
  );
};

const isLevel = (node: ESTree.Node): boolean =>
  node.type === "Literal" && typeof node.value === "string" && LEVELS.has(node.value);

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Decide what a link may do by its level on this environment, never by the level it records.",
    },
  },
  create(context) {
    return {
      ImportSpecifier(node) {
        if (node.imported.type === "Identifier" && node.imported.name === "linkOriginIsFenced") {
          context.report({ node, message });
        }
      },
      BinaryExpression(node) {
        if (!["==", "===", "!=", "!=="].includes(node.operator)) return;
        if (
          (isAccess(node.left) && isLevel(node.right)) ||
          (isAccess(node.right) && isLevel(node.left))
        ) {
          context.report({ node, message });
        }
      },
      SwitchStatement(node) {
        if (isAccess(node.discriminant)) context.report({ node, message });
      },
      CallExpression(node) {
        if (
          node.callee.type === "Identifier" &&
          RANKING.has(node.callee.name) &&
          node.arguments.some((argument) => argument.type !== "SpreadElement" && isAccess(argument))
        ) {
          context.report({ node, message });
        }
      },
    };
  },
});
