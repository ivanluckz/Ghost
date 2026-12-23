// The Liquid Glass engine and material (ui/liquid-glass.js + .css), on a small page in real Chromium:
// the lens maths, what is really drawn at the rim and in the middle, filters shared and freed, the
// quality tiers with their fallbacks, and the slow-machine watchdog. No Electron, no network.
//   node test/liquid-glass.js
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ui = process.env.LG_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../ui");
const read = (f) => fs.readFileSync(path.join(ui, f), "utf8");
const kit = read("ghost-prime.css"), css = read("liquid-glass.css"), js = read("liquid-glass.js");

let failures = 0;
function check(label, cond, out = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; console.log(`   ${JSON.stringify(out)}`.slice(0, 700)); }
}

const browser = await chromium.launch();
const errors = [];
// A page on a made-up site, answered from here. `gpu` stands in for the graphics chip's name.
async function open(body, { csp, gpu, before, day } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 600 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  const html = `<!doctype html><html class="gp${day ? " theme-day" : ""}"><head>${csp ? `<meta http-equiv="content-security-policy" content="${csp}">` : ""}
    <style>${kit}\n${css}\nbody{margin:0;height:100vh;overflow:hidden}.at{position:absolute}</style></head><body>${body}<script>${js}</script></body></html>`;
  await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: html }));
  if (gpu) await page.addInitScript((name) => {
    const real = WebGLRenderingContext.prototype.getParameter;
    WebGLRenderingContext.prototype.getParameter = function (p) { return p === 0x9246 || p === 0x1f01 ? name : real.call(this, p); };
  }, gpu);
  if (before) await before(page, ctx);
  await page.goto("http://glass.test/");
  return page;
}
const start = (page, quality = "full", drift) => page.evaluate((o) => GpGlass.start(o), { quality, ...(drift == null ? {} : { drift }) }).then(() => page.waitForTimeout(250));
const lensOf = (page, sel) => page.$eval(sel, (el) => el.style.getPropertyValue("--lg-lens"));
const stats = (page) => page.evaluate(() => GpGlass.stats);
// Grey level of every pixel in one row of a screenshot, read back in the page.
async function row(page, x, y, w) {
  const png = (await page.screenshot({ clip: { x, y, width: w, height: 1 } })).toString("base64");
  return page.evaluate(async (b64) => {
    const im = new Image(); im.src = `data:image/png;base64,${b64}`; await im.decode();
    const c = document.createElement("canvas"); c.width = im.width; c.height = 1;
    const g = c.getContext("2d"); g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, im.width, 1).data;
    return Array.from({ length: im.width }, (_, i) => (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3);
  }, png);
}

// ---------- The lens picture ----------
let page = await open(`<div class="at" data-lg="bar" style="left:40px;top:40px;width:200px;height:60px;border-radius:30px"></div>`);
const px = await page.evaluate(() => {
  const w = 200, h = 60, d = GpGlass.lensPixels(w, h, 30, 24), at = (x, y) => [...d.slice((y * w + x) * 4, (y * w + x) * 4 + 4)];
  return { mid: at(100, 30), left: at(1, 30), right: at(198, 30), top: at(100, 1), bottom: at(100, 58), corner: at(10, 10), len: d.length };
});
check("the middle doesn't bend and is fully frosted", px.mid[0] === 128 && px.mid[1] === 128 && px.mid[2] === 255 && px.mid[3] === 255, px.mid);
check("each side pulls the picture inward", px.left[0] > 200 && px.right[0] < 56 && px.top[1] > 200 && px.bottom[1] < 56, px);
check("the sides are mirrors of each other", px.left[0] + px.right[0] === 256 && px.top[1] + px.bottom[1] === 256, px);
check("a corner pulls both ways at once", px.corner[0] > 140 && px.corner[1] > 140, px.corner);
check("the rim itself is clear", px.left[2] === 0 && px.top[2] === 0, px);

