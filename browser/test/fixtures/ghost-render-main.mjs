// Electron harness for test/ghost-render.js: loads the Ghost Render gallery (ui/ghost-render-gallery.html)
// in a hidden window, reports every card's result and console errors, and saves screenshots.
//   electron test/fixtures/ghost-render-main.mjs   (GP_TEST_OUT=<dir>, GP_GALLERY_THEME=day)
import { app, BrowserWindow } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const out = process.env.GP_TEST_OUT || fs.mkdtempSync(path.join(app.getPath("temp"), "gp-render-gallery-"));
// A throwaway profile, removed again when this process ends: each one is ~47 MB, and on a machine whose
// /tmp is kept in memory a few dozen runs left behind were enough to starve the next run.
// (test/ghost-render.js passes GP_TEST_PROFILE and removes it once this process has gone, which is the
// sure way: Chromium writes a little more on its way out.)
const profile = process.env.GP_TEST_PROFILE || fs.mkdtempSync(path.join(app.getPath("temp"), "gp-render-ud-"));
app.setPath("userData", profile);
const tidy = () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* still in use: leave it */ } };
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
    const reals = await win.webContents.executeJavaScript("[...document.querySelectorAll('iframe')].map(f => { try { return f.contentDocument?.body?.dataset.real === '1'; } catch { return false; } })");
    const h = await win.webContents.executeJavaScript("Math.ceil(document.documentElement.scrollHeight)");
    log(`RESULTS ${JSON.stringify({ results, checks, frames, reals, errors, height: h })}`);
    // The full-height screenshot goes through the DevTools protocol, not capturePage(): on Wayland a
    // hidden window has no surface to copy, so capturePage() waited ~50 s and then threw
    // UnknownVizError (the test's 90 s kill then ate the rest). This draws the page off screen instead.
    const dbg = win.webContents.debugger;
    dbg.attach("1.3");
    const { data } = await dbg.sendCommand("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: W, height: Math.min(h, 12000), scale: 1 } });
    const img = { toPNG: () => Buffer.from(data, "base64") };
    const file = path.join(out, `ghost-render-gallery${process.env.GP_GALLERY_THEME === "day" ? "-day" : ""}.png`);
    fs.writeFileSync(file, img.toPNG());
    log(`SHOT ${file}`);
  } catch (err) { log(`FAIL ${err?.stack ?? err}`); }
  win.destroy();
  tidy(); // app.exit() doesn't run "exit" handlers, so this is done by hand
  app.exit(0);
});
