// The offline speech-to-text process (electron/stt.js starts it): an Electron utilityProcess in the
// app, a Node child in tests. Whisper runs here so it never blocks the UI.
//
// In:  { type: "load", dir, size, threads }         → { type: "progress", … } …, { type: "ready" } | { type: "error", code: "load", message }
//      { type: "transcribe", id, pcm, language }    → { type: "text", id, text, language, ms } | { type: "error", id, code: "transcribe" }
//      { type: "exit" }
// One transcription at a time, in order.

import { loadWhisper, runWhisper } from "./stt-engine.js";

const port = process.parentPort ?? null;
const send = (m) => { try { port ? port.postMessage(m) : process.send?.(m); } catch (err) { console.error("[stt-worker] send failed:", err?.message ?? err); } };
const onMessage = (fn) => (port ? port.on("message", (e) => fn(e.data)) : process.on("message", fn));

let asr = null, loading = null, chain = Promise.resolve();

function load(m) {
  loading ??= loadWhisper({ dir: m.dir, size: m.size, threads: m.threads, onProgress: (p) => send({ type: "progress", ...p }) })
    .then((a) => { asr = a; send({ type: "ready" }); return a; })
    .catch((err) => { loading = null; send({ type: "error", code: "load", message: String(err?.message ?? err).slice(0, 400) }); throw err; });
  return loading;
}

onMessage((m) => {
  if (!m || typeof m !== "object") return;
  if (m.type === "load") load(m).catch(() => {});
  else if (m.type === "transcribe") {
    chain = chain.then(async () => {
      const t0 = Date.now();
      try {
        if (!asr) await loading;
        if (!asr) throw new Error("The speech model isn't loaded.");
        const pcm = m.pcm instanceof Float32Array ? m.pcm : new Float32Array(m.pcm?.buffer ?? m.pcm ?? []);
        const r = await runWhisper(asr, pcm, { language: m.language });
        send({ type: "text", id: m.id, text: r.text, language: r.language, ms: Date.now() - t0 });
      } catch (err) {
        send({ type: "error", id: m.id, code: "transcribe", message: String(err?.message ?? err).slice(0, 400) });
      }
    });
  } else if (m.type === "exit") process.exit(0);
});
send({ type: "hello" });
