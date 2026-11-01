// TtsService: the natural voice (Kokoro-82M, electron/tts-engine.js) in its own process.
//
// const tts = new TtsService({ dir })                 // dir: <userData>/models/tts
// const h = tts.speak(text, { voice, speed, onChunk }) // onChunk({ i, n, text, start, pcm, sr }) per sentence
// await h.done                                         // → { cancelled }; rejects { code: "no-model" | "load" | "speak" }
// h.cancel() / tts.cancel() / tts.listVoices() / tts.status() / await tts.download(onProgress) / tts.deleteModel()
//
// The process starts on the first speak or download (an Electron utilityProcess in the app, a Node
// child elsewhere) and is stopped after idleMs without speech. It never downloads by itself: speak()
// without the model rejects with "no-model" at once, and callers fall back to the Windows voice.

import { EventEmitter } from "node:events";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { fork } from "node:child_process";
import { VOICES, DTYPES, modelStatus, deleteModel, toWav, splitSentences } from "./tts-engine.js";

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), "tts-worker.js");
let seq = 0;

export class TtsService extends EventEmitter {
  /** dir: the model cache; dtype: "q8" (default) | "fp16" | "fp32"; idleMs: stop the process after this long unused. */
  constructor({ dir, dtype = "q8", idleMs = 3 * 60_000, spawn = null, threads = 0 } = {}) {
    super();
    this.dir = dir;
    this.dtype = DTYPES[dtype] ? dtype : "q8";
    this.idleMs = idleMs;
    // ONNX threads: about a third of the logical CPUs. On hybrid CPUs the default (every core) is
    // slower, because the efficiency cores hold the others up (i7-13700H: 6 threads ≈ 1.6x faster than 14).
    this.threads = threads || Math.max(2, Math.min(8, Math.floor((os.availableParallelism?.() ?? os.cpus().length) / 3)));
    this.spawnFn = spawn;
    this.proc = null;
    this.ready = null; // Promise for the loaded model
    this.jobs = new Map(); // id → { onChunk, resolve, reject }
    this.downloading = null; // { pct, file, loaded, total } while a download runs
    this.idleTimer = null;
    this.lastError = null;
  }

  listVoices() { return VOICES.map((v) => ({ ...v })); }
  status() {
    const s = modelStatus(this.dir, this.dtype);
    return { engine: "kokoro", model: "Kokoro-82M v1.0", dtype: this.dtype, downloaded: s.downloaded, bytes: s.allBytes, dir: s.dir,
      downloading: this.downloading ? { ...this.downloading } : null, running: !!this.proc, error: this.lastError };
  }
  get downloaded() { return modelStatus(this.dir, this.dtype).downloaded; }

  /** Speaks text: per-sentence chunks through onChunk, as each sentence is synthesised. */
  speak(text, { voice, speed = 1, onChunk } = {}) {
    const id = `s${++seq}`;
    let cancel = () => {};
    const done = new Promise((resolve, reject) => {
      text = String(text ?? "").slice(0, 8000);
      if (!splitSentences(text).length) return resolve({ cancelled: false, empty: true });
      if (!this.downloaded && !this.downloading) return reject(Object.assign(new Error("The natural voice isn't downloaded yet."), { code: "no-model" }));
      this.jobs.set(id, { onChunk, resolve, reject });
      this.#touch();
      this.#ensure().then(() => this.#post({ type: "speak", id, text, voice, speed }),
        (err) => { this.jobs.delete(id); reject(err); });
      cancel = () => { if (this.jobs.has(id)) this.#post({ type: "cancel", id }); };
    });
    return { id, done, cancel: () => cancel() };
  }

  /** Starts the process and loads the model ahead of a speak that's coming (no-op without the model). */
  warm() {
    if (!this.downloaded) return false;
    this.#touch();
    this.#ensure().catch(() => {});
    return true;
  }

