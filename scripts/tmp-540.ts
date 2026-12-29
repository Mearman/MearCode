// Temporary: launches through the server's real spawner on this system, in healthy and hanging folders.
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { Worker } from "node:worker_threads";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NonBlockingSpawner from "../apps/server/src/process/NonBlockingSpawner.ts";
import { check, endMounts, failures, hangs, makeMount, wait } from "./tmp-mounts.mjs";

const wrapped = NonBlockingSpawner.layer.pipe(Layer.provideMerge(NodeServices.layer));
const outcome = (command: ChildProcess.Command) =>
  ChildProcessSpawner.ChildProcessSpawner.use((spawner) => spawner.string(command)).pipe(
    Effect.match({ onSuccess: (output) => ({ output: output.trim() }) as Record<string, unknown>, onFailure: (error) => ({ reason: error.reason._tag, code: (error.reason.cause as { code?: string } | undefined)?.code, message: error.message }) }),
    Effect.catchDefect((defect) => Effect.succeed({ defect: String(defect) } as Record<string, unknown>)),
  );
const run = (command: ChildProcess.Command, layer: typeof wrapped = wrapped) => Effect.runPromise(outcome(command).pipe(Effect.provide(layer)));
const timed = async (command: ChildProcess.Command) => { const at = performance.now(); const result = await run(command); return { ...result, seconds: Math.round((performance.now() - at) / 100) / 10 }; };

const root = FS.realpathSync(FS.mkdtempSync(Path.join(OS.tmpdir(), "launch-")));
const spaced = Path.join(root, "with spaces & ünicode");
FS.mkdirSync(spaced);
FS.writeFileSync(Path.join(root, "file"), "");
const node = process.execPath;
const print = ["-p", "process.cwd()"];
const healthy: Record<string, ChildProcess.Command> = {
  "in a folder": ChildProcess.make(node, print, { cwd: root }),
  "in a folder with spaces": ChildProcess.make(node, print, { cwd: spaced }),
  "in a relative folder": ChildProcess.make(node, print, { cwd: "apps" }),
  "without a folder": ChildProcess.make(node, print),
  "a command on PATH": ChildProcess.make("git", ["--version"], { cwd: root }),
  "a shell command": ChildProcess.make("echo one && echo two", [], { cwd: spaced, shell: true }),
  "a pipeline": ChildProcess.make(node, ["-p", "'piped'"], { cwd: root }).pipe(ChildProcess.pipeTo(ChildProcess.make(node, ["-e", "process.stdin.pipe(process.stdout)"], { cwd: spaced }))),
  "a missing command": ChildProcess.make("no-such-command-here", [], { cwd: root }),
  "a missing folder": ChildProcess.make(node, print, { cwd: Path.join(root, "missing") }),
  "a file as the folder": ChildProcess.make(node, print, { cwd: Path.join(root, "file") }),
};
for (const [name, command] of Object.entries(healthy)) {
  const native = await run(command, NodeServices.layer as never);
  const ours = await run(command);
  check(`healthy: ${name} is as without the check`, JSON.stringify(native) === JSON.stringify(ours), JSON.stringify(native) === JSON.stringify(ours) ? ours : { native, ours });
}

const [one, two] = [await makeMount("one"), await makeMount("two")];
check("a launch on a live mount works", (await run(ChildProcess.make("git", ["--version"], { cwd: one.project }))).output !== undefined);
await wait(2500);
one.pause(); two.pause();
check("the mounts really hang", (await Promise.all([hangs(one.project), hangs(two.project)])).every(Boolean));
let gap = 0; let last = performance.now();
const beat = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; }, 20);
const watchdog = new Worker(new URL(`data:text/javascript,setTimeout(()=>{console.log("RESULT FAIL the process was blocked for a minute and more");process.kill(${process.pid},"SIGKILL")},90000)`));
void watchdog;
const first = await timed(ChildProcess.make(node, print, { cwd: one.project }));
check("a launch in a hanging folder fails after the deadline", first.code === "ETIMEDOUT" && first.seconds >= 9 && first.seconds < 15, first);
const again = await timed(ChildProcess.make(node, print, { cwd: one.project }));
check("the next one there fails at once", again.code === "ETIMEDOUT" && again.seconds < 1, again);
const other = await timed(ChildProcess.make("echo hi", [], { cwd: two.project, shell: true }));
check("a shell command in the other hanging folder fails too", other.code === "ETIMEDOUT" && other.seconds < 15, other);
const during = await timed(ChildProcess.make(node, print, { cwd: spaced }));
check("a launch in a healthy folder works meanwhile", during.output === spaced, during);
check("a file is read meanwhile", (await FS.promises.readFile(Path.join(root, "file"), "utf8")) === "");
clearInterval(beat);
check("the process never stopped answering", gap < 1000, { longestGapMs: Math.round(gap) });
one.resume(); two.resume();
let back: Record<string, unknown> = {};
for (let i = 0; i < 20 && back.output === undefined; i++) { await wait(1000); back = await timed(ChildProcess.make("git", ["--version"], { cwd: one.project })); }
check("launches there work once the mount answers", back.output !== undefined, back);
endMounts();
process.exit(failures() === 0 ? 0 : 1);
