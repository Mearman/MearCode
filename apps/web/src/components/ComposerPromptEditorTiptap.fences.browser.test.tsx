import { serializeEditorDoc } from "@t3tools/client-runtime/composer-editor/rich-text-doc";
import type { Editor } from "@tiptap/core";
import { createRef, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../test/render";
import {
  ComposerPromptEditorTiptap as ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "./ComposerPromptEditorTiptap";

const editorRef = createRef<ComposerPromptEditorHandle>();

interface Modes {
  readonly richText: boolean;
  readonly literalText: boolean;
}

function Composer({
  value,
  onSend,
  modes,
}: {
  value: string;
  onSend: (prompt: string) => void;
  modes: Modes;
}) {
  const [prompt, setPrompt] = useState({ value, cursor: value.length });
  return (
    <ComposerPromptEditor
      editorRef={editorRef}
      value={prompt.value}
      cursor={prompt.cursor}
      richTextEnabled={modes.richText}
      literalText={modes.literalText}
      contextRecords={new Map()}
      skills={[]}
      disabled={false}
      placeholder=""
      onChange={(...args) => setPrompt({ value: args[0], cursor: args[1] })}
      onPaste={() => {}}
      onCommandKeyDown={(key, event) => {
        if (key !== "Enter" || event.shiftKey) return false;
        onSend(prompt.value);
        return true;
      }}
    />
  );
}

async function mount(value = "", modes: Modes = { richText: true, literalText: false }) {
  const sent: string[] = [];
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(
    await render(<Composer value={value} modes={modes} onSend={(prompt) => sent.push(prompt)} />),
  );
  const element = screen.container.querySelector<HTMLElement & { editor: Editor }>(".tiptap")!;
  const { editor } = element;
  await act(async () => {
    editor.commands.focus("end");
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
  const owned = stack.move();
  return { editor, sent, [Symbol.asyncDispose]: () => owned[Symbol.asyncDispose]() };
}

/**
 * Types real keystrokes; a newline is Shift+Enter, which starts a line without sending. Shift+Enter on
 * an opening fence opens a block, so a literal opening fence comes from typing it last (literalOpening).
 */
async function type(text: string) {
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    if (index > 0) await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    if (line) await userEvent.keyboard(line.replace(/[{[]/g, "$&$&"));
  }
}

const enter = () => userEvent.keyboard("{Enter}");

/** The top-level blocks: a code block as `code(language):content`, anything else as its text. */
function blocks(editor: Editor): string[] {
  const found: string[] = [];
  editor.state.doc.forEach((node) => {
    found.push(
      node.type.name === "codeBlock"
        ? `code(${node.attrs.language}):${node.textContent}`
        : node.textContent,
    );
  });
  return found;
}

const value = (editor: Editor) => serializeEditorDoc(editor.state.doc).value;

/** Puts the caret at the end of the nth top-level block. */
async function caretAtEndOf(editor: Editor, block: number) {
  let position = 0;
  for (let index = 0; index < block; index += 1) position += editor.state.doc.child(index).nodeSize;
  await act(async () => {
    editor.commands.setTextSelection(position + editor.state.doc.child(block).nodeSize - 1);
  });
}

async function paste(editor: Editor, text: string) {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  await act(async () => {
    editor.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true }));
  });
}

/** Text below an empty first line, then the opening fence typed on that line and left literal. */
async function literalOpening(editor: Editor, below: string, open = "```") {
  await type(`\n${below}`);
  await caretAtEndOf(editor, 0);
  await type(open);
}

async function caretAtEnd(editor: Editor) {
  await caretAtEndOf(editor, editor.state.doc.childCount - 1);
}

describe("completing a pair", () => {
  it("Enter after an opening fence takes the text down to the closing fence", async () => {
    await using screen = await mount();
    const { editor, sent } = screen;
    await type("before\n\none\ntwo\nafter");
    await caretAtEndOf(editor, 3);
    await type("\n```");
    await caretAtEndOf(editor, 1);
    await type("```");
    await enter();
    expect(blocks(editor)).toEqual(["before", "code():one\ntwo", "after"]);
    expect(value(editor)).toBe("before\n```\none\ntwo\n```\nafter");
    expect(sent).toEqual([]);
  });

  it("Enter after a closing fence under a literal opening one makes one block", async () => {
    await using screen = await mount();
    const { editor, sent } = screen;
    await literalOpening(editor, "one\ntwo");
    await caretAtEnd(editor);
    await type("\n```");
    await enter();
    expect(blocks(editor)).toEqual(["code():one\ntwo", ""]);
    await type("after");
    expect(value(editor)).toBe("```\none\ntwo\n```\nafter");
    expect(sent).toEqual([]);
  });

  it.each([
    { name: "a language tag", open: "```ts", close: "```", language: "ts" },
    { name: "tildes", open: "~~~", close: "~~~", language: "" },
    { name: "a longer fence", open: "````", close: "````", language: "" },
  ])("Enter leaves a block opened with $name", async ({ open, close, language }) => {
    await using screen = await mount();
    const { editor, sent } = screen;
    await type(`before\n${open}\none\ntwo\n${close}`);
    await enter();
    await type("after");
    expect(blocks(editor)).toEqual(["before", `code(${language}):one\ntwo`, "after"]);
    expect(value(editor)).toBe(`before\n${open}\none\ntwo\n${close}\nafter`);
    expect(sent).toEqual([]);
  });

  it("sends a typed closer once when sent without leaving the block", async () => {
    await using screen = await mount();
    await type("```\none\n```");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(screen.sent).toEqual(["```\none\n```"]);
  });
});

describe("what is between the fences", () => {
  it.each([
    "**bold** and _italic_ and `code`",
    "# not a heading",
    "- one\n- two",
    "> quoted",
    "1. first",
    "[label](https://example.com/issues/123)",
    "a\n\nb",
  ])("keeps %j as written", async (body) => {
    await using screen = await mount();
    const { editor } = screen;
    await type(`\`\`\`\n${body}\n\`\`\``);
    await enter();
    expect(value(editor).replace(/\n$/, "")).toBe(`\`\`\`\n${body}\n\`\`\``);
    expect(blocks(editor)[0]).toBe(`code():${body}`);
  });
});

describe("paste", () => {
  it("pastes a whole fenced block as one block", async () => {
    await using screen = await mount();
    await paste(screen.editor, "```ts\none\n```");
    expect(blocks(screen.editor)).toEqual(["code(ts):one"]);
  });

  it.each(["```", "````", "```  "])(
    "joins a pasted closer %j to a literal opening",
    async (close) => {
      await using screen = await mount();
      const { editor } = screen;
      await literalOpening(editor, "one\n");
      await caretAtEnd(editor);
      await paste(editor, close);
      expect(blocks(editor)[0]).toBe("code():one");
      expect(value(editor).startsWith(`\`\`\`\none\n${close}`)).toBe(true);
    },
  );

  it("pasting the rest of a block completes a literal opening fence", async () => {
    await using screen = await mount();
    const { editor } = screen;
    await type("```");
    await paste(editor, "\none\ntwo\n```\nprose");
    expect(blocks(editor)).toEqual(["code():one\ntwo", "prose"]);
    expect(value(editor)).toBe("```\none\ntwo\n```\nprose");
  });
});

describe("restored drafts", () => {
  it.each([
    "before\n```\none\n```\nafter",
    "```ts\none\n```",
    "~~~\none\n~~~",
    "````\n```\n````",
    "  ```\none\n  ```",
    "```\none\n````",
    "```\n\n```",
  ])("keeps the source of %j", async (draft) => {
    await using screen = await mount(draft);
    expect(value(screen.editor)).toBe(draft);
  });
});

describe("where fences cannot pair", () => {
  it.each([
    { name: "rich text is off", props: { richText: false, literalText: false } },
    { name: "text is literal", props: { richText: true, literalText: true } },
  ])("leaves fences alone when $name", async ({ props }) => {
    await using screen = await mount("", props);
    await type("```\none\n```");
    expect(value(screen.editor)).toBe("```\none\n```");
    expect(blocks(screen.editor).some((block) => block.startsWith("code"))).toBe(false);
  });

  it.each([
    { name: "a list item", text: "- ```\none\n```" },
    { name: "a quote", text: "> ```\none\n```" },
  ])("leaves $name fence as typed", async ({ text }) => {
    await using screen = await mount();
    await type(text);
    expect(blocks(screen.editor).some((block) => block.startsWith("code"))).toBe(false);
  });

  it("does not pair across an existing block", async () => {
    await using screen = await mount("x\n```\ncode\n```");
    const { editor } = screen;
    await caretAtEndOf(editor, 0);
    await type("\n```ts");
    await enter();
    expect(value(editor)).toContain("```\ncode\n```");
  });
});
