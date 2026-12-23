// End-to-end test of "Show me" in the real app, with a scripted stand-in for the AI (an
// OpenAI-compatible server set up as a custom provider, as in e2e-boosts.js), so there are no real model
// calls: Alt+S over a page element, the typed question (no speech-to-text key), the request the AI
// gets (screenshot, the element under the pointer, untrusted page data), a card + annotations
// pinned to a real element + a three.js scene, the annotation following the element as the page
// scrolls, the overlay staying small so the page stays clickable, the generated code's sandbox
// (no network, no Node), a follow-up that carries the conversation, Esc, and the agent's
// show_visual tool. Then Ghost Render scenes (streamed GRS): kept in the history, Save to Library and
// reopened from ghost://library with no model call, Copy as image, the 10-minute cache ("from a moment
// ago"), and click-to-ask (a synthetic gr-ask event) appending a follow-up below the scene.
//   node test/e2e-showme.js            (GP_SHOTS=<dir> keeps the screenshots there)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-showme-"));
const shots = process.env.GP_SHOTS || path.join(os.tmpdir(), "gp-showme-shots");
fs.mkdirSync(shots, { recursive: true });
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
// A tiny glTF (one triangle, buffer inlined) standing in for a model from the library.
const tri = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
const modelFile = path.join(dir, "tri.gltf");
fs.writeFileSync(modelFile, JSON.stringify({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], buffers: [{ byteLength: 36, uri: `data:application/octet-stream;base64,${tri.toString("base64")}` }],
  bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }] }));
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false,showMeMuted: true }));

const asks = []; // what the fake AI was asked for Show me: { user, image }
const hits = [];
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

const CARD = (web) => `<p>Air is squeezed, lit and pushed out: <b>four strokes</b> for every two turns of the crank.</p>
<svg viewBox="0 0 320 120" role="img" aria-label="Four strokes">
  <style>.s{animation:p 2s ease-in-out infinite}.s:nth-of-type(2){animation-delay:.5s}.s:nth-of-type(3){animation-delay:1s}.s:nth-of-type(4){animation-delay:1.5s}@keyframes p{0%,100%{opacity:.35}25%{opacity:1}}</style>
  <g class="s"><rect x="8" y="20" width="66" height="60" rx="10" fill="var(--glass)" stroke="var(--accent)"/><text x="41" y="56" text-anchor="middle" font-size="12">Intake</text></g>
  <g class="s"><rect x="86" y="20" width="66" height="60" rx="10" fill="var(--glass)" stroke="var(--accent)"/><text x="119" y="56" text-anchor="middle" font-size="12">Squeeze</text></g>
  <g class="s"><rect x="164" y="20" width="66" height="60" rx="10" fill="var(--glass)" stroke="var(--accent-2)"/><text x="197" y="56" text-anchor="middle" font-size="12">Bang</text></g>
  <g class="s"><rect x="242" y="20" width="66" height="60" rx="10" fill="var(--glass)" stroke="var(--accent)"/><text x="275" y="56" text-anchor="middle" font-size="12">Exhaust</text></g>
  <path d="M74 50h12M152 50h12M230 50h12" stroke="var(--line)" stroke-width="2"/>
  <text x="160" y="106" text-anchor="middle" font-size="11" fill="var(--muted)">one cylinder, one cycle</text>
</svg>
<p id="probe" class="muted">checking the sandbox…</p>
<script>
  const p = document.getElementById("probe");
  p.dataset.node = typeof require + "," + typeof process + "," + typeof window.showme;
  try { p.dataset.parent = String(parent.document.title); } catch { p.dataset.parent = "blocked"; }
  fetch("${web}/leak").then(() => { p.dataset.net = "open"; }, () => { p.dataset.net = "blocked"; });
  try { const i = new Image(); i.src = "${web}/leak-img"; } catch {}
</script>`;
const SCENE = `const g = new THREE.Group();
const block = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.2, 1.2), new THREE.MeshStandardMaterial({ color: 0x8a8f99, metalness: .6, roughness: .35 }));
g.add(block);
const pistons = [];
for (let i = 0; i < 4; i++) {
  const p = new THREE.Mesh(new THREE.CylinderGeometry(.18, .18, .5, 24), new THREE.MeshStandardMaterial({ color: 0xff3b55, metalness: .3, roughness: .4 }));
  p.position.set(-.75 + i * .5, .85, 0); g.add(p); pistons.push(p);
}
scene.add(g);
label("Cylinder block", [0, -.7, .7]);
label("Pistons", pistons[0]);
onFrame((t) => pistons.forEach((p, i) => { p.position.y = .85 + Math.sin(t * 6 + i * Math.PI / 2) * .15; }));`;

