import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const browserTest = createOxlintRuleHarness("t3code/no-system-clipboard-read-in-browser-tests", {
  filename: "Widget.browser.test.tsx",
});

describe("t3code/no-system-clipboard-read-in-browser-tests", () => {
  browserTest.valid(
    "allows reading a copy event and spying on the clipboard",
    [
      'const copied = event.clipboardData?.getData("text/plain");',
      'vi.spyOn(navigator.clipboard, "readText").mockResolvedValue("text");',
      "await userEvent.copy();",
    ].join("\n"),
  );

  browserTest.invalid("rejects a paste from the system clipboard", "await userEvent.paste();");
  browserTest.invalid("rejects readText", "await navigator.clipboard.readText();");
  browserTest.invalid("rejects read", "await navigator.clipboard.read();");
});
