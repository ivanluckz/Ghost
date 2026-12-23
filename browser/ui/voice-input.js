// The voice input window (electron/voice-input.js): the push-to-talk pill, the conversation card,
// the microphone (16 kHz mono frames to the main process, which runs the VAD and speech-to-text) and
// speaking answers with window.gpVoice (ui/gp-voice.js).
//   in:  vi:state { view: "pill" | "card" | "hidden", phase, text, sub, mode, modeLabel, lines, mic, look }
//        vi:mic { cmd: "start" | "stop" }   vi:say { id, text }   vi:hush
//   out: vi:frames Float32Array   vi:mic { error }   vi:speaking { id, on, cancelled }   vi:end
// window.__vi keeps a short log (what was spoken, cancels) for the tests.
(() => {
  const vi = window.voiceInput;
  const $ = (id) => document.getElementById(id);
  const body = document.body;
  window.__vi = { spoken: [], cancelled: 0, ended: 0, mic: 0 };

  // The pill wells up beside the pointer, the card out of the corner of the screen. Going, a piece draws back before
  // it is gone; main hides the window after that.
  const from = { pill: () => ({ x: 24, y: 0 }), card: () => ({ x: innerWidth - 60, y: innerHeight }) };
  let up = "hidden", goneTimer = null;
  function turnTo(view) {
    if (view === up) return;
    clearTimeout(goneTimer);
    const was = $(up);
    up = view;
    if (view === "hidden") {
      window.GpOverlay.shut(was);
      goneTimer = setTimeout(() => { was.hidden = true; }, 185);
      return;
    }
    for (const id of ["pill", "card"]) $(id).hidden = id !== view;
    window.GpOverlay.open($(view), { from: from[view]() });
  }
  window.GpOverlay.light($("card"));

  // ---------- State ----------
  vi.on("vi:state", (s = {}) => {
    if (s.look) window.applyLook?.(s.look);
    body.dataset.phase = s.phase ?? "";
    body.dataset.mic = s.mic ? "1" : "0";
    turnTo(s.view === "pill" || s.view === "card" ? s.view : "hidden");
    if (s.view === "pill") {
      $("pill-text").textContent = s.text ?? "";
      $("pill-sub").textContent = s.sub ?? "";
      $("pill-sub").hidden = !s.sub;
      $("pill").querySelector(".vi-mic").hidden = !s.mic;
    } else if (s.view === "card") {
      $("mode").textContent = s.modeLabel ?? "Chat";
      $("card-mic").hidden = !s.mic;
      $("status").textContent = s.sub ? `${s.text} ${s.sub}` : s.text ?? "";
      $("end").textContent = s.phase === "ended" ? "Closed" : "End call";
      $("end").disabled = s.phase === "ended";
      const ol = $("lines");
      const lines = s.lines ?? [];
      ol.replaceChildren(...(lines.length ? lines : [{ who: "empty", text: s.phase === "info" ? "" : "Say something. Talk over me to interrupt." }]).filter((l) => l.text)
        .map((l) => Object.assign(document.createElement("li"), { className: l.who, textContent: l.text })));
    }
  });
  $("end").onclick = () => vi.send("vi:end");

  // ---------- The microphone ----------
  let rec = null;
  vi.on("vi:mic", ({ cmd } = {}) => { if (cmd === "start") start(); else stop(); });
  async function start() {
    stop();
    const r = rec = { stopped: false };
    window.__vi.mic++;
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); }
    catch (err) { if (rec === r) rec = null; return vi.send("vi:mic", { error: err?.name === "NotFoundError" ? "No microphone found." : "Ghost-Prime couldn't use the microphone." }); }
    if (r.stopped) { for (const t of stream.getTracks()) t.stop(); return; }
    r.stream = stream;
    r.ctx = new AudioContext({ sampleRate: 16000 });
    const src = r.ctx.createMediaStreamSource(stream);
    // ScriptProcessor: simple and enough for 16 kHz mono; 1024 samples = 64 ms per frame.
    const proc = r.ctx.createScriptProcessor(1024, 1, 1);
    const mute = r.ctx.createGain(); mute.gain.value = 0;
    proc.onaudioprocess = (e) => {
      if (r.stopped) return;
      const f = new Float32Array(e.inputBuffer.getChannelData(0));
      vi.send("vi:frames", f);
      let sum = 0;
      for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
      level(Math.max(0, Math.min(1, (20 * Math.log10(Math.sqrt(sum / f.length) + 1e-9) + 60) / 50)));
    };
    src.connect(proc); proc.connect(mute); mute.connect(r.ctx.destination);
  }
  function stop() {
    const r = rec;
    rec = null;
    if (!r) return;
    r.stopped = true;
    try { for (const t of r.stream?.getTracks() ?? []) t.stop(); } catch {}
    r.ctx?.close().catch(() => {});
    level(0);
  }
  let shown = 0;
  function level(v) { shown = shown * 0.5 + v * 0.5; body.style.setProperty("--lvl", shown.toFixed(3)); }

  // ---------- Speaking ----------
  let cur = null;
  vi.on("vi:say", ({ id, text } = {}) => {
    if (!id) return;
    if (cur) { window.__vi.cancelled++; gpVoice.cancel(); }
    window.__vi.spoken.push(String(text).slice(0, 300));
    if (window.__vi.spoken.length > 20) window.__vi.spoken.shift();
    const mine = cur = { id };
    gpVoice.speak(text, {
      onStart: () => vi.send("vi:speaking", { id, on: true }),
      onEnd: ({ cancelled } = {}) => { if (cur === mine) cur = null; window.__vi.ended++; vi.send("vi:speaking", { id, on: false, cancelled: !!cancelled }); },
    });
  });
  vi.on("vi:hush", () => { if (cur) { window.__vi.cancelled++; } gpVoice.cancel(); });
  vi.send("vi:ready");
})();
