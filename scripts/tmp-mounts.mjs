// Temporary: folders on a real mount whose server can be paused. NFS on Linux and macOS, WinFsp on Windows.
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const within = (promise, ms) => Promise.race([promise, wait(ms).then(() => undefined)]);
const rclone = process.env.RCLONE ?? "rclone";
const made = [];
const windowsProcess = (pid, call) => {
  const script = `$ProgressPreference='SilentlyContinue'; Add-Type -Name N -Namespace T -MemberDefinition '[DllImport("ntdll.dll")] public static extern int ${call}(IntPtr h);'; $p = Get-Process -Id ${pid}; exit [T.N]::${call}($p.Handle)`;
  CP.execFileSync("powershell", ["-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { stdio: "inherit" });
};
let port = 21490;
/** A mount named `name` holding `project/{notes.md,api/.git}`. */
export const makeMount = async (name, nested = 0) => {
  const root = FS.realpathSync(FS.mkdtempSync(Path.join(OS.tmpdir(), `mount-${name}-`)));
  const source = Path.join(root, "source");
  for (const repository of ["api", ...Array.from({ length: nested }, (_, i) => `packages${i}/lib`)]) FS.mkdirSync(Path.join(source, "project", repository, ".git"), { recursive: true });
  FS.writeFileSync(Path.join(source, "project", "notes.md"), `notes of ${name}\n`);
  const used = port++;
  let dir;
  let child;
  if (process.platform === "win32") {
    dir = `${"PQRS"[made.length]}:\\`;
    child = CP.spawn(rclone, ["mount", source, dir.slice(0, 2), "--attr-timeout", "0s", "--dir-cache-time", "1s", "-o", "FileInfoTimeout=0"], { stdio: "inherit" });
  } else {
    dir = Path.join(root, "mount");
    FS.mkdirSync(dir);
    child = CP.spawn(rclone, ["serve", "nfs", source, "--addr", `127.0.0.1:${used}`, "--dir-cache-time", "1s"], { stdio: "inherit" });
    await wait(4000);
    const options = process.platform === "darwin" ? "tcp,vers=3,nolocks,hard,noac,nonegnamecache" : "tcp,vers=3,nolock,hard,noac,lookupcache=none";
    CP.execFileSync("sudo", ["mount", "-t", "nfs", "-o", `port=${used},mountport=${used},${options}`, "127.0.0.1:/", dir], { stdio: "inherit" });
  }
  const project = Path.join(dir, "project");
  for (let i = 0; i < 60 && !FS.existsSync(project); i++) await wait(500);
  if (FS.readFileSync(Path.join(project, "notes.md"), "utf8") !== `notes of ${name}\n`) throw new Error(`${name} is not mounted`);
  const mount = {
    project, port: used, source: Path.join(source, "project"),
    pause: () => process.platform === "win32" ? windowsProcess(child.pid, "NtSuspendProcess") : child.kill("SIGSTOP"),
    resume: () => process.platform === "win32" ? windowsProcess(child.pid, "NtResumeProcess") : child.kill("SIGCONT"),
    end: () => { if (process.platform !== "win32") CP.spawnSync("sudo", ["umount", ...(process.platform === "linux" ? ["-l"] : ["-f"]), dir], { timeout: 20_000 }); child.kill("SIGKILL"); },
  };
  made.push(mount);
  return mount;
};
export const endMounts = () => { for (const mount of made.toReversed()) { try { mount.resume(); mount.end(); } catch (error) { console.log("cleanup", String(error)); } } };
/** Whether a look at `path` really hangs, asked in a process of its own. */
export const hangs = async (path) => {
  const child = CP.spawn(process.execPath, ["-e", `require("fs").statSync(${JSON.stringify(path)})`], { stdio: "ignore", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
  const ended = await within(new Promise((resolve) => child.on("exit", () => resolve(true))), 5000);
  child.kill("SIGKILL"); child.unref();
  return ended === undefined;
};
const failed = [];
export const check = (name, passed, detail) => { console.log(`RESULT ${passed ? "pass" : "FAIL"} ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail)?.slice(0, 500)}`}`); if (!passed) failed.push(name); };
export const failures = () => failed.length;
