// Renders the showcase video in Electron (the browser's own copy): loads compose.html in a hidden
// window and runs encode.js there. A local tool page, so it gets Node to read the shots and write files.
//   npm run render                      the video → out/ghost-prime-showcase.mp4
//   npm run render -- --stills 3,12.5   still frames to check → out/still-*.png
//   npm run render -- --seconds 10      only the first 10 seconds (quick look)
//   npm run render -- --comp hack       the hackathon cut (compose-hack.html: scenes-hack.js, shots-hack/)
const { app, BrowserWindow } = require("electron");
const path = require("path");

app.commandLine.appendSwitch("force-device-scale-factor", "1");
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const opts = {};
if (arg("--stills")) opts.stills = arg("--stills").split(",").map(Number);
const comp = arg("--comp");
if (comp && !/^[a-z0-9-]+$/.test(comp)) throw new Error(`--comp: ${comp}?`);
opts.name = comp ? `ghost-prime-${comp}.mp4` : "ghost-prime-showcase.mp4";
if (arg("--seconds")) { opts.duration = Number(arg("--seconds")); opts.name = `preview${comp ? `-${comp}` : ""}.mp4`; }

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1920, height: 1080, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
  win.webContents.on("console-message", (e) => console.log(`[page] ${e.message ?? e}`));
  await win.loadFile(path.join(__dirname, comp ? `compose-${comp}.html` : "compose.html"));
  try {
    console.log(await win.webContents.executeJavaScript(`run(${JSON.stringify(opts)})`));
  } catch (e) {
    console.error("render failed:", e?.message ?? e);
    process.exitCode = 1;
  }
  app.quit();
});
