// Which ways of putting a page out of sight still let every capture the app uses see it change?
const { BrowserWindow, View, sleep, record, limit, until, openApp, makePage, js, attempt, getOrigin, SLOT } = require("./lib.cjs");
const tell = (e) => String(e.message ?? e).slice(0, 60);
async function measure(app, wc) {
  const out = {};
  wc.setBackgroundThrottling(false);
  try { const a = await js(wc, "rafs"); await sleep(700); out.raf = (await js(wc, "rafs")) - a; } catch (e) { out.raf = tell(e); }
  try { const a = await limit(wc.capturePage(), 2500, "capture"); await sleep(150); const b = await limit(wc.capturePage(), 2500, "capture"); out.capture = a.isEmpty() ? "empty" : Buffer.compare(a.toBitmap(), b.toBitmap()) !== 0 ? `changes ${b.getSize().width}x${b.getSize().height}` : "same"; } catch (e) { out.capture = tell(e); }
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    const shot = () => limit(wc.debugger.sendCommand("Page.captureScreenshot", { format: "png" }), 2500, "cdp shot"); const a = await shot(); await sleep(150); out.cdpShot = (await shot()).data !== a.data ? "changes" : "same";
  } catch (e) { out.cdpShot = tell(e); }
  try {
    let frames = 0; const seen = new Set(); const onMessage = (_e, method, p) => { if (method !== "Page.screencastFrame") return; frames++; seen.add(p.data); void wc.debugger.sendCommand("Page.screencastFrameAck", { sessionId: p.sessionId }); };
    wc.debugger.on("message", onMessage); await wc.debugger.sendCommand("Page.startScreencast", { format: "jpeg", everyNthFrame: 1 }); await sleep(1000); await wc.debugger.sendCommand("Page.stopScreencast"); wc.debugger.off("message", onMessage); out.cast = `${frames}/${seen.size}`;
  } catch (e) { out.cast = tell(e); }
  try {
    app.webContents.session.setDisplayMediaRequestHandler((_r, cb) => cb({ video: wc.mainFrame })); await js(app.webContents, "record()", true); await sleep(1000);
    const r = await js(app.webContents, "recording.stop(), { frames: recording.frames, sizes: [...recording.sizes] }"); out.media = `${r.frames} ${r.sizes}`;
  } catch (e) { out.media = tell(e); }
  return out;
}
const ok = (m) => String(m.capture).startsWith("changes") && m.cdpShot === "changes" && Number(String(m.cast).split("/")[1]) > 3 && Number.parseInt(m.media) > 3;
module.exports = async () => {
  const app = await openApp(); const kind = process.env.SECTION;
  const spare = new BrowserWindow({ show: false, width: 500, height: 400 });
  const box = (w, h) => { const v = new View(); app.contentView.addChildView(v); v.setBounds({ x: 0, y: 0, width: w, height: h }); return v; };
  const states = {
    shown: (p) => { app.contentView.addChildView(p); p.setBounds(SLOT); },
    "setVisible(false)": (p) => { app.contentView.addChildView(p); p.setBounds(SLOT); p.setVisible(false); },
    "beside the window": (p) => { app.contentView.addChildView(p); p.setBounds({ ...SLOT, x: -5000 }); },
    "clipped to 1x1": (p) => { box(1, 1).addChildView(p); p.setBounds({ ...SLOT, x: 0, y: 0 }); },
    "one pixel inside the corner": (p) => { app.contentView.addChildView(p); const b = app.getContentBounds(); p.setBounds({ ...SLOT, x: b.width - 1, y: b.height - 1 }); },
    "in an unshown window": (p) => { spare.contentView.addChildView(p); p.setBounds({ ...SLOT, x: 0, y: 0 }); },
    "in no window": (p) => { p.setBounds(SLOT); },
  };
  const conditions = { normal: () => {}, covered: () => { const c = new BrowserWindow({ x: 0, y: 0, width: 1000, height: 700, backgroundColor: "#333" }); app.setAlwaysOnTop(false); c.setAlwaysOnTop(true); return () => c.destroy(); }, minimized: () => { app.minimize(); return () => app.restore(); }, hidden: () => { app.hide(); return () => app.show(); } };
  const inCondition = async (condition, run) => { const undo = conditions[condition](); await sleep(900); try { await run(); } finally { undo?.(); await sleep(500); } };
  if (kind === "park-view") {
    for (const [name, place] of Object.entries(states)) for (const first of ["never shown", "shown first"]) {
      if (name === "shown" && first === "shown first") continue;
      await attempt(`${name}, ${first}`, async () => {
        const page = makePage();
        if (first === "shown first") { states.shown(page); await page.webContents.loadURL(`${getOrigin()}/page.html`); await sleep(400); app.contentView.removeChildView(page); place(page); }
        else { place(page); await limit(page.webContents.loadURL(`${getOrigin()}/page.html`), 5000, "load"); }
        await sleep(300); const m = await measure(app, page.webContents); record(`${name}, ${first}`, ok(m), m); page.webContents.close(); await sleep(100);
      });
    }
    for (const condition of ["covered", "minimized", "hidden"]) for (const name of ["shown", "setVisible(false)", "clipped to 1x1", "in an unshown window"]) await attempt(`${name}, app ${condition}`, async () => {
      const page = makePage(); states[name](page); await page.webContents.loadURL(`${getOrigin()}/page.html`); await sleep(300);
      await inCondition(condition, async () => { const m = await measure(app, page.webContents); record(`${name}, app ${condition}`, ok(m), m); }); page.webContents.close();
    });
    return;
  }
  // Today's host, for comparison: parked guests draw at opacity 0.01 behind the app, or not at all.
  const styles = { shown: "", parked: "left:0;top:0;z-index:-1;opacity:0.01;pointer-events:none", suspended: "left:-100000px;top:-100000px;visibility:hidden" };
  for (const [name, style] of Object.entries(styles)) for (const condition of name === "suspended" ? ["normal"] : Object.keys(conditions)) await attempt(`webview ${name}, app ${condition}`, async () => {
    const attached = new Promise((r) => app.webContents.once("did-attach-webview", (_e, wc) => r(wc)));
    await js(app.webContents, `{ document.querySelector("webview")?.remove(); const w = document.createElement("webview"); w.src = "${getOrigin()}/page.html"; w.style.cssText = ${JSON.stringify(style)}; document.body.append(w); } null`);
    const wc = await limit(attached, 5000, "attach"); await until(() => !wc.isLoading(), "guest load"); await sleep(600);
    await inCondition(condition, async () => { const m = await measure(app, wc); record(`webview ${name}, app ${condition}`, ok(m), m); });
  });
};
