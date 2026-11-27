// Captures the browser for the showcase video: the real app (browser/, this working tree), offline, a
// throwaway profile each run, vertical tabs. Every "shot" is saved as layers, because the page and the
// overlays are separate views on top of the window's own UI:
//   shots/<name>.ui.png        the window (tabs, toolbar, sidebar), at the screen's pixel ratio
//   shots/<name>.page.png      the active tab's page, drawn into the window at meta.page (CSS px)
//   shots/<name>.overlay.png   an overlay view such as the command palette (transparent), when asked for
//   shots/<name>.json          { W, H, dpr, page: {x,y,w,h,r}, overlay }
// The websites are made up (fixtures.mjs), served over HTTPS on 127.0.0.1 with a throwaway certificate;
// the browser is told to send their names there (--host-resolver-rules) and to accept that certificate,
// in this capture copy only. The agent's words come from a scripted stand-in for the AI (an
// OpenAI-compatible server set up as the "custom" provider, as the e2e tests do): the browser, its tools,
// cards and pages are the real thing.
//   node capture.mjs            (all sessions)     node capture.mjs graphite   (one)
import { createRequire } from "node:module";
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { route, SITES, url } from "./fixtures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BROWSER = path.resolve(HERE, "../../browser");
const SHOTS = path.join(HERE, "shots");
const { chromium } = createRequire(path.join(BROWSER, "package.json"))("playwright");
await import(path.join(BROWSER, "ui/accent-palette.js"));
await import(path.join(BROWSER, "ui/gradient-theme.js"));
const PRESET = (id) => { const p = globalThis.gpGradientTheme.PRESETS.find((x) => x.id === id); return { night: p.night, day: p.day, accent: "follow" }; };
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000, step = 200) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); } return null; };

// ---------- The made-up web, over HTTPS ----------
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-showcase-cert-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=showcase.local",
  "-addext", `subjectAltName=${Object.keys(SITES).map((h) => `DNS:${h}`).join(",")}`,
  "-keyout", path.join(certDir, "key.pem"), "-out", path.join(certDir, "cert.pem")], { stdio: "ignore" });
const sites = https.createServer({ key: fs.readFileSync(path.join(certDir, "key.pem")), cert: fs.readFileSync(path.join(certDir, "cert.pem")) }, (req, res) => {
  const page = route(req.headers.host, new URL(req.url, "https://x").searchParams);
  if (!page) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(page);
});
await new Promise((r) => sites.listen(0, "127.0.0.1", r));
const SITE_PORT = sites.address().port;
const RESOLVE = Object.keys(SITES).map((h) => `MAP ${h} 127.0.0.1:${SITE_PORT}`).join(", ");

// ---------- The scripted AI ----------
const answer = `Here are the best USB-C hubs under **$30** on Voltora:

- **Nimbus 4-in-1**: $19.99, ★ 4.7 from 2,184 reviews. 4K HDMI and 100 W charging.
- **Pebble 5-in-1**: $24.00, ★ 4.4. Adds Ethernet.
- **Arc 7-in-1**: $27.50, ★ 4.5. SD cards, travel size.

**My pick: the Nimbus 4-in-1.** It's the cheapest of the three, has the best reviews and covers a monitor and charging. Want me to add it to your cart?`;
// The shopping task's steps wait here until capture.mjs has taken its shot and lets the AI go on,
// so every step gets exactly one frame however fast or slow the machine is.
const gate = { waiting: [] };
const nextStep = () => new Promise((r) => gate.waiting.push(r));
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const ai = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "showcase-model" }] })); }
  if (!u.pathname.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body || "{}");
  if (!b.tools) return reply(res, { content: "Shopping for a USB-C hub" }); // small jobs: titles and the like
  const msgs = b.messages ?? [];
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const n = msgs.slice(at + 1).filter((m) => m.role === "tool").length;
  if (/USB-C hub under/.test(task)) {
    await nextStep();
    if (n === 0) return reply(res, call("navigate", { url: url("voltora.shop", "?q=usb-c+hub") }));
    if (n === 1) return reply(res, call("get_text", { selector: ".grid" }));
    if (n === 2) return reply(res, call("scroll", { deltaY: 420 }));
    return reply(res, { content: answer });
  }
  if (/to my cart/i.test(task)) {
    await sleep(1200);
    if (n === 0) return reply(res, call("request_approval", { action: "Add to cart: Nimbus 4-in-1 USB-C Hub", details: "$19.99 at Voltora. Nothing is paid until you check out." }));
    return reply(res, { content: "Done: the Nimbus hub is in your cart." });
  }
  const who = /^(Trip|Essay)/.exec(task)?.[1];
  if (who) {
    await sleep(1600);
    return n < 60 ? reply(res, call("navigate", { url: who === "Trip" ? url("tripmap.travel", `?day=${n + 1}`) : url("reefsearch.org", `?source=${n + 1}`) })) : reply(res, { content: `${who} done.` });
  }
  return reply(res, { content: "Hello." });
});
await new Promise((r) => ai.listen(0, "127.0.0.1", r));
const AI = `http://127.0.0.1:${ai.address().port}/v1`;

