// The app scales, clips and rounds its <webview> with CSS. A view has to get the same from its bounds.
const { View, sleep, record, limit, click, pixels, openApp, makePage, js, attempt, getOrigin, SLOT } = require("./lib.cjs");
const SIZE = "({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, screen: screen.width })";
module.exports = async () => {
  const app = await openApp(); const page = makePage({ zoomMode: "isolated" }); app.contentView.addChildView(page); page.setBounds(SLOT); await page.webContents.loadURL(`${getOrigin()}/page.html`); await sleep(500);
  const wc = page.webContents; const base = await js(wc, SIZE); record("unscaled size", base.w === 400 && base.h === 300, base);
  const press = async (x, y) => { await js(wc, "log.length = 0; null"); await click(app, x, y); return (await js(wc, "log")).find((e) => e.t === "pointerdown"); };
  await attempt("device emulation scales a larger page into the slot", async () => {
    wc.enableDeviceEmulation({ screenPosition: "desktop", screenSize: { width: 0, height: 0 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, viewSize: { width: 800, height: 600 }, scale: 0.5 }); await sleep(400);
    const size = await js(wc, SIZE); const hit = await press(SLOT.x + 115, SLOT.y + 85); const shot = (await limit(wc.capturePage(), 3000, "capture")).getSize();
    record("device emulation scales a larger page into the slot", size.w === 800 && size.h === 600 && hit?.target === "target", { size, hit, shot });
  });
  await attempt("device emulation survives a navigation and the debugger", async () => {
    await wc.loadURL(`${getOrigin()}/page.html?2`); await sleep(400); const after = await js(wc, SIZE); wc.debugger.attach("1.3"); await sleep(300); const debug = await js(wc, SIZE);
    await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }); const media = await js(wc, SIZE);
    record("device emulation survives a navigation and the debugger", after.w === 800 && debug.w === 800 && media.w === 800, { after, debug, media });
    wc.enableDeviceEmulation({ screenPosition: "desktop", screenSize: { width: 0, height: 0 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, viewSize: { width: 800, height: 600 }, scale: 0.5 }); await sleep(300);
    const shot = await limit(wc.debugger.sendCommand("Page.captureScreenshot", { format: "png" }), 3000, "cdp"); record("a debugger screenshot of a scaled page", null, require("electron").nativeImage.createFromBuffer(Buffer.from(shot.data, "base64")).getSize());
    wc.disableDeviceEmulation(); await sleep(300); const off = await js(wc, SIZE); record("device emulation can be turned off", off.w === 400, off);
  });
  await attempt("the debugger's metrics override scales too", async () => {
    await wc.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 800, height: 600, deviceScaleFactor: 0, mobile: false, scale: 0.5, dontSetVisibleSize: true }); await sleep(400);
    const size = await js(wc, SIZE); const hit = await press(SLOT.x + 115, SLOT.y + 85); await wc.debugger.sendCommand("Emulation.clearDeviceMetricsOverride"); await sleep(200);
    record("the debugger's metrics override scales too", size.w === 800 && hit?.target === "target", { size, hit });
  });
  await attempt("zoom scales too", async () => {
    wc.setZoomFactor(0.5); await sleep(400); const size = await js(wc, SIZE); const hit = await press(SLOT.x + 115, SLOT.y + 85); const shot = (await limit(wc.capturePage(), 3000, "capture")).getSize(); wc.setZoomFactor(1); await sleep(200);
    record("zoom scales too", size.w === 800 && hit?.target === "target", { size, hit, shot });
  });
  await attempt("corners are rounded", async () => {
    page.setBorderRadius(30); await sleep(400); const [corner, middle] = await pixels(app, [[SLOT.x + 3, SLOT.y + 3], [300, 130]], "round"); page.setBorderRadius(0); record("corners are rounded", corner === "green" && middle === "red", { corner, middle });
  });
  await attempt("a parent view clips the page", async () => {
    app.contentView.removeChildView(page); const clip = new View(); app.contentView.addChildView(clip); clip.setBounds({ x: 100, y: 100, width: 200, height: 150 }); clip.addChildView(page); page.setBounds({ x: -50, y: -40, width: 400, height: 300 }); await sleep(500);
    const [left, inside, right, below] = await pixels(app, [[80, 150], [200, 150], [320, 150], [200, 270]], "clip"); const size = await js(wc, SIZE); const hit = await press(100 - 50 + 230, 100 - 40 + 170);
    record("a parent view clips the page", left === "green" && inside === "red" && right === "green" && below === "green" && size.w === 400 && hit?.target === "target", { left, inside, right, below, size, hit });
    clip.setBorderRadius(30); await sleep(300); const [corner] = await pixels(app, [[103, 103]], "clip-round"); record("a parent view rounds the page it clips", corner === "green", { corner });
    clip.removeChildView(page); app.contentView.removeChildView(clip); app.contentView.addChildView(page); page.setBounds(SLOT);
  });
  await attempt("page fullscreen stays inside the view", async () => {
    const heard = []; app.on("enter-full-screen", () => heard.push("window")); wc.on("enter-html-full-screen", () => heard.push("html"));
    const state = await js(wc, `document.getElementById("target").requestFullscreen().then(() => new Promise((r) => setTimeout(() => r({ w: innerWidth, h: innerHeight, el: document.fullscreenElement?.id }), 700)), (e) => String(e))`, true);
    const window = app.isFullScreen(); await sleep(300); const [o] = await pixels(app, [[560, 300]], "fullscreen"); const size = page.getBounds(); await js(wc, "document.exitFullscreen().catch(String).then(() => null)"); await sleep(800);
    record("page fullscreen stays inside the view", state.el === "target" && !window && o === "green", { state, window, outside: o, size, heard });
  });
};
