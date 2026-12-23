// End-to-end test of Ghost Render in the real app, with a scripted fake AI (an OpenAI-compatible server set
// up as a custom provider) that STREAMS its GRS answer slowly, line by line: the first element must be on screen
// before the stream ends; a diagram, a chart, a 3D parts scene and a page annotation render; an invalid
// line is dropped and counted; an answer with no usable GRS falls back to the legacy custom visual; the
// agent's show_visual draws GRS lines.
//   node test/e2e-ghost-render.js        (GP_SHOTS=<dir> keeps the screenshots there)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-grs-"));
const shots = process.env.GP_SHOTS || path.join(os.tmpdir(), "gp-grs-shots");
fs.mkdirSync(shots, { recursive: true });
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false,showMeMuted: true, ghostRenderDebug: true }));

const LINE_MS = 450; // the fake model's pace: one line every 450 ms
const asks = []; // { kind: "grs" | "legacy", stream, user }
let streaming = { started: 0, ended: 0 };
let refOfEngine = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
async function streamLines(res, lines) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  streaming = { started: Date.now(), ended: 0 };
  for (const line of lines) {
    // Each line in a few uneven pieces, as a real model streams tokens.
    const text = `${line}\n`;
    for (let i = 0; i < text.length; i += 17) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + 17) } }] })}\n\n`);
    await sleep(LINE_MS);
  }
  res.write("data: [DONE]\n\n");
  res.end();
  streaming.ended = Date.now();
}
const GRS_LINES = () => [
  JSON.stringify({ t: "scene", title: "How the engine works", speech: "Air comes in, gets squeezed and burned, and leaves as exhaust." }),
  JSON.stringify({ t: "graph", layout: "lr", flow: true, n: ["in:Intake", "sq:Compression", "bang:Power", "out:Exhaust"], e: ["in>sq", "sq>bang:spark", "bang>out"] }),
  '{"t":"definitely-not-a-component","x":1}',
  JSON.stringify({ t: "mark", ref: refOfEngine, l: "Engine block", st: "box" }),
  JSON.stringify({ t: "chart", kind: "bar", labels: ["Intake", "Compression", "Power", "Exhaust"], data: [1, 10, 60, 3], y: "bar" }),
  JSON.stringify({ t: "3d", title: "Piston", anim: ["rotate"], parts: [{ p: "cylinder", s: [0.6, 1.8], c: "gray", m: "metal", l: "Cylinder" }, { p: "cylinder", s: [0.5, 0.4], at: [0, 0.4, 0], c: "accent", l: "Piston" }] }),
  JSON.stringify({ t: "callout", tone: "key", x: "Four strokes: **suck, squeeze, bang, blow**." }),
];
// Beats: the card builds part by part as each sentence is spoken, the pointer visits each part, a mark waits for its sentence.
const BEAT_LINES = () => [
  JSON.stringify({ t: "scene", title: "Guess and check", speech: "Let's find it by guessing." }),
  JSON.stringify({ t: "graph", layout: "lr", n: ["g:[18]", "c:[18, 47]", "a:[18, 47] → 56"], e: ["g>c:compare", "c>a:adjust"], beats: ["Start with a guess: eighteen.", "Compare: forty-seven is closer.", ["a", "Adjust again: fifty-six."]] }),
  JSON.stringify({ t: "steps", items: ["Guess", "Compare", "Adjust"], beats: ["Guess.", "Compare.", "Adjust and repeat."] }),
  JSON.stringify({ t: "mark", text: "Intake manifold", l: "Start here", st: "box", say: "It all starts at the intake." }),
];
const LEGACY = { speech: "Here's a custom card.", visuals: [{ kind: "card", title: "Legacy card", html: "<p id='legacy'>Drawn the old way.</p>" }] };

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    const msgs = b.messages;
    if (!b.tools) {
      const system = msgs[0]?.content ?? "";
      const last = msgs.at(-1).content;
      const user = Array.isArray(last) ? last.filter((p) => p.type === "text").map((p) => p.text).join("\n") : last;
      const q = user.match(/The user asks: (.*)/)?.[1] ?? "";
      if (/Ghost Render/.test(system)) {
        asks.push({ kind: "grs", stream: !!b.stream, user });
        refOfEngine = user.match(/\[(s\d+)\] div#engine/)?.[1] ?? refOfEngine;
        if (/legacy/i.test(q)) { // nothing usable: prose only
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Sorry, I can only describe it in words here." } }] })}\n\ndata: [DONE]\n\n`);
          return res.end();
        }
        return streamLines(res, /beats/i.test(q) ? BEAT_LINES() : GRS_LINES());
      }
      if (/"Show me"/.test(system)) { asks.push({ kind: "legacy", stream: !!b.stream, user }); return reply(res, { content: JSON.stringify(LEGACY) }); }
      return reply(res, { content: "ok" });
    }
    const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
    const task = msgs[at]?.content ?? "";
    const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
    if (/^SHOWTOOL/.test(task)) return results.length ? reply(res, { content: results.at(-1).content })
      : reply(res, call("show_visual", { grs: [JSON.stringify({ t: "scene", title: "Fuel", speech: "That's the fuel injector." }), JSON.stringify({ t: "mark", text: "Fuel injector", l: "Fuel", st: "arrow" }), JSON.stringify({ t: "steps", items: ["Spray fuel", "Mix with air"] })].join("\n") }));
    return reply(res, { content: "ok" });
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>Engine 101</title><style>body{font:16px/1.5 Georgia,serif;margin:0;padding:40px 60px;background:#f7f4ef;color:#222;height:2000px}
    #engine{margin:60px 0 0 0;width:230px;height:180px;border-radius:14px;background:linear-gradient(135deg,#9aa3ad,#59616b);display:grid;place-items:center;color:#fff;font-weight:bold}
    .row{display:flex;gap:24px;margin:30px 0 0 40px}.row div{padding:10px 14px;background:#fff;border:1px solid #ccc;border-radius:8px}</style>
    <h1>How a car engine works</h1><div id="engine">Engine block</div><div class="row"><div id="intake">Intake manifold</div><div id="fuel">Fuel injector</div></div>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_|^ELECTRON_RUN_AS_NODE$/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_CUSTOM_BASE: `${web}/v1`, GP_TEST_OPEN_SHADOW: "1" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); } };
