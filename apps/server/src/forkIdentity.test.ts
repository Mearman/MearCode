import { afterAll, beforeAll, describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";

// A fork's names are read when a module loads, so the global goes in before the imports.
beforeAll(() => {
  vi.stubGlobal("__T3CODE_DESKTOP_PRODUCT_NAME__", "Example Fork");
  vi.resetModules();
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("a fork beside upstream", () => {
  it("registers its own Windows scheduled task", async () => {
    const { serviceTaskName } = await import("./serviceLauncher.ts");
    expect(serviceTaskName("PC", "me")).toBe("examplefork-PC-me");
  });

  it("keeps its remote device files in its own home", async () => {
    const { remoteDeviceScript } = await import("./device/sshDeviceScript.ts");
    const script = remoteDeviceScript("owner", "probe");
    expect(script).toContain('".examplefork"');
    expect(script).not.toContain('".t3"');
  });

  it("keeps its compile cache apart from upstream's", async () => {
    const { compileCacheDirectory } = await import("../../../scripts/lib/compile-cache.ts");
    expect(compileCacheDirectory("/cache")).toContain("examplefork");
  });

  it("refuses upstream's data folder and takes its own", async () => {
    const { assertOwnHome } = await import("@t3tools/shared/upstreamHome");
    expect(() => assertOwnHome("/home/me/.t3", "/home/me")).toThrow("T3 Code");
    expect(() => assertOwnHome("/home/me/.examplefork", "/home/me")).not.toThrow();
  });

  it.effect("alone has a command that copies upstream's data folder", () =>
    Effect.gen(function* () {
      const commandNames = Effect.gen(function* () {
        const { makeCli } = yield* Effect.promise(() => import("./binCli.ts"));
        const cli = yield* makeCli({ args: [] });
        return cli.subcommands.flatMap((group) => group.commands).map(({ name }) => name);
      });
      expect(yield* commandNames).toContain("import");

      vi.stubGlobal("__T3CODE_DESKTOP_PRODUCT_NAME__", undefined);
      vi.resetModules();
      expect(yield* commandNames).not.toContain("import");
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          vi.stubGlobal("__T3CODE_DESKTOP_PRODUCT_NAME__", "Example Fork");
          vi.resetModules();
        }),
      ),
    ),
  );
});
