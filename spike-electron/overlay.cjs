// A view covers the app's own page. Which ways are there for the app's menus and toasts to show over it?
const { WebContentsView, webContents } = require("electron");
const { sleep, record, limit, until, os, at, click, pixels, openApp, makePage, js, attempt, getOrigin, SLOT } = require("./lib.cjs");
module.exports = async () => {
  const app = await openApp(); const page = makePage(); app.contentView.addChildView(page); page.setBounds(SLOT); await page.webContents.loadURL(`${getOrigin()}/page.html`); await sleep(500);
  const over = [110, 150], bare = [300, 130], outside = [560, 300];
  await attempt("the app's own element is covered by the view", async () => {
    await js(app.webContents, `document.getElementById("over").style.display = "block"; null`); await sleep(400);
    const [a, b, c] = await pixels(app, [over, bare, outside], "covered"); record("the app's own element is covered by the view", a === "red" && b === "red" && c === "green", { over: a, bare: b, outside: c });
  });
  await attempt("hiding the view uncovers the app, whose picture of the page stands in", async () => {
    const image = await limit(page.webContents.capturePage(), 3000, "capture"); const jpeg = image.toJPEG(85); const size = image.getSize();
    await js(app.webContents, `{ const i = new Image(); i.id = "still"; i.style.cssText = "position:fixed;left:${SLOT.x}px;top:${SLOT.y}px;width:${SLOT.width}px;height:${SLOT.height}px"; i.src = "data:image/jpeg;base64,${jpeg.toString("base64")}"; document.body.append(i); } null`);
    await sleep(200); page.setVisible(false); await sleep(400);
    const [a, b] = await pixels(app, [over, bare], "still"); page.setVisible(true); await sleep(400); const [c] = await pixels(app, [bare], "back");
    await js(app.webContents, `document.getElementById("still").remove(); document.getElementById("over").style.display = "none"; null`);
    record("hiding the view uncovers the app, whose picture of the page stands in", a === "yellow" && b === "red" && c === "red", { over: a, still: b, back: c, bytes: jpeg.length, size });
  });
  await attempt("the app's page can be put above the view", async () => {
    let result; try { const view = new WebContentsView({ webContents: app.webContents }); app.contentView.addChildView(view); result = "allowed"; } catch (e) { result = String(e); }
    record("the app's page can be put above the view", result === "allowed", result);
  });
  let layer;
  await attempt("a small view drawn by the app's own code shows over the page", async () => {
    app.webContents.setWindowOpenHandler(() => ({ action: "allow", createWindow: (options) => { layer = new WebContentsView({ webContents: options.webContents, webPreferences: options.webPreferences }); layer.setBackgroundColor("#00000000"); app.contentView.addChildView(layer); layer.setBounds({ x: 100, y: 100, width: 200, height: 80 }); return layer.webContents; } }));
    await js(app.webContents, `{ window.layer = window.open("about:blank", "layer"); const d = layer.document; d.body.style.cssText = "margin:0;background:transparent"; const b = document.createElement("button"); b.id = "toast"; b.style.cssText = "position:fixed;left:0;top:0;width:100px;height:80px;background:#0000ff;border:0"; window.toastClicks = 0; b.addEventListener("click", () => { toastClicks++; }); const i = document.createElement("input"); i.id = "find"; i.style.cssText = "position:fixed;left:110px;top:20px;width:70px"; d.body.append(b, i); } null`, true);
    await until(() => layer, "layer view"); await sleep(600);
    const [button, clear, beside] = await pixels(app, [[150, 150], [295, 170], [350, 200]], "layer");
    record("a small view drawn by the app's own code shows over the page", button === "blue" && clear === "red" && beside === "red", { button, clear, beside });
  });
  await attempt("the small view takes presses and the page beside it still does", async () => {
    await js(page.webContents, "log.length = 0; null"); app.focus(); await sleep(300);
    await click(app, 140, 140); const clicks = await js(app.webContents, "toastClicks"); await click(app, SLOT.x + 230, SLOT.y + 170); const pageLog = await js(page.webContents, "log");
    record("the small view takes presses and the page beside it still does", clicks === 1 && pageLog.some((e) => e.t === "pointerdown" && e.target === "target"), { clicks, pageLog });
  });
  await attempt("the small view takes typing", async () => {
    await click(app, 245, 132); await os("type", "ab"); await sleep(300); const value = await js(app.webContents, `layer.document.getElementById("find").value`); const focused = webContents.getFocusedWebContents()?.id;
    record("the small view takes typing", value === "ab", { value, focused, layer: layer.webContents.id });
  });
  await attempt("script can move the keyboard into the small view and back to the page", async () => {
    await click(app, SLOT.x + 60, SLOT.y + 30); await js(app.webContents, `{ const f = layer.document.getElementById("find"); f.value = ""; f.focus(); } null`); await sleep(200);
    await os("type", "a"); await sleep(300); const withoutNative = await js(app.webContents, `layer.document.getElementById("find").value`);
    layer.webContents.focus(); await sleep(200); await os("type", "b"); await sleep(300); const withNative = await js(app.webContents, `layer.document.getElementById("find").value`);
    page.webContents.focus(); await sleep(200); await os("type", "a"); await sleep(300); const name = await js(page.webContents, `document.getElementById("name").value`);
    record("script can move the keyboard into the small view and back to the page", withNative.endsWith("b") && name.endsWith("a"), { withoutNative, withNative, name });
  });
  await attempt("a page added again goes above the small view", async () => {
    app.contentView.addChildView(page); await sleep(400); const [button] = await pixels(app, [[150, 150]], "order"); app.contentView.addChildView(layer); await sleep(400); const [again] = await pixels(app, [[150, 150]], "order");
    record("a page added again goes above the small view", button === "red" && again === "blue", { button, again });
  });
  await attempt("a press held in the app keeps its moves over the page", async () => {
    await js(app.webContents, `window.moves = []; addEventListener("pointermove", (e) => moves.push(e.clientX)); addEventListener("pointerup", (e) => moves.push("up" + e.clientX)); null`);
    const from = at(app, 20, 300), to = at(app, 300, 300); await os("drag", from.x, from.y, to.x, to.y); await sleep(300); const moves = await js(app.webContents, "moves");
    record("a press held in the app keeps its moves over the page", /^up(299|30[01])$/.test(String(moves.at(-1))), { count: moves.length, last: moves.at(-1) });
  });
};
