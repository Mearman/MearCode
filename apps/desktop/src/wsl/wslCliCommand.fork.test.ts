import { afterAll, beforeAll, describe, expect, it, vi } from "@effect/vitest";

// A fork's names are read when a module loads, so the global goes in before the import.
let build: typeof import("./wslCliCommand.ts").buildWslCliCommandScript;

beforeAll(async () => {
  vi.stubGlobal("__T3CODE_DESKTOP_PRODUCT_NAME__", "Example Fork");
  vi.resetModules();
  build = (await import("./wslCliCommand.ts")).buildWslCliCommandScript;
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("a fork's WSL command", () => {
  it.each(["state", "install", "uninstall"] as const)(
    "never reads or writes upstream's command or home on %s",
    (action) => {
      // The one `t3` left is the binary inside the runtime the fork itself unpacked.
      const script = build(action).replaceAll("$runtime_dir/t3", "");
      expect(script).not.toMatch(/\/t3(?![\w-])|\.t3(?![\w-])/);
      expect(script).toContain("examplefork");
    },
  );
});
