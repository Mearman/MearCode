import { defineRule } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { getPropertyName, isIdentifier, unwrapExpression } from "../utils.ts";

const BROWSER_TEST_FILE_PATTERN = /\.browser\.test\.[cm]?[jt]sx?$/u;
const CLIPBOARD_READS = new Set(["read", "readText"]);

const MESSAGE =
  "Browser test files run in parallel and share the system clipboard, so another file can replace it before this reads it. Read `event.clipboardData` from a `copy` listener, or spy on `navigator.clipboard`.";

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow reading the system clipboard in browser tests." },
  },
  create(context) {
    if (!BROWSER_TEST_FILE_PATTERN.test(context.filename)) return {};

    return {
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (Option.isNone(callee) || callee.value.type !== "MemberExpression") return;
        const method = Option.getOrUndefined(getPropertyName(callee.value.property));
        if (method === undefined) return;
        const object = unwrapExpression(callee.value.object);
        const pastes = method === "paste" && isIdentifier(object, "userEvent");
        const reads =
          CLIPBOARD_READS.has(method) &&
          Option.isSome(object) &&
          object.value.type === "MemberExpression" &&
          Option.getOrUndefined(getPropertyName(object.value.property)) === "clipboard" &&
          isIdentifier(unwrapExpression(object.value.object), "navigator");
        if (pastes || reads) context.report({ node: node.callee, message: MESSAGE });
      },
    };
  },
});
