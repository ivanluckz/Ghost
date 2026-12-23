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
// (nowPlaying: by default a player floats over the page, and the title bar has no island to look at.)
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, glass: "full", nowPlaying: "island" }));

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
  // And nothing else in sight moves for ever: one endless animation is enough to keep the whole window busy.
  const endless = () => ui.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect.getComputedTiming().endTime === Infinity && a.effect.target.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
    .map((a) => `${a.effect.target.id || a.effect.target.getAttribute("class")}: ${a.animationName}`));
  check("and nothing in the window moves for ever", !!(await until(async () => !(await endless()).length)), await endless());

  // The active tab's glass must travel to the next tab, not jump there: its transition only runs if it was there before
  // the glass got its new anchor, which no picture of a finished state shows.
  await ui.keyboard.press("Control+KeyT");
  // The window hears of a new tab before it hears that this is the active one: wait until the glass lies still on it.
  const onSecond = () => ui.evaluate(() => {
    const tab = document.querySelectorAll("#tabs .gp-tab")[1], glass = document.querySelector(".gp-tab-glass");
    return !!tab?.matches(".is-active:not(.is-entering)") && !document.querySelector("#tabs").hasAttribute("data-glide") && !glass.getAnimations().length
      && Math.abs(glass.getBoundingClientRect().left - tab.getBoundingClientRect().left) < 2;
  });
  check("a new tab gets the glass", !!(await until(onSecond)));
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

  // What rests is paused, and only what runs for ever may be: an effect that plays once and is stopped at its first
  // frame stays on screen like that (a flash over the whole window, a ghost or a sleeping tab that is never drawn).
  const held = () => ui.evaluate(() => document.getAnimations().filter((a) => a.playState === "paused" && a.effect.getComputedTiming().endTime !== Infinity).map((a) => `${a.effect.target.id || a.effect.target.getAttribute("class")}: ${a.animationName}`));
  const sleeper = await ui.evaluate(() => { const t = document.querySelectorAll("#tabs .gp-tab")[1]; t.classList.add("is-asleep"); return new Promise((done) => requestAnimationFrame(() => setTimeout(() => done(+getComputedStyle(t.querySelector(".gp-tab-hit")).opacity), 300))); });
  check("a tab that sleeps can still be seen", sleeper === 1 && !(await held()).length, { opacity: sleeper, held: await held() });
  await ui.evaluate(() => document.querySelectorAll("#tabs .gp-tab")[1].classList.remove("is-asleep"));

  if (await has("sb-closed")) await ui.evaluate(() => setSidebar(true));
  await until(async () => (await ui.evaluate(() => document.querySelector(".gp-sbslot").getBoundingClientRect().right)) <= (await ui.evaluate(() => innerWidth)));
  const SIDE = [...TOP, ".gp-sbhost > plate", "#composer > plate"];
  await look("the sidebar", SIDE);
  check("nor with the sidebar open", !!(await until(async () => !(await endless()).length, 20000)), await endless());
  check("and no effect that plays once is held at its first frame", !!(await until(async () => !(await held()).length)), await held());
  await ui.click("#composer-opts");
  await look("its options", [...SIDE, "#composer-pop"]);
  await ui.keyboard.press("Escape");
  await ui.evaluate(() => showOpts(false));
  await ui.click("#prompt");
  await ui.keyboard.type("/");
  await look("the commands", [...SIDE, ".gp-slash"]);
  await ui.keyboard.press("Escape");
  await ui.fill("#prompt", "");
  // The chats and the tasks cover the message box: it goes out under them (its red button shone through) and comes back.
  const OVER = SIDE.filter((n) => !n.startsWith("#composer"));
  const boxShown = () => ui.evaluate(() => document.querySelector("#composer").checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  await ui.evaluate(() => showChats(true));
  await look("the chats", [...OVER, "#chats"]);
  check("the message box is out of sight under them", !!(await until(async () => !(await boxShown()))));
  await ui.evaluate(() => showChats(false));
  check("and back when they close", !!(await until(boxShown)));
  await ui.click("#tasks-btn");
  await look("the tasks", [...OVER, "#tasks"]);
  await ui.click("#tasks-btn");
  await look("the sidebar again", SIDE);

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
  // A finished group of steps folds up above the text that follows it. Chromium may take the lost height off the chat's
  // position twice then, and what came in next (an approval, say) stayed behind the message box.
  const steps = (n) => [0, 1, 2, 3].flatMap((i) => [{ type: "tool_start", id: `s${n}-${i}`, name: "click", input: { ref: `e${i}` } }, { type: "tool_end", id: `s${n}-${i}` }]);
  const lost = [];
  for (let n = 0; n < 4; n++) {
    await emit(steps(n));
    await until(async () => (await gap()) >= 4);
    for (const line of lines(5, 20 + n * 5)) await emit([line]);
    if (!(await until(async () => (await gap()) >= 4 && (await ui.evaluate(() => document.getElementById("log-end").hidden)), 15000))) lost.push(await ui.evaluate(() => ({ following, top: log.scrollTop, end: log.scrollHeight - log.clientHeight })));
  }
  check("and while a finished group of steps folds up above it", !lost.length, lost);
  // A screen reader moves the chat without a wheel, a key or a finger: in a quiet chat that is somebody reading as well.
  await until(() => ui.evaluate(() => !arriving.is), 40000); // (quiet: ui/app.js)
  const moved = await ui.evaluate(() => (log.scrollTop -= 300));
  const stays = await until(() => ui.evaluate(() => !document.getElementById("log-end").hidden));
  check("a chat moved up by a screen reader stays there", stays && Math.abs((await ui.evaluate(() => log.scrollTop)) - moved) < 2, [moved, await ui.evaluate(() => log.scrollTop)]);
  await ui.click("#log-end");
  await until(async () => (await gap()) >= 4);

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

  // A run starts, and at once it needs an approval. While the window waits for the answer, the frame round the page and
  // the rings stand still, but what plays once at this moment plays.
  await ui.evaluate(() => { running = true; document.body.classList.add("is-agent"); renderStatus(); });
  await emit([{ type: "approval", id: "q1", action: "Place order: Desk lamp, $24.99", details: "Site: shop.example · Pay with: Visa" }]);
  await until(() => ui.evaluate(() => document.querySelector("#sb").classList.contains("is-waiting")));
  await look("an approval", [...SIDE, "#runbar"]);
  check("which ends above the run bar", !!(await until(async () => (await gap()) >= 4)), await gap());
  check("and nothing that plays once is held then", !!(await until(async () => !(await held()).length)), await held());
  await ui.evaluate(() => { resolveCard(log.querySelector(".gp-approve"), false); });

  // The same while another app has the focus. The window rests then, but it may still be in sight: what moves for ever
  // holds still, and what arrives comes in all the same.
  await ui.evaluate(() => { window.__gpAsleep = true; restEndless(); });
  await emit([{ type: "approval", id: "q2", action: "Place order: Desk lamp, $24.99", details: "Site: shop.example · Pay with: Visa" }]);
  const arrived = () => ui.evaluate(() => { let o = 1; for (let e = log.querySelector(".gp-approve"); e; e = e.parentElement) o *= getComputedStyle(e).opacity; return o; });
  check("in the background an approval can be seen as well", !!(await until(async () => (await arrived()) === 1 && !(await held()).length)), { opacity: await arrived(), held: await held() });
  check("while what moves for ever rests", !!(await until(async () => !(await endless()).length)), await endless());
  await ui.evaluate(() => { window.__gpAsleep = false; restEndless(); });
  check("until the window is in front again", await ui.evaluate(() => !document.querySelector("[data-still]")));
  await ui.evaluate(() => { resolveCard(log.querySelector(".gp-approve"), false); running = false; document.body.classList.remove("is-agent"); renderStatus(); });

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
  // Resting on the rail opens it under the pointer. Whatever its width is on the way, a click there means the tab: its
  // close or sound button must never come under a pointer that is still where the rail was.
  const traps = await ui.evaluate(() => {
    const rail = document.querySelector("#vtabs"), tabs = [...document.querySelectorAll("#tabs .gp-tab")], was = rail.getBoundingClientRect(), found = new Set();
    const sounds = tabs.map((t) => t.querySelector(".gp-tab-audio")), hidden = sounds.map((n) => n.hidden);
    for (const n of sounds) n.hidden = false; // as if every tab played something
    rail.style.transition = "none";
    document.body.classList.add("vt-peek");
    for (let w = Math.round(was.width); w <= 236; w += 4) {
      rail.style.width = `${w}px`;
      for (const t of tabs) for (let x = was.left; x <= was.right; x += 4) {
        const r = t.getBoundingClientRect(), hit = document.elementFromPoint(x, r.top + r.height / 2)?.closest(".gp-tab-x, .gp-tab-audio");
        if (hit) found.add(`${hit.className} at ${x}, rail ${w} wide`);
      }
    }
    const wide = tabs.every((t) => getComputedStyle(t.querySelector(".gp-tab-x")).display !== "none" && getComputedStyle(t.querySelector(".gp-tab-audio")).display !== "none");
    document.body.classList.remove("vt-peek");
    rail.style.removeProperty("width"); rail.style.removeProperty("transition");
    sounds.forEach((n, i) => { n.hidden = hidden[i]; });
    return { tabs: tabs.length, wide, found: [...found].slice(0, 6) };
  });
  check("no close or sound button under the pointer while the rail opens, both when it is open", traps.tabs > 1 && traps.wide && !traps.found.length, traps);
  await ui.click("#vt-collapse");
  await until(async () => !(await has("vt-collapsed")));
  await ui.keyboard.press("Control+Shift+Comma");
  await until(async () => !(await has("tabs-vertical")));

  // ---------- What a small change costs ----------
  // One rule can make Chromium work out the styles of the whole window at every small change (a :has() on <body> that
  // looks for something hidden, ui/fx-glass.css), and nothing looks wrong: every click is only slower. So Chromium counts
  // the elements it works out for one small change. Each change is undone at once.
  const count = await ui.context().newCDPSession(ui);
  const CHANGES = {
    "something in the chat is shown": () => { const e = document.querySelector("#log-end"); e.hidden = !e.hidden; return () => { e.hidden = !e.hidden; }; },
    "a line comes into the chat": () => { const e = Object.assign(document.createElement("div"), { className: "gp-msg-agent", textContent: "Done." }); document.querySelector("#log").append(e); return () => e.remove(); },
    "a tab makes a sound": () => { const e = document.querySelector(".gp-tab-audio"); e.hidden = !e.hidden; return () => { e.hidden = !e.hidden; }; },
    "a tab is chosen": () => { const e = document.querySelector(".gp-tab"); e.classList.toggle("is-active"); return () => e.classList.toggle("is-active"); },
    "the page starts to load": () => { document.body.classList.toggle("is-loading"); return () => document.body.classList.toggle("is-loading"); },
  };
  const touched = {};
  for (const [name, change] of Object.entries(CHANGES)) {
    await count.send("Tracing.start", { transferMode: "ReturnAsStream", traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "blink.user_timing"] } });
    await ui.evaluate(`(() => { const now = () => document.body.offsetWidth; now(); performance.mark("gp-from"); const undo = (${change})(); now(); performance.mark("gp-to"); undo(); now(); })()`);
    const over = new Promise((r) => count.once("Tracing.tracingComplete", r));
    await count.send("Tracing.end");
    const { stream } = await over;
    let text = "";
    for (let r = {}; !r.eof;) { r = await count.send("IO.read", { handle: stream }); text += r.base64Encoded ? Buffer.from(r.data, "base64") : r.data; }
    const events = JSON.parse(text).traceEvents, from = events.find((e) => e.name === "gp-from"), to = events.find((e) => e.name === "gp-to");
    touched[name] = events.filter((e) => e.name === "UpdateLayoutTree" && e.tid === from.tid && e.pid === from.pid && e.ts >= from.ts && e.ts <= to.ts).reduce((n, e) => n + (e.args.elementCount ?? 0), 0);
  }
  const all = await ui.evaluate(() => document.querySelectorAll("*").length);
  console.log(`   (of ${all} elements in the window: ${Object.entries(touched).map(([k, n]) => `${k}: ${n}`).join(", ")})`);
  check("a small change leaves the rest of the window alone", Object.values(touched).every((n) => n > 0 && n < 60), touched);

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
