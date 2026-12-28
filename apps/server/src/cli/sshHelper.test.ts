// oxlint-disable effecttsgo/global-timers -- the fake servers answer late from plain node:http callbacks
// oxlint-disable effecttsgo/node-builtin-import -- the probe under test speaks raw node:http, so the test serves a real truncated response.
import * as NodeChildProcess from "node:child_process";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Command from "effect/cli/Command";

import packageJson from "../../package.json" with { type: "json" };
import { keepsRunningServer, probe, sshHelperCommand } from "./sshHelper.ts";

const runtime = (fields: Record<string, unknown>) =>
  JSON.stringify({ version: 1, pid: 42, port: 3773, ...fields });

it("keeps a same-or-newer server and replaces an older or unidentified one", () => {
  assert.isTrue(keepsRunningServer(runtime({ serverVersion: "0.1.6" }), 42, "0.1.6"));
  assert.isTrue(
    keepsRunningServer(runtime({ serverVersion: "0.1.7-nightly.20261102.4080" }), 42, "0.1.6"),
  );
  assert.isFalse(
    keepsRunningServer(runtime({ serverVersion: "0.1.7-nightly.20261102.4080" }), 42, "0.1.7"),
  );
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "0.1.5" }), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "0.1.6" }), 7, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({}), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "latest" }), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer("", 42, "0.1.6"));
});

it("treats a response cut off mid-body as not ready", async () => {
  const server = NodeHttp.createServer((_request, response) => {
    response.writeHead(200);
    response.write("partial", () => response.socket?.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as NodeNet.AddressInfo;
    assert.strictEqual(await probe(port, "127.0.0.1"), "not-ready");
  } finally {
    server.close();
  }
});

it.live.each([
  { name: "ready", answers: true, exitCode: 0 },
  { name: "closed once it stops listening", answers: false, exitCode: 2 },
])("wait-ready outlasts its first limits for a slow listener and reports it $name", (scenario) =>
  Effect.gen(function* () {
    const server = NodeHttp.createServer((_request, response) => {
      setTimeout(() => {
        if (scenario.answers) {
          response.end("ok");
          return;
        }
        server.close();
        server.closeAllConnections();
      }, 300);
    });
    yield* Effect.promise(
      () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
    );
    const previousExitCode = process.exitCode;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        process.exitCode = previousExitCode;
        server.close();
      }),
    );
    const { port } = server.address() as NodeNet.AddressInfo;
    // The arguments the launch script passes. The listener outlasts both the first probe's gap
    // (100 ms) and the time allowed for refusals (150 ms).
    yield* Command.runWith(sshHelperCommand, { version: "0.0.0" })([
      "wait-ready",
      String(port),
      "5000",
      "100",
      "127.0.0.1",
      "150",
      "0",
    ]);
    assert.strictEqual(process.exitCode, scenario.exitCode);
  }).pipe(Effect.provide(NodeServices.layer)),
);

const waitReady = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const previousExitCode = process.exitCode;
    yield* Command.runWith(sshHelperCommand, { version: "0.0.0" })(["wait-ready", ...args]);
    const exitCode = process.exitCode;
    process.exitCode = previousExitCode;
    return exitCode;
  }).pipe(Effect.provide(NodeServices.layer));

it.live("wait-ready accepts an answer that takes most of the whole wait", () =>
  Effect.gen(function* () {
    const server = NodeHttp.createServer((_request, response) => {
      setTimeout(() => response.end("ok"), 1_200);
    });
    yield* Effect.promise(
      () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
    const { port } = server.address() as NodeNet.AddressInfo;
    assert.strictEqual(
      yield* waitReady([String(port), "2000", "100", "127.0.0.1", "2000", "0"]),
      0,
    );
  }),
);

it.live("wait-ready ends as soon as the awaited server has exited", () =>
  Effect.gen(function* () {
    const exited = NodeChildProcess.spawnSync(process.execPath, ["-e", ""]).pid;
    const server = NodeNet.createServer();
    yield* Effect.promise(
      () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
    );
    const { port } = server.address() as NodeNet.AddressInfo;
    yield* Effect.promise(() => new Promise((resolve) => server.close(resolve)));
    // Waiting out these limits would exceed the test's own.
    assert.strictEqual(
      yield* waitReady([String(port), "600000", "100", "127.0.0.1", "600000", String(exited)]),
      2,
    );
  }),
);

it.live("wait-ready leaves no timer that delays its exit", () =>
  Effect.gen(function* () {
    const server = NodeHttp.createServer((_request, response) => {
      setTimeout(() => response.end("ok"), 200);
    });
    yield* Effect.promise(
      () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
    const { port } = server.address() as NodeNet.AddressInfo;
    const set = vi.spyOn(globalThis, "setTimeout");
    const clear = vi.spyOn(globalThis, "clearTimeout");
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        set.mockRestore();
        clear.mockRestore();
      }),
    );
    const gapMs = 30_000;
    assert.strictEqual(
      yield* waitReady([String(port), "60000", String(gapMs), "127.0.0.1", "2000"]),
      0,
    );
    const gaps = set.mock.results.filter((_, call) => set.mock.calls[call]?.[1] === gapMs);
    assert.lengthOf(gaps, 1);
    assert.include(
      clear.mock.calls.map(([timer]) => timer),
      gaps[0]?.value,
    );
  }),
);

it.live.each([
  { recorded: "999.0.0", exitCode: 0 },
  { recorded: packageJson.version, exitCode: 1 },
  { recorded: "0.0.1", exitCode: 1 },
  { recorded: "-", exitCode: 1 },
])("newer-version exits $exitCode for $recorded", ({ recorded, exitCode }) =>
  Effect.gen(function* () {
    const previousExitCode = process.exitCode;
    process.exitCode = 0;
    yield* Command.runWith(sshHelperCommand, { version: "0.0.0" })(["newer-version", recorded]);
    const actual = process.exitCode;
    process.exitCode = previousExitCode;
    assert.strictEqual(actual, exitCode);
  }).pipe(Effect.provide(NodeServices.layer)),
);
