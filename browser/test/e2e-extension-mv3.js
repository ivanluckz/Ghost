// End-to-end check that Manifest V3 extensions work: their background service worker gets events (Electron 44.10
// fixed this; uBlock Origin Lite, Dark Reader, Bitwarden… rely on it). A tiny unpacked MV3 extension is loaded into
// a session: its content script sends a message on every page and the service worker answers; it also writes to
// storage, which the worker hears (storage.onChanged) and answers through storage. No network.
//   node test/e2e-extension-mv3.js
import electron from "electron"; // under plain Node this is just the path to the Electron binary
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(HERE), "..");
if (!process.versions.electron) {
  const r = spawnSync(process.env.GP_ELECTRON || path.join(ROOT, "node_modules/electron/dist/electron"), [HERE], { stdio: "inherit", timeout: 120_000 });
  process.exit(r.status ?? 1);
}

const { app, BrowserWindow, session } = electron;
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 500)}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(100); } return null; };

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-mv3-"));
  const ext = path.join(dir, "ext");
  fs.mkdirSync(ext);
  fs.writeFileSync(path.join(ext, "manifest.json"), JSON.stringify({
    manifest_version: 3, name: "MV3 check", version: "1.0",
    background: { service_worker: "sw.js" }, permissions: ["storage"],
    content_scripts: [{ matches: ["http://127.0.0.1/*"], js: ["cs.js"], run_at: "document_idle" }],
  }));
  fs.writeFileSync(path.join(ext, "sw.js"), `
    chrome.runtime.onMessage.addListener((msg, sender, reply) => { reply({ pong: msg.ping, from: "service-worker" }); return true; });
    chrome.storage.onChanged.addListener((changes) => { if (changes.ping) chrome.storage.local.set({ seen: "worker saw " + changes.ping.newValue }); });`);
  fs.writeFileSync(path.join(ext, "cs.js"), `
    chrome.runtime.sendMessage({ ping: location.pathname }, (r) => { document.documentElement.dataset.mv3 = r ? r.from + ":" + r.pong : "no answer"; });
    chrome.storage.local.set({ ping: location.pathname });
    chrome.storage.onChanged.addListener((c) => { if (c.seen) document.documentElement.dataset.seen = c.seen.newValue; });`);
  const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end("<!doctype html><title>t</title>hello"); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    app.setPath("userData", path.join(dir, "profile")); // a throwaway profile (extensions need a persistent session)
    const ses = session.fromPartition(`persist:mv3`);
    const loaded = await ses.extensions.loadExtension(ext);
    check("the MV3 extension loads", !!loaded?.id && loaded.manifest.manifest_version === 3);
    const w = new BrowserWindow({ show: false, webPreferences: { session: ses } });
    await w.loadURL(`${base}/first`);
    const answer = await until(() => w.webContents.executeJavaScript("document.documentElement.dataset.mv3"));
    check("a content script's message reaches the background service worker, and its answer comes back", answer === "service-worker:/first", String(answer));
    await w.loadURL(`${base}/second`);
    const again = await until(() => w.webContents.executeJavaScript("document.documentElement.dataset.mv3"));
    check("…on the next page too (the worker keeps working)", again === "service-worker:/second", String(again));
    const seen = await until(() => w.webContents.executeJavaScript("document.documentElement.dataset.seen"), 6000);
    check("the service worker gets storage.onChanged events too (and its write reaches the page)", seen === "worker saw /second", String(seen));
    // (chrome.tabs events don't fire for plain windows: Electron implements only part of the tabs API.)
    w.destroy();
  } catch (e) {
    failures++; console.log("FAIL (crashed)", e?.stack ?? e);
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    console.log(failures ? `\n${failures} failed` : "\nall passed");
    app.exit(failures ? 1 : 0);
  }
});
