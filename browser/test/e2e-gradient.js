// End-to-end test of Browser colours (electron/browser-colours.js, ui/gradient-theme.js, ghost://appearance)
// in the real app, no model calls:
//   the default look is today's (no gradient classes, the kit's red→black) · editing a colour on ghost://appearance
//   changes the chrome's computed colours live and is saved · Night and Day keep their own gradients ·
//   "Match the current tab" tints the chrome from two local pages' theme-colors and goes back when switching back ·
//   per-site rules ("always my gradient", a pinned colour) win · Reset brings today's look back ·
//   screenshots of each (GP_SHOTS=<dir>, Night and Day).
//   node test/e2e-gradient.js   (or scripts/run-e2e.sh e2e-gradient)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-gradient-"));
const userData = process.env.GP_USER_DATA || path.join(dir, "profile");
const shots = process.env.GP_SHOTS || path.join(dir, "shots");
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(shots, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, startupAnimation: false, theme: "night" }));
const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")); } catch { return {}; } };

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 700)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; let v = null; while (Date.now() < end) { v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));

// Two local pages with different theme-colors (green, blue), on two hosts so per-site rules can tell them apart.
const page = (title, colour) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><meta name="theme-color" content="${colour}"></head>
<body style="margin:0;font:20px sans-serif;background:${colour};color:#fff"><h1 style="padding:40px">${title}</h1></body></html>`;
const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(req.url.startsWith("/b") ? page("Page B (blue)", "#3366ff") : req.url.startsWith("/c") ? page("Page C (grey)", "#808080") : page("Page A (green)", "#1db954"));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const URL_A = `http://127.0.0.1:${port}/a`, URL_B = `http://localhost:${port}/b`, URL_C = `http://127.0.0.1:${port}/c`;

// ---------- colour helpers ----------
const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hueOf = ([r, g, b]) => {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (!d) return null;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};
const hueDist = (a, b) => (a == null || b == null ? 999 : Math.min(Math.abs(a - b) % 360, 360 - (Math.abs(a - b) % 360)));
const near = (a, b, tol = 6) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) <= tol);
// The chrome's computed tokens (registered colours compute to rgb()), plus a real element's colour.
const chromeColours = (ui) => ui.evaluate(() => {
  const cs = getComputedStyle(document.body);
  const c = document.createElement("canvas").getContext("2d");
  const rgb = (v) => { c.fillStyle = "#000"; c.fillStyle = v.trim(); const h = c.fillStyle; return /^#[0-9a-f]{6}$/i.test(h) ? [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) : (/rgba?\(([^)]+)\)/.exec(h)?.[1].split(",").slice(0, 3).map(Number) ?? null); };
  const tool = document.querySelector(".gp-toolbar") ?? document.querySelector(".gp-tabs");
  return { base: rgb(cs.getPropertyValue("--gp-au-base")), glow: rgb(cs.getPropertyValue("--gp-au-2")), glass: rgb(cs.getPropertyValue("--gp-glass-2")),
    text: rgb(cs.getPropertyValue("--gp-text-1")), accent: rgb(cs.getPropertyValue("--gp-accent")), cls: document.body.className,
    aurora: getComputedStyle(document.querySelector("body > .gp-aurora")).backgroundImage, toolColour: getComputedStyle(tool).color, day: document.body.classList.contains("theme-day") };
});
// (The colours glide, and a busy machine draws about one frame a second: it waits long, and goes on as soon as they are there.)
const settle = async (ui, test, ms = 40000) => until(async () => { const c = await chromeColours(ui); return test(c) ? c : null; }, ms);

function launch() {
  const portFile = path.join(userData, "DevToolsActivePort");
  fs.rmSync(portFile, { force: true });
  const proc = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
    env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_LOCK_HELLO: "0", DISCORD_BOT_TOKEN: "" },
  });
  const log = [];
  proc.stderr.on("data", (d) => log.push(String(d)));
  proc.stdout.on("data", (d) => log.push(String(d)));
  return { proc, portFile, log };
}

