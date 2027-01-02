// For standalone scripts with no Effect runtime, which drive the built desktop app and print progress.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers, effecttsgo/global-date
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { _electron, type ElectronApplication, type Page } from "playwright-core";

const FIXTURE_DB = NodePath.join(import.meta.dirname, "../fixtures/desktop-launch/statev2.sqlite");
/** The thread of the fixture database. */
export const THREAD_TITLE = "Release launch check";
export const STEP_TIMEOUT_MS = 60_000;
const READ_TIMEOUT_MS = 3_000;

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function until<Value>(
  what: string,
  read: () => Promise<Value | null | undefined | false>,
  timeoutMs = 15_000,
): Promise<Value> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      // A page whose process is gone never answers.
      const value = await Promise.race([read(), sleep(READ_TIMEOUT_MS).then(() => null)]);
      if (value !== null && value !== undefined && value !== false) return value;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw new Error(
    `Timed out waiting for ${what}.${last instanceof Error ? ` ${last.message}` : ""}`,
  );
}

export function expectEqual(actual: unknown, expected: unknown, what: string): void {
  if (!NodeUtil.isDeepStrictEqual(actual, expected)) {
    throw new Error(`${what}: ${NodeUtil.inspect(actual)}, not ${NodeUtil.inspect(expected)}`);
  }
}

/** A port no other program listens on. Apps that start together and each look for one pick the same. */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        address === null || typeof address === "string"
          ? reject(new Error("The system gave no port."))
          : resolve(address.port),
      );
    });
  });

export interface SmokeRun {
  readonly artifactsDir: string;
  /** The data folder of the app, with one thread in it. */
  readonly t3Home: string;
  /** Starts the app on that folder, for the first time or again, and waits for its window. */
  readonly launch: () => Promise<{ readonly app: ElectronApplication; readonly window: Page }>;
  /** Runs one check, and goes on when it fails. */
  readonly check: (name: string, run: () => Promise<void>) => Promise<void>;
  /** What the screen shows, for the pictures a person reviews. */
  readonly screenshot: (name: string) => Promise<void>;
  /** Records a failure outside of a check, such as of a step that others need. */
  readonly fail: (error: unknown) => Promise<void>;
  /** Prints the result, ends the app and removes its data. */
  readonly finish: (what: string) => Promise<void>;
}

/** The app to check, and a folder for its data, from the arguments of a script. */
export function startSmokeRun(
  script: string,
  args: {
    readonly executable?: string | undefined;
    readonly app?: string | undefined;
    readonly "artifacts-dir"?: string | undefined;
  },
): SmokeRun {
  const { executable, app: appDirectory } = args;
  if (!executable || !appDirectory) {
    throw new Error(
      `Usage: ${script}.ts --executable <electron> --app <dir> [--artifacts-dir <dir>]`,
    );
  }
  const artifactsDir = NodePath.resolve(args["artifacts-dir"] ?? script);
  NodeFS.mkdirSync(artifactsDir, { recursive: true });
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-smoke-"));
  const t3Home = NodePath.join(home, "t3");
  NodeFS.mkdirSync(NodePath.join(t3Home, "userdata"), { recursive: true });
  NodeFS.copyFileSync(FIXTURE_DB, NodePath.join(t3Home, "userdata/statev2.sqlite"));
  const results: Array<{ readonly name: string; readonly error: string | null }> = [];
  let app: ElectronApplication | undefined;
  let main: Page | undefined;

  const screenshot = async (name: string) => {
    const png = await app?.evaluate(async ({ desktopCapturer, screen }) => {
      const { width, height } = screen.getPrimaryDisplay().size;
      const [source] = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width, height },
      });
      return source?.thumbnail.toPNG().toString("base64") ?? null;
    });
    if (png) NodeFS.writeFileSync(NodePath.join(artifactsDir, `${name}.png`), png, "base64");
  };
  const record = (name: string, error: string | null) => {
    results.push({ name, error });
    console.log(`${error === null ? "PASS" : "FAIL"} ${name}${error === null ? "" : `: ${error}`}`);
  };

  return {
    artifactsDir,
    t3Home,
    screenshot,
    launch: async () => {
      const launched = await _electron.launch({
        executablePath: executable,
        args: [NodePath.resolve(appDirectory), "--no-sandbox"],
        timeout: STEP_TIMEOUT_MS,
        env: {
          ...(process.env as Record<string, string>),
          XDG_CONFIG_HOME: NodePath.join(home, ".config"),
          XDG_DATA_HOME: NodePath.join(home, ".local/share"),
          T3CODE_HOME: t3Home,
          T3CODE_PORT: String(await freePort()),
          T3CODE_TELEMETRY_ENABLED: "false",
          T3CODE_DISABLE_AUTO_UPDATE: "true",
        },
      });
      app = launched;
      const window = await until(
        "the app's window",
        async () => launched.windows().find((page) => page.url().includes("://app/")),
        STEP_TIMEOUT_MS,
      );
      main = window;
      return { app: launched, window };
    },
    check: async (name, run) => {
      let error: string | null = null;
      try {
        await run();
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
        await screenshot(`failed-${results.length}`).catch(() => {});
      }
      record(name, error);
    },
    fail: async (error) => {
      record("the check itself", error instanceof Error ? error.message : String(error));
      console.error(error);
      await main?.screenshot({ path: NodePath.join(artifactsDir, "failure.png") }).catch(() => {});
    },
    finish: async (what) => {
      const failed = results.filter(({ error }) => error !== null);
      console.log(`${results.length - failed.length} of ${results.length} ${what} checks passed.`);
      if (failed.length > 0) process.exitCode = 1;
      const appProcess = app?.process();
      await Promise.race([app?.close().catch(() => {}), sleep(10_000)]);
      if (appProcess && appProcess.exitCode === null) appProcess.kill("SIGKILL");
      NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
