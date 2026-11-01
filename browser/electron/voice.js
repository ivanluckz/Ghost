// The app's voice: one place every spoken feature goes through (Show me, the Ghost Mode recap, the
// ghost buddy, Watch-along…). Renderers call window.gpVoice.speak() (ui/gp-voice.js), which asks here
// over IPC; we answer with per-sentence PCM from the natural voice (electron/tts.js → Kokoro-82M in a
// utilityProcess), or tell it to use the Windows voice (speechSynthesis) instead.
//
// settings.voice = { engine: "natural" | "windows", voice: "af_heart", speed: 1, volume: 1, dtype: "q8" }
// ghost://voice: engine, voice + Preview, speed, volume, download (with progress) / delete the model.
// Palette: "Change voice…". Hub rows: voiceEngine, voiceName, voiceSpeed (electron/settings-hub.js).
//
// Performance: the voice process starts on the first speak and stops after 3 idle minutes (20 s in
// gaming mode). Nothing runs in the background during gaming mode unless something asked to speak.
//
// IPC (bridges in electron/preload.cjs, showme-preload.cjs, overlay-preload.cjs):
//   send "voice:speak" { id, text, voice?, speed? } → "voice:chunk" { id, i, n, text, start, pcm, sr } …, "voice:end" { id, cancelled }
//                                                    | "voice:error" { id, code: "windows" | "no-model" | "load" | "speak", message }
//   send "voice:cancel" id?    send "voice:warm"    invoke "voice:prefs" → { engine, voice, speed, volume, ready }

import path from "node:path";
import { ipcMain, utilityProcess } from "electron";
import { TtsService, spawnUtilityWorker } from "./tts.js";
import { VOICES, DTYPES, DEFAULT_VOICE, isVoice } from "./tts-engine.js";
import { internalKit as K } from "./internal.js";

export const VOICE_DEFAULTS = { engine: "natural", voice: DEFAULT_VOICE, speed: 1, volume: 1, dtype: "q8", autoDownload: true };
const SPEEDS = [["0.8", "Slower"], ["0.9", "A little slower"], ["1", "Normal"], ["1.1", "A little faster"], ["1.25", "Faster"], ["1.4", "Fastest"]];
const PREVIEW = "Hi, I'm Ghost-Prime. This is how I'll sound when I read answers to you.";

/**
 * ctx: { userData, settings, saveSettings, gaming?, openInternal, theme?() }
 * → { service, prefs(), setPrefs(p), page(url, o), commands(), hubControls(), dispose() }
 */
