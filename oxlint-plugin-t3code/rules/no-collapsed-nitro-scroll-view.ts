import { defineRule, type ESTree } from "@oxlint/plugins";

const MESSAGE =
  "nitro-ui-renderer's ScrollView has flex: 1, which gives it no height of its own in a column that fits its content, so this height is ignored. Say `flex: undefined` to use the height, or `flex: 1` to fill a row.";

const keyOf = (property: ESTree.ObjectExpression["properties"][number]) =>
  property.type !== "Property"
    ? null
    : property.key.type === "Identifier"
      ? property.key.name
      : property.key.type === "Literal"
        ? property.key.value
        : null;

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Require a nitro ScrollView with a height to say its flex, since the default collapses it in a column.",
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier" || node.name.name !== "ScrollView") return;
        for (const attribute of node.attributes) {
          if (
            attribute.type !== "JSXAttribute" ||
            attribute.name.type !== "JSXIdentifier" ||
            attribute.name.name !== "layout" ||
            attribute.value?.type !== "JSXExpressionContainer" ||
            attribute.value.expression.type !== "ObjectExpression"
          )
            continue;
          const { properties } = attribute.value.expression;
          // A spread can carry the flex.
          if (properties.some(({ type }) => type === "SpreadElement")) continue;
          const keys = new Set(properties.map(keyOf));
          if (keys.has("height") && !keys.has("flex"))
            context.report({ node: attribute, message: MESSAGE });
        }
      },
    };
  },
});