// A picture for the profile scene: an abstract avatar (a soft gradient with a light), as a PNG.
function avatarPng(size = 256) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size, d = Math.hypot(u - 0.36, v - 0.32);
    const glow = Math.max(0, 1 - d * 1.6) ** 2;
    const base = [40 + 120 * u, 44 + 60 * v, 90 + 140 * (1 - u)];
    const o = y * (size * 3 + 1) + 1 + x * 3;
    for (let k = 0; k < 3; k++) raw[o + k] = Math.min(255, base[k] * (0.55 + 0.45 * (1 - v)) + 255 * glow * 0.85);
  }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// A screenshot that can't hang the run (a page mid-navigation sometimes never answers): a few tries.
async function grab(page, file, opts = {}) {
  for (let i = 0; i < 4; i++) {
    try { await page.screenshot({ path: file, timeout: 8000, ...opts }); return true; } catch { await sleep(700); }
  }
  return false;
}

// ---------- One app session ----------
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
async function session(label, settings, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-showcase-"));
  const userData = path.join(dir, "profile");
  fs.mkdirSync(userData, { recursive: true });
  const avatar = path.join(dir, "avatar.png");
  fs.writeFileSync(avatar, avatarPng());
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({
    restoreTabs: false, startupAnimation: false, theme: "night", verticalTabs: true, autoHideChrome: false,
    agentAuth: "custom", providers: { custom: { model: "showcase-model" } }, planMode: "never", agentMode: "auto", showMeMuted: true,
    ghostBuddy: { on: false }, ...settings }));
  const proc = spawn(path.join(BROWSER, "node_modules/electron/dist/electron"), [".", `--host-resolver-rules=${RESOLVE}`, "--ignore-certificate-errors"], {
    cwd: BROWSER,
    env: { ...env, GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_LOCK_HELLO: "0",
      GP_CUSTOM_BASE: AI, GP_TEST_PICTURE: avatar, DISCORD_BOT_TOKEN: "" },
  });
  const log = [];
  proc.stderr.on("data", (d) => log.push(String(d)));
  let browser = null;
  console.log(`— ${label}`);
  try {
    const portFile = path.join(userData, "DevToolsActivePort");
    const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
    if (!cdp) throw new Error(`the app didn't start\n${log.join("").slice(-800)}`);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
    const pages = () => browser.contexts().flatMap((c) => c.pages());
    const ui = await until(async () => pages().find((p) => p.url().endsWith("ui/index.html")));
    await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
    await sleep(1500);
    const go = async (u) => { await ui.evaluate((v) => window.api.send("nav", { action: "go", value: v }), u); await until(async () => pages().find((p) => p.url().startsWith(u.replace(/\/$/, ""))), 15000); await sleep(700); };
    const newTab = async (u) => { await ui.evaluate(() => window.api.send("tab:new")); await sleep(800); if (u) await go(u); };
    const showTab = async (i) => { await ui.locator(".gp-tab:not(.is-leaving)").nth(i).locator(".gp-tab-hit").click(); await sleep(900); };
    // The active tab's page: the one whose <title> matches the active tab's label best (the label also holds
    // the icon's letter, and a page mid-navigation may already have the next title, so the longest shared start wins).
    const activePage = async () => {
      const lines = (await ui.evaluate(() => document.querySelector(".gp-tab.is-active")?.innerText ?? "")).split("\n").map((x) => x.trim()).filter((x) => x.length > 2);
      const live = pages().filter((p) => p !== ui && !p.isClosed() && !/palette|island|overlay|peek|suggest|ghost-buddy|screen-layer|showme/.test(p.url()));
      const shared = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };
      let best = null, score = 0;
      for (const p of live) { const t = (await p.title().catch(() => "")) ?? ""; const k = Math.max(0, ...lines.map((l) => (l === t ? 999 : shared(l, t)))); if (k > score) { score = k; best = p; } }
      if (score < 6) { console.log(`    (no page for ${JSON.stringify(lines)})`); return null; }
      return best;
    };
    const shot = async (name, { overlay = null } = {}) => {
      await sleep(600);
      const meta = await ui.evaluate(() => { const el = document.querySelector("#page"); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
        return { W: innerWidth, H: innerHeight, dpr: devicePixelRatio, page: { x: r.x, y: r.y, w: r.width, h: r.height, r: parseFloat(cs.borderTopLeftRadius) || 0 } }; });
      await grab(ui, path.join(SHOTS, `${name}.ui.png`));
      const pg = await activePage();
      fs.rmSync(path.join(SHOTS, `${name}.page.png`), { force: true });
      fs.rmSync(path.join(SHOTS, `${name}.overlay.png`), { force: true });
      if (!pg || !(await grab(pg, path.join(SHOTS, `${name}.page.png`)))) meta.page = null;
      if (overlay) {
        const ov = pages().find((p) => overlay.test(p.url()));
        if (ov && await grab(ov, path.join(SHOTS, `${name}.overlay.png`), { omitBackground: true })) meta.overlay = await ov.evaluate(() => ({ w: innerWidth, h: innerHeight }));
      }
      fs.writeFileSync(path.join(SHOTS, `${name}.json`), JSON.stringify(meta));
      console.log(`  shot ${name}${meta.page ? "" : " (no page)"}${meta.overlay ? " +overlay" : ""}`);
    };
    const ask = async (text) => { await ui.fill("#prompt", text); await sleep(200); await ui.press("#prompt", "Enter"); };
    const logText = () => ui.locator("#log").innerText();
    // The same five tabs in every session, the shop in front, so the theme shots line up.
    const setupTabs = async () => {
      await go(url("voltora.shop"));
      for (const h of ["leafnotes.app", "weekplan.app", "orbitnews.today", "tunewave.fm"]) await newTab(url(h));
      await showTab(0);
      await sleep(1200);
    };
    await run({ ui, pages, go, newTab, showTab, shot, ask, logText, setupTabs });
  } finally {
    await browser?.close().catch(() => {});
    proc.kill("SIGTERM");
    await until(async () => proc.exitCode !== null || proc.signalCode !== null, 10000);
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- The sessions ----------
const SESSIONS = {
  // Today's look: the agent, an approval, parallel chats, the palette, the new tab, study and safety pages.
  async ghost() {
    await session("Ghost (default red)", {}, async (s) => {
      for (const f of fs.readdirSync(SHOTS)) if (/^agent-/.test(f)) fs.rmSync(path.join(SHOTS, f)); // no frames left from an older run
      await s.setupTabs();
      await s.shot("ghost-hero");
      await s.ui.fill("#prompt", "Find a USB-C hub under $30 with good reviews");
      await s.shot("agent-0");
      await s.ui.press("#prompt", "Enter");
      // Four model calls (open the shop, read it, scroll, answer): a frame while each one "thinks", then let it go.
      for (let i = 1; i <= 4; i++) {
        await until(async () => gate.waiting.length > 0, 30000);
        await sleep(i === 1 ? 700 : 1500); // the last step's card and the page settle
        await s.shot(`agent-${i}`);
        gate.waiting.shift()();
      }
      await until(async () => (await s.logText()).includes("My pick"), 20000);
      await sleep(1200);
      await s.shot("agent-done");
      await s.ask("Great, add the Nimbus one to my cart");
      await until(async () => (await s.ui.locator("#log .gp-approve").count()) > 0, 20000);
      await s.shot("approval");
      // Two more tabs, each with its own agent working at the same time.
      await s.newTab(url("tripmap.travel"));
      await s.ask("Trip: plan a weekend in Musanze for two, under $300");
      await s.newTab(url("reefsearch.org"));
      await s.ask("Essay: find three sources on coral reef bleaching");
      await sleep(5000);
      await s.shot("parallel");
      // Ctrl+K: the command palette over the window.
      await s.showTab(0);
      await s.ui.keyboard.press("Control+K");
      const pal = await until(async () => s.pages().find((p) => /palette/.test(p.url())), 8000);
      if (pal) { await sleep(700); await pal.keyboard.type("colours", { delay: 70 }); await sleep(1000); }
      await s.shot("palette", { overlay: /palette/ });
      if (pal) await pal.keyboard.press("Escape").catch(() => {});
      await sleep(700);
      await s.newTab();
      await sleep(2500);
      await s.shot("ghost-newtab");
      await s.go("ghost://exam");
      await sleep(1200);
      await s.shot("exam");
      await s.go("ghost://permissions");
      await sleep(1000);
      await s.shot("permissions");
    });
  },
  async ocean() { await session("Ocean", { gradient: PRESET("ocean") }, async (s) => { await s.setupTabs(); await s.shot("ocean-hero"); }); },
  async violet() { await session("Violet dusk", { gradient: PRESET("violet") }, async (s) => { await s.setupTabs(); await s.shot("violet-hero"); }); },
  // Graphite: black and white everywhere, the backdrop behind a website, a profile picture.
  async graphite() {
    await session("Graphite", { gradient: PRESET("mono") }, async (s) => {
      await s.setupTabs();
      await s.shot("graphite-hero");
      await s.showTab(3); // the news site
      await s.ui.evaluate(() => window.api.send("backdrop:set", true));
      await sleep(2500);
      await s.shot("graphite-backdrop");
      await s.ui.evaluate(() => window.api.send("backdrop:set", false));
      await s.showTab(0);
      await s.newTab("ghost://profiles");
      const pp = s.pages().find((p) => p.url().startsWith("ghost://profiles"));
      if (pp) { await pp.locator(".pf .pic a", { hasText: "Upload picture" }).click(); await until(async () => (await pp.locator(".pf .av img").count()) === 1, 10000); }
      await sleep(1200);
      await s.shot("profiles");
      await s.showTab(0);
      await sleep(800);
      await s.shot("graphite-profile");
      await s.newTab();
      await sleep(2500);
      await s.shot("graphite-newtab");
    });
  },
};

const only = process.argv[2];
try {
  for (const [k, fn] of Object.entries(SESSIONS)) if (!only || only === k) await fn();
} finally {
  sites.close();
  ai.close();
  fs.rmSync(certDir, { recursive: true, force: true });
}
console.log(`shots in ${SHOTS}`);
