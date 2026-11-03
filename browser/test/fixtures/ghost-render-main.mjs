// Electron harness for test/ghost-render.js: loads the Ghost Render gallery (ui/ghost-render-gallery.html)
// in a hidden window, reports every card's result and console errors, and saves screenshots.
//   electron test/fixtures/ghost-render-main.mjs   (GP_TEST_OUT=<dir>, GP_GALLERY_THEME=day)
import { app, BrowserWindow } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const out = process.env.GP_TEST_OUT || fs.mkdtempSync(path.join(app.getPath("temp"), "gp-render-gallery-"));
app.setPath("userData", fs.mkdtempSync(path.join(app.getPath("temp"), "gp-render-ud-")));
const log = (s) => process.stdout.write(`${s}\n`);
app.whenReady().then(async () => {
  const W = Number(process.env.GP_GALLERY_W || 1640);
  const win = new BrowserWindow({ show: false, width: W, height: 1000, paintWhenInitiallyHidden: true, backgroundColor: "#0b0507",
    webPreferences: { sandbox: true, contextIsolation: true, offscreen: false } });
  const errors = [];
  win.webContents.on("console-message", (e) => { const m = e?.message ?? ""; if (e?.level === "error" || /Uncaught|Error/.test(m)) errors.push(m.slice(0, 300)); });
  try {
    await win.loadFile(path.join(root, "ui/ghost-render-gallery.html"), { hash: process.env.GP_GALLERY_THEME === "day" ? "day" : "" });
    await new Promise((r) => setTimeout(r, 3500)); // entrance animations, fonts, the 3D frames
    const results = await win.webContents.executeJavaScript("window.__galleryResults");
    const checks = await win.webContents.executeJavaScript("Promise.resolve(window.__galleryChecks ?? [])");
    const frames = await win.webContents.executeJavaScript("[...document.querySelectorAll('iframe')].map(f => { try { return f.contentDocument?.body?.dataset.status ?? 'cross-origin'; } catch { return 'blocked'; } })");
    const h = await win.webContents.executeJavaScript("Math.ceil(document.documentElement.scrollHeight)");
    log(`RESULTS ${JSON.stringify({ results, checks, frames, errors, height: h })}`);
    // Full-height screenshot, in slices the GPU can handle.
    win.setContentSize(W, Math.min(h, 7800));
    await new Promise((r) => setTimeout(r, 1200));
    const img = await win.webContents.capturePage();
    const file = path.join(out, `ghost-render-gallery${process.env.GP_GALLERY_THEME === "day" ? "-day" : ""}.png`);
    fs.writeFileSync(file, img.toPNG());
    log(`SHOT ${file}`);
  } catch (err) { log(`FAIL ${err?.stack ?? err}`); }
  app.exit(0);
});
