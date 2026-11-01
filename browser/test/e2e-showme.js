// End-to-end test of "Show me" in the real app, with a scripted stand-in for the AI (an
// OpenAI-compatible server set up as "Ollama", as in e2e-boosts.js), so there are no real model
// calls: Alt+S over a page element, the typed question (no speech-to-text key), the request the AI
// gets (screenshot, the element under the pointer, untrusted page data), a card + annotations
// pinned to a real element + a three.js scene, the annotation following the element as the page
// scrolls, the overlay staying small so the page stays clickable, the generated code's sandbox
// (no network, no Node), a follow-up that carries the conversation, Esc, and the agent's
// show_visual tool.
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
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open", showMeMuted: true }));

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
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1",
    GP_OLLAMA_BASE: `${web}/v1`, GP_TEST_OPEN_SHADOW: "1", GP_TEST_MODEL: modelFile },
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
} catch (err) {
  check("no errors", false, err.stack);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(600);
  fs.rmSync(dir, { recursive: true, force: true });
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
console.log(`Screenshots: ${shots}`);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll Show me checks passed");
process.exit(failures ? 1 : 0);