// ---------- What is really on screen ----------
// Thin black and white stripes behind a bar: gone in the middle, bent (not just blurred) at the end.
const stripes = `<div class="at" style="inset:0;background:repeating-linear-gradient(90deg,#000 0 6px,#fff 6px 12px)"></div>`;
const bare = `<style>[data-lg]{background:none!important;box-shadow:none!important}[data-lg]::before,[data-lg]::after{display:none}</style>`;
page = await open(`${stripes}${bare}<div class="at" id="b" data-lg="bar" style="left:40px;top:40px;width:400px;height:60px;border-radius:30px"></div>`);
await start(page, "solid");
const plain = await row(page, 40, 70, 400);
await start(page, "frosted").then(() => page.evaluate(() => GpGlass.setQuality("frosted"))); await page.waitForTimeout(150);
const frosted = await row(page, 40, 70, 400);
await page.evaluate(() => GpGlass.setQuality("full")); await page.waitForTimeout(350);
const full = await row(page, 40, 70, 400);
const swing = (a, i, j) => Math.max(...a.slice(i, j)) - Math.min(...a.slice(i, j));
check("stripes are sharp with no glass", swing(plain, 150, 250) > 240, swing(plain, 150, 250));
check("the middle is quiet enough to put text on", swing(full, 150, 250) < 30 && swing(frosted, 150, 250) < 30, [swing(full, 150, 250), swing(frosted, 150, 250)]);
check("the rim shows the stripes, plain frost doesn't", swing(full, 2, 14) > 60 && swing(frosted, 2, 14) < 40, [swing(full, 2, 14), swing(frosted, 2, 14)]);
const turns = (a, i, j) => { let n = 0; for (let k = i + 1; k < j; k++) if ((a[k] > 128) !== (a[k - 1] > 128)) n++; return n; };
check("and the rim's stripes are squeezed, so the light really bends", turns(full, 0, 24) !== turns(plain, 0, 24), [turns(full, 0, 24), turns(plain, 0, 24)]);

// ---------- Filters are shared, recut and freed ----------
page = await open(`<div id="host"></div>`);
await start(page);
await page.evaluate(() => {
  document.getElementById("host").innerHTML = `<div><i class="at" id="a" data-lg="bar" style="left:10px;top:10px;width:120px;height:48px;border-radius:24px"></i></div>
    <i class="at" id="b" data-lg="bar" style="left:200px;top:10px;width:120px;height:48px;border-radius:24px"></i>`;
});
await page.waitForTimeout(300);
let s = await stats(page);
check("glass added later is picked up, even inside other elements", (await lensOf(page, "#a")).startsWith("url(") && s.pieces === 2, s);
check("two pieces of the same size share one filter", s.filters === 1 && (await lensOf(page, "#a")) === (await lensOf(page, "#b")), s);
await page.evaluate(() => { document.getElementById("b").style.width = "180px"; });
await page.waitForTimeout(350);
s = await stats(page);
check("a new size gets its own lens", s.filters === 2 && (await lensOf(page, "#a")) !== (await lensOf(page, "#b")), s);
const during = await page.evaluate(async () => {
  const b = document.getElementById("b"), seen = [];
  for (let i = 0; i < 12; i++) { b.style.width = `${180 + i * 9}px`; await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); if (i > 4) seen.push(b.style.getPropertyValue("--lg-lens")); }
  return { seen, filters: GpGlass.stats.filters };
});
check("while it grows every frame, frost stands in for the lens", during.seen.every((v) => v === "") && during.filters <= 2, during);
await page.waitForTimeout(450);
check("and the lens is back once it stops", (await lensOf(page, "#b")).startsWith("url("));
await page.evaluate(() => { document.getElementById("b").dataset.lg = "chip"; });
await page.waitForTimeout(250);
check("changing its kind recuts it", (await stats(page)).filters === 2 && (await lensOf(page, "#b")).startsWith("url("));
await page.evaluate(() => { document.getElementById("host").innerHTML = ""; });
await page.waitForTimeout(120);
s = await stats(page);
check("removed glass leaves nothing behind", s.pieces === 0 && s.filters === 0 && (await page.$$("svg filter:not([id^=lg-calm])")).length === 0, s);

