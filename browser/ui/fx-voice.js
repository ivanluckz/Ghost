// Voice input: the composer's mic button becomes a glowing orb that pulses with
// your voice while listening, and what you say becomes the prompt text (Enter
// sends it, or it sends itself with "Send voice prompts automatically").
// Speech-to-text: the audio is recorded here (16 kHz mono) and transcribed in the main process by
// the shared engine (local Whisper, else OpenAI/Gemini; electron/stt.js) through "stt:dictate".
// (Chromium's Web Speech API needs Google keys Electron doesn't ship, so it isn't used.)
(() => {
  const ipc = window.api;
  const body = document.body;
  const composer = document.querySelector("#composer");
  const prompt = document.querySelector("#prompt");
  const send = document.querySelector("#send");
  if (!composer || !prompt || !send) return;
  const reduced = () => body.classList.contains("gp-rm") || matchMedia("(prefers-reduced-motion: reduce)").matches;


  const btn = Object.assign(document.createElement("button"), { id: "voice", className: "fx-mic", type: "button", title: "Speak your request" });
  btn.setAttribute("aria-label", "Speak your request");
  btn.setAttribute("aria-pressed", "false");
  btn.innerHTML = '<span class="fx-orb" aria-hidden="true"></span><svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3.5" width="6" height="11" rx="3"></rect><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5"></path></svg>';
  send.before(btn);
  const hint = Object.assign(document.createElement("p"), { className: "fx-voice-hint", hidden: true });
  hint.setAttribute("role", "status");
  composer.querySelector(".gp-composer-row")?.before(hint);

  let autoSend = false;
  let sttBroken = false; // remembered for the session once the service has failed
  let live = null; // { stream, ctx, raf, rec, base, heard, stopTimer }

  ipc.on("fx:settings", (s) => { autoSend = !!s?.voiceAutoSend; });

  function showHint(html, listening = false) {
    hint.innerHTML = html;
    hint.classList.toggle("is-listening", listening);
    hint.hidden = false;
  }
  const UNAVAILABLE = "<b>Speech-to-text isn't set up yet.</b> Open <b>Settings → Voice input</b> to download the offline Whisper model (about 140 MB), or add an OpenAI or Gemini key.";

  function setText(text) {
    prompt.value = text;
    prompt.dispatchEvent(new Event("input")); // app.js resizes the field on input
  }

  async function start() {
    if (live || body.classList.contains("is-running")) return;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      showHint(err.name === "NotFoundError" ? "<b>No microphone found.</b> Plug one in and try again."
        : "<b>Microphone blocked.</b> Ghost-Prime couldn't use your microphone.");
      return;
    }
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    live = { stream, ctx, raf: 0, rec: null, base: prompt.value.trim(), heard: "", stopTimer: null };
    let level = 0;
    const tick = () => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      // Speech sits around 0.02–0.2 RMS; map it onto 0..1 with a quick attack and slow release.
      const target = Math.min(1, Math.max(0, (Math.log10(rms + 1e-4) + 3) / 2.2));
      level += (target - level) * (target > level ? 0.5 : 0.12);
      btn.style.setProperty("--lvl", reduced() ? "0" : level.toFixed(3));
      live.raf = requestAnimationFrame(tick);
    };
    tick();
    btn.classList.add("is-listening");
    btn.setAttribute("aria-pressed", "true");
    btn.setAttribute("aria-label", "Stop listening");
    btn.title = "Stop listening";

    if (sttBroken) {
      showHint(UNAVAILABLE);
      live.stopTimer = setTimeout(() => stop(false), 2600);
      return;
    }
    showHint("<b>Listening…</b> Speak your request, then click the orb.", true);
    // Record raw samples; they're downsampled to 16 kHz mono when you stop.
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    proc.onaudioprocess = (e) => { if (live) chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
    const src = ctx.createMediaStreamSource(stream);
    src.connect(proc);
    proc.connect(ctx.destination); // a ScriptProcessor only runs while connected; it outputs silence
    live.rec = { chunks, rate: ctx.sampleRate, proc, src };
    live.stopTimer = setTimeout(() => stop(true), 60000); // never leave the mic open by accident
  }

  // The recorded samples, mixed down and resampled to 16 kHz.
  function toPcm16k({ chunks, rate }) {
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const out = new Float32Array(Math.floor(total * 16000 / rate));
    const step = rate / 16000;
    let ci = 0, off = 0, pos = 0;
    for (let i = 0; i < out.length; i++, pos += step) {
      let idx = Math.floor(pos) - off;
      while (ci < chunks.length && idx >= chunks[ci].length) { idx -= chunks[ci].length; off += chunks[ci].length; ci++; }
      if (ci >= chunks.length) break;
      out[i] = chunks[ci][idx];
    }
    return out;
  }

  async function transcribe(rec, base) {
    showHint("<b>Transcribing…</b>", true);
    const r = await ipc.invoke("stt:dictate", toPcm16k(rec)).catch((err) => ({ error: err.message }));
    if (r?.error) {
      if (r.error === "no-engine" || r.error === "no-model") { sttBroken = true; showHint(UNAVAILABLE); }
      else showHint(`<b>Couldn't transcribe that.</b> ${String(r.error).replace(/[<>&]/g, "")}`);
      return;
    }
    const heard = String(r?.text ?? "").trim();
    if (!heard) { showHint("Didn't catch that. Click the mic and try again."); return; }
    hint.hidden = true;
    setText([base, heard].filter(Boolean).join(" "));
    if (autoSend && !body.classList.contains("is-running")) composer.requestSubmit();
    else prompt.focus();
  }

  function stop(useText = true) {
    if (!live) return;
    const { stream, ctx, raf, rec, base, stopTimer } = live;
    live = null;
    clearTimeout(stopTimer);
    cancelAnimationFrame(raf);
    try { rec?.src.disconnect(); rec?.proc.disconnect(); } catch {}
    for (const t of stream.getTracks()) t.stop();
    ctx.close().catch(() => {});
    btn.classList.remove("is-listening");
    btn.style.removeProperty("--lvl");
    btn.setAttribute("aria-pressed", "false");
    btn.setAttribute("aria-label", "Speak your request");
    btn.title = "Speak your request";
    if (useText && rec?.chunks.length) transcribe(rec, base);
    else if (!sttBroken && hint.classList.contains("is-listening")) hint.hidden = true;
  }

  btn.onclick = () => (live ? stop(true) : start());
  prompt.addEventListener("input", () => { if (!live && !hint.classList.contains("is-listening")) hint.hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && live) stop(false); });
  // While a task runs the composer is the Stop control; dictation waits for the next prompt.
  new MutationObserver(() => {
    const busy = body.classList.contains("is-running");
    btn.disabled = busy;
    if (busy) stop(false);
  }).observe(body, { attributes: true, attributeFilter: ["class"] });
})();
