// End-to-end test of the ghost wardrobe (electron/ghost-wardrobe.js, ui/ghost-accessories*.js, ui/wardrobe-page.js)
// in the real app:
//   ghost://wardrobe lists every category with nothing locked (no "locked"/"unlock" text, no disabled
//   button) · a user accessory add-on (<userData>/buddy-addons/antenna.js, registerAccessory) loads on the
//   page and on the buddy · clicking Wear puts a hat on the live buddy's head anchor, and it stays there
//   through celebrate and point (world positions sampled every frame) · a held item follows the pointing
//   arm · Take off disposes its geometries · the gaming auto-outfit adds the controller only while it's on ·
//   a saved outfit survives a restart, Reset and Wear bring it back · the settings hub row, the palette
//   command and the buddy's "Wardrobe" menu item.
//   node test/e2e-wardrobe.js        (GP_SHOTS=<dir> keeps the screenshots there)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-wardrobe-"));
const shots = process.env.GP_SHOTS || path.join(os.tmpdir(), "gp-wardrobe-shots");
fs.mkdirSync(shots, { recursive: true });
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
const settingsFile = path.join(userData, "settings.json");
fs.mkdirSync(path.join(userData, "buddy-addons"), { recursive: true });
fs.writeFileSync(settingsFile, JSON.stringify({ restoreTabs: false, sidebarAtStart: "closed", showMeMuted: true }));
// A user accessory add-on (README "Buddy add-ons"): an antenna with a glowing ball that bobs.
fs.writeFileSync(path.join(userData, "buddy-addons", "antenna.js"), `registerAccessory({
  id: "antenna", name: "Antenna", slot: "hat", anchor: "head-top",
  build(THREE) {
    const g = new THREE.Group();
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.01, 0.16, 8), new THREE.MeshStandardMaterial({ color: 0xcccccc, metalness: 1, roughness: 0.3 }));
    stalk.position.y = 0.08;
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.03, 16, 12), new THREE.MeshStandardMaterial({ color: 0x220011, emissive: 0xff3366, emissiveIntensity: 2 }));
    ball.name = "ball"; ball.position.y = 0.17;
    g.add(stalk, ball);
    return g;
  },
  update(t, obj) { obj.getObjectByName("ball").position.y = 0.17 + Math.sin(t * 4) * 0.02; },
});`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const appLog = [];
let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const until = async (fn, ms = 15000, step = 120) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};
const readSettings = () => JSON.parse(fs.readFileSync(settingsFile, "utf8"));

