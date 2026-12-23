// Show me, timed in the real app: a scripted AI (an OpenAI-compatible server set up as a custom provider) streams a
// realistic Ghost Render answer token by token (30–80 ms a chunk, test/fixtures/showme-stream-answer.js), a
// stand-in voice in the overlay speaks at a natural pace (55 ms a character), and the overlay records when
// the caption first shows, when each sentence starts being spoken, when each element and each beat's part
// appears. Prints the timeline and checks that nothing already streamed waits for the rest of the answer.
// Then: Show me stays up when you switch tabs (and a follow-up reads the new tab), and Esc closes it.
//   bash scripts/run-e2e.sh e2e-showme-timing      (GP_SHOTS=<dir> keeps the screenshots)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { ANSWER, chunks, delayOf } from "./fixtures/showme-stream-answer.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-smtime-"));
const shots = process.env.GP_SHOTS || path.join(os.tmpdir(), "gp-smtime-shots");
fs.mkdirSync(shots, { recursive: true });
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false, showMeMuted: false }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let sentAt = { first: 0, last: 0, start: 0 };
const asks = [];
const FOLLOW = `${JSON.stringify({ t: "scene", title: "Second page", speech: "This one is about the second page." })}\n${JSON.stringify({ t: "callout", tone: "info", x: "Read from the **second** tab." })}\n`;
const server = http.createServer(async (req, res) => {
  let body = ""; for await (const c of req) body += c;
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (req.url.startsWith("/v1/")) {
    const b = JSON.parse(body);
    const last = b.messages.at(-1).content;
    const user = Array.isArray(last) ? last.filter((p) => p.type === "text").map((p) => p.text).join("\n") : last;
    asks.push(user);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const text = /second tab/i.test(user.match(/The user asks: (.*)/)?.[1] ?? "") ? FOLLOW : ANSWER;
    const cs = chunks(text);
    sentAt.start = Date.now();
    for (let i = 0; i < cs.length; i++) {
      await sleep(delayOf(i));
      if (i === 0) sentAt.first = Date.now();
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: cs[i] } }] })}\n\n`);
    }
    sentAt.last = Date.now();
    res.write("data: [DONE]\n\n");
    return res.end();
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  const second = req.url.startsWith("/two");
  res.end(`<!doctype html><title>${second ? "Page two" : "Arduino basics"}</title><body style="font:16px Georgia;padding:40px;background:#f7f4ef"><h1>${second ? "The second page" : "Blink: the Arduino hello world"}</h1><p id="p">Pin 13 has an LED on the board.</p></body>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
// --force-prefers-reduced-motion: the calm variant, as a system set to reduce motion asks for.
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), [".", "--force-prefers-reduced-motion"], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_CUSTOM_BASE: `${web}/v1`, DISCORD_BOT_TOKEN: "" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const until = async (fn, ms = 15000, step = 150) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};