const app = launch();
let browser = null;
try {
  const cdp = await until(async () => fs.existsSync(app.portFile) && fs.readFileSync(app.portFile, "utf8").split("\n")[0].trim(), 40000);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const pageWhere = (test, ms = 10000) => until(async () => { for (const p of pages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; }, ms);
  const ui = await pageWhere((h) => h.endsWith("ui/index.html"), 20000);
  check("app starts", !!ui, app.log.join("").slice(-600));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  await sleep(800);
  const shot = async (name) => { await sleep(900); await ui.screenshot({ path: path.join(shots, `${name}.png`) }); };

  // ---------- 1. Default: today's look ----------
  const d0 = await chromeColours(ui);
  check("default: no gradient classes on the chrome", !/gp-grad|gp-follow/.test(d0.cls), d0.cls);
  check("default: Night is today's red→black (kit tokens)", near(d0.base, [5, 5, 5], 1) && near(d0.glow, [255, 26, 60], 1), JSON.stringify(d0));
  await shot("1-default-night");

  // ---------- 2. The editor ----------
  await ui.evaluate(() => window.api.send("internal:open", "appearance"));
  const ed = await pageWhere((h) => h.startsWith("ghost://appearance"));
  check("ghost://appearance opens", !!ed);
  await ed.waitForSelector("#stops input[type=color]");
  const token = await ed.evaluate(() => new URL(document.querySelector('script[src*="appearance/lib.js"]').src).searchParams.get("t"));
  // The editor's own requests (a theme switch reloads ghost:// pages, so one retry after it).
  const api = async (action, params = {}) => {
    const go = () => ed.evaluate(([a, p, t]) => fetch(`ghost://appearance/${a}?${new URLSearchParams({ t, ...p })}`).then((r) => r.json()), [action, params, token]);
    for (let i = 0; ; i++) { try { return await go(); } catch (e) { if (i >= 5) throw e; await sleep(700); } }
  };
  check("editor shows Night's four default stops", (await ed.locator("#stops input[type=color]").count()) === 4);
  check("editor has presets, Night/Day and the follow settings", (await ed.locator(".ap-preset").count()) >= 5 && (await ed.locator(".ap-themes button").count()) === 2 && (await ed.locator('[data-f="scope"]').count()) === 1);
  // Drag the main glow to cyan and the background to deep navy, as the colour inputs would.
  const setStop = (i, v) => ed.evaluate(([i, v]) => { const inp = document.querySelectorAll("#stops input[type=color]")[i]; inp.value = v; inp.dispatchEvent(new Event("input", { bubbles: true })); }, [i, v]);
  await setStop(0, "#18c8ff");
  await sleep(300);
  await setStop(3, "#02080f");
  const c1 = await settle(ui, (c) => near(c.glow, [24, 200, 255], 3) && near(c.base, [2, 8, 15], 3));
  check("editing the gradient changes the chrome live (glow cyan, background navy)", !!c1, JSON.stringify(await chromeColours(ui)));
  check("the chrome carries the gradient class and its wash", !!c1 && /gp-grad/.test(c1.cls) && /linear-gradient/.test(c1.aurora), c1?.aurora);
  check("glass and text follow (blue-tinted glass, readable light text)", !!c1 && c1.glass[2] > c1.glass[0] && c1.text.every((v) => v > 200), JSON.stringify(c1));
  const ca = await settle(ui, (c) => hueDist(hueOf(c.accent), hueOf([24, 200, 255])) < 30);
  check("the accent follows the gradient (cyan-ish)", !!ca, JSON.stringify((await chromeColours(ui)).accent));
  await until(async () => saved().gradient?.night?.stops?.at(-1) === "#02080f", 3000);
  check("saved in settings.json (settings.gradient.night)", saved().gradient?.night?.stops?.join() === "#18c8ff,#ff4d2e,#c0001a,#02080f", JSON.stringify(saved().gradient));
  // The editor page (a ghost:// page) itself follows in place.
  const edBase = await until(async () => { const v = await ed.evaluate(() => getComputedStyle(document.body).getPropertyValue("--gp-au-base").trim()); return /2, 8, 15|#02080f/i.test(v) ? v : null; }, 4000)
    ?? await ed.evaluate(() => getComputedStyle(document.body).getPropertyValue("--gp-au-base").trim() + " " + document.body.className);
  check("ghost:// pages update in place", /2, 8, 15|#02080f/i.test(edBase), edBase);
  await shot("2-custom-night");

  // ---------- 3. Day keeps its own ----------
  await ed.locator('.ap-themes button[data-theme="day"]').click();
  const dd = await settle(ui, (c) => c.day && near(c.base, [244, 239, 240], 2));
  check("Day still shows today's red→white (its own gradient)", !!dd && near(dd.glow, [255, 138, 156], 2), JSON.stringify(await chromeColours(ui)));
  await shot("3-default-day");
  await api("set", { v: JSON.stringify({ day: { stops: ["#bfa2ff", "#ffc2da", "#d7c4ff", "#f3f0f8"], angle: 160, glow: 1 } }) });
  const dc = await settle(ui, (c) => c.day && near(c.base, [243, 240, 248], 2));
  check("editing Day changes Day (violet on lavender)", !!dc && near(dc.glow, [191, 162, 255], 2), JSON.stringify(await chromeColours(ui)));
  check("Day's text is dark and readable", !!dc && dc.text.every((v) => v < 80), JSON.stringify(dc?.text));
  await shot("4-custom-day");
  await api("theme", { theme: "night" }); await sleep(1200);
  const back = await settle(ui, (c) => !c.day && near(c.glow, [24, 200, 255], 3));
  check("back on Night: Night kept its own gradient", !!back, JSON.stringify(await chromeColours(ui)));

  // ---------- 4. Match the current tab ----------
  await api("set", { v: JSON.stringify({ follow: { on: true, strength: 1, scope: "sidebar" } }) });
  const openTab = async (url) => { await ui.evaluate(() => window.api.send("tab:new")); await sleep(500); await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), url); };
  await openTab(URL_A);
  const green = hueOf(hex2rgb("#1db954")), blue = hueOf(hex2rgb("#3366ff")), cyan = hueOf([24, 200, 255]);
  const ga = await settle(ui, (c) => /gp-follow/.test(c.cls) && hueDist(hueOf(c.glow), green) < 20);
  check("follow: page A (green theme-color) tints the chrome green", !!ga, JSON.stringify(await chromeColours(ui)));
  console.log(`   (page A's colour came from: ${(await api("state")).current.source})`);
  await shot("5-follow-a-night");
  await openTab(URL_B);
  const gb = await settle(ui, (c) => hueDist(hueOf(c.glow), blue) < 20);
  check("follow: page B (blue theme-color) tints it blue", !!gb, JSON.stringify(await chromeColours(ui)));
  await shot("6-follow-b-night");
  const tabs = ui.locator(".gp-tab");
  const n = await tabs.count();
  const tabWith = async (text) => { for (let i = 0; i < n; i++) if ((await tabs.nth(i).innerText().catch(() => "")).includes(text)) return tabs.nth(i); return null; };
  await (await tabWith("Page A"))?.click();
  check("switching back to A goes back to green", !!(await settle(ui, (c) => hueDist(hueOf(c.glow), green) < 20)), JSON.stringify(await chromeColours(ui)));
  await (await tabWith("Page B"))?.click();
  check("and to B, blue again", !!(await settle(ui, (c) => hueDist(hueOf(c.glow), blue) < 20)), JSON.stringify(await chromeColours(ui)));
  // The sidebar is coloured too in "chrome + sidebar"; in "chrome only" it keeps the user's gradient.
  const sbGlow = () => ui.evaluate(() => getComputedStyle(document.querySelector(".gp-sbslot")).getPropertyValue("--gp-au-2").trim());
  const sbBefore = await sbGlow();
  await api("set", { v: JSON.stringify({ follow: { scope: "chrome" } }) });
  const sbAfter = await until(async () => { const v = await sbGlow(); return v !== sbBefore ? v : null; }, 40000);
  check("'Tabs and toolbar only': the sidebar keeps my gradient", !!sbAfter && /24, 200, 255|#18c8ff/i.test(sbAfter), `${sbBefore} → ${sbAfter}`);
  await api("set", { v: JSON.stringify({ follow: { scope: "sidebar" } }) });
  // Day: the same pages, pale.
  await api("theme", { theme: "day" }); await sleep(1200);
  const db = await settle(ui, (c) => c.day && hueDist(hueOf(c.glow), blue) < 25 && c.base.every((v) => v > 220));
  check("follow works on Day too (pale blue for B)", !!db, JSON.stringify(await chromeColours(ui)));
  await shot("7-follow-b-day");
  await (await tabWith("Page A"))?.click();
  check("Day: A is pale green", !!(await settle(ui, (c) => c.day && hueDist(hueOf(c.glow), green) < 25)), JSON.stringify(await chromeColours(ui)));
  await shot("8-follow-a-day");
  await api("theme", { theme: "night" }); await sleep(1200);
  await settle(ui, (c) => !c.day);
  // A grey page is ignored: the user's gradient shows.
  await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), URL_C);
  check("a grey page keeps my gradient", !!(await settle(ui, (c) => !/gp-follow/.test(c.cls) && near(c.glow, [24, 200, 255], 3))), JSON.stringify(await chromeColours(ui)));
  await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), URL_A);
  await settle(ui, (c) => hueDist(hueOf(c.glow), green) < 20);

  // ---------- 5. Per-site rules win ----------
  await api("site", { host: "127.0.0.1", mode: "mine" });
  check("'always my gradient' on 127.0.0.1 wins over its green", !!(await settle(ui, (c) => near(c.glow, [24, 200, 255], 3))), JSON.stringify(await chromeColours(ui)));
  await api("site", { host: "localhost", mode: "#ff9900" });
  await (await tabWith("Page B"))?.click();
  const orange = hueOf(hex2rgb("#ff9900"));
  check("a pinned colour for localhost wins over its blue", !!(await settle(ui, (c) => hueDist(hueOf(c.glow), orange) < 20)), JSON.stringify(await chromeColours(ui)));
  check("rules saved", saved().gradient?.follow?.sites?.["127.0.0.1"] === "mine" && saved().gradient?.follow?.sites?.localhost === "#ff9900", JSON.stringify(saved().gradient?.follow));
  const st = await api("state");
  check("no captures: every test page names its colour (theme-color)", st.stats.captures === 0, JSON.stringify(st.stats));

  // ---------- 6. Reset ----------
  await api("set", { v: JSON.stringify({ follow: { on: false } }) });
  await api("reset", { theme: "both" });
  const r = await settle(ui, (c) => !/gp-grad|gp-follow/.test(c.cls) && near(c.glow, [255, 26, 60], 2) && near(c.base, [5, 5, 5], 2) && near(c.accent, [255, 26, 60], 3));
  check("Reset brings today's look back (no classes, red→black)", !!r, JSON.stringify(await chromeColours(ui)));
  check("…and the crimson accent", !!r && near(r.accent, [255, 26, 60], 3), JSON.stringify(r?.accent));
} catch (e) {
  failures++;
  console.log(`FAIL threw: ${e.stack}`);
} finally {
  await browser?.close().catch(() => {});
  app.proc.kill();
  server.close();
  console.log(`screenshots: ${shots}`);
  console.log(failures ? `${failures} FAILED` : "all passed");
  setTimeout(() => process.exit(failures ? 1 : 0), 300);
}
