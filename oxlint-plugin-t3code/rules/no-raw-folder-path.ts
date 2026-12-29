import { defineRule, type ESTree } from "@oxlint/plugins";

const FOLDER_PROPERTIES = new Set(["workspaceRoot", "worktreePath"]);
// Props and object keys whose values users read or hear.
const SHOWN_NAME =
  /^(?:aria-label|label|title|subtitle|description|secondary|detail|text|lines|tooltip|hint)$|(?:Label|Title|Description|Tooltip)$/u;
const NAME_OF_FOLDER = new Set(["basename", "fileBasename", "fileDisplayName"]);

const nameOf = (node: ESTree.Node): string | null =>
  node.type === "Identifier" || node.type === "JSXIdentifier"
    ? node.name
    : node.type === "Literal"
      ? String(node.value)
      : null;

/** Whether the value of `node` ends up on screen as it is. */
function isShown(node: ESTree.Node): boolean {
  let child = node;
  for (let parent = child.parent; parent; child = parent, parent = child.parent) {
    switch (parent.type) {
      case "ConditionalExpression":
        if (parent.test === child) return false;
        continue;
      case "LogicalExpression":
      case "TemplateLiteral":
      case "ArrayExpression":
      case "ObjectExpression":
      case "ChainExpression":
      case "TSAsExpression":
      case "TSNonNullExpression":
        continue;
      case "MemberExpression":
        if (parent.object !== child) return false;
        continue;
      case "CallExpression": {
        const callee = nameOf(parent.callee);
        if (parent.callee !== child && (callee === null || !NAME_OF_FOLDER.has(callee)))
          return false;
        continue;
      }
      case "Property":
        if (parent.value !== child) return false;
        if (SHOWN_NAME.test(nameOf(parent.key) ?? "")) return true;
        // A value of a message, as in gt`Remove ${{ path }}`.
        if (parent.parent.parent?.type !== "TemplateLiteral") return false;
        continue;
      case "TaggedTemplateExpression":
        return true;
      case "JSXExpressionContainer": {
        const holder = parent.parent;
        if (holder.type !== "JSXAttribute") return true;
        const attribute = nameOf(holder.name) ?? "";
        if (SHOWN_NAME.test(attribute)) return true;
        return (
          attribute === "value" &&
          holder.parent.type === "JSXOpeningElement" &&
          nameOf(holder.parent.name) === "MiddleTruncate"
        );
      }
      default:
        return false;
    }
  }
  return false;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Disallow showing a project's or thread's folder without shownFolder.",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (node.computed || !FOLDER_PROPERTIES.has(nameOf(node.property) ?? "")) return;
        if (!isShown(node)) return;
        context.report({
          node,
          message:
            "Show a folder with shownFolder(path, m) from @t3tools/client-runtime/state/thread-place. A folder that cannot be read arrives as a stand-in path, which means nothing to a person.",
        });
      },
    };
  },
});