// ---------- Tiers and fallbacks ----------
const one = `<div class="at" id="a" data-lg="panel" style="left:10px;top:10px;width:220px;height:200px"></div><div class="lg-wall"><i class="w1"></i><i class="w2"></i></div>`;
const look = (p) => p.evaluate(() => ({ tier: GpGlass.tier, attr: document.documentElement.dataset.glass, back: getComputedStyle(document.getElementById("a")).backdropFilter }));
page = await open(one, { gpu: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)" });
await start(page, "auto");
let r = await look(page);
check("software rendering gets solid glass by itself", r.tier === "solid" && r.attr === "solid" && r.back === "none", r);
page = await open(one, { gpu: "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)" });
await start(page, "auto");
r = await look(page);
check("a real graphics chip gets the full lens", r.tier === "full" && r.back.includes("url("), r);
await page.evaluate(() => GpGlass.setQuality("frosted"));
r = await look(page);
const plainFrost = (back) => /^blur\(14px\) url\("#lg-calm-night"\)/.test(back);
check("frosted blurs without a lens", r.tier === "frosted" && plainFrost(r.back), r);
await page.evaluate(() => GpGlass.setQuality("nonsense"));
check("an unknown setting means automatic", (await page.evaluate(() => GpGlass.quality)) === "auto");
for (const feature of [{ name: "prefers-reduced-transparency", value: "reduce" }, { name: "prefers-contrast", value: "more" }]) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", { features: [feature] });
  await page.evaluate(() => GpGlass.setQuality("full"));
  check(`${feature.name} wins over the setting`, (await look(page)).tier === "solid");
  await cdp.send("Emulation.setEmulatedMedia", { features: [] });
  await page.waitForTimeout(60);
  check("and full comes back when it is turned off", (await look(page)).tier === "full");
}
page = await open(one, { csp: "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" });
await start(page);
r = await look(page);
check("a page that refuses the lens picture stays frosted", plainFrost(r.back) && (await stats(page)).filters === 0, r);

// ---------- Moving only when something happens ----------
const flowing = (p) => p.evaluate(() => document.documentElement.hasAttribute("data-lg-flow"));
page = await open(one, { gpu: "Test GPU" });
await start(page, "full");
check("the wallpaper moves for a moment at the start", await flowing(page));
await page.evaluate(() => window.dispatchEvent(new Event("blur")));
check("and rests as soon as another window is in use", !(await flowing(page)));
await page.evaluate(() => GpGlass.flow(true));
check("it drifts while the agent works", (await flowing(page)) && (await page.$eval(".lg-wall .w2", (el) => getComputedStyle(el).animationPlayState)) === "running");
await page.evaluate(() => GpGlass.flow(false)); await page.waitForTimeout(1700);
check("and rests again soon after", !(await flowing(page)));
await page.mouse.move(60, 40); await page.waitForTimeout(80);
const lit = await page.$eval("#a", (el) => [el.style.getPropertyValue("--lg-lit"), el.style.getPropertyValue("--lg-x")]);
check("the rim catches the pointer's light", lit[0] === "1.00" && lit[1] === "50px", lit);
await page.mouse.move(880, 590); await page.waitForTimeout(80);
check("and lets go when it leaves", (await page.$eval("#a", (el) => el.style.getPropertyValue("--lg-lit"))) === "0");
await page.emulateMedia({ reducedMotion: "reduce" });
await page.evaluate(() => { document.documentElement.removeAttribute("data-lg-flow"); GpGlass.flow(true); });
check("reduced motion keeps it still", !(await flowing(page)));

// ---------- A machine that can't keep up ----------
page = await open(one, { gpu: "Slow GPU" });
await start(page, "auto");
check("a slow chip starts at full too", (await look(page)).tier === "full");
await page.evaluate(() => { window.__slow = true; requestAnimationFrame(function busy() { const t = performance.now(); while (performance.now() - t < 48) ; if (window.__slow) requestAnimationFrame(busy); }); GpGlass.flow(true); });
await page.waitForFunction(() => GpGlass.tier !== "full", null, { timeout: 12000 }).catch(() => {});
await page.evaluate(() => { window.__slow = false; });
check("late frames step it down one tier", (await look(page)).tier === "frosted", await look(page));
await page.reload(); await start(page, "auto");
check("which is remembered next time", (await look(page)).tier === "frosted");
await page.evaluate(() => GpGlass.setQuality("auto"));
check("until a quality is chosen by hand", (await look(page)).tier === "full");

// ---------- Controls ----------
page = await open(`<div class="lg-seg at" style="left:10px;top:10px;width:300px"><button aria-pressed="true" style="height:30px">A</button><button aria-pressed="false" style="height:30px">B</button><button aria-pressed="false" style="height:30px">C</button></div>
  <button class="lg-switch at" role="switch" aria-checked="false" style="left:10px;top:80px"><i></i></button>`);
