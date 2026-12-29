// Temporary: unpacks a built CLI archive or desktop app and runs tmp-316.mjs on its server.
import * as CP from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
const [kind, artifact] = process.argv.slice(2);
const system = process.platform;
const out = Path.resolve("unpacked");
FS.mkdirSync(out);
const files = FS.readdirSync(artifact).map((name) => Path.resolve(artifact, name));
const pick = (pattern) => { const found = files.find((file) => pattern.test(file)); if (!found) throw new Error(`nothing like ${pattern} in ${files}`); return found; };
const run = (command, args, options) => CP.execFileSync(command, args, { stdio: "inherit", ...options });
const tar = system === "win32" ? "C:\\Windows\\System32\\tar.exe" : "tar";
const largest = (directory, pattern = /./) => FS.readdirSync(directory).map((name) => Path.join(directory, name)).filter((file) => FS.statSync(file).isFile() && pattern.test(file)).toSorted((l, r) => FS.statSync(r).size - FS.statSync(l).size)[0];
let program; let environment = {};
if (kind === "cli") {
  run(tar, ["-xf", pick(/\.(tar\.gz|zip)$/), "-C", out]);
  const directory = FS.readdirSync(out).includes(system === "win32" ? "t3.exe" : "t3") ? out : Path.join(out, FS.readdirSync(out)[0]);
  program = [Path.join(directory, system === "win32" ? "t3.exe" : "t3")];
} else {
  environment = { ELECTRON_RUN_AS_NODE: "1" };
  let executable; let resources;
  if (system === "linux") {
    const image = pick(/\.AppImage$/); FS.chmodSync(image, 0o755);
    run(image, ["--appimage-extract"], { cwd: out, stdio: "ignore" });
    executable = largest(Path.join(out, "squashfs-root")); resources = Path.join(out, "squashfs-root/resources");
  } else if (system === "darwin") {
    run("hdiutil", ["attach", "-nobrowse", "-mountpoint", "/tmp/dmg", pick(/\.dmg$/)]);
    const app = FS.readdirSync("/tmp/dmg").find((name) => name.endsWith(".app"));
    run("cp", ["-R", `/tmp/dmg/${app}`, out]); run("hdiutil", ["detach", "/tmp/dmg"]);
    executable = largest(Path.join(out, app, "Contents/MacOS")); resources = Path.join(out, app, "Contents/Resources");
  } else {
    run(tar, ["-xf", pick(/unpacked\.tar$/), "-C", out]);
    const directory = Path.join(out, FS.readdirSync(out)[0]);
    executable = largest(directory, /\.exe$/); resources = Path.join(directory, "resources");
  }
  program = [executable, Path.join(resources, system === "win32" ? "server.asar" : "app.asar", "apps/server/dist/bin.mjs")];
}
console.log("server:", program.map((part) => Path.relative(out, part)));
const ended = CP.spawnSync(process.execPath, ["scripts/tmp-316.mjs"], { stdio: "inherit", env: { ...process.env, PROGRAM: JSON.stringify(program), PROGRAM_ENV: JSON.stringify(environment) } });
process.exit(ended.status ?? 1);
