// window.gpVoice: the one way UI pages speak (Show me, the Ghost Mode recap, the ghost buddy…).
//
//   const h = gpVoice.speak(text, { onStart, onBoundary({ charIndex, charLength }), onWord(i, word), onEnd({ engine, cancelled }), lang, rate, volume, voice })
//   h.cancel(); gpVoice.cancel(); gpVoice.warm(); gpVoice.speaking; gpVoice.engine (of the last utterance: "natural" | "windows")
//
// The natural voice (electron/voice.js → Kokoro in a utility process) arrives a sentence at a time
// as PCM over the page's bridge (window.gpVoiceIpc, from its preload) and plays through Web Audio.
// Word timings are estimated from each sentence's length and its real audio duration, so captions
// that follow onBoundary (like speechSynthesis's boundary events) keep in step.
// Falls back to speechSynthesis (the Windows voice) when there's no bridge, the user chose the
// Windows voice, the model isn't downloaded yet, it fails, or the first sentence takes too long.
(() => {
  if (window.gpVoice) return;
  const ipc = window.gpVoiceIpc ?? null;
  const FIRST_CHUNK_MS = 9000; // slower than this (a busy PC on battery) → the Windows voice instead
  let seq = 0, cur = null, actx = null, lastEngine = "windows";
  const handlers = new Map(); // id → utterance state, for the bridge's events

  ipc?.on((ch, d) => { const u = handlers.get(d?.id); if (u) u.onMsg(ch, d); });

  // ---------- The Windows voice ----------
  let voices = [];
  const loadVoices = () => { try { voices = speechSynthesis.getVoices(); } catch {} };
  try { loadVoices(); speechSynthesis.addEventListener?.("voiceschanged", loadVoices); } catch {}
  function windowsVoice(lang) {
    const base = String(lang || "en").slice(0, 2).toLowerCase();
    const pool = voices.filter((v) => v.lang?.toLowerCase().startsWith(base));
    return pool.find((v) => v.localService && /natural|aria|jenny|zira|samantha/i.test(v.name)) ?? pool.find((v) => v.localService) ?? pool[0] ?? null;
  }
  // Speaks text[from..] with speechSynthesis; boundaries are offset back into the whole text.
  function speakWindows(u, from = 0) {
    lastEngine = u.engine = "windows";
    const rest = u.text.slice(from);
    if (!window.speechSynthesis || !rest.trim()) return u.finish(false);
    try { speechSynthesis.cancel(); } catch {}
    const s = new SpeechSynthesisUtterance(rest);
    s.lang = u.o.lang || navigator.language || "en-US";
    const v = windowsVoice(s.lang);
    if (v) s.voice = v;
    s.rate = u.o.rate ?? 1.04;
    s.volume = u.volume;
    s.onstart = () => u.start();
    s.onboundary = (e) => u.boundary(from + e.charIndex, e.charLength || 1);
    s.onend = s.onerror = () => u.finish(false);
    u.stopWindows = () => { s.onend = s.onerror = null; try { speechSynthesis.cancel(); } catch {} };
    speechSynthesis.speak(s);
    setTimeout(() => { if (!u.started && !u.ended && !speechSynthesis.speaking) u.finish(false); }, 1500); // no voices installed
  }

  // ---------- Word timings for one natural sentence ----------
  // Each word's share of the sentence's audio, by its length plus a pause after punctuation.
  function wordTimes(text, start, dur) {
    const words = [...text.matchAll(/\S+/g)];
    const w = words.map((m) => m[0].replace(/[^\p{L}\p{N}]/gu, "").length + 1.5 + (/[.!?…]$/.test(m[0]) ? 4 : /[,;:—–]$/.test(m[0]) ? 2.5 : 0));
    const total = w.reduce((a, b) => a + b, 0) || 1;
    const lead = Math.min(0.12, dur * 0.05), span = Math.max(0.1, dur - lead - Math.min(0.25, dur * 0.08));
    let acc = 0;
    return words.map((m, i) => { const t = lead + (acc / total) * span; acc += w[i]; return { t, charIndex: start + m.index, charLength: m[0].length }; });
  }

  function speak(text, o = {}) {
    cancel();
    const u = {
      id: `v${Date.now().toString(36)}${++seq}`, text: String(text ?? ""), o, engine: "natural", started: false, ended: false, volume: 1,
      sources: [], events: [], nextT: 0, endT: 0, doneSending: false, said: 0, timer: 0, firstTimer: 0, words: 0, stopWindows: null,
      start() { if (this.started) return; this.started = true; try { o.onStart?.(); } catch {} },
      boundary(charIndex, charLength) {
        try { o.onBoundary?.({ charIndex, charLength, name: "word" }); } catch {}
        try { o.onWord?.(this.words++, this.text.substr(charIndex, charLength)); } catch {}
        this.said = Math.max(this.said, charIndex + charLength);
      },
      finish(cancelled) {
        if (this.ended) return;
        this.ended = true;
        clearInterval(this.timer); clearTimeout(this.firstTimer);
        handlers.delete(this.id);
        if (cur === this) cur = null;
        try { o.onEnd?.({ engine: this.engine, cancelled }); } catch {}
      },
    };
    cur = u;
    const handle = { cancel: () => { if (cur === u) cancel(); }, get engine() { return u.engine; } };
    if (!u.text.trim()) { queueMicrotask(() => u.finish(false)); return handle; }

    const fallback = (from = 0) => {
      if (u.ended) return;
      clearTimeout(u.firstTimer);
      if (u.engine === "natural") ipc?.cancel(u.id);
      handlers.delete(u.id);
      for (const s of u.sources) { try { s.stop(); } catch {} }
      u.sources = []; u.events = [];
      speakWindows(u, from);
    };
    if (!ipc) { u.volume = o.volume ?? 1; speakWindows(u); return handle; }

    ipc.prefs().then((p) => {
      if (u.ended) return;
      u.volume = (o.volume ?? 1) * (p?.volume ?? 1);
      if (!p || p.engine !== "natural" || !p.ready) return speakWindows(u);
      lastEngine = "natural";
      handlers.set(u.id, u);
      u.firstTimer = setTimeout(() => { if (!u.sources.length) fallback(0); }, FIRST_CHUNK_MS);
      u.onMsg = (ch, d) => {
        if (u.ended || u.engine !== "natural") return;
        if (ch === "voice:chunk") play(u, d);
        else if (ch === "voice:end") { u.doneSending = true; if (!u.sources.length) u.finish(!!d.cancelled); }
        else if (ch === "voice:error") fallback(u.sources.length ? nextFrom(u) : 0);
      };
      ipc.speak({ id: u.id, text: u.text, speed: o.rate ? o.rate / 1.04 : undefined, voice: o.voice || undefined }); // voice: a Kokoro voice id (companion ghosts), else the user's
    }, () => speakWindows(u));
    return handle;
  }

  // Where the Windows voice should pick up after the natural voice fails mid-way: after the last sentence received.
  const nextFrom = (u) => u.lastEnd ?? 0;

  function play(u, d) {
    clearTimeout(u.firstTimer);
    try {
      actx ??= new AudioContext();
      if (actx.state === "suspended") actx.resume().catch(() => {});
      const pcm = d.pcm instanceof Float32Array ? d.pcm : new Float32Array(d.pcm?.buffer ?? d.pcm ?? []);
      if (!pcm.length) return;
      const buf = actx.createBuffer(1, pcm.length, d.sr || 24000);
      buf.copyToChannel(pcm, 0);
      const src = actx.createBufferSource(), gain = actx.createGain();
      src.buffer = buf; gain.gain.value = u.volume;
      src.connect(gain).connect(actx.destination);
      const at = Math.max(actx.currentTime + 0.04, u.nextT);
      src.start(at);
      u.sources.push(src);
      u.nextT = at + buf.duration + 0.06; // a breath between sentences
      u.endT = at + buf.duration;
      u.lastEnd = d.start + d.text.length;
      for (const ev of wordTimes(d.text, d.start, buf.duration)) u.events.push({ ...ev, t: at + ev.t });
      u.events.push({ t: at, start: true });
      u.events.sort((a, b) => a.t - b.t);
      if (!u.timer) u.timer = setInterval(() => tick(u), 40);
    } catch (err) {
      console.warn("[gpVoice] playback failed, using the Windows voice:", err?.message ?? err);
      u.onMsg = () => {};
      ipc?.cancel(u.id);
      for (const s of u.sources) { try { s.stop(); } catch {} }
      u.sources = []; u.events = [];
      speakWindows(u, u.said ? u.said : 0);
    }
  }

  function tick(u) {
    if (u.ended || !actx) return;
    const now = actx.currentTime;
    while (u.events.length && u.events[0].t <= now) {
      const ev = u.events.shift();
      if (ev.start) u.start(); else u.boundary(ev.charIndex, ev.charLength);
    }
    if (u.doneSending && now >= u.endT && !u.events.length) u.finish(false);
  }

  function cancel() {
    const u = cur;
    if (!u) { try { speechSynthesis.cancel(); } catch {} return; }
    cur = null;
    if (u.engine === "natural") ipc?.cancel(u.id);
    for (const s of u.sources) { try { s.stop(); } catch {} }
    u.stopWindows?.();
    try { speechSynthesis.cancel(); } catch {}
    u.finish(true);
  }

  window.gpVoice = Object.freeze({
    speak, cancel,
    /** Loads the natural voice ahead of a speak that's coming (e.g. while an answer is being written). */
    warm: () => { try { ipc?.warm?.(); } catch {} },
    get speaking() { return !!cur && !cur.ended; },
    get engine() { return lastEngine; },
  });
})();
