// Electron main for test/screen-overlay.js: the whole-screen overlay and the model library, against
// a fake model server on 127.0.0.1 (no real network). Prints "PASS label" / "FAIL label" lines,
// "SHOT path" for screenshots, and "DONE n" with the number of failures.
import { app, globalShortcut } from "electron";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = process.env.GP_TEST_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "gp-screen-overlay-"));
app.setPath("userData", path.join(OUT, "profile"));

let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}${!cond && extra ? `  — ${String(extra).slice(0, 400)}` : ""}`); if (!cond) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(100); } return null; };

// ---------- A minimal valid GLB: a box with normals and a red material ----------
function makeGlb() {
  const pos = [], nor = [], idx = [];
  const faces = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 1, 0], [0, 0, -1]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [0, 0, -1], [1, 0, 0]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]]];
  for (const [n, u, v] of faces) {
    const base = pos.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      pos.push(n[0] + u[0] * a + v[0] * b, (n[1] + u[1] * a + v[1] * b) * 0.6, n[2] + u[2] * a + v[2] * b);
      nor.push(...n);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const P = Buffer.from(new Float32Array(pos).buffer), N = Buffer.from(new Float32Array(nor).buffer), I = Buffer.from(new Uint16Array(idx).buffer);
  const bin = Buffer.concat([P, N, I, Buffer.alloc((4 - ((P.length + N.length + I.length) % 4)) % 4)]);
  const json = {
    asset: { version: "2.0", generator: "gp-test" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: "TestCube" }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.9, 0.12, 0.2, 1], metallicFactor: 0.3, roughnessFactor: 0.45 } }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: P.length, target: 34962 }, { buffer: 0, byteOffset: P.length, byteLength: N.length, target: 34962 }, { buffer: 0, byteOffset: P.length + N.length, byteLength: I.length, target: 34963 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length / 3, type: "VEC3", min: [-1, -0.6, -1], max: [1, 0.6, 1] },
      { bufferView: 1, componentType: 5126, count: nor.length / 3, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: idx.length, type: "SCALAR" },
    ],
  };
  let js = Buffer.from(JSON.stringify(json));
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  const ch = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
  return Buffer.concat([header, ch(js.length, 0x4e4f534a), js, ch(bin.length, 0x004e4942), bin]);
}
const GLB = makeGlb();

// ---------- The fake model server ----------
const hits = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  hits.push(u.pathname);
  const json = (v) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
  const glb = (b = GLB) => { res.writeHead(200, { "content-type": "model/gltf-binary", "content-length": b.length }); res.end(b); };
  const p = decodeURIComponent(u.pathname);
  if (p === "/khronos/model-index.json") return json([
    { name: "TestCube", label: "Test Cube", tags: ["core", "testing"], screenshot: "screenshot/screenshot.png", variants: { glTF: "TestCube.gltf", "glTF-Binary": "TestCube.glb" } },
    { name: "BadModel", label: "Bad Model", tags: [], variants: { "glTF-Binary": "BadModel.glb" } },
    { name: "HugeModel", label: "Huge Model", tags: [], variants: { "glTF-Binary": "HugeModel.glb" } },
    { name: "StreamModel", label: "Stream Model", tags: [], variants: { "glTF-Binary": "StreamModel.glb" } },
    { name: "OnlyGltf", label: "Only Gltf", tags: [], variants: { glTF: "OnlyGltf.gltf" } },
  ]);
  if (p === "/khronos/TestCube/metadata.json") return json({ legal: [{ license: "CC-BY 4.0", artist: "Test Artist" }] });
  if (/^\/khronos\/\w+\/metadata\.json$/.test(p)) return json({ legal: [{ license: "CC0", artist: "Nobody" }] });
  if (p === "/khronos/TestCube/glTF-Binary/TestCube.glb") return glb();
  if (p === "/khronos/BadModel/glTF-Binary/BadModel.glb") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>this is not a model, it's a web page</html>"); }
  if (p === "/khronos/HugeModel/glTF-Binary/HugeModel.glb") return glb(Buffer.alloc(1_500_000, 1));
  if (p === "/khronos/StreamModel/glTF-Binary/StreamModel.glb") { // no content-length: the cap must apply while reading
    res.writeHead(200, { "content-type": "model/gltf-binary" });
    let n = 0;
    const tick = () => { if (n++ > 30) return res.end(); res.write(Buffer.alloc(64_000, 2), () => setImmediate(tick)); };
    return tick();
  }
  if (p === "/nasa/tree") return json({ truncated: false, tree: [{ path: "3D Models/Test Satellite/Test Satellite.glb", size: GLB.length, type: "blob" }, { path: "3D Models/Test Satellite/Test Satellite.png", size: 10, type: "blob" }, { path: "README.md", size: 5, type: "blob" }] });
  if (p === "/nasa/raw/3D Models/Test Satellite/Test Satellite.glb") return glb();
  if (p === "/si/search") return json({ rows: [
    { title: "Test Cube, Smithsonian", content: { usage: "Download3D", quality: "Low_resolution", uri: `${base}/si/files/cube.glb`, file_type: "glb", model_url: "3d_package:aaaaaaaa-1111-2222-3333-444444444444", file_size: GLB.length } },
    { title: "Test Cube, Smithsonian", content: { usage: "Web3D", quality: "Medium", uri: `${base}/si/files/cube-draco.glb`, file_type: "glb", draco_compressed: true, model_url: "3d_package:aaaaaaaa-1111-2222-3333-444444444444" } },
  ], rowCount: 2 });
  if (p === "/si/files/cube.glb") return glb();
  if (p === "/si/oa") return json({ response: { rows: [{ content: { descriptiveNonRepeating: { data_source: "Test Museum", metadata_usage: { access: "CC0" }, online_media: { media: [{ type: "3d_voyager", content: "https://x/3d_package:aaaaaaaa-1111-2222-3333-444444444444", usage: { access: "CC0" } }] } } } }] } });
  if (p.startsWith("/pp/search/")) {
    if (req.headers["x-auth-token"] !== "testkey") { res.writeHead(401, { "content-type": "application/json" }); return res.end('{"error":"You need an API key"}'); }
    if (!/cube|low poly/i.test(p)) return json({ total: 0, results: [] });
    return json({ total: 2, results: [
      { ID: "pp1", Title: "Test Cube Low Poly", Attribution: "Test Cube Low Poly by Pat (CC-BY 3.0)", Thumbnail: `${base}/pp/t.png`, Download: `${base}/pp/files/pp1.glb`, Licence: "CC-BY 3.0", Creator: { Username: "Pat" }, Tags: ["cube"] },
      { ID: "pp2", Title: "Test Cube Insecure", Attribution: "x", Download: "http://insecure.example.com/pp2.glb", Licence: "CC0", Creator: { Username: "Eve" }, Tags: ["cube"] },
    ] });
  }
  if (p === "/pp/files/pp1.glb") return glb();
  res.writeHead(404); res.end("nope");
});
let base = "";

app.whenReady().then(async () => {
  try {
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${server.address().port}`;
    const lib = await import("../../electron/model-library.js");
    const modelDir = path.join(OUT, "models");
    const settings = { screenMode: true, screenModeHotkey: "Control+Alt+Shift+F10", polyPizzaKey: "testkey" };
    lib.configure({ reset: true, dir: modelDir, settings, allowHttpHosts: [new URL(base).host], maxModelBytes: 1_000_000, endpoints: {
      nasaTree: `${base}/nasa/tree`, nasaRaw: `${base}/nasa/raw/`, nasaPage: `${base}/nasa/page/`, khronos: `${base}/khronos/`, khronosPage: `${base}/khronos-page/`,
      smithsonian: `${base}/si/search`, smithsonianPage: `${base}/si/page/`, siOpenAccess: `${base}/si/oa`, polyPizza: `${base}/pp/` } });

    // ---------- Model library ----------
    const found = await lib.searchModels("test cube");
    check("search finds models from all four sources", ["khronos:", "si:", "polypizza:"].every((p) => found.some((h) => h.id.startsWith(p))), JSON.stringify(found.map((h) => h.id)));
    const sat = await lib.searchModels("satellite");
    check("search finds the NASA model", sat[0]?.id === "nasa:3D Models/Test Satellite/Test Satellite.glb" && /Test%20Satellite\.png$/.test(sat[0]?.thumbnail ?? ""), JSON.stringify(sat[0]));
    const kc = found.find((h) => h.id === "khronos:TestCube");
    check("search results carry the hit fields", kc && ["id", "name", "source", "url", "license", "author", "attribution", "thumbnail"].every((k) => k in kc), JSON.stringify(kc));
    check("Khronos licence comes from metadata.json", kc?.license === "CC-BY 4.0" && kc?.author === "Test Artist", JSON.stringify(kc));
    check("Poly Pizza sends the key and maps fields", found.some((h) => h.id === "polypizza:pp1" && h.license === "CC-BY 3.0" && h.author === "Pat"), JSON.stringify(found.filter((h) => h.id.startsWith("polypizza"))));
    check("Smithsonian prefers the plain GLB over Draco", found.some((h) => h.id.startsWith("si:") && !h.draco), JSON.stringify(found.filter((h) => h.id.startsWith("si"))));
    check("nothing for an unrelated query", (await lib.searchModels("zebra giraffe")).length === 0);

    const url = await lib.getModel("khronos:TestCube");
    check("getModel returns a file:// URL of a cached .glb", /^file:\/\/.+\.glb$/.test(url) && fs.existsSync(fileURLToPath(url)), url);
    check("the cached file is the GLB", fs.readFileSync(fileURLToPath(url)).equals(GLB));
    const info = await lib.getModelInfo("khronos:TestCube");
    check("licence and attribution stored beside it", info?.license === "CC-BY 4.0" && info?.author === "Test Artist" && fs.existsSync(path.join(modelDir, `${path.basename(info.file, ".glb")}.json`)), JSON.stringify(info));
    check("credit line", lib.credit(info) === "Model: Test Cube by Test Artist (CC-BY 4.0)", lib.credit(info));
    const before = hits.filter((h) => h.endsWith("TestCube.glb")).length;
    await lib.getModel("khronos:TestCube");
    check("second getModel is served from the cache", hits.filter((h) => h.endsWith("TestCube.glb")).length === before);
    const si = found.find((h) => h.id.startsWith("si:"));
    await lib.getModel(si.id);
    check("Smithsonian licence verified (CC0)", (await lib.getModelInfo(si.id))?.license === "CC0", JSON.stringify(await lib.getModelInfo(si.id)));
    await lib.getModel("nasa:3D Models/Test Satellite/Test Satellite.glb");
    check("NASA model downloads", !!(await lib.getModelInfo("nasa:3D Models/Test Satellite/Test Satellite.glb")));

    const err = async (id) => { try { await lib.getModel(id); return null; } catch (e) { return e.message; } };
    await lib.searchModels("bad model"); await lib.searchModels("huge model"); await lib.searchModels("stream model");
    const bad = await err("khronos:BadModel");
    check("an invalid file is rejected", /Not a 3D model/.test(bad ?? "") && !(await lib.getModelInfo("khronos:BadModel")), bad);
    const huge = await err("khronos:HugeModel");
    check("the size cap is enforced (content-length)", /Too big/.test(huge ?? ""), huge);
    const stream = await err("khronos:StreamModel");
    check("the size cap is enforced (while streaming)", /Too big/.test(stream ?? ""), stream);
    const insecure = await err("polypizza:pp2");
    check("non-https downloads are refused", /Only https/.test(insecure ?? ""), insecure);
    check("glTF-only Khronos entries are skipped", !(await lib.searchModels("only gltf")).length);
    check("validateModel rejects a GLB with a wrong length", (() => { try { const b = Buffer.from(GLB); b.writeUInt32LE(b.length + 4, 8); lib.validateModel(b); return false; } catch { return true; } })());
    check("validateModel accepts self-contained glTF JSON", lib.validateModel(Buffer.from(JSON.stringify({ asset: { version: "2.0" }, buffers: [{ uri: "data:application/octet-stream;base64,AAAA", byteLength: 3 }] }))) === "gltf");
    check("validateModel rejects glTF with external files", (() => { try { lib.validateModel(Buffer.from(JSON.stringify({ asset: { version: "2.0" }, buffers: [{ uri: "scene.bin" }] }))); return false; } catch { return true; } })());
    // The total cap: with a tiny limit, older models are evicted.
    lib.configure({ maxCacheBytes: GLB.length * 2 + 10 });
    await lib.searchModels("low poly");
    await lib.getModel("polypizza:pp1");
    const left = fs.readdirSync(modelDir).filter((n) => n.endsWith(".glb")).length;
    check("total cache cap evicts the least recently used", left <= 2, `${left} files`);
    lib.configure({ maxCacheBytes: 500 * 1024 * 1024 });
    await lib.getModel("khronos:TestCube");

    // ---------- The overlay ----------
    const { createScreenOverlay } = await import("../../electron/screen-overlay.js");
    let asked = null;
    const sceneEvents = [];
    const overlay = createScreenOverlay({ root: ROOT, settings, saveSettings: () => {}, excludeFromCapture: false,
      onAsk: async (p) => {
        if (p.text === "stream it") { // Ghost Render: elements streamed into the card (electron/showme.js screenAsk)
          p.stream({ op: "begin", replace: true, layout: "card" });
          p.stream({ op: "el", el: { t: "scene", title: "Streamed", speech: "" } });
          p.stream({ op: "el", el: { t: "graph", layout: "lr", n: [{ id: "a", l: "In" }, { id: "b", l: "Out" }], e: [{ a: "a", b: "b" }] } });
          p.stream({ op: "end", stats: { valid: 2, invalid: 0 } });
          return { speech: "", mode: "replace", streamed: true, describe: "graph (In, Out)", visuals: [{ kind: "annotate", items: [{ box: [20, 20, 100, 50], label: "Streamed mark", style: "box" }] }] };
        }
        asked = p;
        const c = p.capture;
        const cx = c?.cursorInImage?.x ?? 400, cy = c?.cursorInImage?.y ?? 300;
        return { speech: "", mode: "replace", visuals: [
          { kind: "annotate", items: [{ box: [Math.max(10, cx - 160), Math.max(10, cy - 60), 120, 60], label: "This part", style: "box" }, { point: [Math.max(10, cx - 60), Math.max(10, cy + 90)], label: "Here", style: "point" }] },
          { kind: "card", title: "How it works", anchor: "cursor", html: "<p>A test card with an <b>animated</b> diagram.</p><svg viewBox='0 0 300 70'><style>@keyframes f{to{stroke-dashoffset:-20}}</style><rect x='10' y='15' width='80' height='40' rx='8' fill='var(--glass)' stroke='var(--accent)'/><path d='M95 35H200' stroke='var(--accent)' stroke-width='3' stroke-dasharray='6 4' style='animation:f 1s linear infinite'/><circle cx='240' cy='35' r='22' fill='var(--accent)'/><text x='30' y='40' font-size='12'>In</text><text x='228' y='40' font-size='12' fill='#fff'>Out</text></svg>" },
          { kind: "scene", title: "Test cube (a real model)", code: "if (model) { label('Top', [0, 1.4, 0]); onFrame((t) => { model.rotation.y = t * 0.6; }); }", model: { query: "test cube" }, height: 280 },
        ] };
      } });
    overlay.on("scene", (s) => sceneEvents.push(s));
    check("hotkey registered", overlay.hotkey === "Control+Alt+Shift+F10" && globalShortcut.isRegistered("Control+Alt+Shift+F10"), overlay.hotkey);

    const cap = await overlay.capture();
    check("capture() returns a downscaled JPEG of the display under the pointer", cap.width > 0 && cap.width <= 1600 && cap.image.data.length > 1000 && cap.image.type === "image/jpeg" && cap.display?.scaleFactor > 0,
      JSON.stringify({ w: cap.width, h: cap.height, d: cap.display }));
    check("capture() reports the pointer in image px", Number.isFinite(cap.cursorInImage.x) && cap.cursorInImage.x >= 0 && cap.cursorInImage.x <= cap.width, JSON.stringify(cap.cursorInImage));
    fs.writeFileSync(path.join(OUT, "capture.jpg"), Buffer.from(cap.image.data, "base64"));

    await overlay.toggle(); // what the hotkey does
    const { stage } = overlay.windows;
    check("hotkey press opens the question box", overlay.isOpen && overlay.phase === "typing");
    check("stage is transparent, frameless, always on top", stage && /^#0{6}(00)?$/.test(stage.getBackgroundColor()) && stage.isAlwaysOnTop() && stage.isFocusable(), stage && stage.getBackgroundColor());
    check("stage is sandboxed without Node", stage.webContents.getLastWebPreferences?.()?.sandbox === true && stage.webContents.getLastWebPreferences?.()?.nodeIntegration === false && stage.webContents.getLastWebPreferences?.()?.contextIsolation === true,
      JSON.stringify(stage.webContents.getLastWebPreferences?.() ?? {}).slice(0, 300));
    const typed = await until(async () => stage.webContents.executeJavaScript("!document.getElementById('ask').hidden"));
    check("question box visible in the stage", !!typed);
    await stage.webContents.executeJavaScript("document.getElementById('q').value = 'what is this?'; document.getElementById('ask').requestSubmit(); true");
    await until(() => asked, 5000);
    check("ask → onAsk with text, cursor and capture", asked?.text === "what is this?" && !!asked?.capture?.image?.data && Number.isFinite(asked?.cursor?.x));
    await until(() => overlay.phase === "showing", 30000);
    check("the answer is showing", overlay.phase === "showing", overlay.phase);
    const scene = await until(() => sceneEvents.find((s) => ["ok", "code-error", "nowebgl"].includes(s.status)), 20000);
    check("the 3D scene with the real model renders", scene?.status === "ok", JSON.stringify(sceneEvents));
    const credit = await stage.webContents.executeJavaScript("document.querySelector('.sm-credit')?.textContent ?? ''");
    check("model credit shown", /^Model: Test Cube/.test(credit) && /CC-BY/.test(credit), credit);
    const { layer } = overlay.windows;
    check("annotation layer covers the display, click-through and unfocusable", layer && layer.isVisible() && !layer.isFocusable() && layer.isAlwaysOnTop()
      && JSON.stringify(layer.getBounds()) === JSON.stringify(cap.display.bounds), layer && JSON.stringify([layer.getBounds(), cap.display.bounds]));
    const marks = await layer.webContents.executeJavaScript("document.querySelectorAll('.box, .dot').length");
    check("annotations drawn", marks === 2, marks);
    const sb = stage.getBounds(), wa = cap.display.workArea;
    check("stage sized to its content inside the work area", sb.width > 100 && sb.width < wa.width && sb.x >= wa.x && sb.y >= wa.y, JSON.stringify(sb));
    check("click-through is managed (forwarding mouse events)", typeof overlay.clickThrough === "boolean", overlay.clickThrough);

    await sleep(1800); // let the animations land
    const shot = await overlay.capture();
    const shotFile = path.join(OUT, "overlay-screen.jpg");
    fs.writeFileSync(shotFile, shot.nativeImage.toJPEG(88));
    console.log(`SHOT ${shotFile}`);
    const stageShot = path.join(OUT, "overlay-stage.png");
    fs.writeFileSync(stageShot, (await stage.webContents.capturePage()).toPNG());
    console.log(`SHOT ${stageShot}`);

    // Esc (focused stage) dismisses.
    stage.focus();
    stage.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    await until(() => !overlay.isOpen, 3000);
    check("Esc dismisses", !overlay.isOpen && !stage.isVisible() && !layer.isVisible());
    // show() without the hotkey (e.g. from the agent), then the hotkey again closes it.
    await overlay.show({ speech: "", visuals: [{ kind: "card", title: "Direct", html: "<p>Shown from code</p>" }] }, { x: wa.x + 200, y: wa.y + 200 });
    check("show() opens on its own", overlay.isOpen && overlay.phase === "showing");
    await overlay.toggle();
    check("hotkey again dismisses", !overlay.isOpen);
    // Ghost Render on the screen: streamed elements land in the card; the streamed answer only adds its marks.
    await overlay.toggle();
    await until(async () => stage.webContents.executeJavaScript("!document.getElementById('ask').hidden"));
    await stage.webContents.executeJavaScript("document.getElementById('q').value = 'stream it'; document.getElementById('ask').requestSubmit(); true");
    const grsShown = await until(async () => (await stage.webContents.executeJavaScript("document.querySelectorAll('.is-grs .gr-node').length")) === 2, 8000);
    await until(() => overlay.phase === "showing", 5000);
    const grsMarks = await until(async () => (await layer.webContents.executeJavaScript("document.querySelectorAll('.box').length")) === 1, 5000);
    const kept = await stage.webContents.executeJavaScript("document.querySelectorAll('.is-grs .gr-node').length");
    check("Ghost Render on the screen: streamed elements draw, the marks follow, the card stays", !!grsShown && !!grsMarks && kept === 2, JSON.stringify({ grsShown, grsMarks, kept }));
    await overlay.toggle();

    overlay.setEnabled(false);
    check("screen mode off unregisters the hotkey", overlay.hotkey === null && !globalShortcut.isRegistered("Control+Alt+Shift+F10") && settings.screenMode === false);
    overlay.setEnabled(true);
    check("screen mode on registers it again", globalShortcut.isRegistered("Control+Alt+Shift+F10"));
    overlay.setHotkey("Control+Alt+Shift+F9");
    check("setHotkey switches keys", globalShortcut.isRegistered("Control+Alt+Shift+F9") && !globalShortcut.isRegistered("Control+Alt+Shift+F10"));
    overlay.destroy();
    check("destroy unregisters", !globalShortcut.isRegistered("Control+Alt+Shift+F9"));
  } catch (err) {
    check("no exceptions", false, err?.stack ?? err);
  }
  console.log(`OUT ${OUT}`);
  console.log(`DONE ${failures}`);
  server.close();
  app.exit(failures ? 1 : 0);
});