const thumb = () => page.$eval(".lg-seg", (el) => { const c = getComputedStyle(el, "::before"); return [parseFloat(c.left), parseFloat(c.right)].map(Math.round); });
const [l0, r0] = await thumb();
await page.evaluate(() => { const b = document.querySelectorAll(".lg-seg button"); b[0].ariaPressed = "false"; b[2].ariaPressed = "true"; });
await page.waitForTimeout(110);
const [l1, r1] = await thumb();
await page.waitForTimeout(700);
const [l2, r2] = await thumb();
check("the lens glides to the new choice", l0 === 3 && r2 === 3 && l2 === r0, [l0, r0, l1, r1, l2, r2]);
check("and stretches on the way", 300 - l1 - r1 > 300 - l0 - r0 + 20, [l0, r0, l1, r1]);
await page.click(".lg-switch"); await page.evaluate(() => { document.querySelector(".lg-switch").ariaChecked = "true"; }); await page.waitForTimeout(600);
check("the switch's knob slides across", (await page.$eval(".lg-switch i", (el) => Math.round(parseFloat(getComputedStyle(el).left)))) === 19);
page = await open(`<div class="lg-seg at" style="left:10px;top:10px;width:300px"><span>A</span><span class="on">B</span></div>
  <div class="at tint" id="a" data-lg="chip" style="left:10px;top:80px;width:90px;height:32px;border-radius:16px"></div><style>.tint{background:rgb(1, 2, 3)}</style>`);
check("a row of plain elements works too", (await page.$eval(".lg-seg", (el) => getComputedStyle(el, "::before").content)) === '""');
await start(page, "solid");
check("an app's own state colour wins over the glass", (await page.$eval("#a", (el) => getComputedStyle(el).backgroundColor)) === "rgb(1, 2, 3)");

// ---------- Words on glass, whatever is behind it ----------
// The worst case of each theme: a white page under Night glass, a black picture under Day glass.
const lum = (c) => { const f = c.map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
for (const day of [false, true]) {
  page = await open(`<div class="at" style="inset:0;background:${day ? "#000" : "#fff"}"></div>` + ["bar", "panel", "sheet", "chip"].map((k, i) => `<div class="at" data-lg="${k}" style="left:${20 + i * 180}px;top:40px;width:160px;height:80px;border-radius:24px"></div>`).join(""), { day });
  const ink = await page.evaluate(() => getComputedStyle(document.documentElement).color.match(/[\d.]+/g).slice(0, 3).map(Number));
  for (const quality of ["full", "frosted", "solid"]) {
    await page.evaluate((q) => GpGlass.start({ quality: q, drift: 0 }), quality);
    await page.evaluate((q) => GpGlass.setQuality(q), quality); await page.waitForTimeout(300);
    const got = [];
    for (let i = 0; i < 4; i++) { const g = (await row(page, 90 + i * 180, 84, 20))[10]; got.push(+contrast(ink, [g, g, g]).toFixed(1)); }
    check(`${day ? "Day" : "Night"}, ${quality}: words stay readable over ${day ? "black" : "white"}`, Math.min(...got) >= 5.5, got);
  }
}
page = await open(`<div class="at" id="a" data-lg="bar" style="left:10px;top:10px;width:200px;height:60px"></div>`);
await start(page, "full", 0);
const nightLens = await lensOf(page, "#a");
await page.evaluate(() => document.documentElement.classList.add("theme-day")); await page.waitForTimeout(200);
const dayLens = await lensOf(page, "#a");
check("a new theme gets lenses of its own, and the old ones go", dayLens !== nightLens && dayLens.startsWith("url(") && (await stats(page)).filters === 1, [nightLens, dayLens]);
page = await open(`<div class="at" id="a" data-lg="bar" style="left:10px;top:10px;width:200px;height:60px;--lg-tint:linear-gradient(rgb(9, 8, 7),rgb(9, 8, 7))"></div><div class="at" id="b" data-lg="panel" style="left:10px;top:90px;width:200px;height:60px"></div>`);
await start(page, "full", 0);
const tinted = [];
for (const q of ["full", "frosted", "solid"]) tinted.push(await page.evaluate((v) => { GpGlass.setQuality(v); const [x, y] = ["#a", "#b"].map((s) => getComputedStyle(document.querySelector(s)).backgroundImage.includes("rgb(9, 8, 7)")); return x && !y; }, q));
check("a state's tint shows in every quality, on its own piece only", tinted.every(Boolean), tinted);
const tone = (accent) => page.evaluate((a) => { document.documentElement.style.transition = "none"; document.documentElement.style.setProperty("--gp-accent", a); const p = document.createElement("p"); p.style.cssText = "color:var(--lg-tone);transition:none"; document.body.append(p); const v = getComputedStyle(p).color; p.remove(); return v; }, accent);
check("the glass takes the accent's colour", (await tone("#0af")) !== (await tone("#fa0")));
check("no errors on any page", errors.length === 0, errors);

await browser.close();
console.log(failures ? `\n${failures} failed` : "\nliquid glass: all good");
process.exit(failures ? 1 : 0);
