const { app, BrowserWindow, screen, webContents } = require("electron");
const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
const { spawn } = require("node:child_process");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const record = (name, pass, detail) => { results[name] = pass; console.log(`${pass ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail ?? "")}`); };
async function until(read, what) {
  for (let i = 0; i < 50; i++) { const v = await read(); if (v) return v; await sleep(100); }
  throw new Error(`timed out: ${what}`);
}
// The pointer runs in its own process: a native drag can block this one until it ends.
function drag(from, to) {
  const [command, ...args] = process.platform === "linux" ? ["bash", "drag.sh"] : process.platform === "darwin" ? ["./drag"] : ["powershell", "-ExecutionPolicy", "Bypass", "-File", "drag.ps1"];
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args, from.x, from.y, to.x, to.y].map(String), { cwd: __dirname, stdio: "inherit" });
    child.on("error", reject); child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`pointer exit ${code}`))));
  });
}
const physical = (p) => (process.platform === "win32" ? screen.dipToScreenPoint(p) : p);
function onScreen(win, point) { const b = win.getContentBounds(); return physical({ x: b.x + point.x, y: b.y + point.y }); }
async function open(origin, name, tabs, x, y) {
  const win = new BrowserWindow({ x, y, width: 420, height: 320, title: name, webPreferences: { webviewTag: true, backgroundThrottling: false } });
  win.setAlwaysOnTop(true); // The runner's own windows can cover a drop target.
  win.webContents.setWindowOpenHandler(() => ({ action: "allow" }));
  win.webContents.on("console-message", (e) => console.log(`[${name}] ${e.message}`));
  await win.loadURL(`${origin}/index.html?window=${name}&tabs=${tabs.join(",")}`);
  await until(() => win.webContents.executeJavaScript(`document.querySelectorAll("[data-tab-id]").length === ${tabs.length}`), `${name} drawn`);
  return win;
}
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  const server = http.createServer((q, r) => {
    const file = path.join(__dirname, "dist", path.basename(new URL(q.url, "http://x").pathname));
    r.setHeader("content-type", file.endsWith(".js") ? "text/javascript" : "text/html"); fs.createReadStream(file).on("error", () => { r.statusCode = 404; r.end(); }).pipe(r);
  }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  console.log("display", process.platform, process.versions.electron, JSON.stringify(screen.getPrimaryDisplay().bounds), screen.getPrimaryDisplay().scaleFactor);
  const attempt = async (name, run) => { try { await run(); } catch (e) { record(name, false, String(e)); } };
  const js = (win, code) => win.webContents.executeJavaScript(code);

  // A webview inside the moved element, then one in a fixed layer that the slot only positions, as the app's browser does.
  for (const [label, page, survives] of [["webview inside a tab is recreated by a split", "split", false], ["webview in a fixed layer survives a split", "layer", true]]) {
    await attempt(label, async () => {
      const win = await open(origin, page, ["web", "stay"], 40, 60);
      const guest = await until(() => webContents.getAllWebContents().find((c) => c.getType() === "webview" && !c.isLoading()), "guest");
      await guest.executeJavaScript("window.marker = 42"); const before = guest.id;
      await js(win, `spike.split("web"); null`); await sleep(1500);
      const after = webContents.getAllWebContents().filter((c) => c.getType() === "webview");
      const marker = after.length === 1 ? await after[0].executeJavaScript("window.marker ?? null") : null;
      const split = await js(win, `document.querySelectorAll("[data-tab-panels]").length`);
      record(label, split === 2 && (after.length === 1 && after[0].id === before && marker === 42) === survives, { before, after: after.map((c) => c.id), marker, split });
      win.destroy();
    });
  }

  let main, extras = {};
  await attempt("pop-outs open", async () => {
    main = await open(origin, "main", ["a", "keep"], 40, 60);
    main.webContents.on("did-create-window", (w, { frameName }) => { extras[frameName.split(":")[1]] = w; });
    await js(main, `spike.popOut("extra", ["b"], 520, 60); spike.popOut("third", ["c"], 40, 430); null`);
    await until(() => extras.extra && extras.third, "pop-outs");
    for (const w of Object.values(extras)) w.setAlwaysOnTop(true);
    extras.extra.setPosition(520, 60); extras.third.setPosition(40, 430); await sleep(800);
    await js(main, `spike.touch("a"); null`);
    record("pop-outs open", true);
  });
  const winOf = (id) => (id === "main" ? main : extras[id]);
  async function move(label, tabId, from, to) {
    await attempt(label, async () => {
      const before = await js(main, "spike.state()");
      winOf(from).focus(); await sleep(300);
      const source = await js(main, `spike.points("${from}", "${tabId}").tab`), target = (await js(main, `spike.points("${to}")`)).panels;
      await drag(onScreen(winOf(from), source), onScreen(winOf(to), target)); await sleep(700);
      const s = await js(main, "spike.state()"), t = s.tabs[tabId];
      const moved = s.windows[to].includes(tabId) && !s.windows[from].includes(tabId) && t.where === to;
      const kept = t.mount === before.tabs[tabId].mount && t.clicks === "1" && t.text === "unsent";
      record(label, moved && kept && s.log.unmounts.length === 0, { moved, kept, windows: s.windows, tab: t, unmounts: s.log.unmounts });
    });
  }
  await move("OS drag main to extra keeps state", "a", "main", "extra");
  await move("OS drag extra to extra keeps state", "a", "extra", "third");
  await move("OS drag extra to main keeps state", "a", "third", "main");
  await attempt("OS drag outside every window reports a tear-off", async () => {
    const source = await js(main, `spike.points("main", "a").tab`);
    main.focus(); await sleep(300);
    await drag(onScreen(main, source), physical({ x: 700, y: 560 })); await sleep(900);
    const s = await js(main, "spike.state()"); record("OS drag outside every window reports a tear-off", s.log.tornOff.length === 1, s.log);
  });
  for (const w of BrowserWindow.getAllWindows()) w.destroy();

  await attempt("separate windows open", async () => {
    const one = await open(origin, "one", ["x", "x2"], 40, 60), two = await open(origin, "two", ["y", "y2"], 520, 60);
    await sleep(500); record("separate windows open", true);
    for (const [from, to, f, t, id] of [[one, two, "one", "two", "x"], [two, one, "two", "one", "y"]]) {
      const label = `OS drag between separate windows ${f} to ${t}`;
      await attempt(label, async () => {
        from.focus(); await sleep(300);
        const source = await js(from, `spike.points("${f}", "${id}").tab`), target = (await js(to, `spike.points("${t}")`)).panels;
        await drag(onScreen(from, source), onScreen(to, target)); await sleep(900);
        const a = (await js(from, "spike.state()")).windows[f], b = (await js(to, "spike.state()")).windows[t];
        record(label, !a.includes(id) && b.includes(id), { from: a, to: b });
      });
    }
  });
  console.log("RESULTS " + JSON.stringify({ platform: process.platform, ...results }));
  app.exit(Object.values(results).every(Boolean) ? 0 : 1);
}).catch((e) => { console.error(e); app.exit(2); });
setTimeout(() => { console.error("gave up"); app.exit(3); }, 170000);