export function setupVoice(ctx) {
  const dir = process.env.GP_TTS_DIR || path.join(ctx.userData, "models", "tts"); // GP_TTS_DIR: tests share one copy
  const prefs = () => {
    const v = { ...VOICE_DEFAULTS, ...(ctx.settings.voice ?? {}) };
    if (!["natural", "windows"].includes(v.engine)) v.engine = "natural";
    if (!isVoice(v.voice)) v.voice = DEFAULT_VOICE;
    v.speed = clamp(Number(v.speed) || 1, 0.5, 2);
    v.volume = clamp(Number(v.volume ?? 1), 0, 1);
    if (!DTYPES[v.dtype]) v.dtype = "q8";
    return v;
  };
  const gamingOn = () => !!ctx.gaming?.isOn;
  const idle = () => (gamingOn() ? 20_000 : 3 * 60_000);
  let service = make();
  function make() {
    const s = new TtsService({ dir, dtype: prefs().dtype, idleMs: idle(), spawn: (file) => spawnUtilityWorker(utilityProcess, file) });
    s.on("unloaded", () => console.log("[voice] natural voice unloaded (idle)"));
    return s;
  }
  function setPrefs(p) {
    const before = prefs();
    ctx.settings.voice = { ...before, ...p };
    const after = prefs();
    ctx.settings.voice = after;
    ctx.saveSettings();
    if (after.dtype !== before.dtype) { service.stop(); service = make(); }
    return after;
  }
  // Gaming mode: unload as soon as we're idle, and keep it that way.
  ctx.gaming?.on?.("change", () => { service.idleMs = idle(); if (gamingOn() && !service.jobs.size && !service.downloading) service.stop(); });

  let autoTried = false;
  function startDownload() {
    if (service.downloading || service.downloaded) return service.status();
    service.download().catch((err) => console.warn("[voice] download failed:", err?.message ?? err));
    return service.status();
  }

  // ---------- IPC ----------
  const live = new Map(); // webContents id → Map(id → handle)
  const onSpeak = (e, m) => {
    const wc = e.sender, id = String(m?.id ?? "").slice(0, 40), text = String(m?.text ?? "").slice(0, 8000);
    const reply = (ch, data) => { if (!wc.isDestroyed()) wc.send(ch, data); };
    const p = prefs();
    if (p.engine === "windows") return reply("voice:error", { id, code: "windows" });
    if (!service.downloaded) {
      // First use: fetch the model in the background (not while gaming), and use the Windows voice meanwhile.
      if (p.autoDownload && !autoTried && !gamingOn() && !process.env.GP_OFFLINE) { autoTried = true; startDownload(); }
      return reply("voice:error", { id, code: "no-model", message: "The natural voice isn't downloaded yet." });
    }
    let mine = live.get(wc.id);
    if (!mine) { mine = new Map(); live.set(wc.id, mine); wc.once("destroyed", () => { for (const h of live.get(wc.id)?.values() ?? []) h.cancel(); live.delete(wc.id); }); }
    const h = service.speak(text, { voice: isVoice(m?.voice) ? m.voice : p.voice, speed: Number(m?.speed) > 0 ? Number(m.speed) * p.speed : p.speed,
      onChunk: (c) => reply("voice:chunk", { id, i: c.i, n: c.n, text: c.text, start: c.start, pcm: c.pcm, sr: c.sr }) });
    mine.set(id, h);
    h.done.then((r) => reply("voice:end", { id, cancelled: !!r?.cancelled }),
      (err) => reply("voice:error", { id, code: err?.code ?? "speak", message: String(err?.message ?? err).slice(0, 300) }))
      .finally(() => mine.delete(id));
  };
  const onCancel = (e, id) => {
    const mine = live.get(e.sender.id);
    if (!mine) return;
    if (id == null) for (const h of mine.values()) h.cancel();
    else mine.get(String(id))?.cancel();
  };
  const onPrefs = () => { const p = prefs(); return { engine: p.engine, voice: p.voice, speed: p.speed, volume: p.volume, ready: service.downloaded }; };
  // A page about to speak (Show me while it thinks) loads the model early, so the answer starts sooner.
  const onWarm = () => { if (prefs().engine === "natural") service.warm(); };
  ipcMain.on("voice:speak", onSpeak);
  ipcMain.on("voice:cancel", onCancel);
  ipcMain.on("voice:warm", onWarm);
  ipcMain.handle("voice:prefs", onPrefs);

  // ---------- ghost://voice ----------
  async function page(url, { action, form }) {
    if (url.host !== "voice") return null;
    const f = (k) => String(form?.get(k) ?? url.searchParams.get(k) ?? "");
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    const state = () => ({ ...service.status(), prefs: prefs() });
    if (action === "status") return json(state());
    if (action === "set") {
      const p = {};
      if (f("engine")) p.engine = f("engine");
      if (f("voice")) p.voice = f("voice");
      if (f("speed")) p.speed = Number(f("speed"));
      if (f("volume")) p.volume = Number(f("volume"));
      if (f("dtype")) p.dtype = f("dtype");
      setPrefs(p);
      return json(state());
    }
    if (action === "download") { startDownload(); return json(state()); }
    if (action === "delete") { service.deleteModel(); return json(state()); }
    if (action === "preview") {
      if (!service.downloaded) return json({ error: "no-model" }, 409);
      try {
        const v = isVoice(f("voice")) ? f("voice") : prefs().voice, sp = clamp(Number(f("speed")) || prefs().speed, 0.5, 2);
        // ?text= lets other ghost:// pages (e.g. the lock greeting's "Try it") speak a short line in the natural voice.
        const say = String(f("text") ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || PREVIEW;
        const wav = await service.wav(say, { voice: v, speed: sp });
        return new Response(wav, { headers: { "content-type": "audio/wav", "cache-control": "no-store" } });
      } catch (err) { return json({ error: String(err?.message ?? err) }, 500); }
    }
    if (action) return K.back("ghost://voice");
    return K.html(render());
  }

  function render() {
    const { esc, token } = K;
    const p = prefs(), s = service.status();
    const opt = (v, l, cur) => `<option value="${esc(v)}"${String(v) === String(cur) ? " selected" : ""}>${esc(l)}</option>`;
    const groups = ["American female", "American male", "British female", "British male"].map((g) =>
      `<optgroup label="${g}">${VOICES.filter((v) => `${v.accent} ${v.gender}` === g).map((v) => opt(v.id, `${v.name} (grade ${v.grade})`, p.voice)).join("")}</optgroup>`).join("");
    return K.page({ title: "Voice", theme: ctx.theme?.(), style: `
      .vgrid { display: grid; grid-template-columns: minmax(140px, 200px) 1fr; gap: 14px 18px; align-items: center; }
      .vgrid label { font-size: 13px; color: var(--gp-text-2); }
      .vsel { height: 34px; padding: 0 10px; border-radius: 10px; border: 0; color: var(--gp-text-1); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: inherit; min-width: 220px; }
      .vrow { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
      .vrow input[type=range] { width: 220px; accent-color: var(--gp-accent); } .vrow output { font: 500 12px var(--gp-mono); color: var(--gp-text-3); min-width: 44px; }
      .seg { display: inline-flex; gap: 4px; padding: 3px; border-radius: 12px; background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
      .seg label { display: flex; gap: 6px; align-items: center; padding: 6px 12px; border-radius: 9px; cursor: pointer; }
      .seg input { accent-color: var(--gp-accent); }
      .card h2 { margin: 4px 0 12px; font-size: 14px; } .card { padding: 16px 18px; }
      .bar-out { height: 8px; border-radius: 4px; background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); overflow: hidden; width: 100%; max-width: 420px; }
      .bar-in { height: 100%; width: 0; background: var(--gp-accent); transition: width .3s; }
      .muted { color: var(--gp-text-3); font-size: 12.5px; } .vnote { margin: 10px 0 0; }
      #msg[hidden], #prog[hidden] { display: none; }`, body: `
      <h1>Voice<span>.</span></h1>
      <p class="lede">How Ghost-Prime sounds when it speaks: Show me's answers, the Ghost Mode recap and more. The natural voice is <b>Kokoro-82M</b>, running on this computer: nothing you hear is sent anywhere.</p>
      <div class="card"><h2>Speaking</h2><div class="vgrid">
        <label>Engine</label><div class="seg" role="radiogroup" aria-label="Engine">
          <label><input type="radio" name="engine" value="natural"${p.engine === "natural" ? " checked" : ""}> Natural voice</label>
          <label><input type="radio" name="engine" value="windows"${p.engine === "windows" ? " checked" : ""}> Windows voice</label></div>
        <label for="voice">Voice</label><div class="vrow"><select class="vsel" id="voice">${groups}</select>
          <button class="gp-btn gp-btn-glass sm" id="preview" type="button">Preview</button></div>
        <label for="speed">Speed</label><div class="vrow"><input type="range" id="speed" min="0.7" max="1.5" step="0.05" value="${p.speed}"><output id="speed-o">${p.speed.toFixed(2)}×</output></div>
        <label for="volume">Volume</label><div class="vrow"><input type="range" id="volume" min="0" max="1" step="0.05" value="${p.volume}"><output id="volume-o">${Math.round(p.volume * 100)}%</output></div>
      </div><p class="muted vnote" id="msg" hidden></p></div>
      <div class="card" id="model"><h2>Natural voice model</h2>
        <p id="mstate" class="muted"></p>
        <div id="prog" hidden><div class="bar-out"><div class="bar-in" id="bar"></div></div><p class="muted" id="ptext"></p></div>
        <div class="vrow" style="margin-top:10px">
          <select class="vsel" id="dtype" aria-label="Quality">${Object.entries(DTYPES).map(([k, d]) => opt(k, d.label, p.dtype)).join("")}</select>
          <button class="gp-btn gp-btn-primary sm" id="download" type="button">Download voice model (≈${DTYPES[p.dtype].mb} MB)</button>
          <button class="gp-btn gp-btn-ghost sm" id="delete" type="button">Delete model</button></div>
        <p class="muted vnote">Until it's downloaded, and if it ever fails, Ghost-Prime uses the Windows voice. Stored in <code class="gp-code">${esc(s.dir)}</code>.
        Kokoro-82M and its voices are Apache-2.0 (hexgrad, via onnx-community and kokoro-js).</p></div>
      <script>(() => {
        const T = ${JSON.stringify(token)}, $ = (id) => document.getElementById(id);
        const call = (a, q = "") => fetch("ghost://voice/" + a + "?t=" + T + q, { method: a === "status" || a === "preview" ? "GET" : "POST" });
        const set = (k, v) => call("set", "&" + k + "=" + encodeURIComponent(v)).then((r) => r.json()).then(paint).catch(() => {});
        const mb = (b) => (b / 1e6).toFixed(b > 1e8 ? 0 : 1) + " MB";
        let st = null, poll = 0;
        function paint(s) {
          st = s;
          const d = s.downloading;
          $("prog").hidden = !d;
          if (d) { $("bar").style.width = (d.pct || 0) + "%"; $("ptext").textContent = "Downloading… " + (d.pct || 0) + "%" + (d.total ? " (" + mb(d.loaded) + " of " + mb(d.total) + ")" : ""); }
          $("mstate").textContent = s.downloaded ? "Downloaded (" + mb(s.bytes) + "). Ready, offline." : d ? "Downloading the model…" : s.error ? "Couldn't load: " + s.error : "Not downloaded yet.";
          $("download").hidden = !!s.downloaded; $("download").disabled = !!d;
          $("delete").hidden = !s.downloaded && !s.bytes;
          clearTimeout(poll); if (d) poll = setTimeout(refresh, 600);
        }
        const refresh = () => call("status").then((r) => r.json()).then(paint).catch(() => {});
        const msg = (t) => { $("msg").textContent = t; $("msg").hidden = !t; };
        document.querySelectorAll("input[name=engine]").forEach((r) => r.onchange = () => set("engine", r.value));
        $("voice").onchange = () => set("voice", $("voice").value);
        $("dtype").onchange = () => set("dtype", $("dtype").value).then(() => location.reload());
        for (const k of ["speed", "volume"]) {
          const el = $(k), out = $(k + "-o");
          el.oninput = () => { out.textContent = k === "speed" ? Number(el.value).toFixed(2) + "×" : Math.round(el.value * 100) + "%"; };
          el.onchange = () => set(k, el.value);
        }
        $("download").onclick = () => call("download").then((r) => r.json()).then(paint);
        $("delete").onclick = () => { if (confirm("Delete the natural voice model? Ghost-Prime will use the Windows voice until you download it again.")) call("delete").then((r) => r.json()).then(paint); };
        let actx = null, src = null;
        $("preview").onclick = async () => {
          const engine = document.querySelector("input[name=engine]:checked").value, vol = Number($("volume").value);
          try { src?.stop(); } catch {} speechSynthesis.cancel();
          if (engine === "natural" && st?.downloaded) {
            msg("Preparing the preview…");
            try {
              const r = await call("preview", "&voice=" + $("voice").value + "&speed=" + $("speed").value);
              if (!r.ok) throw new Error((await r.json()).error || r.status);
              actx ??= new AudioContext();
              const buf = await actx.decodeAudioData(await r.arrayBuffer());
              const g = actx.createGain(); g.gain.value = vol;
              src = actx.createBufferSource(); src.buffer = buf; src.connect(g).connect(actx.destination); src.start();
              msg(""); return;
            } catch (e) { msg("The natural voice failed (" + e.message + "); this is the Windows voice."); }
          } else if (engine === "natural") msg("The natural voice isn't downloaded yet; this is the Windows voice.");
          else msg("");
          const u = new SpeechSynthesisUtterance(${JSON.stringify(PREVIEW)}); u.rate = Number($("speed").value); u.volume = vol; speechSynthesis.speak(u);
        };
        refresh();
      })();</script>` });
  }

  // ---------- Palette and hub ----------
  const commands = () => [{ id: "voice:change", title: "Change voice…", sub: `${VOICES.find((v) => v.id === prefs().voice)?.name ?? ""} · ghost://voice`, group: "Settings & help", icon: "mic",
    run: () => ctx.openInternal?.("voice"), keywords: "voice speech speak tts read aloud natural kokoro narrator sound" }];
  const hubControls = () => ({
    voiceEngine: { title: "Voice", desc: "How Ghost-Prime sounds when it speaks: the natural voice runs on this computer (Kokoro, ≈90 MB once).", k: "voice speech tts read aloud natural windows kokoro",
      options: [["natural", "Natural voice"], ["windows", "Windows voice"]], get: () => prefs().engine, set: (v) => setPrefs({ engine: v }),
      state: () => (prefs().engine === "natural" ? (service.downloaded ? "Ready" : service.downloading ? `Downloading ${service.downloading.pct}%` : "Not downloaded") : "") },
    voiceName: { title: "Natural voice", desc: "Who speaks. Preview them on ghost://voice.", k: "voice speaker narrator accent british american",
      options: VOICES.map((v) => [v.id, v.label]), get: () => prefs().voice, set: (v) => setPrefs({ voice: v }) },
    voiceSpeed: { title: "Speaking speed", desc: "For every spoken answer and recap.", k: "voice speed rate fast slow", options: SPEEDS,
      get: () => String(SPEEDS.map(([v]) => Number(v)).reduce((a, b) => (Math.abs(b - prefs().speed) < Math.abs(a - prefs().speed) ? b : a))), set: (v) => setPrefs({ speed: Number(v) }) },
  });

  function dispose() {
    service.stop();
    ipcMain.off("voice:speak", onSpeak);
    ipcMain.off("voice:cancel", onCancel);
    ipcMain.off("voice:warm", onWarm);
    ipcMain.removeHandler("voice:prefs");
  }
  return { get service() { return service; }, prefs, setPrefs, page, commands, hubControls, dispose };
}

const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
