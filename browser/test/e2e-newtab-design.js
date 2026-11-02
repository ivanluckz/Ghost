// End-to-end test of the new-tab page's design in the real app (no network, no model calls):
// the clock renders and rolls over on a minute change (test clock hook), every clock style draws,
// 12/24-hour, Customize options persist across a reload (newtab.json), the readability scrim over a
// bright image wallpaper, reduced motion turns parallax and the loops off, shortcuts can be added,
// and the page logs no errors.
//   node test/e2e-newtab-design.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-ntdesign-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, theme: "night", startupAnimation: false }));
// A few sites in the history, so there are shortcut tiles.
const now = Date.now();
const history = [];
["github.com", "youtube.com", "wikipedia.org"].forEach((h, i) => { for (let k = 0; k < 5 - i; k++) history.push({ url: `https://${h}/`, title: h, ts: now - (i * 10 + k) * 60000 }); });
fs.writeFileSync(path.join(userData, "history.json"), JSON.stringify(history));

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

let browser;
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const nt = await until(async () => { for (const p of pages()) if ((await p.evaluate(() => location.href).catch(() => "")).includes("newtab.html")) return p; return null; }, 40000);
  check("the new-tab page opens", !!nt);
  const errors = [];
  nt.on("pageerror", (e) => errors.push(e.message));
  // Offline, the web fonts fail to load: that isn't the page's fault.
  nt.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|fonts\.(googleapis|gstatic)/.test(m.text())) errors.push(m.text()); });
  const ready = () => until(() => nt.evaluate(() => document.querySelector(".nt")?.classList.contains("is-ready") && !!window.gpNewTabClock), 15000);
  const reload = async (hash) => {
    await nt.evaluate((h) => { if (h != null) location.hash = h; location.reload(); }, hash ?? null);
    await sleep(500);
    await ready();
  };
  const api = (action, params = {}) => nt.evaluate(([a, p]) => { const k = new URLSearchParams(location.search).get("k"); return fetch(`ghost://newtab/${a}?${new URLSearchParams({ k, ...p })}`).then((r) => r.json()); }, [action, params]);
  const state = () => nt.evaluate(() => window.gpNewTabClock.state());
  check("the page is ready", !!(await ready()));

  // ---------- A calm default ----------
  const def = await nt.evaluate(() => ({
    tiles: document.querySelectorAll("#nt-tiles .nt-tile:not(.nt-tile-add)").length,
    cards: [...document.querySelectorAll(".nt-card")].filter((c) => !c.hidden).length,
    search: !!document.querySelector("#nt-search #q") && !!document.getElementById("nt-q-ask"),
    greet: document.querySelector(".nt-greet").innerText,
  }));
  check("by default: clock, greeting, search and shortcuts, no dashboard cards", def.tiles === 3 && def.cards === 0 && def.search, JSON.stringify(def));
  check("the greeting uses the lock screen's words", /^Good (morning|afternoon|evening), strongest of today/.test(def.greet), def.greet);

  // ---------- The clock ----------
  const s0 = await state();
  check("the clock renders the time", /^\d{1,2}:\d{2}/.test(s0.text), JSON.stringify(s0));
  await api("prefs", { v: JSON.stringify({ hours: "24" }) });
  await reload();
  const at = await nt.evaluate(() => window.gpNewTabClock.set(new Date(2026, 0, 5, 12, 59, 58, 600)).text);
  check("the test clock pins the time", at === "12:59", at);
  check("the clock rolls over on the minute", !!(await until(async () => (await state()).text === "13:00", 5000)), (await state()).text);
  check("the greeting follows the time of day", /^Good afternoon/.test((await state()).greeting), (await state()).greeting);
  check("the date line names the weekday", /Monday/.test((await state()).date), (await state()).date);

  // ---------- 12/24 hours, from Customize ----------
  await nt.evaluate(() => window.gpNewTabClock.set(new Date(2026, 0, 5, 13, 5, 0)));
  await nt.click("#nt-customize");
  check("Customize opens a sheet with clock previews", !!(await until(() => nt.evaluate(() => document.querySelectorAll("#nt-clock-styles .nt-style").length === 5))));
  await nt.click('#nt-hours button[data-v="12"]');
  const t12 = await until(async () => { const t = await nt.evaluate(() => [document.querySelector("#nt-time .nt-digits")?.textContent, document.querySelector("#nt-time .nt-ampm")?.textContent]); return t[0] === "1:05" ? t : null; }, 3000);
  check("12-hour: 1:05 PM", t12?.[1] === "PM", JSON.stringify(t12));
  await nt.click('#nt-hours button[data-v="24"]');
  check("24-hour: 13:05", !!(await until(async () => (await state()).text === "13:05", 3000)), (await state()).text);

  // ---------- Every clock style ----------
  // What each style draws, checked in the page (its CSP has no eval, so one function covers them all).
  const drawn = (style) => nt.evaluate((st) => {
    const t = document.getElementById("nt-time");
    if (t.dataset.style !== st) return false;
    if (st === "minimal") return t.querySelectorAll(".nt-d").length === 4 && !!t.querySelector(".nt-colon");
    if (st === "bold") return t.querySelectorAll(".nt-d").length === 4 && getComputedStyle(t).fontFamily.includes("Bodoni");
    if (st === "analog") { const s = t.querySelector("svg.nt-analog"); const m = t.querySelector(".nt-an-m"); return !!s && s.getBoundingClientRect().width > 100 && /rotate\(3[01](\.\d+)?deg\)/.test(m.style.transform); }
    if (st === "word") return /^It's (just after |almost )?five past one$/.test(t.querySelector(".nt-words")?.textContent ?? "");
    if (st === "flip") return t.querySelectorAll(".nt-fc").length === 4 && t.querySelector(".nt-flip").textContent === "13:05";
    return false;
  }, style);
  for (const style of ["minimal", "bold", "analog", "word", "flip"]) {
    await nt.click(`.nt-style[data-style="${style}"]`);
    check(`the ${style} clock draws`, !!(await until(() => drawn(style), 3000)), await nt.evaluate(() => document.getElementById("nt-time").outerHTML.slice(0, 300)));
  }
  check("the previews in Customize draw each style", await nt.evaluate(() => [...document.querySelectorAll(".nt-style .nt-time")].every((t) => t.childElementCount > 0)));

  // ---------- Options persist ----------
  await nt.click('.nt-style[data-style="analog"]');
  await nt.evaluate(() => { const s = document.getElementById("nt-opt-seconds"); if (!s.checked) s.click(); const g = document.getElementById("nt-opt-greeting"); if (g.checked) g.click(); });
  await sleep(900);
  const file = () => { try { return JSON.parse(fs.readFileSync(path.join(userData, "newtab.json"), "utf8")); } catch { return {}; } };
  check("the options are saved in newtab.json", !!(await until(async () => file().prefs?.clockStyle === "analog" && file().prefs.seconds === true && file().prefs.greeting === false, 4000)), JSON.stringify(file().prefs));
  await reload();
  const s1 = await state();
  check("…and come back after a reload", s1.style === "analog" && s1.seconds && !s1.prefs.greeting && s1.prefs.hours === "24", JSON.stringify(s1.prefs));
  check("the greeting is hidden when turned off", await nt.evaluate(() => getComputedStyle(document.querySelector(".nt-greet")).display === "none"));
  const sweep = await nt.evaluate(async () => { const s = document.querySelector(".nt-an-s"); const a = s.style.transform; await new Promise((r) => setTimeout(r, 250)); return [a, s.style.transform]; });
  check("the analog second hand sweeps between seconds", sweep[0] !== sweep[1], JSON.stringify(sweep));

  // ---------- Shortcuts: add one ----------
  await nt.click(".nt-tile-add");
  await nt.fill("#nt-add-url", "example.org");
  await nt.fill("#nt-add-name", "Example");
  await nt.press("#nt-add-url", "Enter");
  check("+ adds a shortcut, first in the row", !!(await until(() => nt.evaluate(() => document.querySelector("#nt-tiles .nt-tile .nt-label")?.textContent === "Example"), 4000)));

  // ---------- Readability over a bright image ----------
  const jpeg = await nt.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = 640; c.height = 360;
    const x = c.getContext("2d"); const g = x.createLinearGradient(0, 0, 0, 360); g.addColorStop(0, "#cfe8ff"); g.addColorStop(1, "#fffaf0"); x.fillStyle = g; x.fillRect(0, 0, 640, 360);
    const b = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
    return [...new Uint8Array(await b.arrayBuffer())];
  });
  fs.mkdirSync(path.join(userData, "wallpaper"), { recursive: true });
  fs.writeFileSync(path.join(userData, "wallpaper", "wallpaper.jpg"), Buffer.from(jpeg));
  await api("set-wallpaper", { v: "image" });
  await reload();
  const tone = await until(() => nt.evaluate(() => (window.__gpNewTabTone?.source === "image" ? window.__gpNewTabTone : null)), 6000);
  check("the page measures the image's brightness", !!tone && tone.lightness > 0.8, JSON.stringify(tone));
  const scrim = await nt.evaluate(() => ({ contrast: document.querySelector(".nt").classList.contains("is-contrast"), need: +getComputedStyle(document.querySelector(".nt")).getPropertyValue("--nt-need"),
    bg: getComputedStyle(document.querySelector(".nt-scrim")).backgroundImage, shadow: getComputedStyle(document.querySelector(".nt-clock")).textShadow }));
  check("a bright image at Night gets a strong scrim and text shadow", scrim.contrast && scrim.need > 0.6 && /radial-gradient/.test(scrim.bg) && /rgba?\(0, 0, 0/.test(scrim.shadow), JSON.stringify(scrim));
  await api("set-wallpaper", { v: "midnight" });
  await reload();
  const dark = await nt.evaluate(() => ({ need: window.__gpNewTabTone?.need, contrast: document.querySelector(".nt").classList.contains("is-contrast") }));
  check("a dark gradient at Night needs (almost) none", dark.need < 0.2 && !dark.contrast, JSON.stringify(dark));

  // ---------- Motion ----------
  await api("prefs", { v: JSON.stringify({ clockStyle: "minimal", parallax: true, particles: true }) });
  await reload();
  const moving = await state();
  check("parallax and particles are on when asked for", moving.parallax && moving.particles, JSON.stringify(moving));
  await nt.mouse.move(100, 100);
  await nt.mouse.move(1000, 600, { steps: 4 });
  check("the wallpaper drifts with the pointer", !!(await until(() => nt.evaluate(() => Math.abs(+getComputedStyle(document.querySelector(".nt")).getPropertyValue("--px") || 0) > 0.01), 3000)));
  await reload(`${await nt.evaluate(() => location.hash)}.rm`);
  const still = await state();
  const colon = await nt.evaluate(() => getComputedStyle(document.querySelector("#nt-time .nt-colon")).animationName);
  check("Reduce motion: no parallax, no particles", still.reduced && !still.parallax && !still.particles, JSON.stringify(still));
  check("Reduce motion: the colon doesn't breathe", colon === "none", colon);
  const before = await nt.evaluate(() => document.querySelector(".nt").style.getPropertyValue("--px"));
  await nt.mouse.move(50, 50, { steps: 3 });
  await sleep(300);
  check("Reduce motion: the pointer moves nothing", (await nt.evaluate(() => document.querySelector(".nt").style.getPropertyValue("--px"))) === before);
  const roll = await nt.evaluate(async () => { window.gpNewTabClock.set(new Date(2026, 0, 5, 9, 59, 59, 900)); await new Promise((r) => setTimeout(r, 1300)); return document.querySelectorAll("#nt-time .nt-g").length; });
  check("Reduce motion: digits change without the roll", roll === 4, String(roll));

  check("no console errors on the page", errors.length === 0, errors.join("\n"));
} catch (err) {
  failures++;
  console.log(`FAIL test crashed: ${err.stack ?? err}`);
  console.log(appLog.join("").slice(-1500));
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll new-tab design checks passed");
process.exit(failures ? 1 : 0);
