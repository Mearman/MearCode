import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import { describe, expect, it } from "vite-plus/test";

// The palette's chords are declared in native code, where the activation lint rule cannot see them.
const read = (file: string) =>
  NodeFS.readFileSync(
    NodeURL.fileURLToPath(new URL(`../../../../${file}`, import.meta.url)),
    "utf8",
  );

describe("the command palette's native submit chords", () => {
  it.each([
    [
      "mobile/modules/t3-native-controls/ios/T3KeyboardCommandsModule.swift",
      /"paletteSubmitBackground", input: "\\r", modifiers: \.command,/u,
      /"paletteSubmitBeside", input: "\\r", modifiers: \[\.command, \.shift\]/u,
    ],
    [
      "mobile-nitro/Modules/T3UIKit/ios/HardwareKeyboardManager.swift",
      /add\("paletteSubmitBackground", "\\r", \.command,/u,
      /add\("paletteSubmitBeside", "\\r", \[\.command, \.shift\]/u,
    ],
    [
      "mobile/modules/t3-native-controls/android/src/main/java/expo/modules/t3nativecontrols/T3KeyboardCommandsModule.kt",
      /fun plainCommandFor[\s\S]*?KEYCODE_ENTER[^\n]*"paletteSubmitBackground"/u,
      /fun shiftCommandFor[\s\S]*?KEYCODE_ENTER[^\n]*"paletteSubmitBeside"/u,
    ],
    [
      "mobile-nitro/Modules/T3UIKit/android/src/main/java/com/margelo/nitro/app/t3uikit/HybridT3UIKit.kt",
      /KEYCODE_ENTER[\s\S]{0,120}else "paletteSubmitBackground"/u,
      /isShiftPressed\) "paletteSubmitBeside"/u,
    ],
  ])("registers mod and mod with Shift in %s", (file, mod, modShift) => {
    const source = read(file);
    expect(source).toMatch(mod);
    expect(source).toMatch(modShift);
  });
});
