// End-to-end test of companion ghosts (electron/ghost-crew.js, electron/companion-looks.js, ui/ghost-crew.*) in
// the real app, with a scripted stand-in for the AI (an OpenAI-compatible server set up as "Ollama"):
//   a companion's look is edited on ghost://companions and persists · "@Sam …" in the sidebar → a second ghost
//   with its name tag pops in beside the ghost buddy, thinks while it works, celebrates with its reply in a
//   bubble, then floats away · four companions in the background at once → three ghosts on screen, the fourth
//   waiting as a dot, then stepping up · all of them in ONE layer, drawn in 2D (ui/ghost-figure.js: no canvas).
//   node test/e2e-companion-ghosts.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000, step = 150) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-crew-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open", planMode: "never", showMeMuted: true }));

const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (!req.url.startsWith("/v1/")) { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><title>Crew test</title><h1>Photosynthesis</h1><p>Leaves are green.</p>"); }
  const b = JSON.parse(body);
  if (!b.tools) return reply(res, { content: "{}" });
  const msgs = b.messages, at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string"), task = msgs[at]?.content ?? "";
  if (/Task: SLOW flash/.test(task)) { await sleep(8000); return reply(res, { content: "Here are 12 flashcards on photosynthesis. Q: What makes leaves green? A: Chlorophyll." }); }
  if (/Task: SLOW bg/.test(task)) { await sleep(7000); return reply(res, { content: "Background done: I found three good options." }); }
  return reply(res, { content: "ok" });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_OLLAMA_BASE: `${web}/v1`, GP_CREW_HOLD_MS: "2500", GP_CREW_IDLE_MS: "3000" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test, ms = 8000) => {
    let p = await until(() => find(test), ms);
    for (let i = 0; !p && i < 3; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1, 20000);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  const norm = (u) => u.replace(/\/\?/, "?").replace(/\/$/, "");
  const go = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => norm(await work.evaluate(() => location.href)).startsWith(norm(url)));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    return work;
  };
  const text = () => work.locator("body").innerText();

  // ---------- Four starter companions ----------
  for (const key of ["study-sam", "deal-dan", "inbox-iris", "research-remy"]) {
    await go("ghost://companions");
    await work.click(`a[data-key=${key}]`);
    await until(async () => /Edit /.test(await text()));
  }
  await go("ghost://companions");
  const ids = await work.locator(".cp-card").evaluateAll((els) => Object.fromEntries(els.map((e) => [e.querySelector(".cp-head b").textContent, e.dataset.id])));
  check("four companions added", ["Study Sam", "Deal Dan", "Inbox Iris", "Research Remy"].every((n) => ids[n]), JSON.stringify(ids));

  // ---------- Its ghost's look, edited on ghost://companions ----------
  await go(`ghost://companions?edit=${ids["Study Sam"]}`);
  const samLook = await work.evaluate(() => ({ skin: document.querySelector("select[name=look-skin]")?.value, hat: document.querySelector("select[name=look-hat]")?.value ?? null }));
  check("the form has a Ghost look with its default (Study Sam: ice blue + graduation cap)", samLook.skin === "ice" && (samLook.hat === null || samLook.hat === "grad-cap"), JSON.stringify(samLook));
  await go(`ghost://companions?edit=${ids["Inbox Iris"]}`);
  await work.selectOption("select[name=look-skin]", "neon");
  const hasHat = await work.locator("select[name=look-hat]").count();
  if (hasHat) await work.selectOption("select[name=look-hat]", "crown");
  await work.selectOption("select[name=look-voice]", "bf_emma");
  await work.click("button:has-text('Save companion')");
  await until(async () => /Companion saved/.test(await text()));
  const looksFile = path.join(userData, "ghost-prime-agent", "companion-looks.json");
  const saved = await until(async () => { const j = JSON.parse(fs.readFileSync(looksFile, "utf8")); return j[ids["Inbox Iris"]]; });
  check("the look is saved (companion-looks.json)", saved?.skin === "neon" && saved.voice === "bf_emma" && (!hasHat || saved.hat === "crown"), JSON.stringify(saved));
  await go(`ghost://companions?edit=${ids["Inbox Iris"]}`);
  const again = await work.evaluate(() => ({ skin: document.querySelector("select[name=look-skin]").value, voice: document.querySelector("select[name=look-voice]").value, hat: document.querySelector("select[name=look-hat]")?.value ?? null }));
  check("…and persists (the form shows it again)", again.skin === "neon" && again.voice === "bf_emma" && (!hasHat || again.hat === "crown"), JSON.stringify(again));
  await go(web);

  // ---------- @Sam in the sidebar: its ghost pops in beside the buddy ----------
  const ghost = await pageWhere((href) => /ui\/ghost-buddy\.html(\?|$)/.test(href), 12000);
  await until(async () => (await ghost.evaluate(() => document.visibilityState)) === "visible", 8000);
  const buddyAt = await ghost.evaluate(() => window.__ghost.at ?? { x: screenX + innerWidth / 2, y: screenY + innerHeight / 2 });
  await ui.fill("#prompt", "@Sam SLOW flashcards from this page");
  await ui.press("#prompt", "Enter");
  const crew = await pageWhere((href) => /ui\/ghost-crew\.html(\?|$)/.test(href), 12000);
  check("a companion ghost window opens", !!crew);
  if (process.env.GP_SHOW_LOG) { crew.on("console", (m) => appLog.push(`[crew page] ${m.text()}\n`)); crew.on("close", () => appLog.push(`[crew page] closed at ${Date.now()}\n`)); crew.on("crash", () => appLog.push("[crew page] crashed\n")); crew.on("pageerror", (e) => appLog.push(`[crew page] error ${e.stack}\n`)); }
  const popped = await until(() => crew.evaluate(() => { const s = window.__ghost.slots?.find((x) => /Study Sam/.test(x.name)); return s && document.visibilityState === "visible" ? s : null; }), 8000);
  check("…with Study Sam's name tag", !!popped && /📚\s*Study Sam/.test(popped.tag), JSON.stringify(popped));
  check("…beside the main ghost (to its side, level with it)", !!popped && Math.abs(popped.y - buddyAt.y) < 90 && Math.abs(popped.x - buddyAt.x) < 360 && Math.abs(popped.x - buddyAt.x) > 30, JSON.stringify({ popped, buddyAt }));
  const rigThink = await until(() => crew.evaluate(() => { const r = window.__ghost.rigs?.find((x) => x.name === "Study Sam"); return r && r.history.includes("think") ? r : null; }), 6000);
  check("…a 2D ghost that thinks while it works (window.__ghost.rigs)", !!rigThink && rigThink.mood === "working", JSON.stringify(await crew.evaluate(() => ({ r: window.__ghost.renderer, rigs: window.__ghost.rigs }))));
  check("…in Study Sam's look (ice blue, graduation cap)", !!rigThink && rigThink.skin?.mid?.toLowerCase() === "#8fdcff" && rigThink.skin.shown?.toLowerCase() === "#8fdcff" && rigThink.items.includes("grad-cap"), JSON.stringify(rigThink));
  const celebrated = await until(() => crew.evaluate(() => { const r = window.__ghost.rigs?.find((x) => x.name === "Study Sam"); return r?.history.includes("celebrate") && /flashcards/.test(window.__ghost.bubble) ? { h: r.history, b: window.__ghost.bubble } : null; }), 15000, 100);
  check("…then celebrates, with the start of its reply in a bubble", !!celebrated && celebrated.h.indexOf("think") < celebrated.h.indexOf("celebrate"), JSON.stringify(celebrated ?? await crew.evaluate(() => window.__ghost)));
  const drawn = await crew.evaluate(() => { const g = document.querySelector(".slot .g.gfig"), r = g?.getBoundingClientRect(); return { svg: !!g?.querySelector(".g-body .g-bodyp"), w: Math.round(r?.width ?? 0), canvases: document.querySelectorAll("canvas").length }; }).catch(() => null);
  check("…drawn in 2D (the buddy's SVG figure, no canvas)", !drawn || (drawn.canvases === 0 && (!drawn.w || drawn.svg)), JSON.stringify(drawn));
  const left = await until(() => crew.evaluate(() => { const r = window.__ghost.rigs?.find((x) => x.name === "Study Sam"); return !window.__ghost.slots?.length && (!r || r.history.includes("leave")) ? true : null; }), 12000);
  check("…and floats away afterwards", !!left, JSON.stringify(await crew.evaluate(() => ({ slots: window.__ghost.slots, rigs: window.__ghost.rigs }))));
  await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 10000);
  check("…its layer goes once nobody is left", !!(await until(async () => !(await find((href) => href.includes("ui/ghost-crew.html"))), 10000)));

  // ---------- Four at once in the background: three on screen, one waiting ----------
  await go("ghost://companions");
  for (const name of ["Study Sam", "Deal Dan", "Inbox Iris", "Research Remy"]) {
    const card = work.locator(".cp-card", { hasText: name });
    await card.locator("input[name=task]").fill("SLOW bg check things");
    await card.locator("button:has-text('In background')").click();
    await until(async () => /Started in the background/.test(await text()));
  }
  const crew2 = (await pageWhere((href) => /ui\/ghost-crew\.html(\?|$)/.test(href), 8000)) ?? crew;
  const three = await until(() => crew2.evaluate(() => (window.__ghost.slots?.length === 3 && window.__ghost.queued?.length === 1 ? { slots: window.__ghost.slots.map((s) => s.name), queued: window.__ghost.queued } : null)), 10000);
  check("four companions working → max 3 ghosts visible, the fourth waits as a dot", !!three && three.queued[0].name === "Research Remy", JSON.stringify(three ?? await crew2.evaluate(() => ({ s: window.__ghost.slots, q: window.__ghost.queued }))));
  const rigs3 = await until(() => crew2.evaluate(() => { const live = (window.__ghost.rigs ?? []).filter((r) => !r.gone && !r.leaving); return live.length === 3 ? live : null; }), 6000);
  check("…three ghosts on the one layer", !!rigs3, JSON.stringify(await crew2.evaluate(() => window.__ghost.rigs)));
  if (process.env.GP_SHOTS) { fs.mkdirSync(process.env.GP_SHOTS, { recursive: true }); await sleep(900); await crew2.screenshot({ path: path.join(process.env.GP_SHOTS, "crew-three.png"), omitBackground: true }).catch(() => {}); }
  const iris = rigs3?.find((r) => r.name === "Inbox Iris");
  check("…Inbox Iris wears the look you picked (neon green" + (hasHat ? " + crown)" : ")"), !!rigs3 && (iris?.skin?.mid?.toLowerCase() === "#22e07a" && (!hasHat || iris.items.includes("crown"))), JSON.stringify(iris));
  const one = await crew2.evaluate(() => ({ canvases: document.querySelectorAll("canvas").length, figs: document.querySelectorAll(".gfig").length }));
  check("…all in ONE layer, 2D (no canvas)", one.canvases === 0 && allPages().filter((p) => /ghost-crew\.html/.test(p.url())).length === 1, JSON.stringify(one));
  const stepped = await until(() => crew2.evaluate(() => (window.__ghost.slots?.some((s) => s.name === "Research Remy") ? window.__ghost.slots.map((s) => s.name) : null)), 40000, 300);
  check("…and the waiting one steps up when another leaves", !!stepped, JSON.stringify(await crew2.evaluate(() => ({ s: window.__ghost.slots, q: window.__ghost.queued }))));
  const allGone = await until(() => crew2.evaluate(() => (!window.__ghost.slots?.length && !window.__ghost.queued?.length ? true : null)).catch(() => true), 40000, 400);
  check("…until they've all floated away", !!allGone);
  // The layer goes when the last one has.
  const closed = await until(async () => !(await find((href) => /ui\/ghost-crew\.html/.test(href))), 8000);
  check("…and the companion ghosts' window closes", !!closed);
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll companion ghost checks passed");
process.exit(failures ? 1 : 0);
