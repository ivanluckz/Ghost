// End-to-end test of the liquid glass in the main window (no model calls). A change of style can lose the glass
// without any error: a parent that fades, blurs or masks blinds the pieces inside it, a piece can miss its lens,
// or grow over the page (which is drawn on top of the window). So this opens everything the window can show and
// looks at every piece: none is blind, each has its lens on Full, none lies on the page. Then: the chat's last
// line stays clear of the message box, reading further up is left alone, the page keeps its place with and
// without glass, and in gaming mode nothing is filtered.
//   node test/e2e-shell-glass.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-shell-glass-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, glass: "full" }));

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_LOCK_HELLO: "0", DISCORD_BOT_TOKEN: "" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra !== "") console.log(`   ${JSON.stringify(extra).slice(0, 900)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };

// Runs in the window: every piece of glass in sight, and what is wrong with it.
const PIECES = () => {
  const name = (e) => (e.id ? `#${e.id}` : e.classList[0] ? `.${e.classList[0]}` : e.localName);
  const full = (e) => (e.matches(".lg-plate") ? `${name(e.parentElement)} > plate` : name(e));
  const page = document.querySelector("#page").getBoundingClientRect();
  const out = { seen: [], blind: [], bare: [], over: [] };
  for (const e of document.querySelectorAll("[data-lg]")) {
    const r = e.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) continue;
    if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    out.seen.push(full(e));
    // What makes Chromium start a new picture for an element's children: glass inside sees only that, not the window.
    for (let a = e.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const c = getComputedStyle(a), why = [];
      if (+c.opacity < 1) why.push(`opacity ${c.opacity}`);
      if (c.filter !== "none") why.push("filter");
      if (c.backdropFilter !== "none") why.push("backdrop-filter");
      if (c.maskImage !== "none") why.push("mask");
      if (c.clipPath !== "none") why.push("clip-path");
      if (c.mixBlendMode !== "normal") why.push("mix-blend-mode");
      if (/opacity|filter|mask|clip-path|blend/.test(c.willChange)) why.push(`will-change ${c.willChange}`);
      if (c.viewTransitionName && c.viewTransitionName !== "none") why.push("view-transition-name");
      for (const n of a.getAnimations()) { // a fade that is over but keeps its last frame
        if (n.playState === "finished" && /both|forwards/.test(n.effect.getTiming().fill) && n.effect.getKeyframes().some((k) => "opacity" in k || "filter" in k)) why.push(`the end of ${n.animationName ?? "an animation"}`);
      }
      if (why.length) out.blind.push(`${full(e)}: ${name(a)} has ${why.join(", ")}`);
    }
    if (!e.style.getPropertyValue("--lg-lens") || !getComputedStyle(e).backdropFilter.includes("url(")) out.bare.push(full(e));
    const x = Math.min(r.right, page.right) - Math.max(r.left, page.left), y = Math.min(r.bottom, page.bottom) - Math.max(r.top, page.top);
    if (x > 1 && y > 1) out.over.push(`${full(e)} ${Math.round(x)}x${Math.round(y)}`);
  }
  return out;
};

const connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  const connect = async () => connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`));
  await connect();
  const find = async (test) => { for (const p of connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()))) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test) => { for (let i = 0; i < 4; i++) { const p = await until(() => find(test), 3000); if (p) return p; await connect(); } return null; };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  const tier = () => ui.evaluate(() => document.documentElement.dataset.glass ?? null);
  const has = (c) => ui.evaluate((c) => document.body.classList.contains(c), c);
  const emit = (events) => ui.evaluate((events) => { for (const e of events) onAgentEvent(e); }, events);
  check("the window draws full glass", !!(await until(async () => (await tier()) === "full")), await tier());

  // The normal layout first: by default the bars hide by themselves.
  await ui.bringToFront();
  if (await has("ah")) { await ui.keyboard.press("Control+Shift+KeyF"); await until(async () => !(await has("ah"))); }
  if (await has("tabs-vertical")) { await ui.keyboard.press("Control+Shift+Comma"); await until(async () => !(await has("tabs-vertical"))); }

  // `needs`: the pieces that must be there, so an empty list can't pass. (On a virtual display the glass is drawn by
  // the processor, seconds for one frame on a busy machine, so what opens gets its time.)
  const look = async (label, needs, show = async () => {}) => {
    let got = null;
    await until(async () => { await show(); got = await ui.evaluate(PIECES); return needs.every((n) => got.seen.includes(n)) && !got.bare.length && !got.blind.length && !got.over.length; }, 40000);
    const missing = needs.filter((n) => !got.seen.includes(n));
    check(`${label}: the pieces are there, each with its lens`, !missing.length && !got.bare.length, { missing, bare: got.bare });
    check(`${label}: none is blind and none lies on the page`, !got.blind.length && !got.over.length, { blind: got.blind, over: got.over });
  };

  // ---------- Every piece ----------
  const TOP = ["#app-menu > plate", "#tray > plate", ".gp-tab-glass", ".gp-wincap > plate", ".gp-cap", "#omni"];
  await look("a new window", TOP);
  // Glass over something that moves is drawn again for every frame: after the first seconds the ground must rest.
  const drifting = () => ui.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect.target.closest(".lg-wall, .gp-aurora, .gp-wall")).map((a) => a.animationName));
  check("what lies behind the glass comes to rest", !!(await until(async () => !(await drifting()).length, 20000)), await drifting());

  // The active tab's glass must travel to the next tab, not jump there: its transition only runs if it was there before
  // the glass got its new anchor, which no picture of a finished state shows.
  await ui.keyboard.press("Control+KeyT");
  await until(async () => (await ui.locator("#tabs .gp-tab:not(.is-entering, .is-leaving)").count()) === 2 && !(await ui.evaluate(() => document.querySelector("#tabs").hasAttribute("data-glide"))));
  const glide = ui.evaluate(() => new Promise((done) => {
    const glass = document.querySelector(".gp-tab-glass"), from = glass.getBoundingClientRect().left;
    new MutationObserver((_, watch) => {
      if (!document.querySelector("#tabs .gp-tab").classList.contains("is-active")) return;
      watch.disconnect();
      void getComputedStyle(glass).left;
      done({ moves: glass.getAnimations().map((a) => a.transitionProperty), starts: Math.abs(glass.getBoundingClientRect().left - from) < 40, from });
    }).observe(document.querySelector("#tabs"), { subtree: true, attributes: true, attributeFilter: ["class"] });
    setTimeout(() => done({ moves: [], starts: false, from }), 20000);
  }));
  await ui.locator("#tabs .gp-tab").first().click();
  const glided = await glide;
  check("the active tab's glass glides to the next tab", glided.starts && glided.moves.includes("left") && glided.moves.includes("right"), glided);

  if (await has("sb-closed")) await ui.evaluate(() => setSidebar(true));
  await until(async () => (await ui.evaluate(() => document.querySelector(".gp-sbslot").getBoundingClientRect().right)) <= (await ui.evaluate(() => innerWidth)));
  const SIDE = [...TOP, ".gp-sbhost > plate", "#composer > plate"];
  await look("the sidebar", SIDE);
  await ui.click("#composer-opts");
  await look("its options", [...SIDE, "#composer-pop"]);
  await ui.keyboard.press("Escape");
  await ui.evaluate(() => showOpts(false));
  await ui.click("#prompt");
  await ui.keyboard.type("/");
  await look("the commands", [...SIDE, ".gp-slash"]);
  await ui.keyboard.press("Escape");
  await ui.fill("#prompt", "");
  await ui.evaluate(() => showChats(true));
  await look("the chats", [...SIDE, "#chats"]);
  await ui.evaluate(() => showChats(false));
  await ui.click("#tasks-btn");
  await look("the tasks", [...SIDE, "#tasks"]);
  await ui.click("#tasks-btn");

  // What needs music, a running task or a second space is shown by hand: here only its glass is looked at. (Again and
  // again: the window puts it away as soon as it hears that nothing plays.)
  await ui.evaluate(() => { addBar("is-alert", el("span", { className: "gp-bar-text", textContent: "A site asks for something" })).id = "a-bar"; });
  await look("an info bar, the island, the run bar and the spaces", [...SIDE, "#a-bar", "#island", "#runbar", "#spaces", "#log-end"],
    () => ui.evaluate(() => { for (const id of ["island", "runbar", "spaces", "log-end"]) document.getElementById(id).hidden = false; }));
  await ui.evaluate(() => { document.getElementById("a-bar").remove(); for (const id of ["island", "runbar", "spaces", "log-end"]) document.getElementById(id).hidden = true; });
  await until(() => ui.evaluate(() => !document.querySelector(".gp-bar")));

  // ---------- The chat and the message box ----------
  const lines = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ type: "text", text: `Line ${from + i + 1}. The parcel leaves the warehouse in the morning and arrives two days later, before noon.` }));
  await emit(lines(14));
  const gap = () => ui.evaluate(() => { // from the last line of the chat to whatever floats over it
    const last = [...document.querySelectorAll("#log > *")].at(-1).getBoundingClientRect();
    const box = (document.querySelector("#runbar:not([hidden])") ?? document.querySelector("#composer")).getBoundingClientRect();
    return Math.round(box.top - last.bottom);
  });
  check("the chat's last line ends above the message box", !!(await until(async () => (await gap()) >= 4)), await gap());
  await ui.fill("#prompt", "one\ntwo\nthree\nfour\nfive\nsix");
  await ui.evaluate(() => prompt.dispatchEvent(new Event("input", { bubbles: true })));
  check("also when the message box grows", !!(await until(async () => (await gap()) >= 4)) && (await ui.evaluate(() => document.querySelector("#composer").offsetHeight)) > 140, await gap());
  await ui.fill("#prompt", "");
  await ui.evaluate(() => { document.getElementById("runbar").hidden = false; });
  check("and when the run bar appears", !!(await until(async () => (await gap()) >= 4)), await gap());
  await emit(lines(1, 14));
  check("and after one more line", !!(await until(async () => (await gap()) >= 4)), await gap());

  const box = await ui.locator("#log").boundingBox();
  await ui.mouse.move(box.x + box.width / 2, box.y + 80);
  await ui.mouse.wheel(0, -500);
  await until(() => ui.evaluate(() => !document.getElementById("log-end").hidden));
  await sleep(500);
  const before = await ui.evaluate(() => log.scrollTop);
  await emit(lines(2, 15));
  await sleep(700);
  const after = await ui.evaluate(() => ({ top: log.scrollTop, button: !document.getElementById("log-end").hidden, news: document.getElementById("log-end").classList.contains("has-news") }));
  check("reading further up is left alone, and a button leads back", Math.abs(after.top - before) < 2 && after.button && after.news, { before, after });
  await ui.click("#log-end");
  check("which goes to the last line and disappears", !!(await until(async () => (await gap()) >= 4 && (await ui.evaluate(() => document.getElementById("log-end").hidden)))), await gap());
  await ui.evaluate(() => { document.getElementById("runbar").hidden = true; });

  // ---------- Other layouts ----------
  await ui.keyboard.press("Control+Shift+Comma");
  await until(() => has("tabs-vertical"));
  if (await has("ah")) { await ui.keyboard.press("Control+Shift+KeyF"); await until(async () => !(await has("ah"))); }
  const VERTICAL = ["#app-menu > plate", ".gp-wincap > plate", ".gp-cap", "#omni", "#vtabs > plate", ".gp-tab-glass", ".gp-sbhost > plate", "#composer > plate"];
  await look("vertical tabs", VERTICAL);
  await ui.click("#vt-collapse");
  await until(() => has("vt-collapsed"));
  await ui.mouse.move(700, 400); // off the rail, which would open over the page
  await look("their rail", VERTICAL);
  await ui.click("#vt-collapse");
  await until(async () => !(await has("vt-collapsed")));
  await ui.keyboard.press("Control+Shift+Comma");
  await until(async () => !(await has("tabs-vertical")));

  // ---------- The page's place ----------
  await ui.locator(".gp-tab").first().click();
  await ui.fill("#address", "ghost://settings");
  await ui.press("#address", "Enter");
  await until(async () => (await work.evaluate(() => location.href)).startsWith("ghost://settings"));
  await work.waitForLoadState("load").catch(() => {});
  const place = async () => ({ box: await ui.evaluate(() => { const r = document.querySelector("#page").getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(); }), view: await work.evaluate(() => `${innerWidth},${innerHeight}`) });
  const settled = async () => { let last = ""; return until(async () => { const p = await place(); const same = JSON.stringify(p) === last; last = JSON.stringify(p); if (!same) await sleep(300); return same && p; }); };
  const withGlass = await settled();
  await work.locator('.hs-sel[data-id="glass"]').selectOption("solid");
  await until(async () => (await tier()) === "solid");
  const without = await settled();
  check("the page keeps its place and size without glass", !!withGlass && JSON.stringify(withGlass) === JSON.stringify(without) && withGlass.box.endsWith(withGlass.view), { withGlass, without });
  check("where nothing in the window is filtered", !(await ui.evaluate(() => [...document.querySelectorAll("[data-lg]")].filter((e) => getComputedStyle(e).backdropFilter !== "none").length)));
  await work.locator('.hs-sel[data-id="glass"]').selectOption("full");
  await until(async () => (await tier()) === "full");
  await look("and back", SIDE);

  // ---------- Gaming mode ----------
  await ui.evaluate(() => window.api.send("gaming:set", { on: true }));
  await until(async () => (await has("gaming")) && (await tier()) === "solid");
  const filtered = () => ui.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => getComputedStyle(e).backdropFilter !== "none").map((e) => e.id || e.className));
  check("gaming mode: nothing in the window is filtered", !!(await until(async () => !(await filtered()).length)), await filtered());
  await ui.evaluate(() => window.api.send("gaming:set", { on: false }));
} catch (e) {
  check("the test ran to the end", false, e.message + appLog.join("").slice(-400));
} finally {
  for (const c of connections) await c.close().catch(() => {});
  await new Promise((done) => { app.once("exit", done); app.kill(); setTimeout(() => app.kill("SIGKILL"), 8000).unref(); }); // it still writes while it closes
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
}
console.log(failures ? `\n${failures} failed` : "\nAll passed");
process.exit(failures ? 1 : 0);