async function launch() {
  try { fs.rmSync(portFile, { force: true }); } catch {}
  const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
    env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1" } });
  app.stderr.on("data", (d) => appLog.push(String(d)));
  app.stdout.on("data", (d) => appLog.push(String(d)));
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  if (!cdp) throw new Error(`the app didn't start: ${appLog.join("").slice(-600)}`);
  const conns = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const all = () => conns.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of all()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test, ms = 10000) => {
    let p = await until(() => find(test), ms);
    for (let i = 0; !p && i < 3; i++) { conns.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((h) => h.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1, 60000); // (slow networks: the UI waits for its font stylesheet)
  const ghost = await pageWhere((h) => /ui\/ghost-buddy\.html(\?|$)/.test(h), 15000);
  return { app, conns, ui, ghost, pageWhere,
    async close() { for (const b of conns) await b.close().catch(() => {}); app.kill(); await sleep(1200); } };
}
async function openWardrobe(s) {
  await s.ui.fill("#address", "ghost://wardrobe");
  await s.ui.press("#address", "Enter");
  const wp = await s.pageWhere((h) => h.startsWith("ghost://wardrobe"), 12000);
  await until(() => wp.evaluate(() => window.__wardrobe?.ready && window.__wardrobe.gl), 15000);
  return wp;
}
const buddyInfo = (s) => s.ghost.evaluate(() => window.__ghost.wardrobe ?? null);
const wornIds = async (s) => ((await buddyInfo(s))?.worn ?? []).map((w) => w.id);
const tabText = (wp) => wp.evaluate(() => document.querySelector("main.wrap")?.innerText ?? "");

let s = null;
try {
  // ---------- First launch ----------
  s = await launch();
  check("the app starts with the buddy window", !!s.ghost);
  const gl = await until(() => s.ghost.evaluate(() => window.__ghost.renderer === "webgl" && window.__ghost.wardrobe ? window.__ghost.wardrobe : null), 15000);
  check("the buddy's 3D ghost has the wardrobe attached", !!gl, JSON.stringify(await s.ghost.evaluate(() => ({ r: window.__ghost.renderer, err: window.__ghost.glError }))));
  const addonOnBuddy = await until(async () => { const l = (await buddyInfo(s))?.addons.loaded ?? []; return ["antenna", "star-antenna", "d20-orbit"].every((id) => l.includes(id)); }, 8000);
  check("accessory add-ons load on the buddy (ui/buddy-addons: star-antenna, d20-orbit; <userData>: antenna), each in its worker", !!addonOnBuddy, JSON.stringify((await buddyInfo(s))?.addons));

  const wp = await openWardrobe(s);
  check("ghost://wardrobe opens with a live 3D preview", !!wp && (await wp.evaluate(() => window.__wardrobe.gl)), JSON.stringify(await wp?.evaluate(() => ({ err: window.__wardrobe?.error }))));
  const tabs = await wp.locator(".wd-tab").allTextContents();
  check("…with every category as a tab", ["Hats", "Face", "Held items", "Neck & back", "Orbit & effects", "Colours"].every((t) => tabs.includes(t)), tabs.join("|"));
  let items = 0, locked = [], disabled = 0;
  for (let i = 0; i < tabs.length; i++) {
    await wp.locator(".wd-tab").nth(i).click();
    await sleep(120);
    items += await wp.locator(".wd-item").count();
    const text = await tabText(wp);
    if (/\block(ed)?\b|unlock|purchase|buy\b|premium|streak|\bxp\b/i.test(text.replace(/Lock Ghost-Prime/g, ""))) locked.push(tabs[i]);
    disabled += await wp.evaluate(() => [...document.querySelectorAll("main.wrap button, main.wrap input")].filter((b) => b.disabled).length);
  }
  check(`…${items} items and colours, at least 40 accessories and 7 colours`, items >= 48, String(items));
  check("…nothing is locked: no locked/unlock/buy text on any tab", !locked.length, locked.join(", "));
  check("…and no disabled button anywhere", disabled === 0, String(disabled));
  await wp.locator('.wd-tab[data-tab="hats"]').click();
  check("…the add-on accessory is listed with the hats", !!(await until(async () => (await wp.locator('.wd-item[data-id="antenna"]').count()) === 1, 14000)),
    JSON.stringify(await wp.evaluate(() => ({ addons: window.__wardrobe.addons, err: window.__wardrobe.addonError, info: window.__wardrobe.wardrobe?.info().addons }))));

  // ---------- Wear a hat: it goes on the buddy's head anchor ----------
  await wp.locator('[data-equip="grad-cap"]').click();
  const saved = await until(async () => readSettings().ghostWardrobe?.outfit?.hat === "grad-cap", 5000);
  check("clicking Wear saves the outfit in settings", !!saved, JSON.stringify(readSettings().ghostWardrobe));
  const onHead = await until(async () => (await buddyInfo(s))?.worn.find((w) => w.id === "grad-cap" && w.parent === "anchor:head"), 6000);
  check("…and the live buddy wears it at once, on its head anchor", !!onHead, JSON.stringify(await buddyInfo(s)));
  check("…the preview wears it too", await wp.evaluate(() => window.__wardrobe.wardrobe.info().worn.some((w) => w.id === "grad-cap")));

  // It stays attached through celebrate and point: sample world positions every frame.
  const sample = (name, ms, start) => s.ghost.evaluate(async ({ name, ms, start }) => {
    const GB = window.GhostBuddy, w = GB.wardrobe, out = [];
    if (start === "celebrate") GB.engine.play("celebrate"); else if (start === "point") GB.engine.point({ side: "right" });
    // One sample per rendered frame (a frame hook: timers and rAF are throttled in the background buddy window).
    const hook = () => out.push({ item: w.worldOf(name), head: w.anchorWorld("head"), hand: w.anchorWorld("right-hand") });
    GB.engine.frameHooks.push(hook);
    await new Promise((res) => setTimeout(res, ms));
    GB.engine.frameHooks.splice(GB.engine.frameHooks.indexOf(hook), 1);
    if (start === "point") GB.engine.point(null);
    return out;
  }, { name, ms, start });
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const spread = (pts) => Math.max(...pts.map((p) => dist(p, pts[0])));
  await wp.evaluate(() => window.__wardrobe.pause(true)); // (the buddy gets the GPU to itself while it's sampled)
  const cel = await sample("grad-cap", 1500, "celebrate");
  check(`during celebrate the hat moves with the ghost (${cel.length} samples, moved ${spread(cel.map((p) => p.item)).toFixed(3)})`, cel.length >= 4 && spread(cel.map((p) => p.item)) > 0.03, JSON.stringify(cel.slice(0, 3)));
  check("…and never leaves the head anchor", cel.every((p) => p.item && dist(p.item, p.head) < 1e-6));
  await wp.locator('.wd-tab[data-tab="held"]').click();
  await wp.locator('[data-equip="pencil"]').click();
  await until(async () => (await wornIds(s)).includes("pencil"), 5000);
  await sleep(400);
  const pt = await sample("pencil", 1400, "point");
  check(`pointing: the pencil follows the arm out (moved ${spread(pt.map((p) => p.item)).toFixed(3)})`, pt.length >= 4 && spread(pt.map((p) => p.item)) > 0.03 && pt.every((p) => p.item && dist(p.item, p.hand) < 1e-6), JSON.stringify(pt.slice(-2)));
  await wp.evaluate(() => window.__wardrobe.pause(false));
  await sleep(500);
  await grabPreview(wp, "01-grad-cap-pencil");

  // ---------- Take off: disposed ----------
  const before = (await buddyInfo(s)).kit;
  await wp.locator('[data-equip="pencil"]').click();
  await wp.locator('.wd-tab[data-tab="hats"]').click();
  await wp.locator('[data-equip="grad-cap"]').click();
  const gone = await until(async () => { const i = await buddyInfo(s); return !i.worn.some((w) => w.id === "grad-cap" || w.id === "pencil") ? i : null; }, 5000);
  check("Take off removes them from the buddy", !!gone);
  check(`…and disposes their geometries and materials (${before.geometries}→${gone?.kit.geometries} geometries, ${before.materials}→${gone?.kit.materials} materials)`,
    !!gone && gone.kit.geometries < before.geometries && gone.kit.materials < before.materials && gone.kit.disposed >= before.disposed + 2, JSON.stringify({ before, after: gone?.kit }));

  // ---------- The add-on accessory on the buddy ----------
  await wp.locator('[data-equip="antenna"]').click();
  const ant = await until(async () => { const i = await buddyInfo(s); return i.worn.find((w) => w.id === "antenna") && i.addons.frames > 3 ? i : null; }, 6000);
  check("the add-on accessory goes on the buddy (head-top anchor) and its update() runs", !!ant && ant.worn.find((w) => w.id === "antenna").parent === "anchor:head-top", JSON.stringify(await buddyInfo(s)));
  await wp.locator('[data-equip="antenna"]').click();

  // ---------- Auto outfit: the controller in gaming mode ----------
  await wp.locator('[data-auto="gaming"]').check();
  check("the gaming auto-outfit toggle saves (off by default)", !!(await until(async () => readSettings().ghostWardrobe?.auto?.gaming === true, 4000)));
  check("…nothing changes while not gaming", !(await wornIds(s)).includes("controller"));
  await s.ui.evaluate(() => window.api.send("gaming:set", { on: true }));
  check("gaming mode → the buddy holds the controller", !!(await until(async () => (await wornIds(s)).includes("controller"), 8000)), JSON.stringify(await buddyInfo(s)));
  check("…without saving it into the outfit", readSettings().ghostWardrobe.outfit.held == null);
  await s.ui.evaluate(() => window.api.send("gaming:set", { on: false }));
  check("gaming off → the controller goes away", !!(await until(async () => !(await wornIds(s)).includes("controller"), 8000)));
  await wp.locator('[data-auto="gaming"]').uncheck();
  check("…and the toggle turns off again", !!(await until(async () => readSettings().ghostWardrobe?.auto?.gaming === false, 4000)));

  // ---------- A saved outfit ----------
  for (const [tab, id] of [["hats", "wizard-hat"], ["neck-back", "cape"], ["orbit", "sparkle-aura"], ["skins", "galaxy"]]) {
    await wp.locator(`.wd-tab[data-tab="${tab}"]`).click();
    await wp.locator(`[data-equip="${id}"]`).click();
    await sleep(150);
  }
  await wp.fill("#wd-save input[name=name]", "Exam day");
  await wp.click("#wd-save button[type=submit]");
  const savedOutfit = await until(async () => readSettings().ghostWardrobe?.saved?.find((x) => x.name === "Exam day"), 5000);
  check("Save outfit stores it by name", !!savedOutfit && savedOutfit.outfit.hat === "wizard-hat" && savedOutfit.outfit.back === "cape" && savedOutfit.outfit.skin === "galaxy", JSON.stringify(readSettings().ghostWardrobe));
  await sleep(900);
  await grabPreview(wp, "02-exam-day");
  await wp.evaluate(() => window.__wdYaw(Math.PI * 0.85));
  await sleep(700);
  await grabPreview(wp, "03-exam-day-back");
  await wp.evaluate(() => window.__wdYaw(0.42));

  // ---------- Hub row, palette ----------
  await s.ui.fill("#address", "ghost://settings");
  await s.ui.press("#address", "Enter");
  const hub = await until(async () => { const p = await s.pageWhere((h) => h.startsWith("ghost://settings"), 3000); return p && /Ghost wardrobe/.test(await p.evaluate(() => document.body.innerText)); }, 10000);
  check("ghost://settings lists the Ghost wardrobe", !!hub);
  await s.ui.click("#address"); await s.ui.keyboard.press("Escape"); await s.ui.keyboard.press("Control+k");
  const pal = await s.pageWhere((h) => h.endsWith("ui/palette.html"), 6000);
  let row = null;
  if (pal) {
    row = await until(async () => {
      if ((await pal.inputValue("#q")) !== "dress up") await pal.fill("#q", "dress up");
      return pal.evaluate(() => { const r = [...document.querySelectorAll("#list [role=option]")].find((el) => /Dress up the ghost/.test(el.textContent)); return r ? { title: r.querySelector(".pal-title")?.textContent, tag: r.querySelector(".pal-tag")?.textContent ?? "" } : null; });
    }, 6000);
    await pal.keyboard.press("Escape").catch(() => {});
  }
  check("the palette offers \"Dress up the ghost…\" in Settings & help", !!row && /Settings & help/.test(row.tag), JSON.stringify(row));

  // ---------- The buddy's menu → Wardrobe ----------
  await s.ghost.click("#ghost .hit", { button: "right" });
  await until(() => s.ghost.evaluate(() => window.__ghost.menu), 3000);
  await s.ghost.click('#menu button[data-act="wardrobe"]');
  check("the buddy's menu has Wardrobe, which opens ghost://wardrobe", !!(await until(() => s.ui.evaluate(() => document.querySelector("#address").value.startsWith("ghost://wardrobe") || [...document.querySelectorAll(".gp-tab")].some((t) => /wardrobe/i.test(t.textContent))), 5000)));
  await s.close(); s = null;

  // ---------- Second launch: it all comes back ----------
  s = await launch();
  const back = await until(async () => { const i = await buddyInfo(s); const ids = (i?.worn ?? []).map((w) => w.id); return ids.includes("wizard-hat") && ids.includes("cape") && i.skin === "galaxy" ? i : null; }, 25000);
  check("after a restart the buddy wears the outfit again (wizard hat, cape, galaxy)", !!back, JSON.stringify(await s.ghost.evaluate(() => ({ r: window.__ghost.renderer, err: window.__ghost.glError, hidden: window.__ghost.hidden, w: window.__ghost.wardrobe, at: window.__ghost.outfitAt })).catch((e) => e.message)));
  const wp2 = await openWardrobe(s);
  check("…and the saved outfit is still listed", /Exam day/.test(await wp2.locator("#wd-saved").innerText()));
  await wp2.click("#wd-reset");
  check("Reset takes everything off", !!(await until(async () => { const i = await buddyInfo(s); return i.worn.length === 0 && i.skin === "accent"; }, 6000)), JSON.stringify(await buddyInfo(s)));
  await wp2.click('[data-wear="Exam day"]');
  check("…and Wear on the saved outfit brings it back in one click", !!(await until(async () => { const ids = await wornIds(s); return ids.includes("wizard-hat") && ids.includes("cape"); }, 6000)));
  await sleep(800);
  await grabPreview(wp2, "04-after-restart");
  // A few more looks for the screenshots.
  for (const [name, outfit] of [["05-gamer", { hat: "headphones", face: "headset-mic", held: "controller", orbit: ["code-brackets"], skin: "neon" }],
    ["06-student", { hat: "beanie", face: "round-glasses", held: "book", neck: "scarf" }], ["08-addons", { hat: "star-antenna", orbit: ["d20-orbit"], face: "sunglasses", skin: "ice" }], ["07-royal", { hat: "crown", held: "trophy", neck: "bow-tie", back: "wings", skin: "gold" }]]) {
    await wp2.evaluate((o) => window.__wardrobe.wardrobe.setOutfit(o, {}), outfit);
    await sleep(1000);
    await grabPreview(wp2, name);
  }
  await wp2.screenshot({ path: path.join(shots, "00-page.png") }).catch(() => {});
} catch (err) {
  check("no errors", false, err.stack);
} finally {
  await s?.close();
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
async function grabPreview(wp, name) { try { await wp.locator("#wd-view").screenshot({ path: path.join(shots, `${name}.png`) }); } catch (err) { console.log(`   (screenshot ${name} failed: ${err.message.split("\n")[0]})`); } }

const errs = appLog.join("").split(/\r?\n/).filter((l) => /wardrobe|accessor/i.test(l) && /error|Uncaught|failed/i.test(l));
check("the app log has no wardrobe errors", !errs.length, errs.slice(0, 5).join(" | "));
console.log(`Screenshots: ${shots}`);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll wardrobe checks passed");
process.exit(failures ? 1 : 0);