const until = async (fn, ms = 15000, step = 60) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); } return null; };

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000, 150);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test, ms = 6000) => {
    let p = await until(() => find(test), ms, 150);
    for (let i = 0; !p && i < 2; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000, 150); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1, 15000, 150);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  await ui.mouse.move(4, 400);
  await ui.locator(".gp-tab").first().click();
  await ui.fill("#address", `${web}/engine`);
  await ui.press("#address", "Enter");
  await until(async () => (await work.evaluate(() => location.href)).startsWith(web), 15000, 150);
  await work.waitForLoadState("domcontentloaded").catch(() => {});
  await sleep(400);
  check("the test page loads", (await work.title()) === "Engine 101");

  // ---------- Alt+S, a question, a slowly streamed GRS answer ----------
  const eng = await work.evaluate(() => { const r = document.getElementById("engine").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await work.bringToFront().catch(() => {});
  await work.click("h1");
  for (let i = 0; i < 4; i++) { await work.mouse.move(eng.x + i * 4, eng.y + i * 3, { steps: 3 }); await sleep(120); }
  await work.keyboard.press("Alt+s");
  const stage = await pageWhere((href) => href.endsWith("ui/showme.html"), 8000);
  check("Alt+S opens the Show me overlay", !!stage);
  await until(() => stage.evaluate(() => !document.getElementById("ask").hidden), 6000);
  await stage.fill("#q", "How does this engine work?");
  const askedAt = Date.now();
  await stage.press("#q", "Enter");

  // The first element shows while the model is still writing.
  const first = await until(() => stage.evaluate(() => document.querySelector(".is-grs .gr-el.is-in, .is-grs .gr-title") ? true : null), 15000, 40);
  const firstAt = Date.now();
  check("the first element is on screen before the stream ends", !!first && !streaming.ended, JSON.stringify({ streaming, firstAt }));
  const sinceStart = streaming.started ? firstAt - streaming.started : null;
  check(`…within about a second of the first tokens (${sinceStart} ms)`, sinceStart != null && sinceStart < 1500, sinceStart);
  check("Ghost Render asks once, streaming, with the page context (untrusted) and the screenshot prompt", asks.length === 1 && asks[0].kind === "grs" && asks[0].stream && /untrusted/i.test(asks[0].user) && /GRS lines only/.test(asks[0].user), JSON.stringify(asks.map((a) => ({ k: a.kind, s: a.stream }))));
  await stage.screenshot({ path: path.join(shots, "1-first-element.png") }).catch(() => {});
  const done = await until(() => stage.evaluate(() => document.querySelector(".is-grs")?.dataset.status === "done" ? true : null), 20000, 100);
  check("the stream completes", !!done);
  await sleep(1200); // entrance animations
  const st = await stage.evaluate(() => {
    const c = document.querySelector(".is-grs");
    return { types: [...c.querySelectorAll(".gr-el")].map((e) => e.dataset.t), nodes: c.querySelectorAll(".gr-graph .gr-node").length, edges: c.querySelectorAll(".gr-graph .gr-edge").length,
      bars: c.querySelectorAll(".gr-chart .gr-bar").length, scene: c.querySelector(".is-scene")?.dataset.status, metrics: JSON.parse(c.dataset.metrics || "null"),
      debug: c.querySelector(".gr-debug")?.textContent ?? "", title: c.querySelector(".gr-title")?.textContent ?? "", speech: document.getElementById("speech").textContent };
  });
  check("a diagram renders (4 nodes, 3 edges)", st.nodes === 4 && st.edges === 3, JSON.stringify(st));
  check("a chart renders (4 bars)", st.bars === 4, JSON.stringify(st));
  check("the elements arrive in order", st.types.join(",") === "graph,chart,3d,callout", st.types.join(","));
  check("the title and the spoken answer (captioned) show", st.title === "How the engine works" && /squeezed and burned/.test(st.speech), JSON.stringify(st));
  check("the invalid line is dropped and counted", st.metrics?.invalid === 1 && st.metrics?.valid === 6, JSON.stringify(st.metrics));
  check("the debug line shows the timings", /first element \d+ ms/.test(st.debug), st.debug);
  const sceneStatus = await until(() => stage.evaluate(() => { const s = document.querySelector(".is-grs .is-scene")?.dataset.status; return s && s !== "loading" ? s : null; }), 15000, 150);
  check("the 3D parts scene renders (or says WebGL is unavailable)", sceneStatus === "ok" || sceneStatus === "nowebgl", `${sceneStatus}\n${appLog.join("").slice(-500)}`);
  if (sceneStatus === "ok") check("…with its parts", Number(await stage.evaluate(() => document.querySelector(".is-grs .is-scene").dataset.meshes)) >= 2);
  const mark = await until(() => work.evaluate(() => { const sr = document.querySelector("gp-showme-layer")?.shadowRoot; const b = sr?.querySelector(".box"); if (!b) return null; const r = b.getBoundingClientRect(), e = document.getElementById("engine").getBoundingClientRect(); return { box: [r.left, r.top, r.width], engine: [e.left, e.top, e.width], tags: [...sr.querySelectorAll(".tag")].map((t) => t.textContent) }; }), 6000, 150);
  check("the page annotation is drawn on the real element", !!mark && Math.abs(mark.box[0] - (mark.engine[0] - 5)) <= 3 && mark.tags.includes("Engine block"), JSON.stringify(mark));
  const logged = appLog.join("").match(/\[ghost-render\] first element (\d+) ms \(first token (\d+) ms\) · (\d+) tokens/);
  check("the app logs time to first element and tokens", !!logged, appLog.join("").slice(-600));
  if (logged) console.log(`   fake model: first token ${logged[2]} ms, first element ${logged[1]} ms after asking, ~${logged[3]} tokens, total ${Date.now() - askedAt} ms (at ${LINE_MS} ms a line)`);
  await stage.screenshot({ path: path.join(shots, "2-answer.png") }).catch(() => {});
  await work.screenshot({ path: path.join(shots, "3-page.png") }).catch(() => {});

  check("old scenes (no say, no beats): the pointer never shows", await stage.evaluate(() => document.getElementById("buddy").hidden && !window.__smVisits.length && !document.querySelector(".is-grs .gr-bw, .is-grs .is-wait")));

  // ---------- Beats: building in step with the narration (muted: at reading pace), the pointer, the status chip ----------
  const askBeats = async (q) => {
    await work.keyboard.press("Alt+s");
    await until(() => stage.evaluate(() => !document.getElementById("ask").hidden), 5000);
    await stage.evaluate(() => { window.__chipLog = []; const c = document.getElementById("status"); new MutationObserver(() => { if (window.__chipLog.at(-1) !== c.dataset.state) window.__chipLog.push(c.dataset.state); }).observe(c, { attributes: true, attributeFilter: ["data-state"] });
      // When each beat part appears (it loses .gr-bw), timed in the stage itself.
      window.__reveals = []; const t0 = performance.now();
      new MutationObserver((ms) => { for (const m of ms) { const n = m.target; if (n.getAttribute?.("data-part") && m.oldValue?.includes("gr-bw") && !n.classList.contains("gr-bw")) window.__reveals.push({ part: n.getAttribute("data-part"), t: Math.round(performance.now() - t0) }); } })
        .observe(document.getElementById("list"), { subtree: true, attributes: true, attributeFilter: ["class"], attributeOldValue: true }); });
    await stage.fill("#q", q);
    await stage.press("#q", "Enter");
  };
  await askBeats("show it with beats");
  const timeline = [];
  let frameN = 0, tagAt = null;
  const tBeat0 = Date.now();
  while (Date.now() - tBeat0 < 20000) {
    const f = await stage.evaluate(() => {
      const c = document.querySelector(".is-grs"); if (!c) return null;
      const vis = (sel) => [...c.querySelectorAll(sel)].filter((n) => !n.classList.contains("gr-bw") && !n.closest(".is-wait")).map((n) => n.getAttribute("data-part"));
      const b = document.getElementById("buddy");
      return { nodes: vis(".gr-graph .gr-node"), steps: vis(".gr-step"), chip: document.getElementById("status").dataset.state ?? "", buddy: b.hidden ? null : b.dataset.target, done: c.dataset.status, said: document.getElementById("speech").textContent.length };
    }).catch(() => null);
    const tag = await work.evaluate(() => [...(document.querySelector("gp-showme-layer")?.shadowRoot?.querySelectorAll(".tag") ?? [])].some((t) => t.textContent === "Start here")).catch(() => false);
    if (f) { f.tag = tag; f.ms = Date.now() - tBeat0; timeline.push(f); if (tag && !tagAt) tagAt = f; }
    if (f && frameN < 16 && timeline.length % 2 === 0) await stage.screenshot({ path: path.join(shots, `beats-${String(++frameN).padStart(2, "0")}.png`) }).catch(() => {});
    if (f && f.steps.length === 3 && tag && f.buddy === null) break;
    await sleep(110);
  }
  const reveals = await stage.evaluate(() => window.__reveals);
  check("beats: the parts appear one by one, in spoken order (graph nodes, then the steps)", reveals.map((r) => r.part).join("|") === "g|c|a|step 1|step 2|step 3", JSON.stringify(reveals));
  check("beats: paced by the narration, not dumped (≥ 0.4 s between parts)", reveals.length === 6 && reveals.every((r, i) => !i || r.t - reveals[i - 1].t >= 400), JSON.stringify(reveals));
  check("beats: a mark with say is drawn on the page only when its sentence comes (after the steps)", !!tagAt && tagAt.steps.length === 3 && !timeline.some((f) => f.tag && f.steps.length < 3), JSON.stringify({ tagAt }));
  const visits = await stage.evaluate(() => window.__smVisits);
  const parts = visits.map((x) => x.part).filter(Boolean);
  check("pointer: visits each beat's part in order (g, c, a, then the three steps)", parts.join("|") === "g|c|a|step 1|step 2|step 3", JSON.stringify(visits));
  check("pointer: each stop is a different spot inside the card", (() => { const pts = visits.filter((x) => x.part).map((x) => `${x.x},${x.y}`); return new Set(pts).size === pts.length; })(), JSON.stringify(visits));
  check("pointer: rests, then fades when the narration is over", await until(() => stage.evaluate(() => document.getElementById("buddy").hidden || null), 6000));
  const chips = await stage.evaluate(() => window.__chipLog);
  check("status chip: Thinking while the answer starts, Explaining (muted) while it builds, then gone", chips.includes("thinking") && chips.includes("showing") && chips.indexOf("thinking") < chips.indexOf("showing") && chips.at(-1) === "", JSON.stringify(chips));
  check("status chip: says it in words, as a live status", await stage.evaluate(() => { const c = document.getElementById("status"); return c.getAttribute("role") === "status" && c.getAttribute("aria-live") === "polite"; }));
  await stage.screenshot({ path: path.join(shots, "beats-final.png") }).catch(() => {});

  // With the voice on (a stand-in voice: the test has no speech engine): the chip says Speaking, the buddy shows its bars.
  await stage.evaluate(() => { window.gpVoice = { speak(t, o) { setTimeout(() => o.onStart?.(), 20); setTimeout(() => o.onEnd?.(), 700); }, cancel() {}, warm() {} }; });
  await stage.click("#mute");
  await askBeats("beats out loud");
  const speaking = await until(() => stage.evaluate(() => document.getElementById("status").dataset.state === "speaking" && document.querySelector(".sm-group.is-speaking .sm-buddy:not([hidden]) .sm-buddy-bars") && getComputedStyle(document.querySelector(".sm-buddy-bars")).display !== "none" ? true : null), 12000, 80);
  check("status chip: Speaking while the voice talks, and the pointer shows its sound bars", !!speaking, JSON.stringify(await stage.evaluate(() => window.__chipLog)));
  await stage.screenshot({ path: path.join(shots, "beats-speaking.png") }).catch(() => {});
  await until(() => stage.evaluate(() => document.querySelector(".is-grs")?.dataset.status === "done" && document.getElementById("buddy").hidden ? true : null), 20000, 150);
  await stage.click("#mute"); // muted again for the rest

  // The Notebook look (settings.showMeStyle; here switched on in the page once the answer has begun, for the frames).
  await askBeats("beats on paper");
  await until(() => stage.evaluate(() => document.querySelector(".is-grs") && document.getElementById("pill").hidden ? true : null), 8000, 50);
  await stage.evaluate(() => document.body.classList.add("sm-notebook"));
  for (let i = 1; i <= 6; i++) { await sleep(900); await stage.screenshot({ path: path.join(shots, `notebook-${String(i).padStart(2, "0")}.png`) }).catch(() => {}); }
  check("notebook: the card is drawn on cream paper", await stage.evaluate(() => /251, 246, 232/.test(getComputedStyle(document.getElementById("group")).backgroundColor) || /rgb\(251, 246, 232\)/.test(getComputedStyle(document.getElementById("group")).background)));
  await until(() => stage.evaluate(() => document.querySelector(".is-grs")?.dataset.status === "done" && document.getElementById("buddy").hidden ? true : null), 20000, 150);
  await stage.evaluate(() => document.body.classList.remove("sm-notebook"));

  // ---------- Nothing usable → the legacy custom visual ----------
  await work.keyboard.press("Alt+s");
  await until(() => stage.evaluate(() => !document.getElementById("ask").hidden), 5000);
  await stage.fill("#q", "do it the legacy way");
  await stage.press("#q", "Enter");
  const legacy = await until(() => stage.evaluate(() => document.querySelector(".sm-card.is-card iframe") ? true : null), 15000, 100);
  check("an answer with no usable GRS falls back to the legacy custom visual", !!legacy && asks.at(-1)?.kind === "legacy" && asks.at(-2)?.kind === "grs", JSON.stringify(asks.map((a) => a.kind)));
  check("…and the follow-up carried what the GRS answer showed", /On screen now/.test(asks.at(-1)?.user ?? "") && /graph/.test(asks.at(-1)?.user ?? ""), (asks.at(-1)?.user ?? "").slice(0, 900));
  await work.keyboard.press("Escape");
  await until(async () => stage.evaluate(() => document.getElementById("group").hidden), 5000);

  // ---------- The agent's show_visual with GRS ----------
  await ui.fill("#prompt", "SHOWTOOL point at the fuel");
  await ui.press("#prompt", "Enter");
  const tool = await until(async () => {
    const steps = await stage.evaluate(() => document.querySelectorAll(".is-grs .gr-step").length).catch(() => 0);
    const tags = await work.evaluate(() => [...(document.querySelector("gp-showme-layer")?.shadowRoot?.querySelectorAll(".tag") ?? [])].map((t) => t.textContent));
    return steps === 2 && tags.includes("Fuel") ? true : null;
  }, 40000, 200);
  check("the agent's show_visual draws GRS lines (steps + a mark on the page)", !!tool, appLog.join("").slice(-600));
  await stage.screenshot({ path: path.join(shots, "4-agent.png") }).catch(() => {});
  await work.keyboard.press("Escape").catch(() => {});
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
console.log(`Screenshots: ${shots}`);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll Ghost Render e2e checks passed");
process.exit(failures ? 1 : 0);
