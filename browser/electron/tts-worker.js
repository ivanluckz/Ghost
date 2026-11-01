// The natural voice's process (electron/tts.js starts it): an Electron utilityProcess in the app, a
// Node child in tests. Synthesis runs here so it never blocks the UI.
//
// In:  { type: "load", dir, dtype }               → { type: "progress", ... } …, { type: "ready" } | { type: "error", code: "load" }
//      { type: "speak", id, text, voice, speed }  → { type: "chunk", id, i, text, start, pcm: Float32Array, sr } …, { type: "done", id }
//      { type: "cancel", id? }                    (no id: everything)
// Speaks run one at a time; each is split into sentences and sent as soon as each sentence is ready.

import { loadKokoro, splitSentences, isVoice, DEFAULT_VOICE, SAMPLE_RATE } from "./tts-engine.js";

const port = process.parentPort ?? null;
const send = (m) => { try { port ? port.postMessage(m) : process.send?.(m); } catch (err) { console.error("[tts-worker] send failed:", err?.message ?? err); } };
const onMessage = (fn) => (port ? port.on("message", (e) => fn(e.data)) : process.on("message", fn));

let tts = null, loading = null;
const queue = [];
const cancelled = new Set();
let current = null, busy = false;

function load(dir, dtype, threads) {
  loading ??= loadKokoro({ dir, dtype, threads, onProgress: (p) => send({ type: "progress", ...p }) })
    .then((t) => { tts = t; send({ type: "ready" }); return t; })
    .catch((err) => { loading = null; send({ type: "error", code: "load", message: String(err?.message ?? err).slice(0, 400) }); throw err; });
  return loading;
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      if (cancelled.delete(job.id)) continue;
      current = job.id;
      try {
        if (!tts) await loading;
        if (!tts) throw new Error("The voice model isn't loaded.");
        const voice = isVoice(job.voice) ? job.voice : DEFAULT_VOICE;
        const speed = Math.min(2, Math.max(0.5, Number(job.speed) || 1));
        const parts = splitSentences(job.text);
        for (let i = 0; i < parts.length; i++) {
          if (cancelled.has(job.id)) break;
          const audio = await tts.generate(parts[i].text, { voice, speed });
          if (cancelled.has(job.id)) break;
          send({ type: "chunk", id: job.id, i, n: parts.length, text: parts[i].text, start: parts[i].start, pcm: audio.audio, sr: audio.sampling_rate ?? SAMPLE_RATE });
        }
        send({ type: "done", id: job.id, cancelled: cancelled.delete(job.id) });
      } catch (err) {
        send({ type: "error", id: job.id, code: "speak", message: String(err?.message ?? err).slice(0, 400) });
      }
      current = null;
    }
  } finally { busy = false; }
}

onMessage((m) => {
  if (!m || typeof m !== "object") return;
  if (m.type === "load") load(m.dir, m.dtype, m.threads).catch(() => {});
  else if (m.type === "speak") { queue.push(m); pump(); }
  else if (m.type === "cancel") {
    if (m.id == null) { for (const j of queue.splice(0)) send({ type: "done", id: j.id, cancelled: true }); if (current) cancelled.add(current); }
    else { const i = queue.findIndex((j) => j.id === m.id); if (i >= 0) { queue.splice(i, 1); send({ type: "done", id: m.id, cancelled: true }); } else if (current === m.id) cancelled.add(m.id); }
  } else if (m.type === "exit") process.exit(0);
});
send({ type: "hello" });
