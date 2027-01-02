const { app, BrowserWindow, WebContentsView, View, screen, nativeImage } = require("electron");
const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
const { spawn } = require("node:child_process");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const record = (name, pass, detail) => { results[name] = pass; console.log(`${pass === null ? "INFO" : pass ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail ?? "")}`); };
const limit = (promise, ms, what) => Promise.race([promise, sleep(ms).then(() => { throw new Error(`no answer: ${what}`); })]);
async function until(read, what, tries = 50) { for (let i = 0; i < tries; i++) { const v = await read(); if (v) return v; await sleep(100); } throw new Error(`timed out: ${what}`); }
function os(...args) {
  const mac = process.platform === "darwin", shot = args[0] === "shot";
  const [command, ...rest] = process.platform === "linux" ? ["bash", "input.sh"] : mac ? (shot ? ["/usr/sbin/screencapture", "-x", args[1]] : ["./input"]) : ["powershell", "-ExecutionPolicy", "Bypass", "-File", "input.ps1"];
  const all = mac && shot ? rest : [...rest, ...args.map(String)];
  return new Promise((resolve, reject) => { const c = spawn(command, all, { cwd: __dirname, stdio: "inherit", windowsHide: true }); c.on("error", reject); c.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${args[0]} exit ${code}`)))); });
}
const physical = (p) => (process.platform === "win32" ? screen.dipToScreenPoint(p) : p);
const at = (win, x, y) => { const b = win.getContentBounds(); return physical({ x: b.x + x, y: b.y + y }); };
const click = async (win, x, y) => { const p = at(win, x, y); await os("click", p.x, p.y); await sleep(250); };
let shots = 0;
/** Reads what the screen shows, which is the only proof of stacking between native views. */
async function pixels(win, points, name = "shot") {
  const file = `${name}-${++shots}.png`; await os("shot", file); const image = nativeImage.createFromPath(path.join(__dirname, file));
  const size = image.getSize(), display = screen.getPrimaryDisplay().bounds, scale = size.width / display.width, bitmap = image.toBitmap();
  return points.map(([x, y]) => { const b = win.getContentBounds(); const px = Math.round((b.x + x) * scale), py = Math.round((b.y + y) * scale), i = (py * size.width + px) * 4; return colour(bitmap[i + 2], bitmap[i + 1], bitmap[i]); });
}
function colour(r, g, b) { const hi = (v) => v > 150, lo = (v) => v < 110; return hi(r) && lo(g) && lo(b) ? "red" : lo(r) && hi(g) && lo(b) ? "green" : hi(r) && hi(g) && lo(b) ? "yellow" : lo(r) && lo(g) && hi(b) ? "blue" : lo(r) && hi(g) && hi(b) ? "cyan" : `${r},${g},${b}`; }
let origin;
async function serve() {
  const server = http.createServer((q, r) => { const file = path.join(__dirname, path.basename(new URL(q.url, "http://x").pathname)); r.setHeader("content-type", "text/html"); fs.createReadStream(file).on("error", () => { r.statusCode = 404; r.end(); }).pipe(r); }).listen(0, "localhost");
  await new Promise((r) => server.once("listening", r)); origin = `http://localhost:${server.address().port}`; return origin;
}
async function openApp(options = {}) {
  const win = new BrowserWindow({ x: 60, y: 80, width: 640, height: 480, ...options, webPreferences: { webviewTag: true, backgroundThrottling: false, disableHtmlFullscreenWindowResize: true } });
  win.webContents.on("console-message", (e) => console.log(`[app] ${e.message}`)); win.setAlwaysOnTop(true); await win.loadURL(`${origin}/app.html`); await sleep(1200); return win;
}
const PAGE_PREFERENCES = { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "persist:probe", focusOnNavigation: false, disableHtmlFullscreenWindowResize: true };
const makePage = (extra = {}) => new WebContentsView({ webPreferences: { ...PAGE_PREFERENCES, ...extra } });
const js = (wc, code, gesture) => limit(wc.executeJavaScript(code, gesture), 4000, code.slice(0, 40));
const attempt = async (name, run) => { try { await run(); } catch (e) { record(name, false, String(e)); } };
module.exports = { app, BrowserWindow, WebContentsView, View, screen, sleep, results, record, limit, until, os, at, click, pixels, serve, openApp, makePage, js, attempt, getOrigin: () => origin, SLOT: { x: 40, y: 60, width: 400, height: 300 } };
