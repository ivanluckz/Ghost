// "Show me" on the whole screen: a global hotkey (works when Ghost-Prime isn't focused) captures
// the display under the pointer, opens the question box at the pointer, and the answer is drawn
// over whatever app is there: cards, animated diagrams and 3D scenes (ui/showme.html, the same
// renderer as in-tab Show me) plus boxes / arrows / labels / step numbers at screen positions.
//
// INTEGRATION (main.js, after app ready; nothing here touches main.js by itself):
//   import { createScreenOverlay, SCREEN_PROMPT } from "./screen-overlay.js";
//   const screenOverlay = createScreenOverlay({ root: ROOT, settings, saveSettings, look: overlayLook,
//     transcribe: async (wav) => text,             // optional: enables the mic (hold-free: click to start/stop)
//     onAsk: async ({ text, cursor, capture, display, history }) => answer });
//   // answer: { speech, mode, visuals } as electron/showme-ai.js normalize() returns, or null when you'll
//   // call screenOverlay.show(...) yourself. capture.image is { data: base64 JPEG, type } for completeSee().
//   // Ask the AI with showme-ai's SYSTEM + SCREEN_PROMPT (screen annotations are by pixel boxes, not refs).
//   screenOverlay.on("ask" | "shown" | "hidden" | "status" | "hotkey-failed", fn)
// Settings: settings.screenMode (default on; false = no global hotkey), settings.screenModeHotkey
// (an Electron accelerator; default Control+Shift+Space, falls back to Control+Alt+Space if taken).
//
// Windows (both in the in-memory partition "gp-screen-overlay": no network but the UI kit's fonts;
// sandboxed, contextIsolation, no Node, allow-listed preloads; excluded from screen captures):
//   stage  ui/showme.html (preload electron/showme-preload.cjs): frameless, transparent, always on top
//          ("screen-saver"), skipTaskbar; sized to what it shows (the renderer reports its box), and
//          click-through (setIgnoreMouseEvents(true, { forward: true })) outside the card group.
//   layer  ui/screen-layer.html (preload electron/screen-layer-preload.cjs): covers the display, always
//          click-through and unfocusable; draws the screen annotations.
// Generated cards/scenes run in the renderer's sandboxed srcdoc frames (strict CSP, connect-src 'none').

import { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, screen, session as electronSession } from "electron";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { readThree } from "./three-files.js";

const PARTITION = "gp-screen-overlay";
const DEFAULT_HOTKEY = "Control+Shift+Space";
const FALLBACK_HOTKEYS = ["Control+Alt+Space", "Control+Shift+Alt+Space"];
const CAPTURE_WIDTH = 1600;
const MAX_TURNS = 4;
const MAX_MODEL = 30_000_000;
const require = createRequire(import.meta.url);

/** Add to showme-ai.js's SYSTEM when asking about a screenshot of the whole screen. */
export const SCREEN_PROMPT = `This time the user is looking at their whole screen (any app, not a web page), and the attached screenshot is all you can see. There is no page outline and no refs.
To point at things, use screen annotations with pixel boxes in the screenshot's coordinates (its top-left is 0,0):
{"kind": "annotate", "items": [{"box": [x, y, width, height], "label": "Save button", "style": "box"}]}
- style: "box", "arrow", "highlight", "number" (steps in order) or "point" (a dot; give "point": [x, y] instead of a box).
- The pointer's position in the screenshot is given; "this"/"here" means what's under it.
Cards and 3D scenes work as usual; their anchor is "cursor" or "side".`;