// Runs in the overlay: a stand-in voice and a recorder of what's on screen, frame by frame.
function instrument() {
  const T = (window.__T = { t0: 0, ev: [] });
  const now = () => Math.round(performance.now() - T.t0);
  const log = (k, x = "") => T.ev.push({ k, x, ms: now() });
  window.gpVoice = { // ~18 characters a second, like a natural voice
    speak(text, o = {}) { log("speak", text.slice(0, 40)); const h = { done: false }; T.cur = h; setTimeout(() => { if (!h.done) o.onStart?.(); }, 40); setTimeout(() => { if (!h.done) { h.done = true; o.onEnd?.({}); } }, 40 + text.length * 55); return { cancel() { h.done = true; } }; },
    cancel() { if (T.cur) T.cur.done = true; }, warm() {}, get speaking() { return false; },
  };
  const seen = new Set();
  let caption = "";
  window.showme.on("showme:grs", (m) => { if (T.t0) log("ipc", `${m.op}${m.el ? ` ${m.el.t}${m.el.partial ? " (partial)" : ""}` : ""}`); });
  window.showme.on("showme:state", (m) => { if (T.t0 && m.phase) log("ipc", `state ${m.phase}`); });
  const tick = () => {
    if (T.t0) {
      if (!seen.has("begin") && document.querySelector(".is-grs")) { seen.add("begin"); log("begin", "the card opens"); }
      const sp = document.getElementById("speech")?.textContent.trim() ?? "";
      if (sp && sp !== caption) { caption = sp; log("caption", sp.slice(0, 40)); }
      for (const w of document.querySelectorAll(".is-grs .gr-el")) {
        const id = w.dataset.gid;
        if (!seen.has(`a${id}`)) { seen.add(`a${id}`); log("added", w.dataset.t); }
        if (!w.classList.contains("is-wait") && !seen.has(`v${id}`)) { seen.add(`v${id}`); log("visible", w.dataset.t); }
        const parts = [...w.querySelectorAll("[data-part]")];
        parts.forEach((p, i) => { if (!p.classList.contains("gr-bw") && !w.classList.contains("is-wait") && !seen.has(`p${id}.${i}`) && p.closest(".gr-node")) { seen.add(`p${id}.${i}`); log("part", `${w.dataset.t}:${p.getAttribute("data-part")}`); } });
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test, ms = 6000) => {
    let p = await until(() => find(test), ms);
    for (let i = 0; !p && i < 2; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  await ui.locator(".gp-tab").first().click();
  await ui.fill("#address", `${web}/one`);
  await ui.press("#address", "Enter");
  await until(async () => (await work.evaluate(() => location.href)).startsWith(web));
  await work.waitForLoadState("domcontentloaded").catch(() => {});
  await sleep(400);
  await work.click("h1");
  await work.keyboard.press("Alt+s");
  const stage = await pageWhere((href) => href.endsWith("ui/showme.html"), 8000);
  check("Alt+S opens Show me", !!stage);
  await until(() => stage.evaluate(() => !document.getElementById("ask").hidden), 6000);
  await stage.evaluate(instrument);
  await stage.fill("#q", "How does the Arduino blink an LED?");
  const askedAt = Date.now();
  await stage.evaluate(() => { window.__T.t0 = performance.now(); });
  await stage.press("#q", "Enter");
  const done = await until(() => stage.evaluate(() => { const c = document.querySelector(".is-grs"); return c?.dataset.status === "done" && window.__T.ev.filter((e) => e.k === "speak").length >= 8 ? true : null; }), 40000);
  check("the answer finishes and every sentence is spoken", !!done, appLog.join("").slice(-800));
  await sleep(300);
  const ev = await stage.evaluate(() => window.__T.ev);
  const first = (k, x) => ev.find((e) => e.k === k && (!x || String(e.x).startsWith(x)))?.ms ?? null;
  // "added": on screen (an element waiting for its sentence shows as a faint sketch) · "visible": solid, its sentence has started.
  const tl = { cardOpens: first("begin"), firstTokenSent: sentAt.first - askedAt, lastTokenSent: sentAt.last - askedAt, firstCaption: first("caption"), firstSpoken: first("speak"),
    firstElement: first("added"), graphShown: first("added", "graph"), graphSolid: first("visible", "graph"), graphFirstPart: first("part"), codeShown: first("added", "code"),
    lastElement: ev.filter((e) => e.k === "added").at(-1)?.ms ?? null };
  console.log("TIMELINE", JSON.stringify(tl));
  for (const e of ev) console.log(`  ${String(e.ms).padStart(6)} ms  ${e.k.padEnd(8)} ${e.x}`);
  // The first sentence of the speech is complete in the stream ~0.9 s after the first token; the whole scene line ~1.7 s.
  check("the caption and voice start with the first sentence, before the scene line is complete", tl.firstSpoken != null && tl.firstSpoken < tl.firstTokenSent + 1400, JSON.stringify(tl));
  check("the graph appears before its beats have all streamed", tl.graphShown != null && tl.graphShown < tl.firstTokenSent + 3900, JSON.stringify(tl));
  check("the last element appears as soon as it has streamed (no wait for the answer to end)", tl.lastElement != null && tl.lastElement < tl.lastTokenSent + 600, JSON.stringify(tl));
  const spoken = ev.filter((e) => e.k === "speak").map((e) => e.x);
  check("sentences are spoken in order, each once", spoken[0]?.startsWith("The Arduino switches") && spoken[1]?.startsWith("Each time") && spoken[2]?.startsWith("Your sketch") && new Set(spoken).size === spoken.length, JSON.stringify(spoken));
  const parts = ev.filter((e) => e.k === "part").map((e) => e.x.split(":")[1]);
  check("the graph builds node by node in beat order", parts.slice(0, 5).join(",") === "code,chip,pin,res,led", JSON.stringify(parts));
  await stage.screenshot({ path: path.join(shots, "timing-done.png") }).catch(() => {});

  // ---------- Switching tabs keeps Show me up; a follow-up reads the new tab; Esc closes it ----------
  const tabsBefore = await ui.locator(".gp-tab").count();
  await ui.keyboard.press("Control+t");
  await until(async () => (await ui.locator(".gp-tab").count()) > tabsBefore, 6000);
  await sleep(500);
  const stillUp = await stage.evaluate(() => !document.getElementById("group").hidden && !!document.querySelector(".is-grs"));
  check("opening a new tab keeps the Show me card up", stillUp);
  await ui.fill("#address", `${web}/two`);
  await ui.press("#address", "Enter");
  const two = await pageWhere((href) => href.startsWith(`${web}/two`), 8000);
  await two?.waitForLoadState("domcontentloaded").catch(() => {});
  await sleep(500);
  check("…and navigating that tab keeps it up too", await stage.evaluate(() => !document.getElementById("group").hidden && !!document.querySelector(".is-grs")));
  await ui.locator(".gp-tab").first().click();
  await sleep(400);
  await ui.locator(".gp-tab").last().click();
  await sleep(400);
  check("switching between tabs keeps it up", await stage.evaluate(() => !document.getElementById("group").hidden && !!document.querySelector(".is-grs")));
  await two.click("h1").catch(() => {});
  await two.keyboard.press("Alt+s");
  await until(() => stage.evaluate(() => !document.getElementById("ask").hidden), 6000);
  const n0 = asks.length;
  await stage.fill("#q", "what is on the second tab?");
  await stage.press("#q", "Enter");
  await until(async () => asks.length > n0, 8000);
  check("a follow-up after switching reads the newly active tab", /Page two/.test(asks.at(-1) ?? "") && /\/two/.test(asks.at(-1) ?? ""), (asks.at(-1) ?? "").slice(0, 600));
  const fu = await until(() => stage.evaluate(() => { const t = [...document.querySelectorAll(".is-grs .gr-title")].map((x) => x.textContent).join("|"); return /Second page/.test(t) && document.querySelector(".is-grs")?.dataset.status === "done" ? t : null; }), 10000);
  check("…and its answer shows", /Second page/.test(fu ?? ""), fu);
  await stage.keyboard.press("Escape"); // (an injected key on the page only reaches Show me when marks are drawn there; a real one always does)
  const gone = await until(() => stage.evaluate(() => document.getElementById("group").hidden), 5000);
  check("Esc closes it", !!gone);
} catch (err) {
  check("no errors", false, err.stack);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(600);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll Show me timing checks passed");
process.exit(failures ? 1 : 0);