  /** Stops everything being spoken. */
  cancel() { if (this.proc) this.#post({ type: "cancel" }); }

  /** Whole text → one WAV Buffer (the settings page's Preview, tests). */
  async wav(text, opts = {}) {
    const parts = [];
    await this.speak(text, { ...opts, onChunk: (c) => parts.push(c) }).done;
    const n = parts.reduce((a, c) => a + c.pcm.length, 0), all = new Float32Array(n);
    let o = 0;
    for (const c of parts) { all.set(c.pcm, o); o += c.pcm.length; }
    return toWav(all, parts[0]?.sr);
  }

  /** Downloads (if needed) and loads the model. onProgress({ pct, file, loaded, total }). */
  async download(onProgress) {
    if (onProgress) this.on("progress", onProgress);
    try { await this.#ensure({ download: true }); }
    finally { if (onProgress) this.off("progress", onProgress); }
    return this.status();
  }

  /** Deletes the model files (stops the process first). */
  deleteModel() { this.stop(); deleteModel(this.dir); this.emit("status"); }

  /** Stops the process (it starts again on the next speak). */
  stop() {
    clearTimeout(this.idleTimer);
    const p = this.proc;
    this.proc = null; this.ready = null; this.downloading = null;
    for (const [, j] of this.jobs) j.resolve({ cancelled: true });
    this.jobs.clear();
    if (p) { try { this.#postTo(p, { type: "exit" }); } catch {} setTimeout(() => { try { p.kill(); } catch {} }, 1500).unref?.(); }
  }

  #touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { if (!this.jobs.size && !this.downloading) { this.stop(); this.emit("unloaded"); } else this.#touch(); }, this.idleMs);
    this.idleTimer.unref?.();
  }

  #ensure({ download = false } = {}) {
    if (this.ready) return this.ready;
    if (!download && !this.downloaded) return Promise.reject(Object.assign(new Error("The natural voice isn't downloaded yet."), { code: "no-model" }));
    const proc = this.#spawn();
    this.proc = proc;
    if (!this.downloaded) this.downloading = { pct: 0, file: "", loaded: 0, total: 0 };
    this.ready = new Promise((resolve, reject) => {
      const onMsg = (m) => {
        if (proc !== this.proc || !m) return;
        if (m.type === "progress") {
          if (this.downloading && /\.onnx$/.test(m.file ?? "")) this.downloading = { pct: m.pct, file: m.file, loaded: m.loaded, total: m.total };
          this.emit("progress", this.downloading ?? m);
        } else if (m.type === "ready") { this.downloading = null; this.lastError = null; this.emit("status"); resolve(); }
        else if (m.type === "error" && m.code === "load") {
          this.lastError = m.message; this.downloading = null;
          const err = Object.assign(new Error(m.message), { code: "load" });
          this.stop(); this.emit("status"); reject(err);
        } else if (m.type === "chunk") { this.#touch(); try { this.jobs.get(m.id)?.onChunk?.(m); } catch {} }
        else if (m.type === "done") { const j = this.jobs.get(m.id); this.jobs.delete(m.id); j?.resolve({ cancelled: !!m.cancelled }); }
        else if (m.type === "error" && m.id) { const j = this.jobs.get(m.id); this.jobs.delete(m.id); j?.reject(Object.assign(new Error(m.message), { code: "speak" })); }
      };
      proc.__on(onMsg);
      proc.__exit((code) => {
        if (proc !== this.proc) return;
        const err = Object.assign(new Error(`The voice process stopped (${code}).`), { code: "load" });
        this.proc = null; this.ready = null; this.downloading = null;
        for (const [, j] of this.jobs) j.reject(err);
        this.jobs.clear();
        reject(err);
        this.emit("status");
      });
      this.#postTo(proc, { type: "load", dir: this.dir, dtype: this.dtype, threads: this.threads });
    });
    this.ready.catch(() => {});
    this.emit("status");
    return this.ready;
  }

  #spawn() {
    return (this.spawnFn ?? spawnNodeWorker)(WORKER);
  }
  #post(m) { if (this.proc) this.#postTo(this.proc, m); }
  #postTo(p, m) { p.__send(m); }
}

/** A Node child running the worker (tests, and plain Node). electron/voice.js passes a utilityProcess spawn instead. */
export function spawnNodeWorker(file) {
  const p = fork(file, [], { serialization: "advanced", stdio: ["ignore", "inherit", "inherit", "ipc"] });
  return Object.assign(p, {
    __send: (m) => { if (p.connected) p.send(m); },
    __on: (fn) => p.on("message", fn),
    __exit: (fn) => p.on("exit", fn),
  });
}

/** Electron's utilityProcess running the worker (spawn: (file) => spawnUtilityWorker(utilityProcess, file)). */
export function spawnUtilityWorker(utilityProcess, file) {
  const p = utilityProcess.fork(file, [], { serviceName: "Ghost-Prime voice", stdio: "inherit" });
  return Object.assign(p, {
    __send: (m) => p.postMessage(m),
    __on: (fn) => p.on("message", fn),
    __exit: (fn) => p.on("exit", fn),
  });
}
