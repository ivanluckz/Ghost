// End-to-end test of the glass on the browser's own pages, in the real app with "glass": "full" (no model
// calls): on the new tab, on Settings and in the history every piece has its lens, nothing around a piece
// blinds it and no piece scrolls itself · the page about passwords has no glass script, and is frosted and
// readable all the same · a page that reloads itself has no lens · on paper there is no wall and no glass ·
// an address that leads nowhere still gets a page, and a title without a space breaks.
//   node test/e2e-page-glass.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-page-glass-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, glass: "full", theme: "night" }));
fs.writeFileSync(path.join(userData, "history.json"), JSON.stringify(Array.from({ length: 80 }, (_, i) => ({ url: `https://example.test/page/${i}`, title: `Page number ${i}`, ts: Date.now() - i * 2400e3 }))));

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
  if (!cond) { failures++; if (extra !== "") console.log(`   ${JSON.stringify(extra).slice(0, 700)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };

// Every piece of glass you can see on a page, and what is wrong with it. A piece shows nothing of what is
// behind it when something around it fades, masks, clips, blends or filters it, or is glass itself; an
// animation that has ended but still holds such a value (fill "both") does the same without being seen.
const survey = (p) => p.evaluate(() => {
  const name = (e) => (e.id ? `#${e.id}` : `${e.tagName.toLowerCase()}.${[...e.classList].join(".")}`);
  const out = { pieces: [], noLens: [], blind: [], scrolls: [] };
  for (const g of document.querySelectorAll("[data-lg]")) {
    if (!g.getClientRects().length || !g.checkVisibility({ visibilityProperty: true })) continue;
    const own = getComputedStyle(g);
    out.pieces.push(name(g));
    if (!/url\("?#lg/.test(own.backdropFilter)) out.noLens.push(name(g));
    if (/auto|scroll/.test(`${own.overflowX} ${own.overflowY}`)) out.scrolls.push(name(g));
    for (let e = g.parentElement; e && e !== document.documentElement; e = e.parentElement) {
      const c = getComputedStyle(e);
      const why = [["opacity", "1"], ["filter", "none"], ["maskImage", "none"], ["clipPath", "none"], ["mixBlendMode", "normal"], ["backdropFilter", "none"]].filter(([k, plain]) => c[k] !== plain).map(([k]) => `${k} ${c[k]}`);
      if (/opacity|filter|mask/.test(c.willChange)) why.push(`will-change ${c.willChange}`);
      for (const a of e.getAnimations()) if (/both|forwards/.test(a.effect.getTiming().fill) && a.effect.getKeyframes().some((f) => "opacity" in f || "filter" in f)) why.push(`${a.animationName} holds on`);
      if (why.length) out.blind.push(`${name(g)} in ${name(e)}: ${why.join(", ")}`);
    }
  }
  return out;
});

const connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  const connect = async () => connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`));
  await connect();
  const pageWhere = async (test) => { // a view made since the last connection only shows up in a new one
    for (let i = 0; i < 4; i++) {
      const p = await until(async () => { for (const p of connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()))) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; }, 4000);
      if (p) return p;
      await connect();
    }
    return null;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  const errors = [];
  work.on("pageerror", (e) => errors.push(e.message));
  const go = async (url) => {
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => (await work.evaluate(() => location.href)).startsWith(url));
    await work.waitForLoadState("load").catch(() => {});
  };
  // The pixels of a place on the page. The picture is read in the main window: its policy allows pictures
  // made of data, the one of the page about passwords doesn't need to.
  const pixels = async (clip) => ui.evaluate(async (b64) => {
    const im = new Image(); im.src = `data:image/png;base64,${b64}`; await im.decode();
    const c = document.createElement("canvas"); c.width = im.width; c.height = im.height;
    const g = c.getContext("2d"); g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data, out = [];
    for (let i = 0; i < d.length; i += 4) out.push([d[i], d[i + 1], d[i + 2]]);
    return out;
  }, (await work.screenshot({ clip })).toString("base64"));
  // Does this piece see what is behind it? Then turning its filter into an inversion changes its picture.
  const sees = async (sel) => {
    const clip = await work.$eval(sel, (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width * 0.3, y: r.y + 5, width: 40, height: 5 }; });
    const mean = (all) => [0, 1, 2].map((k) => all.reduce((s, p) => s + p[k], 0) / all.length);
    const paint = (v) => work.$eval(sel, (el, v) => { el.style.transition = "none"; el.style.backdropFilter = v; }, v);
    await paint("none"); const plain = mean(await pixels(clip));
    await paint("invert(1)"); const turned = mean(await pixels(clip));
    await paint("");
    return Math.max(...plain.map((v, k) => Math.abs(v - turned[k])));
  };
  // The contrast of a text with what is really behind it: its words are hidden, their place is photographed,
  // and the colour is compared with every pixel there. The answer is the worst of them but for one in twenty.
  const contrast = async (sel) => {
    const at = await work.$eval(sel, (el) => {
      el.scrollIntoView({ block: "nearest" });
      const range = document.createRange(); range.selectNodeContents(el);
      const r = range.getBoundingClientRect(), rgb = getComputedStyle(el).color.match(/[\d.]+/g).slice(0, 3).map(Number);
      el.style.color = "transparent";
      return { rgb, clip: { x: r.x, y: r.y, width: Math.max(2, Math.min(r.width, 200)), height: Math.max(2, r.height) } };
    });
    await sleep(400); // the colour fades
    const all = await pixels(at.clip);
    await work.$eval(sel, (el) => { el.style.color = ""; });
    const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const word = lum(at.rgb), ratios = all.map((c) => { const b = lum(c); return (Math.max(b, word) + 0.05) / (Math.min(b, word) + 0.05); }).sort((a, b) => a - b);
    return Math.round(ratios[Math.floor(ratios.length / 20)] * 10) / 10;
  };

  // ---------- The three pages people see most ----------
  const glassy = async (name, least, piece) => {
    let last = null;
    await until(async () => { last = await survey(work); return last.pieces.length >= least && !last.noLens.length; }); // a lens is cut a moment after its piece appears
    check(`${name}: every piece of glass has its lens`, last?.pieces.length >= least && !last.noLens.length && (await work.evaluate(() => document.documentElement.dataset.glass)) === "full", last);
    check(`${name}: nothing around a piece blinds it`, last && !last.blind.length, last?.blind);
    check(`${name}: no piece of glass scrolls itself`, last && !last.scrolls.length, last?.scrolls);
    const change = await sees(piece);
    check(`${name}: ${piece} shows what is behind it`, change > 12, change);
  };
  await until(() => work.evaluate(() => document.querySelector(".nt").classList.contains("is-ready")));
  await work.waitForTimeout(1200); // its pieces come in one after another
  await glassy("new tab", 4, "#nt-search");
  await work.locator("#nt-customize").click();
  await until(() => work.evaluate(() => !document.querySelector("#nt-panel").hidden));
  await work.waitForTimeout(900);
  const sheet = await survey(work);
  check("new tab: the Customize sheet is glass over the page, too", sheet.pieces.includes("#nt-panel") && !sheet.noLens.length && !sheet.blind.length, sheet);
  await go("ghost://settings");
  await glassy("settings", 2, ".gp-side");
  const parts = await work.evaluate(() => {
    const side = document.querySelector(".gp-side-nav");
    return { inner: side.scrollHeight > side.clientHeight && /auto|scroll/.test(getComputedStyle(side).overflowY), pieces: document.querySelectorAll(".hs-head[data-lg]").length };
  });
  check("settings: the list inside the sidebar scrolls instead", parts.inner && parts.pieces === 6, parts);
  await go("ghost://history");
  await glassy("history", 2, ".gp-side");
  await work.evaluate(() => scrollTo({ top: 900, behavior: "instant" }));
  const over = await work.evaluate(() => {
    const bar = document.querySelector(".search[data-lg]").getBoundingClientRect();
    return { top: Math.round(bar.top), rows: [...document.querySelectorAll(".row")].filter((r) => { const b = r.getBoundingClientRect(); return b.bottom > bar.top && b.top < bar.bottom; }).length };
  });
  check("history: the search bar stays, and rows pass under it", over.top >= 0 && over.top < 40 && over.rows > 0, over);

  // ---------- On paper ----------
  const paper = async (name) => {
    await work.emulateMedia({ media: "print" });
    const left = await work.evaluate(() => ({
      wall: [...document.querySelectorAll(".lg-wall, .gp-aurora")].filter((e) => e.checkVisibility()).length,
      glass: [...document.querySelectorAll("*")].filter((e) => e.checkVisibility() && getComputedStyle(e).backdropFilter !== "none").map((e) => e.className),
      side: document.querySelector(".gp-side")?.checkVisibility() ?? false,
      dark: getComputedStyle(document.querySelector("h1")).color,
      sheet: getComputedStyle(document.documentElement).colorScheme, night: !document.body.classList.contains("theme-day"),
    }));
    await work.emulateMedia({ media: null });
    check(`${name} on paper: no wall, no glass, no sidebar, dark words`, !left.wall && !left.glass.length && !left.side && /^rgb\((\d|[1-7]\d), (\d|[1-7]\d), (\d|[1-7]\d)\)$/.test(left.dark), left);
    // The sheet takes its colour from the root's scheme: left dark, it prints dark words on black.
    check(`${name} on paper: the sheet is light, by Night too`, left.night && left.sheet === "light", left);
  };
  await paper("history");
  await go("ghost://settings");
  await paper("settings");

  // ---------- Pages without the script ----------
  await go("ghost://vault");
  const vault = await work.evaluate(() => {
    const side = getComputedStyle(document.querySelector(".gp-side"));
    return { tier: document.documentElement.dataset.glass, engine: !!window.GpGlass || !!document.querySelector('script[src*="liquid-glass"]'), lens: document.querySelectorAll('[style*="--lg-lens"]').length, filter: side.backdropFilter };
  });
  check("the page about passwords has no glass script", !vault.engine && !vault.lens, vault);
  check("and is frosted by the stylesheet alone", vault.tier === "frosted" && /blur\(/.test(vault.filter) && !/url\(/.test(vault.filter), vault);
  check("its sidebar shows what is behind it", (await sees(".gp-side")) > 12);
  const words = {};
  for (const sel of ["h1", ".lede", ".gp-side a.gh.in span", ".gp-side a.it.on", ".gp-side a.it:not(.on)", ".gp-crumb span", ".card p"]) words[sel] = await contrast(sel).catch((e) => e.message);
  check("and its words can be read (contrast of 4.5 or more)", Object.values(words).every((v) => v >= 4.5), words);
  await go("ghost://performance");
  const own = await work.evaluate(() => ({ engine: !!window.GpGlass, lens: document.querySelectorAll('[style*="--lg-lens"]').length, tier: document.documentElement.dataset.glass, glass: getComputedStyle(document.querySelector(".gp-side")).backdropFilter }));
  check("a page that reloads itself has frosted glass and never a lens", !own.engine && !own.lens && own.tier === "frosted" && /blur\(/.test(own.glass), own);

  // ---------- What no list of pages shows ----------
  await go("ghost://nowhere");
  const lost = await work.evaluate(() => {
    const link = document.querySelector(".fx-empty-sub a"), h1 = document.querySelector("h1"), said = h1?.textContent;
    if (h1) h1.textContent = "Rates".repeat(60); // a title without a single space
    return { said, side: !!document.querySelector('.gp-side a[href="ghost://history"]'), to: link?.getAttribute("href"), blue: link && /0, 0, 238|158, 158, 255/.test(getComputedStyle(link).color), wide: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  check("an address that leads nowhere still gets one of our pages", lost.said === "Not found." && lost.side && lost.to === "ghost://settings" && !lost.blue, lost);
  await ui.fill("#address", "ghost://newtab");
  await ui.press("#address", "Enter");
  check("ghost://newtab in the address bar opens the new tab", await until(() => work.evaluate(() => location.href.includes("newtab.html") && !!document.querySelector("#nt-search"))), await work.evaluate(() => location.href).catch(() => ""));
  check("a title without a space breaks and never pushes the page wide", lost.wide <= 0, lost);
  check("no page had an error", !errors.length, errors);
} catch (e) {
  check("the test ran to the end", false, e.message + appLog.join("").slice(-400));
} finally {
  for (const c of connections) await c.close().catch(() => {});
  await new Promise((done) => { app.once("exit", done); app.kill(); setTimeout(() => app.kill("SIGKILL"), 8000).unref(); }); // it still writes while it closes
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `\n${failures} failed` : "\nAll passed");
process.exit(failures ? 1 : 0);
