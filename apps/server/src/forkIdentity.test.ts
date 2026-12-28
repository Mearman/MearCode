import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, beforeAll, describe, expect, it, vi } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

// A build's names are read when a module loads, so the global goes in before the imports.
const openBuild = (productName: string | undefined) => {
  vi.stubGlobal("__T3CODE_DESKTOP_PRODUCT_NAME__", productName);
  vi.resetModules();
};

const asUpstream = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => openBuild(undefined)),
    () => effect,
    () => Effect.sync(() => openBuild("Example Fork")),
  );

beforeAll(() => openBuild("Example Fork"));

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

  it.effect("is an environment of its own for the same person", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const environmentId = Effect.gen(function* () {
        const [{ resolveBaseDir }, { layerTest }, { layerIdentity, ServerEnvironmentIdentity }] =
          yield* Effect.promise(() =>
            Promise.all([
              import("./os-jank.ts"),
              import("./config.ts"),
              import("./environment/ServerEnvironment.ts"),
            ]),
          );
        const baseDir = yield* resolveBaseDir(undefined).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
        );
        return yield* ServerEnvironmentIdentity.pipe(
          Effect.flatMap(({ getEnvironmentId }) => getEnvironmentId),
          Effect.provide(layerIdentity.pipe(Layer.provide(layerTest(home, baseDir)))),
        );
      });
      const fork = yield* environmentId;
      expect(yield* asUpstream(environmentId)).not.toBe(fork);
      expect(yield* environmentId).toBe(fork);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("alone has a command that copies upstream's data folder", () =>
    Effect.gen(function* () {
      const commandNames = Effect.gen(function* () {
        const { makeCli } = yield* Effect.promise(() => import("./binCli.ts"));
        const cli = yield* makeCli({ args: [] });
        return cli.subcommands.flatMap((group) => group.commands).map(({ name }) => name);
      });
      expect(yield* commandNames).toContain("import");
      expect(yield* asUpstream(commandNames)).not.toContain("import");
    }),
  );
});
