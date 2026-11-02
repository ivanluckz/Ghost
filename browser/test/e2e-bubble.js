// End-to-end test of soap-bubble glass (ui/gp-bubble.js) in the real app (no network):
// films attach on the new tab, the main window and a ghost:// page, they draw something,
// "Liquid glass" in settings removes them everywhere, the "Soap bubble" boost for all sites puts
// films on a website's fields and buttons without breaking it, and nothing logs errors.
//   node test/e2e-bubble.js [shotsDir]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-bubble-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, theme: "night", startupAnimation: false, sidebarAtStart: "open" }));
// The Soap bubble boost, on for every site, and a small local website for it.
fs.mkdirSync(path.join(userData, "ghost-prime-agent"), { recursive: true });
fs.writeFileSync(path.join(userData, "ghost-prime-agent", "boosts.json"), JSON.stringify([{ id: "b1", host: "*", name: "Soap bubble", kind: "bubble", css: "", js: "", prompt: "", source: "you", enabled: true, at: 1 }]));
const SITE = `<!doctype html><title>Shop</title><body style="margin:0;font:16px system-ui;background:#f4f1ee;color:#222">
<header style="display:flex;gap:12px;padding:24px;align-items:center"><b style="font-size:22px">Bean&amp;Co</b>
<input type="search" placeholder="Search coffee" style="flex:1;height:44px;border-radius:22px;border:1px solid #ccc;padding:0 18px;font:inherit">
<button style="height:44px;padding:0 22px;border-radius:22px;border:0;background:#2b2b2b;color:#fff;font:inherit">Search</button></header>
<main style="padding:24px;display:flex;gap:16px"><button style="padding:14px 26px;border-radius:12px;border:0;background:#c0392b;color:#fff;font:inherit">Add to cart</button>
<button style="padding:14px 26px;border-radius:12px;border:1px solid #bbb;background:#fff;font:inherit">Wishlist</button></main></body>`;
const server = http.createServer((req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(SITE); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const siteUrl = `http://127.0.0.1:${server.address().port}/`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_LOCK_HELLO: "0" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

// How many films are on the page, and how many have drawn their first frame (data-soap-ready,
// set by the renderer's onReady). The canvases may hold their own WebGL contexts, so they can't be read back.
const films = (p) => p.evaluate(() => {
  const count = document.querySelectorAll(".gp-soap > .gp-soap-canvas").length;
  const drawn = document.querySelectorAll(".gp-soap[data-soap-ready]").length;
  return { count, drawn };
});

let browser;
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const find = (re) => until(async () => { for (const p of pages()) if (re.test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; }, 40000);
  const errors = [];
  const watch = (p, name) => {
    p.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|fonts\.(googleapis|gstatic)/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
  };

  const nt = await find(/newtab\.html/);
  const ui = await find(/ui\/index\.html/);
  check("new tab and main window found", !!nt && !!ui);
  watch(nt, "newtab"); watch(ui, "ui");

  const ntFilms = await until(async () => { const f = await films(nt); return f.drawn >= 1 && f; }, 20000);
  check("new tab: films attach and draw", !!ntFilms, JSON.stringify(await films(nt)));
  const uiFilms = await until(async () => { const f = await films(ui); return f.drawn >= 2 && f; }, 20000);
  check("main window: films attach and draw", !!uiFilms, JSON.stringify(await films(ui)));
  console.log("   newtab", JSON.stringify(ntFilms), "ui", JSON.stringify(uiFilms));
  if (shots) { await nt.screenshot({ path: path.join(shots, "newtab-bubble.png") }); await ui.screenshot({ path: path.join(shots, "ui-bubble.png") }); }

  // An overlay view: the command palette (its look, with the glass style, comes from main).
  await ui.bringToFront();
  await ui.keyboard.press("Control+k");
  const pal = await find(/ui\/palette\.html$/);
  watch(pal, "palette");
  const palFilms = await until(async () => { const f = await films(pal); return f.drawn >= 1 && f; }, 20000);
  check("palette: films attach and draw", !!palFilms, JSON.stringify(await films(pal)));
  if (shots) await pal.screenshot({ path: path.join(shots, "palette-bubble.png") });
  await ui.keyboard.press("Escape");

  // A ghost:// page: settings, with the Glass style control.
  await nt.evaluate(() => { location.href = "ghost://settings"; });
  const st = await find(/^ghost:\/\/settings/);
  watch(st, "settings");
  const stFilms = await until(async () => { const f = await films(st); return f.drawn >= 1 && f; }, 20000);
  check("settings page: films attach and draw", !!stFilms, JSON.stringify(await films(st)));
  check("settings has a Glass style control", await st.evaluate(() => /Glass style/.test(document.body.innerText)));
  if (shots) await st.screenshot({ path: path.join(shots, "settings-bubble.png") });

  // Switch to Liquid glass through the hub's own control.
  const switched = await st.evaluate(() => {
    const sel = document.querySelector('select[data-id="glass"]');
    if (!sel) return null;
    sel.value = "liquid";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  });
  check("the Glass style control can be switched", !!switched);
  const uiOff = await until(async () => { const f = await films(ui); return f.count === 0 && f; }, 10000);
  check("Liquid glass: main window films go away", !!uiOff, JSON.stringify(await films(ui)));
  const stOff = await until(async () => (await st.evaluate(() => !document.body.classList.contains("glass-bubble"))) && (await films(st)).count === 0, 10000);
  check("Liquid glass: settings page films go away", !!stOff);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"));
  check("the choice is saved", saved.glass === "liquid", JSON.stringify(saved.glass));

  // A website, with the Soap bubble boost on for all sites.
  await st.evaluate((u) => { location.href = u; }, siteUrl);
  const site = await find(/^http:\/\/127\.0\.0\.1/);
  const layer = await until(() => site.evaluate(() => !!document.querySelector("gp-bubble-layer")), 20000);
  check("website: the Soap bubble boost adds its film layer", !!layer);
  await sleep(1500);
  if (shots) await site.screenshot({ path: path.join(shots, "site-bubble.png") });
  check("website: its buttons still take clicks through the films", await site.evaluate(() => {
    let hit = false;
    const b = document.querySelectorAll("button")[1];
    b.onclick = () => { hit = true; };
    const r = b.getBoundingClientRect();
    document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.click();
    return hit;
  }));

  check("no page errors", errors.length === 0, errors.join("\n"));
} catch (e) {
  failures++;
  console.log("FAIL", e?.stack ?? e);
} finally {
  await browser?.close().catch(() => {});
  try { process.kill(app.pid); } catch {}
  if (process.platform === "win32") spawn("taskkill", ["/PID", String(app.pid), "/T", "/F"]);
  await sleep(800);
  server.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
if (failures) console.log(appLog.join("").split("\n").filter((l) => /bubble|boost|Uncaught|Error/i.test(l)).slice(-15).join("\n"));
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
