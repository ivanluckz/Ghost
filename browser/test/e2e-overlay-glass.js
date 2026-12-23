// End-to-end test of the glass in the views above the web page, in the real app with "glass": "full" (no model
// calls). Each is a page of its own in a see-through view (electron/lazy-view.js), so a change of style can lose the
// glass without any error, and a view that stays too long or reaches too far takes the page's clicks. So the address
// bar's suggestions, the command palette, the tab preview, the link peek and the "add web panel" sheet are opened the
// way a person opens them: every piece has its lens, nothing around it blinds it, it doesn't scroll itself and comes
// to rest · a click beside the suggestions reaches the page · Escape closes, the glass goes all the way back before
// its view does, and the page has the mouse again · a list that grows keeps its frost while its new lens is cut ·
// another theme is there at once, also in the lenses · on "frosted" the lens is gone, on "solid" every filter is, and nothing shines through.
//   node test/e2e-overlay-glass.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-overlay-glass-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, glass: "full", theme: "night" }));
fs.writeFileSync(path.join(userData, "history.json"), JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ url: `https://harbour.test/ferry/${i}`, title: `Ferry timetable ${i}`, ts: Date.now() - i * 3600e3 }))));

// The page below the views counts its clicks. Its text runs the whole way down, so there is something to see through.
let arrive = null; // lets /late answer
const late = new Promise((r) => { arrive = r; });
const server = http.createServer(async (req, res) => {
  if (req.url === "/late") await late;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(req.url === "/next" ? "<!doctype html><title>The next page</title><h1>The next page</h1>"
    : `<!doctype html><title>The page below</title><body style="margin:0;font:20px/1.6 sans-serif"><p style="margin:420px 60px 0"><a id="link" href="/next">The next page</a></p>${"<p style='margin:20px 60px'>The first boat leaves at seven, and the last one back is at half past six.</p>".repeat(40)}
       <script>window.clicks = 0; addEventListener("click", () => window.clicks++);</script>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["--inspect=0", "."], {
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
// (With the glass drawn by the processor a frame takes long on a busy machine, so everything here waits for a state, never for a time.)
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(120); } return null; };

// Runs in a view: its glass, and what is wrong with it. A piece shows nothing of what is below it when something around
// it fades, masks, clips, blends or filters, or is glass itself; an animation that is over but keeps such a value does the
// same without being seen. "restless": something still moves the glass or what it lies in.
const SURVEY = () => {
  const name = (e) => (e.id ? `#${e.id}` : e.classList[0] ? `.${e.classList[0]}` : e.localName);
  const out = { tier: document.documentElement.dataset.glass ?? null, pieces: [], bare: [], blind: [], scrolls: [], restless: [] };
  for (const g of document.querySelectorAll("[data-lg]")) {
    if (g.offsetWidth < 8 || !g.checkVisibility({ visibilityProperty: true })) continue;
    const own = getComputedStyle(g), full = g.matches(".lg-plate") ? `${name(g.parentElement)} > plate` : name(g);
    out.pieces.push(full);
    if (!g.style.getPropertyValue("--lg-lens") || !own.backdropFilter.includes("url(")) out.bare.push(full);
    if (/auto|scroll/.test(`${own.overflowX} ${own.overflowY}`)) out.scrolls.push(full);
    for (let e = g; e; e = e.parentElement) {
      for (const a of e.getAnimations()) if (a.playState === "running") out.restless.push(`${full}: ${a.animationName ?? a.transitionProperty ?? "an animation"} on ${name(e)}`);
      if (e === g) continue;
      const c = getComputedStyle(e);
      const why = [["opacity", "1"], ["filter", "none"], ["maskImage", "none"], ["clipPath", "none"], ["mixBlendMode", "normal"], ["backdropFilter", "none"]].filter(([k, plain]) => c[k] !== plain).map(([k]) => `${k} ${c[k]}`);
      if (/opacity|filter|mask/.test(c.willChange)) why.push(`will-change ${c.willChange}`);
      if (e !== document.documentElement && c.viewTransitionName && c.viewTransitionName !== "none") why.push("view-transition-name"); // (Chrome names the root itself)
      for (const a of e.getAnimations()) if (/both|forwards/.test(a.effect.getTiming().fill) && a.effect.getKeyframes().some((f) => "opacity" in f || "filter" in f)) why.push(`${a.animationName} holds on`);
      if (why.length) out.blind.push(`${full} in ${name(e)}: ${why.join(", ")}`);
    }
  }
  return out;
};

const connections = [];
let wire = null;
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  const connect = async () => connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`));
  await connect();
  const find = async (test) => { for (const p of connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()))) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test) => { for (let i = 0; i < 5; i++) { const p = await until(() => find(test), 3000); if (p) return p; await connect(); } return null; }; // (a view made since the last connection only shows up in a new one)
  const viewOf = (file) => pageWhere((href) => href.split(/[?#]/)[0].endsWith(`ui/${file}`));

  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  await ui.fill("#address", `${web}/`);
  await ui.press("#address", "Enter");
  const page = await pageWhere((href) => href === `${web}/`);
  check("a web page is open below the views", !!page);
  const clicks = () => page.evaluate(() => window.clicks);
  await ui.keyboard.press("Control+t"); // (a second tab, for the preview)
  await until(async () => (await ui.locator("#tabs .gp-tab").count()) === 2);
  await ui.locator("#tabs .gp-tab .gp-tab-hit").first().click();
  await until(() => page.evaluate(() => document.visibilityState === "visible"));

  // Which views are up only the main process knows: a page with a test attached says "visible" even when it is hidden.
  const address = await until(async () => /Debugger listening on (ws:\S+)/.exec(appLog.join(""))?.[1]);
  const waiting = new Map();
  wire = new WebSocket(address);
  await new Promise((r, j) => { wire.onopen = r; wire.onerror = j; });
  wire.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result?.result?.value); waiting.delete(d.id); };
  wire.onclose = () => { for (const r of waiting.values()) r(null); waiting.clear(); };
  let asked = 0;
  const main = (code) => new Promise((r) => { if (wire.readyState !== 1) return r(null); waiting.set(++asked, r); wire.send(JSON.stringify({ id: asked, method: "Runtime.evaluate", params: { returnByValue: true, awaitPromise: true,
    expression: `(async () => { const { app, BrowserWindow } = process.getBuiltinModule("module").createRequire(${JSON.stringify(path.resolve("electron/main.js"))})("electron"); const up = (url) => BrowserWindow.getAllWindows()[0].contentView.children.some((v) => v.webContents?.getURL() === url && v.getVisible()); ${code} })()` } })); });
  const shown = (view) => main(`return up(${JSON.stringify(view.url())});`);
  const settled = (view, piece) => until(() => view.evaluate((piece) => { const el = document.querySelector(piece); return !!el && !el.hidden && !el.matches(".ov-away, .ov-open, .ov-shut"); }, piece), 30000);
  const glassy = async (label, view, piece) => {
    await settled(view, piece);
    let last = null;
    await until(async () => { last = await view.evaluate(SURVEY); return last.pieces.length && !last.bare.length && !last.restless.length; }, 30000); // (a lens is cut a moment after its piece appears)
    check(`${label}: every piece of glass has its lens`, last?.tier === "full" && last.pieces.includes(`${piece} > plate`) && !last.bare.length, last);
    check(`${label}: nothing around a piece blinds it, and none scrolls itself`, last && !last.blind.length && !last.scrolls.length, [last?.blind, last?.scrolls]);
    check(`${label}: it comes to rest`, last && !last.restless.length, last?.restless);
  };
  // Closes a view and says how long its glass had to go back before the view went (its exit takes 180 ms), or null if the view stayed.
  const leave = async (view, piece, act) => {
    const gone = main(`for (const end = Date.now() + 15000; Date.now() < end; await new Promise((r) => setTimeout(r, 4))) if (!up(${JSON.stringify(view.url())})) return Date.now(); return null;`);
    await view.evaluate((piece) => { const el = document.querySelector(piece); window.__left = 0; new MutationObserver(() => { if (!window.__left && el.classList.contains("ov-shut")) window.__left = Date.now(); }).observe(el, { attributes: true, attributeFilter: ["class"] }); }, piece);
    await act();
    const at = await gone, left = await view.evaluate(() => window.__left);
    return at && (left ? at - left : 0);
  };
  const goes = (label, ms) => check(`${label}: Escape closes it, and its view waits for the glass to go back`, ms >= 90, ms); // (190 ms less what the message took; a view that goes at once gives about 0)

  // ---------- Over every page ----------
  // Pages and the views over them lie on one stack, and the second tab was made after the ghost.
  let stack = null;
  const over = await until(async () => {
    stack = await main(`return BrowserWindow.getAllWindows()[0].contentView.children.map((v) => v.webContents?.getURL().replace(/^file:.*\\/ui\\//, "ui/") ?? "");`);
    const ghost = stack.indexOf("ui/ghost-buddy.html"), pages = stack.flatMap((u, i) => (/^ui\/(?!newtab\.html)/.test(u) ? [] : [i]));
    return ghost > -1 && pages.length === 2 ? { ghost, pages } : null;
  });
  check("the ghost lies over a page opened after it", !!over && over.pages.every((i) => i < over.ghost), stack);

  // ---------- Suggestions ----------
  const type = async (text, rows = 3) => { // like a person: the address bar keeps the focus, the list opens below it
    await ui.bringToFront();
    await ui.locator("#address").click();
    await ui.locator("#address").fill("");
    await ui.locator("#address").pressSequentially(text, { delay: 30 });
    const view = await viewOf("suggest.html");
    await until(async () => (await shown(view)) && (await view.locator(".row").count()) >= rows);
    return view;
  };
  const list = await type("ferry");
  await glassy("suggestions", list, "#pop");
  const box = await list.evaluate(() => { const r = document.querySelector("#pop").getBoundingClientRect(); return { left: r.left, right: innerWidth - r.right, below: innerHeight - r.bottom, middle: r.top + r.height / 2 }; });
  check("suggestions: the view leaves room for the shadow", box.left >= 20 && box.right >= 20 && box.below >= 36, box);
  await ui.keyboard.press("ArrowDown");
  await ui.keyboard.press("ArrowDown");
  const chosen = await until(() => list.evaluate(() => {
    const row = document.querySelector(".row.sel"), glass = getComputedStyle(document.querySelector("#list"), "::before"), r = row?.getBoundingClientRect(), top = document.querySelector("#list").getBoundingClientRect().top;
    return r && glass.content !== "none" && Math.abs(parseFloat(glass.top) - (r.top - top)) < 1.5 ? [...row.parentElement.children].indexOf(row) + 1 : null;
  }));
  check("suggestions: the bright piece lies under the row the arrow keys chose", chosen === 2, chosen);
  const before = await clicks();
  await list.mouse.click(6, box.middle); // beside the list, inside its view
  check("suggestions: a click beside the list reaches the page", !!(await until(async () => (await clicks()) === before + 1)), [before, await clicks()]);
  // (That closes the list when nobody is testing. A page with a test attached never hears that it lost the keyboard, so here the list stays.)
  check("suggestions: and gives the page the keyboard", !!(await until(() => main(`return BrowserWindow.getAllWindows()[0].contentView.children.some((v) => v.webContents?.getURL() === ${JSON.stringify(`${web}/`)} && v.webContents.isFocused());`))));
  // The list changes its size, and here the page decides when a new lens is ready, as a slow machine would: `go` lets the ones that wait go on.
  const lens = () => list.evaluate(() => {
    const g = document.querySelector("#pop > .lg-plate"), f = document.getElementById(/#(lg\d+)/.exec(g.style.getPropertyValue("--lg-lens"))?.[1]);
    return { piece: g.offsetHeight, lens: f && +f.getAttribute("height"), drawn: /url\("?#lg\d/.test(getComputedStyle(g).backdropFilter) };
  });
  const fits = (rows) => until(async () => { const l = await lens(); return l.piece === 12 + rows * 40 && l.lens === l.piece && l.drawn && l; });
  const frames = () => list.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await type("qqqq", 1);
  check("suggestions: a list of one row has a lens of its own", !!(await fits(1)), await lens());
  await list.evaluate(() => {
    const decode = HTMLImageElement.prototype.decode; let waits = [];
    HTMLImageElement.prototype.decode = function () { return new Promise((r) => waits.push(r)).then(() => decode.call(this)); };
    window.__go = () => { for (const r of waits.splice(0)) r(); };
    window.__free = () => { HTMLImageElement.prototype.decode = decode; window.__go(); };
  });
  await ui.locator("#address").fill("ferry");
  await until(async () => (await lens()).piece > 100);
  await frames();
  const grew = await lens();
  check("suggestions: a list that grows has frost all over while its new lens is cut", grew.lens < grew.piece && !grew.drawn, grew);
  await list.evaluate(() => window.__go());
  check("suggestions: and then the new lens", !!(await until(async () => { const l = await lens(); return l.piece > 100 && l.lens === l.piece && l.drawn; })), await lens());
  // Shorter and long again before the short one's lens is there: that one comes too late and must not stay.
  await ui.locator("#address").fill("qqqq");
  await until(async () => (await lens()).piece < 100);
  await frames();
  await ui.locator("#address").fill("ferry");
  await until(async () => (await lens()).piece > 100);
  await frames();
  await list.evaluate(() => window.__free());
  await sleep(300);
  check("suggestions: a lens that comes too late for its size doesn't stay", !!(await until(async () => { const l = await lens(); return l.piece > 100 && l.lens === l.piece && l.drawn; })), await lens());
  await settled(list, "#pop");
  goes("suggestions", await leave(list, "#pop", () => ui.locator("#address").press("Escape")));

  // ---------- The command palette ----------
  const openPalette = async () => {
    await ui.bringToFront();
    await ui.locator("#address").click();
    await ui.keyboard.press("Control+k");
    const view = await viewOf("palette.html");
    await until(async () => (await shown(view)) && (await view.locator(".pal-row").count()) > 3 && (await view.locator("#q").inputValue()) === "");
    return view;
  };
  let palette = await openPalette();
  await glassy("palette", palette, "#pal");
  const words = await palette.evaluate(() => ({ rows: document.querySelectorAll(".pal-row").length, faint: [...document.querySelectorAll("#pal > *, .pal-row, .pal-title")].filter((e) => +getComputedStyle(e).opacity < 1 || !e.checkVisibility({ visibilityProperty: true })).length }));
  check("palette: its words are all there", words.rows > 10 && !words.faint, words);
  goes("palette", await leave(palette, "#pal", () => palette.keyboard.press("Escape")));
  const was = await clicks();
  await page.mouse.click(500, 300);
  check("palette: then the page has the mouse again", !(await shown(palette)) && !!(await until(async () => (await clicks()) === was + 1)), [was, await clicks()]);
  // On its way out the sheet covers the whole window for a moment, and a click there is meant for the page.
  await openPalette();
  await settled(palette, "#pal");
  const then = await clicks();
  const quick = await palette.evaluate(() => new Promise((done) => {
    const pal = document.querySelector("#pal");
    new MutationObserver((_, watch) => { if (pal.classList.contains("ov-shut")) { watch.disconnect(); done(getComputedStyle(pal).pointerEvents); } }).observe(pal, { attributes: true, attributeFilter: ["class"] });
    window.overlay.send("palette:close");
  }));
  await palette.mouse.click(500, 420).catch(() => {}); // (no matter if the view is gone by now)
  if (!(await until(async () => (await clicks()) === then + 1, 1500))) await page.mouse.click(500, 420);
  check("palette: a click while it leaves is not lost", quick === "none" && (await clicks()) === then + 1, [quick, then, await clicks()]);
  // Letters typed right after Ctrl+K can reach the palette's page before the message that opens it. (Here: long before.)
  await openPalette();
  await palette.keyboard.type("old words");
  await palette.keyboard.press("Escape");
  await until(async () => !(await shown(palette)));
  await palette.keyboard.type("ferry");
  await ui.keyboard.press("Control+k");
  await settled(palette, "#pal");
  const early = await palette.evaluate(() => [document.querySelector("#q").value, document.querySelectorAll(".pal-row").length]);
  check("palette: letters that are quicker than the sheet stay", early[0] === "ferry" && early[1] > 0 && early[1] < words.rows, early);
  await palette.keyboard.press("Escape");
  await until(async () => !(await shown(palette)));
  // The first letters can also be here before its very first opening, so the field takes the keyboard while there is nothing to see yet.
  check("palette: its field has the keyboard before the sheet is there", await palette.evaluate(() => {
    const pal = document.querySelector("#pal"), q = document.querySelector("#q");
    pal.classList.add("ov-away"); q.blur(); q.focus();
    const ok = document.activeElement === q && getComputedStyle(q).opacity === "0";
    pal.classList.remove("ov-away");
    return ok;
  }));
  await openPalette(); // (waits for an empty field)
  check("palette: and the next time it starts empty", (await palette.locator("#q").inputValue()) === "", await palette.locator("#q").inputValue());
  await palette.keyboard.press("Escape");
  await until(async () => !(await shown(palette)));
  // Typing and then Ctrl+K: the list must not lie under the sheet.
  await type("ferry");
  await ui.keyboard.press("Control+k");
  await until(() => shown(palette));
  check("palette: opened over the suggestions, it sends them away", !!(await until(async () => !(await shown(list)))));
  await palette.keyboard.press("Escape");
  await until(async () => !(await shown(palette)));

  // ---------- The tab preview ----------
  await ui.mouse.move(600, 300);
  const tab = await ui.locator("#tabs .gp-tab").first().boundingBox();
  await ui.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2, { steps: 4 });
  const preview = await viewOf("preview.html");
  await until(() => shown(preview));
  await glassy("tab preview", preview, "#card");
  const stays = await leave(preview, "#card", () => ui.mouse.move(600, 300, { steps: 3 }));
  check("tab preview: it goes back into its tab", stays >= 90, stays);

  // ---------- Link peek ----------
  await page.bringToFront();
  // The page joins its card only when the glass is there, so until then the card's own view must have the keyboard (Esc, Ctrl+Enter).
  await main(`globalThis.__keys = []; app.on("web-contents-created", (_, wc) => wc.on("focus", () => __keys.push(wc.id)));`);
  await page.locator("#link").click({ modifiers: ["Shift"] });
  const peek = await viewOf("peek.html");
  await until(() => shown(peek));
  const keys = await main(`return { went: __keys, card: BrowserWindow.getAllWindows()[0].contentView.children.find((v) => v.webContents?.getURL().endsWith("ui/peek.html")).webContents.id };`);
  check("link peek: its card has the keyboard before the page is there", !!keys && keys.went[0] === keys.card, keys);
  await glassy("link peek", peek, "#card");
  const next = await pageWhere((href) => href === `${web}/next`);
  check("link peek: the page lies in it", !!(await until(() => shown(next))));
  goes("link peek", await leave(peek, "#card", () => peek.keyboard.press("Escape")));

  // ---------- Add a web panel ----------
  const run = async (command) => {
    palette = await openPalette();
    await palette.locator("#q").fill(command);
    await until(async () => (await palette.locator(".pal-row").first().textContent()).toLowerCase().includes(command.toLowerCase()));
    await palette.keyboard.press("Enter");
  };
  await ui.evaluate(() => window.api.send("panels:add"));
  const add = await viewOf("panel-add.html");
  await until(() => shown(add));
  await glassy("add web panel", add, "#card");
  goes("add web panel", await leave(add, "#card", () => add.keyboard.press("Escape")));

  // ---------- Another theme ----------
  // A lens calms what is bright by Night and what is dark by Day, so each half of the day has its own. A piece that is
  // away while the theme changes has no size to cut a new one for (the ghost's menu came back with a grey middle).
  const ghost = await viewOf("ghost-buddy.html");
  const mood = () => ghost.evaluate(() => {
    const g = document.querySelector("#menu > .lg-plate"), id = /#(lg\d+)/.exec(g.style.getPropertyValue("--lg-lens"))?.[1], lens = id && document.getElementById(id);
    if (!g.offsetWidth || !lens) return null;
    const half = ["night", "day"].filter((half) => lens.innerHTML.includes(document.querySelector(`#lg-calm-${half} feColorMatrix`).getAttribute("values")));
    return { half: half.join(" "), want: getComputedStyle(g).getPropertyValue("--lg-calm") };
  });
  const menu = (on) => until(async () => { // (it goes by itself after a few seconds)
    if ((await ghost.evaluate(() => { const m = document.querySelector("#menu"); return !m.hidden && !m.matches(".ov-shut"); })) !== on) await ghost.locator("#ghost .hit").dispatchEvent("contextmenu");
    return on ? mood() : ghost.evaluate(() => document.querySelector("#menu").hidden);
  });
  const night = await menu(true);
  await menu(false);
  await run("Switch to day theme");
  await openPalette();
  const ink = await until(() => palette.evaluate(() => { const row = document.querySelector(".pal-row:not(.sel)"); if (!document.body.classList.contains("theme-day") || !row) return null; const probe = document.body.appendChild(document.createElement("i")); probe.style.color = "var(--gp-text-1)"; const want = getComputedStyle(probe).color; probe.remove(); return { is: getComputedStyle(row).color, want, fading: document.getAnimations().filter((a) => a instanceof CSSTransition && a.effect.target.closest(".pal-row")).map((a) => a.transitionProperty) }; }));
  check("another theme: the palette opens in its colours, nothing fades over from the old ones", !!ink && ink.is === ink.want && !ink.fading.length, ink);
  await settled(palette, "#pal");
  await palette.keyboard.press("Escape");
  await until(async () => !(await shown(palette)));

  await until(() => ghost.evaluate(() => document.body.classList.contains("theme-day")));
  const day = await menu(true);
  check("another theme: a piece that was away meanwhile comes back with a lens for it", night?.half === "night" && night.want.includes("night") && day?.half === "day" && day.want.includes("day"), [night, day]);
  await menu(false);

  // ---------- Frosted, and none at all ----------
  // Every filter in a view, and how much of what is below its piece shines through (0 to 255; the picture has no ground of its own).
  const filters = (view) => view.evaluate(() => { const all = []; for (const e of document.querySelectorAll("*")) for (const part of [null, "::before", "::after"]) { const f = getComputedStyle(e, part).backdropFilter; if (f && f !== "none") all.push(f); } return all; });
  const shines = async (view, piece) => {
    const clip = await view.evaluate((piece) => { const r = document.querySelector(piece).getBoundingClientRect(); return { x: r.x + r.width / 2 - 60, y: r.y + 4, width: 120, height: 8 }; }, piece);
    return ui.evaluate(async (b64) => {
      const im = new Image(); im.src = `data:image/png;base64,${b64}`; await im.decode();
      const c = document.createElement("canvas"); c.width = im.width; c.height = im.height;
      const g = c.getContext("2d"); g.drawImage(im, 0, 0);
      return 255 - g.getImageData(0, 0, c.width, c.height).data.filter((_, i) => i % 4 === 3).reduce((a, b) => Math.min(a, b), 255);
    }, (await view.screenshot({ clip, omitBackground: true })).toString("base64"));
  };
  const tier = (view, want) => until(async () => (await view.evaluate(() => document.documentElement.dataset.glass)) === want);

  await run("Liquid glass: frosted");
  await openPalette();
  await tier(palette, "frosted");
  await settled(palette, "#pal");
  const frost = await filters(palette);
  check("frosted: the palette is frosted, without a lens", frost.length > 0 && frost.every((f) => /blur\(/.test(f) && !/url\("?#lg\d/.test(f)), frost); // (#lg-calm-… is no lens)
  const through = await shines(palette, "#pal");
  check("frosted: the page shines through it", through > 20, through);
  await palette.keyboard.press("Escape");
  await until(async () => !(await shown(palette)));

  await run("Liquid glass: off");
  await openPalette();
  await tier(palette, "solid");
  await settled(palette, "#pal");
  check("solid: nothing in the palette is filtered", (await tier(palette, "solid")) && !(await filters(palette)).length, await filters(palette));
  check("solid: and nothing shines through", (await shines(palette, "#pal")) === 0, await shines(palette, "#pal"));
  goes("solid, the palette", await leave(palette, "#pal", () => palette.keyboard.press("Escape")));
  await type("ferry");
  await tier(list, "solid");
  await settled(list, "#pop");
  check("solid: the suggestions are not filtered either, and nothing shines through", !(await filters(list)).length && (await shines(list, "#pop")) === 0, [await filters(list), await shines(list, "#pop")]);
  await ui.locator("#address").press("Escape");
  check("solid: the suggestions close", !!(await until(async () => !(await shown(list)))));

  // ---------- A page that arrives while a view is open ----------
  // It takes the keyboard (Electron's habit), and what you type must not go into it.
  const holder = (file) => main(`const v = BrowserWindow.getAllWindows()[0].contentView.children.find((v) => v.webContents?.isFocused()); return v ? v.webContents.getURL().split(/[?#]/)[0].endsWith(${JSON.stringify(file)}) || v.webContents.getURL() : "nobody";`);
  await ui.locator("#address").click();
  await page.evaluate(() => { location.href = "/late"; });
  await ui.keyboard.press("Control+k"); // (not openPalette: asking the page anything waits until it has arrived)
  const had = await until(async () => (await shown(palette)) && (await holder("ui/palette.html")) === true);
  arrive();
  await page.waitForURL(`${web}/late`, { timeout: 30000 });
  await sleep(600);
  check("a page that arrives doesn't take the keyboard from the palette", had === true && (await holder("ui/palette.html")) === true, [had, await holder("ui/palette.html")]);
  await palette.keyboard.press("Escape");
  await until(async () => !(await shown(palette)));
} catch (e) {
  check("the test ran to the end", false, e.message + appLog.join("").slice(-400));
} finally {
  wire?.close();
  for (const c of connections) await c.close().catch(() => {});
  await new Promise((done) => { app.once("exit", done); app.kill(); setTimeout(() => app.kill("SIGKILL"), 8000).unref(); }); // it still writes while it closes
  server.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `\n${failures} failed` : "\nAll passed");
process.exit(failures ? 1 : 0);