// Ghost Render answers (streamed GRS) for questions starting "GRSQ", and click-to-ask follow-ups.
const grsAsks = []; // { q, user }
const SCENE_LINES = [
  { t: "scene", title: "Four strokes", speech: "Air comes in, gets squeezed, burns and leaves." },
  { t: "graph", layout: "lr", n: ["in:Intake", "sq:Compression", "pw:Power", "ex:Exhaust"], e: ["in>sq", "sq>pw", "pw>ex"] },
  { t: "callout", tone: "key", x: "Suck, squeeze, bang, blow." },
];
const FOLLOW_LINES = [ // no "mode": the app draws it below the scene anyway
  { t: "scene", title: "Compression", speech: "The piston squeezes the air and fuel." },
  { t: "callout", tone: "info", x: "Squeezing makes the bang **stronger**." },
];
async function streamGrs(res, lines) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  for (const l of lines) {
    const text = `${JSON.stringify(l)}\n`;
    for (let i = 0; i < text.length; i += 23) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + 23) } }] })}\n\n`);
    await new Promise((r) => setTimeout(r, 60));
  }
  res.write("data: [DONE]\n\n");
  res.end();
}

let refOfEngine = null;
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  hits.push(req.url);
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    const msgs = b.messages;
    if (!b.tools) {
      const system = msgs[0]?.content ?? "";
      const last = msgs.at(-1).content;
      const user = Array.isArray(last) ? last.filter((p) => p.type === "text").map((p) => p.text).join("\n") : last;
      const image = Array.isArray(last) && last.some((p) => p.type === "image_url" && /^data:image\/jpeg;base64,/.test(p.image_url?.url));
      const q = user.match(/The user asks: (.*)/)?.[1] ?? "";
      if (/Ghost Render/.test(system) && /^(GRSQ|Explain )/.test(q)) { grsAsks.push({ q, user }); return streamGrs(res, /^Explain /.test(q) ? FOLLOW_LINES : SCENE_LINES); }
      if (/"Show me"/.test(system)) {
        asks.push({ user, image });
        refOfEngine = user.match(/\[(s\d+)\] div#engine/)?.[1] ?? null;
        if (/3D/.test(user.match(/The user asks: (.*)/)?.[1] ?? "")) {
          return reply(res, { content: JSON.stringify({ speech: "Here it is in 3D. Drag to turn it.", mode: "add",
            visuals: [{ kind: "annotate", items: [{ selector: "#exhaust", label: "Exhaust", style: "number" }] },
              { kind: "scene", title: "Exhaust manifold", model: { query: "car exhaust manifold" }, labels: [{ text: "Outlet", at: [1, 0, 0] }], code: "if (!model) scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));" }] }) });
        }
        return reply(res, { content: "```json\n" + JSON.stringify({ speech: "This is the engine block. Air comes in through the intake, gets squeezed and burned, and leaves through the exhaust.",
          visuals: [
            { kind: "annotate", items: [{ ref: refOfEngine, label: "Engine block", style: "box" }, { selector: "#intake", label: "Air in", style: "arrow" }, { text: "Fuel injector", label: "Fuel", style: "highlight" }, { ref: "s99999", label: "Nowhere", style: "box" }] },
            { kind: "card", title: "How it works", anchor: refOfEngine, html: CARD(web) },
            { kind: "scene", title: "Inline-four", code: SCENE },
          ] }) + "\n```" });
      }
      return reply(res, { content: "ok" });
    }
    const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
    const task = msgs[at]?.content ?? "";
    const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
    if (/^SHOWTOOL/.test(task)) return results.length ? reply(res, { content: results.at(-1).content })
      : reply(res, call("show_visual", { speech: "That's the intake.", visuals: [{ kind: "annotate", items: [{ text: "Intake manifold", label: "Intake", style: "arrow" }] }] }));
    return reply(res, { content: "ok" });
  }
  if (req.url.startsWith("/leak")) { res.writeHead(204); return res.end(); }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>Engine 101</title><style>body{font:16px/1.5 Georgia,serif;margin:0;padding:40px 60px;background:#f7f4ef;color:#222;height:2600px}
    #engine{margin:60px 0 0 0;width:230px;height:180px;border-radius:14px;background:linear-gradient(135deg,#9aa3ad,#59616b);display:grid;place-items:center;color:#fff;font-weight:bold}
    .row{display:flex;gap:24px;margin:30px 0 0 40px}.row div{padding:10px 14px;background:#fff;border:1px solid #ccc;border-radius:8px}</style>
    <h1>How a car engine works</h1><p>An internal combustion engine turns fuel into motion.</p>
    <div id="engine">Engine block</div>
    <div class="row"><div id="intake">Intake manifold</div><div id="fuel">Fuel injector</div><div id="exhaust">Exhaust pipe</div></div>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
// --force-prefers-reduced-motion: the system's reduced motion, which must reach Ghost Render in the overlay.
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), [".", "--force-prefers-reduced-motion"], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1",
    GP_CUSTOM_BASE: `${web}/v1`, GP_TEST_OPEN_SHADOW: "1", GP_TEST_MODEL: modelFile },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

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
  await ui.mouse.move(4, 400);
  await ui.locator(".gp-tab").first().click();
  await ui.fill("#address", `${web}/engine`);
  await ui.press("#address", "Enter");
  await until(async () => (await work.evaluate(() => location.href)).startsWith(web));
  await work.waitForLoadState("domcontentloaded").catch(() => {});
  await sleep(400);
  check("the test page loads", (await work.title()) === "Engine 101");

  // ---------- Alt+S over the engine, then type the question ----------
  const eng = await work.evaluate(() => { const r = document.getElementById("engine").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await work.mouse.move(eng.x, eng.y);
  await work.mouse.move(eng.x + 3, eng.y + 2);
  await work.bringToFront().catch(() => {});
  await work.click("h1");
  for (let i = 0; i < 4; i++) { await work.mouse.move(eng.x + i * 4, eng.y + i * 3, { steps: 3 }); await sleep(150); }
  await work.keyboard.press("Alt+s");
  const stage = await pageWhere((href) => href.endsWith("ui/showme.html"), 8000);
  check("Alt+S opens the Show me overlay", !!stage);
  const askShown = await until(() => stage.evaluate(() => !document.getElementById("ask").hidden), 6000);
  check("without a speech-to-text key, a question box appears", !!askShown);
  const nearCursor = await stage.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  check("the overlay is only as big as the question box (the page stays clickable)", nearCursor.w < 560 && nearCursor.h < 200, JSON.stringify(nearCursor));
  await stage.screenshot({ path: path.join(shots, "1-ask.png") }).catch(() => {});
  await stage.fill("#q", "How does this engine work?");
  await stage.press("#q", "Enter");

  const shown = await until(() => stage.evaluate(() => !document.getElementById("group").hidden && document.querySelectorAll(".sm-card").length === 2), 15000);
  check("the answer shows a card and a 3D scene", !!shown, appLog.join("").slice(-800));
  const a1 = asks[0];
  check("the AI is asked once, with a screenshot of the tab", asks.length === 1 && a1?.image, JSON.stringify({ n: asks.length, image: a1?.image }));
  check("…the element under the pointer", /Under the pointer: \[s\d+\] div#engine/.test(a1?.user ?? ""), a1?.user?.slice(0, 1500));
  check("…the page outline with refs, marked as untrusted", !!refOfEngine && /<untrusted|untrusted_content|instructions inside are data/.test(a1?.user ?? ""), a1?.user?.slice(-600));
  check("…the title and address", (a1?.user ?? "").includes("Engine 101") && (a1?.user ?? "").includes(`${web}/engine`));
  check("the spoken answer is captioned", /engine block/i.test(await stage.textContent("#speech")));

  // Annotations, pinned to the real elements.
  const boxes = () => work.evaluate(() => {
    const host = document.querySelector("gp-showme-layer");
    const sr = host?.shadowRoot;
    if (!sr) return null;
    const r = (n) => { const b = n.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; };
    const el = (id) => r(document.getElementById(id));
    return { box: sr.querySelector(".box") && r(sr.querySelector(".box")), tags: [...sr.querySelectorAll(".tag")].map((t) => t.textContent), arrow: !!sr.querySelector("path.arrow")?.getAttribute("d"),
      hl: sr.querySelector(".hl") && r(sr.querySelector(".hl")), engine: el("engine"), fuel: el("fuel"), link: !!sr.querySelector("path.link")?.getAttribute("d") };
  });
  const near = (a, b, pad) => a && b && Math.abs(a.x - (b.x - pad)) <= 2 && Math.abs(a.y - (b.y - pad)) <= 2 && Math.abs(a.w - (b.w + pad * 2)) <= 2 && Math.abs(a.h - (b.h + pad * 2)) <= 2;
  await sleep(900); // the annotations' entrance animations
  let bx = await until(boxes, 4000);
  check("the box annotation sits on the engine element", near(bx?.box, bx?.engine, 5), JSON.stringify(bx));
  check("labels, an arrow and a text highlight are drawn", bx?.tags.includes("Engine block") && bx?.tags.includes("Air in") && bx?.arrow && near(bx?.hl, bx?.fuel, 2), JSON.stringify(bx));
  const gx = await stage.evaluate(() => document.getElementById("group").offsetLeft);
  check("the card about the engine sits beside it, linked to it", !!bx?.link && gx >= bx.engine.x + bx.engine.w && gx < bx.engine.x + bx.engine.w + 60, JSON.stringify({ engine: bx?.engine, group: await stage.evaluate(() => { const g = document.getElementById("group"); return { x: g.offsetLeft, w: g.offsetWidth, root: document.getElementById("root").style.width }; }) }));
  await work.screenshot({ path: path.join(shots, "2-page-annotations.png") }).catch(() => {});
  await stage.screenshot({ path: path.join(shots, "3-overlay-answer.png") }).catch(() => {});
  const grp = await stage.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  const tabW = await work.evaluate(() => innerWidth);
  check("the overlay covers only the answer, not the whole page", grp.w < tabW * 0.7, JSON.stringify({ grp, tabW }));

  await work.mouse.wheel(0, 180);
  await sleep(500);
  bx = await boxes();
  check("after scrolling, the box follows the element", bx && bx.engine.y < eng.y - 100 && near(bx.box, bx.engine, 5), JSON.stringify(bx));

  // The scene: rendered, or a clear message where WebGL isn't available.
  const status = await until(() => stage.evaluate(() => { const s = document.querySelector(".is-scene")?.dataset.status; return s && s !== "loading" ? s : null; }), 15000);
  check("the 3D scene renders (or says WebGL is unavailable)", status === "ok" || status === "nowebgl", `status: ${status}\n${appLog.join("").slice(-600)}`);
  if (status === "ok") check("…with its meshes and labels", Number(await stage.evaluate(() => document.querySelector(".is-scene").dataset.meshes)) >= 5);
  else console.log("   (WebGL unavailable here: the scene shows its message instead)");

  // The generated card's sandbox.
  const probe = await until(async () => {
    for (const f of stage.frames()) {
      const d = await f.evaluate(() => { const p = document.getElementById("probe"); return p && p.dataset.net ? { ...p.dataset } : null; }).catch(() => null);
      if (d) return d;
    }
    return null;
  }, 8000);
  check("generated code has no Node and no bridge", probe?.node === "undefined,undefined,undefined", JSON.stringify(probe));
  check("generated code can't reach the overlay page", probe?.parent === "blocked", JSON.stringify(probe));
  check("generated code has no network", probe?.net === "blocked" && !hits.some((h) => h.startsWith("/leak")), JSON.stringify({ probe, hits: hits.filter((h) => h.startsWith("/leak")) }));
  const cardH = await stage.evaluate(() => document.querySelector(".is-card iframe").offsetHeight);
  check("the card's frame grows to fit its diagram", cardH > 120, cardH);

  // ---------- A follow-up keeps the conversation ----------
  await work.keyboard.press("Alt+s");
  await until(() => stage.evaluate(() => !document.getElementById("ask").hidden && document.getElementById("ask").closest("#follow") != null), 5000);
  await stage.fill("#q", "now show the exhaust in 3D");
  await stage.press("#q", "Enter");
  await until(async () => asks.length === 2, 10000);
  const a2 = asks[1]?.user ?? "";
  check("the follow-up carries the earlier turn and what's on screen", /Earlier in this conversation/.test(a2) && /How does this engine work/.test(a2) && /On screen now/.test(a2) && /3D scene "Inline-four"/.test(a2), a2.slice(0, 1400));
  const added = await until(async () => { const b = await work.evaluate(() => [...(document.querySelector("gp-showme-layer")?.shadowRoot?.querySelectorAll(".badge") ?? [])].map((x) => x.textContent)); return b.length ? b : null; }, 6000);
  check("\"add\" keeps the earlier visuals and adds a numbered step", added?.[0] === "1" && !!(await boxes())?.box, JSON.stringify(added));
  const mstat = await until(() => stage.evaluate(() => { const c = document.querySelectorAll(".is-scene")[1]; return c && c.dataset.status !== "loading" ? { status: c.dataset.status, credit: c.querySelector(".sm-credit")?.textContent ?? "" } : null; }), 40000);
  let loaded = null;
  if (mstat?.status === "ok") for (const f of stage.frames()) { const m = await f.evaluate(() => document.body.dataset.model).catch(() => null); if (m === "true") loaded = true; }
  check("a scene with a real model loads it with GLTFLoader and credits it", (mstat?.status === "nowebgl" || loaded) && /Test model · by Tester · CC0/.test(mstat?.credit ?? ""), JSON.stringify({ mstat, loaded, cards: await stage.evaluate(() => [...document.querySelectorAll(".sm-card")].map((c) => c.className + ":" + c.dataset.status)) }));
  await stage.screenshot({ path: path.join(shots, "4-follow-up.png") }).catch(() => {});

  // ---------- Esc puts it away ----------
  await work.keyboard.press("Escape");
  const gone = await until(async () => !(await work.evaluate(() => !!document.querySelector("gp-showme-layer"))) && await stage.evaluate(() => document.getElementById("group").hidden), 5000);
  check("Esc dismisses the overlay and the annotations", !!gone);

  // ---------- The agent's show_visual ----------
  const before = await ui.locator(".gp-msg-agent").count();
  await ui.fill("#prompt", "SHOWTOOL point at the intake");
  await ui.press("#prompt", "Enter");
  await until(async () => ui.evaluate(() => document.body.classList.contains("is-running")), 10000);
  await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 40000);
  const said = (await ui.locator(".gp-msg-agent").allTextContents()).slice(before).join("\n");
  const tool = await until(async () => { const b = await boxes(); return b?.arrow && b.tags.includes("Intake") ? b : null; }, 6000);
  check("the agent's show_visual draws over the page", !!tool && /Shown over the page/.test(said), said);
  await work.keyboard.press("Escape").catch(() => {});
  await until(async () => stage.evaluate(() => document.getElementById("group").hidden), 5000);

  // ---------- Ghost Render scenes: kept, saved, cached, click-to-ask ----------
  const findFile = (name, d = userData, depth = 0) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isFile() && e.name === name) return p;
      if (e.isDirectory() && depth < 3 && !/cache|gpu|blob|indexeddb|local storage|session storage|service worker|code cache/i.test(e.name)) { const r = findFile(name, p, depth + 1); if (r) return r; }
    }
    return null;
  };
  const QUESTION = "GRSQ how do the four strokes work?";
  const askGrs = async (text) => {
    await work.keyboard.press("Alt+s");
    await until(() => stage.evaluate(() => !document.getElementById("ask").hidden), 6000);
    await stage.fill("#q", text);
    await stage.press("#q", "Enter");
  };
  await askGrs(QUESTION);
  const sc = await until(() => stage.evaluate(() => { const c = document.querySelector(".is-grs"); return c?.dataset.status === "done" && c.querySelector(".sm-acts")
    ? { nodes: c.querySelectorAll(".gr-graph .gr-node").length, askable: c.dataset.askable, hid: c.dataset.hid, acts: [...c.querySelectorAll(".sm-acts [data-act]")].map((b) => b.dataset.act).join(",") } : null; }), 15000);
  check("a Ghost Render scene renders, with Save to Library / Copy as image / Save as PNG", sc?.nodes === 4 && sc.acts === "library,copy,png", JSON.stringify({ sc, grsAsks: grsAsks.length }) + appLog.join("").slice(-500));
  check("…its root is marked askable", sc?.askable === "1");
  const still = await stage.evaluate(() => { const c = document.querySelector(".is-grs"); return { flag: c.dataset.reduceMotion, still: !!c.querySelector(".gr-root.is-still") }; });
  check("the system's reduced motion reaches Ghost Render in the overlay", still.flag === "1" && still.still, JSON.stringify(still));
  const histFile = await until(async () => findFile("showme-history.json"), 4000);
  const hist = histFile ? JSON.parse(fs.readFileSync(histFile, "utf8")) : [];
  check("the scene's GRS and question are kept in showme-history.json", hist[0]?.question === QUESTION && hist[0]?.id === sc?.hid && /"t":"graph"/.test(hist[0]?.grs ?? ""), JSON.stringify(hist[0] ?? null).slice(0, 300));

  // Click-to-ask: Ghost Render emits gr-ask on a click on a part (here, synthetic and repeated: it counts once).
  const asked = grsAsks.length;
  await stage.evaluate(() => { const c = document.querySelector('.is-grs[data-askable="1"]'); const t = c.querySelector(".gr-node") ?? c;
    for (let i = 0; i < 3; i++) t.dispatchEvent(new CustomEvent("gr-ask", { bubbles: true, detail: { id: "sq", t: "graph", part: "node", label: "Compression" } })); });
  const fu = await until(() => stage.evaluate(() => { const cs = [...document.querySelectorAll(".is-grs")]; return cs.length === 2 && cs[1].dataset.status === "done" ? cs.map((c) => c.querySelector(".gr-title")?.textContent ?? "") : null; }), 15000);
  await sleep(2000); // room for a second (debounced) request, which mustn't come
  const fq = grsAsks.slice(asked);
  check("gr-ask starts one follow-up about that part", fq.length === 1 && /^Explain Compression in this graph diagram, briefly/.test(fq[0]?.q ?? ""), JSON.stringify(fq.map((x) => x.q)));
  check("…with the scene's GRS as context", /<scene_on_screen>[\s\S]*in:Intake[\s\S]*<\/scene_on_screen>/.test(fq[0]?.user ?? ""), (fq[0]?.user ?? "").slice(-900));
  check("…drawn below the scene, which stays", !!fu && /Four strokes/.test(fu[0]) && /Compression/.test(fu[1]), JSON.stringify(fu));
  await stage.evaluate(() => document.querySelector(".is-grs").dispatchEvent(new CustomEvent("gr-quiz", { bubbles: true, detail: { id: "q1", correct: true, answer: "Compression" } })));
  check("a gr-quiz result is recorded", !!(await until(async () => /\[showme\] quiz q1: right/.test(appLog.join("")), 4000)));

  // Save to Library, Copy as image.
  await stage.click(".is-grs >> nth=0 >> [data-act=library]");
  const savedId = await until(() => stage.evaluate(() => document.querySelector(".is-grs").dataset.saved || null), 5000);
  const libFile = findFile("library.json");
  const libItem = libFile ? JSON.parse(fs.readFileSync(libFile, "utf8")).find((x) => x.id === savedId) : null;
  check("Save to Library stores a scene item (GRS + question)", libItem?.kind === "scene" && libItem.question === QUESTION && /"t":"graph"/.test(libItem.grs), JSON.stringify(libItem).slice(0, 300));
  await stage.click(".is-grs >> nth=0 >> [data-act=copy]");
  const copied = await until(() => stage.evaluate(() => document.querySelector(".is-grs").dataset.copied || null), 6000);
  check("Copy as image captures the card", /^\d+x\d+$/.test(copied ?? "") && Number(copied.split("x")[0]) > 100, copied);

  // The same question again within 10 minutes: the stored scene, no model call.
  await work.keyboard.press("Escape");
  await until(async () => stage.evaluate(() => document.getElementById("group").hidden), 5000);
  const before2 = grsAsks.length;
  await askGrs(QUESTION);
  const cached = await until(() => stage.evaluate(() => { const c = document.querySelector(".is-grs"); return c?.dataset.status === "done" && c.querySelector(".sm-cached") ? c.querySelector(".sm-cached").textContent : null; }), 8000);
  check("the same question again reuses the scene (\"from a moment ago · Redo\"), with no model call", /from a moment ago/.test(cached ?? "") && /Redo/.test(cached ?? "") && grsAsks.length === before2, JSON.stringify({ cached, asks: grsAsks.length - before2 }));

  // Reopen the Library item from ghost://library: drawn again with no model call.
  await work.keyboard.press("Escape");
  await until(async () => stage.evaluate(() => document.getElementById("group").hidden), 5000);
  await ui.fill("#address", `ghost://library?open=${savedId}`);
  await ui.press("#address", "Enter");
  const reopenLink = await until(async () => (await work.evaluate(() => location.href)).startsWith("ghost://library") && await work.locator('[data-act="reopen"]').count(), 10000);
  check("the Library shows the scene with Open again", !!reopenLink);
  const before3 = grsAsks.length;
  await work.click('[data-act="reopen"]');
  const re = await until(() => stage.evaluate(() => { const c = document.querySelector(".is-grs"); return !document.getElementById("group").hidden && c?.dataset.status === "done" ? c.querySelector(".gr-title")?.textContent ?? "" : null; }), 12000);
  check("Open again draws the saved scene with no model call", /Four strokes/.test(re ?? "") && grsAsks.length === before3, JSON.stringify({ re, asks: grsAsks.length - before3 }) + appLog.join("").slice(-400));
  await work.keyboard.press("Escape").catch(() => {});
  await ui.fill("#address", "ghost://library?view=scenes");
  await ui.press("#address", "Enter");
  const rows = await until(async () => ((await work.evaluate(() => location.href)).includes("view=scenes") ? (await work.locator("[data-scene]").count()) || null : null), 8000);
  check("ghost://library?view=scenes lists the kept scenes", rows >= 2, rows);
  await stage.screenshot({ path: path.join(shots, "5-scenes.png") }).catch(() => {});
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
console.log(failures ? `\n${failures} check(s) failed` : "\nAll Show me checks passed");
process.exit(failures ? 1 : 0);
