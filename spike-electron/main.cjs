const L = require("./lib.cjs"); const { app } = L;
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  await L.serve(); console.log("running", process.platform, process.versions.electron, JSON.stringify(L.screen.getPrimaryDisplay().bounds), L.screen.getPrimaryDisplay().scaleFactor);
  await require(`./${process.env.SECTION.startsWith("park") ? "park" : process.env.SECTION}.cjs`)();
  console.log("RESULTS " + JSON.stringify({ platform: process.platform, section: process.env.SECTION, ...L.results })); app.exit(0);
}).catch((e) => { console.error(e); app.exit(2); });
setTimeout(() => { console.error("gave up"); app.exit(3); }, 420000);
