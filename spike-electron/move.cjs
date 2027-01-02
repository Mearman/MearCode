// A page that changes window must keep everything, and what is attached to it must keep working.
const { BrowserWindow, sleep, record, until, click, pixels, openApp, makePage, js, attempt, getOrigin, SLOT } = require("./lib.cjs");
module.exports = async () => {
  const main = await openApp({ x: 20, y: 60, width: 560, height: 420 }); const extras = [];
  main.webContents.setWindowOpenHandler(() => ({ action: "allow", overrideBrowserWindowOptions: { width: 560, height: 420 } })); main.webContents.on("did-create-window", (w) => extras.push(w));
  await js(main.webContents, `for (const n of ["one", "two"]) { const w = window.open("about:blank", n); w.document.body.style.cssText = "margin:0;background:#00ff00"; } null`, true); await until(() => extras.length === 2, "pop-outs");
  for (const w of extras) w.setAlwaysOnTop(true); extras[0].setBounds({ x: 460, y: 60, width: 560, height: 400 }); extras[1].setBounds({ x: 20, y: 300, width: 560, height: 400 }); await sleep(600);
  const page = makePage(); const wc = page.webContents; main.contentView.addChildView(page); page.setBounds(SLOT);
  await wc.loadURL(`${getOrigin()}/page.html?first`); await js(wc, `document.getElementById("name").value = "typed"; document.getElementById("name").focus(); document.getElementById("name").setSelectionRange(1, 3); scrollTo(0, 500); history.pushState({ n: 1 }, "", "?second"); null`); wc.debugger.attach("1.3"); await wc.debugger.sendCommand("Runtime.enable");
  let detached = null, destroyed = false, gone = false, heard = 0; wc.debugger.on("detach", (_e, why) => { detached = why; }); wc.debugger.on("message", (_e, m) => { if (m === "Runtime.consoleAPICalled") heard++; }); wc.on("destroyed", () => { destroyed = true; }); wc.on("render-process-gone", () => { gone = true; });
  const state = () => js(wc, `({ marker, name: document.getElementById("name").value, sel: [document.getElementById("name").selectionStart, document.getElementById("name").selectionEnd], active: document.activeElement.id, y: scrollY, length: history.length, state: history.state, url: location.search })`);
  const before = await state(); const id = wc.id;
  main.webContents.session.setDisplayMediaRequestHandler((_r, cb) => cb({ video: wc.mainFrame })); await js(main.webContents, "record()", true); await sleep(500);
  const moves = [[main, extras[0], "main to extra"], [extras[0], extras[1], "extra to extra"], [extras[1], main, "extra to main"]];
  for (const [from, to, label] of moves) await attempt(`page moved ${label}`, async () => {
    const frames = await js(main.webContents, "recording.frames"); const listened = heard;
    from.contentView.removeChildView(page); to.contentView.addChildView(page); page.setBounds(SLOT); to.focus(); await sleep(800);
    const after = await state(); const same = JSON.stringify(after) === JSON.stringify(before);
    await js(wc, `console.log("x"); null`); await sleep(100); const more = (await js(main.webContents, "recording.frames")) - frames; const [there, left] = await pixels(to, [[300, 130], [530, 380]], "moved");
    await js(wc, "log.length = 0; null"); await click(to, SLOT.x + 230, SLOT.y + 170); const hit = (await js(wc, "log")).find((e) => e.t === "pointerdown");
    await js(wc, `document.getElementById("name").focus(); document.getElementById("name").setSelectionRange(1, 3); null`);
    const owner = BrowserWindow.fromWebContents(wc)?.id, ownerApi = wc.getOwnerBrowserWindow?.()?.id;
    record(`page moved ${label}`, same && wc.id === id && !detached && !destroyed && !gone && heard > listened && more > 2 && there === "red" && left === "green" && hit?.target === "target" && owner === to.id, { same, after: same ? undefined : after, before: same ? undefined : before, detached, heard: heard - listened, recorded: more, there, left, hit: hit?.target, owner, ownerApi, want: to.id });
  });
  await attempt("the recording ran through the moves", async () => { const r = await js(main.webContents, "recording.stop(), ({ ended: recording.ended, frames: recording.frames, sizes: [...recording.sizes] })"); record("the recording ran through the moves", !r.ended, r); });
  await attempt("find keeps its place over a move", async () => {
    const found = []; wc.on("found-in-page", (_e, r) => found.push([r.activeMatchOrdinal, r.matches, r.finalUpdate])); wc.findInPage("needle"); await sleep(500); main.contentView.removeChildView(page); extras[0].contentView.addChildView(page); page.setBounds(SLOT); await sleep(400); wc.findInPage("needle", { findNext: false, forward: true }); await sleep(500);
    record("find keeps its place over a move", found.some(([o, n]) => o === 2 && n === 2), found); wc.stopFindInPage("clearSelection");
  });
  await attempt("history goes back after a move", async () => { wc.navigationHistory.goBack(); await sleep(500); const s = await state(); record("history goes back after a move", s.url === "?first" && s.marker === before.marker, s); });
  await attempt("a page outlives the window it was taken out of", async () => { extras[0].contentView.removeChildView(page); extras[0].destroy(); await sleep(500); record("a page outlives the window it was taken out of", !wc.isDestroyed() && (await js(wc, "marker")) === before.marker); });
  await attempt("a page outlives the window destroyed under it", async () => { extras[1].contentView.addChildView(page); await sleep(300); extras[1].destroy(); await sleep(500); const alive = !wc.isDestroyed(); main.contentView.addChildView(page); page.setBounds(SLOT); await sleep(500); const [shown] = await pixels(main, [[300, 130]], "destroyed"); record("a page outlives the window destroyed under it", alive && shown === "red" && (await js(wc, "marker")) === before.marker, { alive, shown }); });
  await attempt("the app's page reloading leaves the view", async () => { main.webContents.reload(); await sleep(1000); record("the app's page reloading leaves the view", !wc.isDestroyed()); wc.close(); await sleep(300); record("close ends the page", wc.isDestroyed()); });
};