export function createScreenOverlay({ root, onAsk, settings = {}, saveSettings = () => {}, look = () => null, transcribe = null,
  excludeFromCapture = true, modelLibrary = null, locked = () => false } = {}) {
  const em = new EventEmitter();
  const ses = electronSession.fromPartition(PARTITION);
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: /^(https?|wss?|ftp):/i.test(d.url) && !/^https:\/\/fonts\.(googleapis|gstatic)\.com\//i.test(d.url) }));
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb(!!transcribe && perm === "media" && wc === stage?.webContents && (details.mediaTypes ?? []).every((t) => t === "audio")));
  ses.setPermissionCheckHandler((wc, perm, _o, details) => !!transcribe && perm === "media" && wc === stage?.webContents && details.mediaType !== "video");

  const showmeHtml = path.join(root, "ui/showme.html");
  let stage = null, stageReady = null, layer = null, layerReady = null;
  let S = null; // { display, wa, capture, cursor, turns, phase, seq, box, group, ignoring, poll, ac }
  let hotkey = null;
  let accent = "#ff1a3c";
  let destroyed = false;

  // ---------- Windows ----------
  const common = (preload) => ({
    show: false, frame: false, transparent: true, backgroundColor: "#00000000", resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, thickFrame: false, roundedCorners: false, title: "Ghost-Prime Show me",
    webPreferences: { partition: PARTITION, preload, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false, webviewTag: false, spellcheck: false, backgroundThrottling: false, devTools: !app.isPackaged },
  });
  function lockDown(wc) {
    wc.on("will-navigate", (e) => e.preventDefault());
    wc.on("will-frame-navigate", (e) => { if (!e.isMainFrame && !/^about:(srcdoc|blank)$/.test(e.url)) e.preventDefault(); });
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-attach-webview", (e) => e.preventDefault());
  }

  function ensureStage() {
    if (stage && !stage.isDestroyed()) return stage;
    if (!fs.existsSync(showmeHtml)) throw new Error("ui/showme.html is missing");
    stage = new BrowserWindow({ ...common(path.join(root, "electron/showme-preload.cjs")), width: 1, height: 1, focusable: true });
    stage.setAlwaysOnTop(true, "screen-saver");
    stage.setContentProtection(!!excludeFromCapture);
    stage.setMenu?.(null);
    const wc = stage.webContents;
    lockDown(wc);
    wc.on("before-input-event", (e, input) => {
      if (input.type === "keyDown" && input.key === "Escape" && S) { e.preventDefault(); escape(); }
    });
    stageReady = new Promise((r) => wc.once("did-finish-load", r));
    wc.loadFile(showmeHtml);
    stage.on("closed", () => { stage = null; });
    return stage;
  }
  function ensureLayer() {
    if (layer && !layer.isDestroyed()) return layer;
    layer = new BrowserWindow({ ...common(path.join(root, "electron/screen-layer-preload.cjs")), width: 1, height: 1, focusable: false });
    layer.setAlwaysOnTop(true, "screen-saver");
    layer.setIgnoreMouseEvents(true);
    layer.setContentProtection(!!excludeFromCapture);
    lockDown(layer.webContents);
    layerReady = new Promise((r) => ipcMain.once("screen-layer:ready", r)); // the layer's own page says so
    layer.webContents.loadFile(path.join(root, "ui/screen-layer.html"));
    layer.on("closed", () => { layer = null; });
    return layer;
  }
  const toStage = (ch, data) => { const w = ensureStage(); stageReady.then(() => { if (!w.isDestroyed()) w.webContents.send(ch, data); }); };
  const fromStage = (e) => !!stage && !stage.isDestroyed() && e.sender === stage.webContents;

  // The stage covers just what it shows (its box, in work-area coordinates), and lets clicks through
  // everywhere but over the card group (or the pill / question box).
  function place() {
    if (!stage || stage.isDestroyed() || !S) return;
    const wa = S.wa, b = S.box;
    const r = b ? { x: wa.x + Math.round(b.x), y: wa.y + Math.round(b.y), width: Math.max(1, Math.min(Math.round(b.w), wa.width)), height: Math.max(1, Math.min(Math.round(b.h), wa.height)) }
      : { x: wa.x, y: wa.y, width: 1, height: 1 };
    // Twice: on mixed-DPI setups the first setBounds after a display change can land scaled.
    stage.setBounds(r);
    const got = stage.getBounds();
    if (got.width !== r.width || got.height !== r.height || got.x !== r.x) stage.setBounds(r);
    if (!stage.isVisible()) {
      if (S.phase === "typing") stage.show(); else stage.showInactive();
    }
    stage.moveTop();
  }
  function setIgnore(on) {
    if (!S || !stage || stage.isDestroyed() || S.ignoring === on) return;
    S.ignoring = on;
    stage.setIgnoreMouseEvents(on, { forward: true });
  }
  function hover() {
    if (!S || !S.box || !stage || stage.isDestroyed()) return;
    const p = screen.getCursorScreenPoint(), wa = S.wa;
    const hot = S.group ?? (S.box && { x: S.box.x + 22, y: S.box.y + 22, w: S.box.w - 44, h: S.box.h - 52 });
    const x = p.x - wa.x, y = p.y - wa.y;
    const inside = hot && x >= hot.x && y >= hot.y && x <= hot.x + hot.w && y <= hot.y + hot.h;
    setIgnore(!inside && S.phase !== "typing");
  }

  function area() { return { w: S.wa.width, h: S.wa.height }; }
  const rel = (p) => p && { x: p.x - S.wa.x, y: p.y - S.wa.y };

  function setPhase(phase, extra = {}) {
    if (!S) return;
    S.phase = phase;
    toStage("showme:state", { phase, area: area(), cursor: rel(S.cursor), voice: !!transcribe, voiceFirst: settings.showMeInput === "voice" && !!transcribe, muted: !!settings.showMeMuted, look: look?.() ?? null, style: settings.showMeStyle === "notebook" ? "notebook" : "glass",
      followUp: S.turns.length > 0, ...extra });
    if (phase === "typing") {
      setIgnore(false);
      setTimeout(() => { if (S?.phase === "typing" && stage && !stage.isDestroyed()) { stage.show(); stage.focus(); stage.webContents.focus(); } }, 40);
    }
    em.emit("status", { phase, ...extra });
  }

  // ---------- Capture ----------
  /** The display under the pointer (or the given one), downscaled to ~1600 px wide, as JPEG. */
  async function capture(display) {
    const cursor = screen.getCursorScreenPoint();
    const d = display ?? screen.getDisplayNearestPoint(cursor);
    const pw = Math.round(d.bounds.width * d.scaleFactor), ph = Math.round(d.bounds.height * d.scaleFactor);
    const k = Math.min(1, CAPTURE_WIDTH / pw);
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: Math.round(pw * k), height: Math.round(ph * k) }, fetchWindowIcons: false });
    const all = screen.getAllDisplays();
    const src = sources.find((s) => String(s.display_id) === String(d.id)) ?? (sources.length === 1 ? sources[0] : sources[all.findIndex((x) => x.id === d.id)]) ?? sources[0];
    if (!src || src.thumbnail.isEmpty()) throw new Error("The screen couldn't be captured");
    const img = src.thumbnail;
    const { width, height } = img.getSize();
    const sx = width / d.bounds.width, sy = height / d.bounds.height; // image px per DIP
    return {
      image: { data: img.toJPEG(82).toString("base64"), type: "image/jpeg" },
      nativeImage: img, width, height,
      display: { id: d.id, bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor },
      cursor, cursorInImage: { x: Math.round((cursor.x - d.bounds.x) * sx), y: Math.round((cursor.y - d.bounds.y) * sy) },
      at: Date.now(),
      /** image px → screen DIP */ toScreen: (x, y) => ({ x: d.bounds.x + x / sx, y: d.bounds.y + y / sy }),
    };
  }

  // ---------- Opening, asking, showing ----------
  async function begin({ withCapture = true } = {}) {
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    if (S && S.display.id !== display.id) hide(); // open on another display: start over on this one
    const cap = withCapture ? await capture(display).catch((err) => { console.warn("[screen] capture:", err?.message ?? err); return null; }) : null;
    if (!S) S = { display, wa: display.workArea, capture: cap, cursor, turns: [], phase: "idle", seq: 0, box: null, group: null, ignoring: null, onScreen: "" };
    else { S.capture = cap ?? S.capture; S.cursor = cursor; }
    S.poll ??= setInterval(hover, 60);
    ensureStage();
    await stageReady;
    place();
    return S;
  }

  /** The hotkey: open the question box at the pointer, or close everything if it's open. */
  async function toggle() {
    if (S) return hide();
    if (locked()) return; // Ghost-Prime is locked (electron/lock.js): the global hotkey does nothing
    await begin();
    // Show me starts with typing unless the setting says voice (settings.showMeInput, electron/showme.js).
    if (settings.showMeInput === "voice" && transcribe) { setPhase("listening"); toStage("showme:record", { cmd: "start" }); }
    else setPhase("typing");
  }

  async function ask(text) {
    const s = S;
    if (!s) return;
    text = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 2000);
    if (!text) return s.turns.length ? setPhase("showing") : hide();
    const seq = ++s.seq;
    s.ac?.abort();
    const ac = s.ac = new AbortController();
    setPhase("thinking", { question: text });
    // stream(m): Ghost Render elements as they arrive ({ op: "begin" | "el" | "end" }, electron/showme.js screenAsk),
    // drawn in the card right away; the answer that follows has streamed: true, so show() only adds the marks.
    const stream = (m) => {
      if (seq !== s.seq || S !== s || !m) return;
      if (m.op === "begin") { toStage("showme:grs", { ...m, anchor: m.anchor ?? (s.cursor ? { ...rel(s.cursor), w: 0, h: 0 } : null) }); setPhase("showing"); return; }
      toStage("showme:grs", m);
    };
    const payload = { text, cursor: s.cursor, capture: s.capture, display: s.display, history: s.turns.slice(-MAX_TURNS), onScreen: s.onScreen, signal: ac.signal, stream };
    em.emit("ask", payload);
    if (!onAsk) return;
    try {
      const answer = await onAsk(payload);
      if (seq !== s.seq || S !== s || !answer) return;
      await show(answer);
      s.turns.push({ q: text, speech: answer.speech ?? "", visuals: describe(answer) });
      s.turns = s.turns.slice(-MAX_TURNS);
      s.onScreen = describe(answer);
    } catch (err) {
      if (seq !== s.seq || S !== s) return;
      setPhase("error", { error: String(err?.message ?? err ?? "Something went wrong.").slice(0, 300) });
      clearTimeout(s.errTimer);
      s.errTimer = setTimeout(() => { if (S === s && s.phase === "error") { if (s.turns.length) setPhase("showing"); else hide(); } }, 4500);
    }
  }

  /**
   * Draws an answer: { speech, mode: "replace" | "add", visuals: [...] } (or just the visuals array).
   * anchor: where cards go, in screen DIP: { x, y, w?, h? } (default: beside the pointer).
   */
  async function show(visuals, anchor) {
    const answer = Array.isArray(visuals) ? { visuals } : (visuals ?? {});
    const list = Array.isArray(answer.visuals) ? answer.visuals : [];
    const s = S ?? await begin({ withCapture: false });
    const replace = answer.mode !== "add";
    const marks = list.filter((v) => /^annotat/i.test(v?.kind ?? "")).flatMap((v) => (Array.isArray(v.items) ? v.items : [v])).map((it) => toLayer(it, s)).filter(Boolean);
    const boards = list.filter((v) => v && (v.kind === "card" || v.kind === "scene" || v.kind === "3d"));
    if (marks.length || replace) await drawLayer(marks, replace);
    let a = anchor ? { x: anchor.x - s.wa.x, y: anchor.y - s.wa.y, w: anchor.w ?? 0, h: anchor.h ?? 0 } : null;
    // overlay.cardAnchor({ marks, origin }) → a screen DIP rect, or null: the ghost chat puts the cards beside the ghost (electron/ghost-chat.js).
    if (!a && typeof em.cardAnchor === "function") { try { const g = em.cardAnchor({ marks, origin: { x: s.display.bounds.x, y: s.display.bounds.y } }); if (g) a = { x: g.x - s.wa.x, y: g.y - s.wa.y, w: g.w ?? 0, h: g.h ?? 0 }; } catch {} }
    if (!a && !boards.some((v) => v.anchor === "side") && s.cursor) a = { ...rel(s.cursor), w: 0, h: 0 };
    if (boards.some((v) => v.model)) setPhase("thinking", { question: "Finding a 3D model…" });
    const ready = await Promise.all(boards.map(async (v) => ({ ...v, kind: v.kind === "card" ? "card" : "scene", ...(v.kind !== "card" ? { code: String(v.code ?? ""), height: v.height || 300 } : {}),
      ...(v.model ? { model: await findModel(v.model) } : {}) })));
    if (S !== s) return;
    if ((ready.length || answer.speech) && !answer.streamed) toStage("showme:render", { speech: answer.speech ?? "", replace, anchor: a, visuals: ready });
    setPhase("showing");
    em.emit("shown", { visuals: ready.length, annotations: marks.length, marks, origin: { x: s.display.bounds.x, y: s.display.bounds.y } }); // marks: layer px from origin (screen DIP)
  }

  // Screen annotations → layer px (the layer covers display.bounds). Items: { box: [x,y,w,h] | {x,y,w,h},
  // point: [x,y], x, y, w, h, label, style, space: "image" (the capture's px; default with a capture) | "screen" (DIP) }
  function toLayer(it, s) {
    if (!it || typeof it !== "object") return null;
    const b = Array.isArray(it.box) ? { x: it.box[0], y: it.box[1], w: it.box[2], h: it.box[3] } : it.box && typeof it.box === "object" ? it.box
      : Array.isArray(it.point) ? { x: it.point[0], y: it.point[1], w: 0, h: 0 } : Number.isFinite(+it.x) && Number.isFinite(+it.y) ? { x: it.x, y: it.y, w: it.w ?? it.width ?? 0, h: it.h ?? it.height ?? 0 } : null;
    if (!b || ![b.x, b.y].every((n) => Number.isFinite(+n))) return null;
    const d = s.display.bounds;
    const space = it.space ?? (s.capture ? "image" : "screen");
    let x, y, w, h;
    if (space === "image" && s.capture) {
      const kx = d.width / s.capture.width, ky = d.height / s.capture.height;
      x = +b.x * kx; y = +b.y * ky; w = (+b.w || 0) * kx; h = (+b.h || 0) * ky;
    } else { x = +b.x - d.x; y = +b.y - d.y; w = +b.w || 0; h = +b.h || 0; }
    const style = ["box", "arrow", "highlight", "number", "point"].includes(String(it.style)) ? String(it.style) : (Array.isArray(it.point) ? "point" : "box");
    return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), style, label: String(it.label ?? "").slice(0, 60) };
  }
  async function drawLayer(items, replace) {
    if (!items.length) { if (layer && !layer.isDestroyed()) { layer.webContents.send("screen-layer:clear"); layer.hide(); } return; }
    const w = ensureLayer();
    await layerReady;
    const d = S.display.bounds;
    w.setBounds({ x: d.x, y: d.y, width: d.width, height: d.height });
    w.setIgnoreMouseEvents(true);
    w.showInactive();
    w.webContents.send("screen-layer:draw", { items, replace, accent });
    if (stage && !stage.isDestroyed()) stage.moveTop();
  }

  const describe = (answer) => (answer?.describe ? `${answer.describe}${answer.visuals?.length ? `; ${answer.visuals[0].items?.length ?? 0} screen annotations` : ""}` : null) ?? (answer?.visuals ?? []).map((v) => (v.kind === "card" ? `card "${v.title ?? ""}"` : v.kind === "scene" ? `3D scene "${v.title ?? ""}"` : /^annotat/.test(v.kind) ? `${(v.items ?? []).length} screen annotations` : "")).filter(Boolean).join("; ");

  // ---------- Real models (electron/model-library.js) ----------
  let lib = modelLibrary;
  async function findModel(spec) {
    try {
      lib ??= await import("./model-library.js");
      lib.configure?.({ settings });
      let id = typeof spec === "object" ? spec.id : null;
      let hit = null;
      if (!id) {
        const q = typeof spec === "string" ? spec : spec?.query;
        const hits = await Promise.race([lib.searchModels(q), new Promise((r) => setTimeout(() => r([]), 10_000))]);
        hit = hits?.find((h) => !h.draco) ?? null; // the scene frame's GLTFLoader has no Draco decoder
        id = hit?.id;
      }
      if (!id) return null;
      const url = await Promise.race([lib.getModel(id), new Promise((r) => setTimeout(() => r(null), 20_000))]);
      if (!url) return null;
      const file = fileURLToPath(String(url));
      if (!fs.existsSync(file) || fs.statSync(file).size > MAX_MODEL) return null;
      const meta = (await lib.getModelInfo?.(id)) ?? hit ?? {};
      return { data: fs.readFileSync(file).toString("base64"), name: meta.name ?? "", author: meta.author ?? "", license: meta.license ?? "", source: meta.url ?? "" };
    } catch (err) {
      console.warn("[screen] model:", err?.message ?? err);
      return null;
    }
  }

  // three.js for the scene frames, as base64 module sources (the renderer imports them as data: URLs).
  let three = null;
  function threeSources(withLoader) {
    if (!three) {
      const read = readThree; // vendor copy in the packaged app, node_modules from source (electron/three-files.js)
      const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
      three = {
        core: b64(read("build/three.core.js")),
        module: b64(read("build/three.module.js").replace(/(['"])\.\/three\.core\.js\1/g, "'three/core'")),
        orbit: b64(read("examples/jsm/controls/OrbitControls.js")),
        loader: () => (three.gltf ??= {
          gltf: b64(read("examples/jsm/loaders/GLTFLoader.js").replace(/(['"])\.\.\/utils\/BufferGeometryUtils\.js\1/g, "'three/bgu'").replace(/(['"])\.\.\/utils\/SkeletonUtils\.js\1/g, "'three/skel'")),
          bgu: b64(read("examples/jsm/utils/BufferGeometryUtils.js")),
          skel: b64(read("examples/jsm/utils/SkeletonUtils.js")),
        }),
      };
    }
    const { core, module, orbit } = three;
    return { core, module, orbit, ...(withLoader ? three.loader() : {}) };
  }

  // ---------- Closing ----------
  function escape() {
    const s = S;
    if (!s) return;
    if (["listening", "typing", "thinking", "transcribing"].includes(s.phase) && s.turns.length) {
      s.ac?.abort(); s.seq++;
      toStage("showme:record", { cmd: "cancel" });
      return setPhase("showing");
    }
    hide();
  }
  function hide() {
    const s = S;
    if (!s) return;
    S = null;
    s.ac?.abort(); s.seq++;
    clearInterval(s.poll);
    clearTimeout(s.errTimer);
    if (stage && !stage.isDestroyed()) {
      stage.webContents.send("showme:record", { cmd: "cancel" });
      stage.webContents.send("showme:clear");
      stage.hide();
    }
    if (layer && !layer.isDestroyed()) { layer.webContents.send("screen-layer:clear"); layer.hide(); }
    em.emit("hidden");
  }

  // ---------- The stage's messages (same channels as in-tab Show me; told apart by sender) ----------
  const handlers = {
    "showme:ask": (e, text) => { if (fromStage(e) && S) ask(text); },
    "showme:close": (e) => { if (fromStage(e)) hide(); },
    "showme:cancel": (e) => { if (fromStage(e)) escape(); },
    "showme:mute": (e, on) => { if (fromStage(e)) { settings.showMeMuted = !!on; saveSettings(); } },
    "showme:status": (e, st) => {
      if (!fromStage(e) || !st) return;
      if (typeof st.accent === "string" && /^#[0-9a-f]{3,8}$/i.test(st.accent.trim())) accent = st.accent.trim();
      if (st.scene) em.emit("scene", { status: st.scene, error: st.error });
    },
    "showme:three": (e, o) => {
      if (!fromStage(e)) return;
      try { e.sender.send("showme:three", threeSources(!!o?.loader)); }
      catch (err) { console.warn("[screen] three.js sources:", err.message); e.sender.send("showme:three", {}); }
    },
    "showme:bounds": (e, b) => {
      if (!fromStage(e) || !S) return;
      S.box = b?.box ?? null;
      S.group = b?.group ?? null;
      place();
      hover();
    },
    "showme:mic": (e) => {
      if (!fromStage(e) || !S || !transcribe) return;
      if (S.phase === "listening") { toStage("showme:record", { cmd: "stop" }); setPhase("transcribing"); }
      else { setPhase("listening"); toStage("showme:record", { cmd: "start" }); }
    },
    "showme:audio": async (e, a) => {
      if (!fromStage(e) || !S) return;
      const s = S;
      if (a?.error || !a?.wav) return setPhase("typing", { hint: a?.error || "Nothing was recorded. Type it instead." });
      try {
        const text = await transcribe(Buffer.from(a.wav));
        if (S !== s) return;
        if (!text) return setPhase("typing", { hint: "Didn't catch that. Type it instead." });
        ask(text);
      } catch (err) { if (S === s) setPhase("typing", { hint: `Couldn't turn that into text (${err.message}). Type it instead.` }); }
    },
  };
  for (const [ch, fn] of Object.entries(handlers)) ipcMain.on(ch, fn);
  const onDisplays = () => { if (S && !screen.getAllDisplays().some((d) => d.id === S.display.id)) hide(); };
  screen.on("display-removed", onDisplays);

  // ---------- The global hotkey ----------
  const enabled = () => settings.screenMode !== false;
  function register() {
    unregister();
    if (!enabled() || destroyed) return null;
    const wanted = settings.screenModeHotkey || DEFAULT_HOTKEY;
    for (const k of [wanted, ...FALLBACK_HOTKEYS.filter((x) => x !== wanted)]) {
      try { if (globalShortcut.register(k, () => { toggle().catch((err) => console.warn("[screen]", err?.message ?? err)); })) { hotkey = k; break; } } catch {}
    }
    if (!hotkey) em.emit("hotkey-failed", { wanted });
    else if (hotkey !== wanted) em.emit("hotkey-failed", { wanted, using: hotkey });
    return hotkey;
  }
  function unregister() {
    if (hotkey) { try { globalShortcut.unregister(hotkey); } catch {} }
    hotkey = null;
  }
  register();
  app.on("will-quit", unregister);

  const api = {
    show, hide, capture, toggle, ask,
    get isOpen() { return !!S; },
    get phase() { return S?.phase ?? "idle"; },
    get hotkey() { return hotkey; },
    /** Turns screen mode on or off (off: no global hotkey). Saved in settings.screenMode. */
    setEnabled(on) { settings.screenMode = !!on; saveSettings(); if (!on) hide(); return register(); },
    /** Changes the hotkey (an Electron accelerator). → the one registered, or null. */
    setHotkey(accel) { settings.screenModeHotkey = String(accel || DEFAULT_HOTKEY); saveSettings(); return register(); },
    /** For tests and the integrator: the windows (may be null) and click-through state. */
    get windows() { return { stage, layer }; },
    get clickThrough() { return S?.ignoring ?? null; },
    destroy() {
      destroyed = true;
      hide();
      unregister();
      app.removeListener("will-quit", unregister);
      screen.removeListener("display-removed", onDisplays);
      for (const [ch, fn] of Object.entries(handlers)) ipcMain.removeListener(ch, fn);
      for (const w of [stage, layer]) if (w && !w.isDestroyed()) w.destroy();
    },
  };
  // defineProperties, not Object.assign: the getters must stay live.
  return Object.defineProperties(em, Object.getOwnPropertyDescriptors(api));
}
