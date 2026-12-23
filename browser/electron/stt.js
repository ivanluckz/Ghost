// Speech-to-text for every feature that listens (push-to-talk, conversation mode, Show me, Watch-along).
//
//   const stt = createSpeechToText({ dir, prefs, providers, spawn?, gaming? })
//   await stt.transcribe(wav | { pcm, sampleRate }, { language?, previous?, purpose? }) → { text, engine, language, ms }
//   stt.available() → "local" | "openai" | "gemini" | "azure" | "fake" | null      (what transcribe would use now)
//   stt.local: SttService (status(), downloaded, download(onProgress), deleteModel(), warm(), stop())
//
// Engine order (settings.stt.engine):
//   "auto" (default)  local Whisper once it's downloaded, else OpenAI / Gemini / Azure Speech if a key is set up
//   "local"           only the local model
//   "cloud"           OpenAI / Gemini / Azure Speech when a key is set up, else the local model
//   "azure"           Azure Speech, in the region settings.stt.azureRegion
// Azure Speech can't detect the language, so one has to be picked. The local model steps in for it when it's downloaded
// and Azure can't be reached, the month's free amount is used up, or the language is "auto".
// Neither → an error with code "no-engine" (callers say how to fix it, or offer the download).
//
// The local model (Whisper base/small/tiny, electron/stt-engine.js) runs in its own process, an
// Electron utilityProcess in the app (electron/stt-worker.js), started on the first transcription
// and stopped after idleMs unused (3 min; 20 s in gaming mode).
//
// Tests: GP_TEST_STT=fake answers with canned text (GP_TEST_STT_TEXT: a string, or a JSON list taken
// in turn) without any model; setFake(list) replaces the list. Only when that variable is set.

import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fork } from "node:child_process";
import { MODELS, DEFAULT_SIZE, sizeOk, modelStatus, downloadModel, deleteModel, decodeWav, toMono16k, toWav16, SAMPLE_RATE } from "./stt-engine.js";
import { azureHear } from "../src/azure-speech.js";

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), "stt-worker.js");
let seq = 0;

export class SttService extends EventEmitter {
  constructor({ dir, size = DEFAULT_SIZE, idleMs = 3 * 60_000, spawn = null, threads = 0 } = {}) {
    super();
    this.dir = dir;
    this.size = sizeOk(size) ? size : DEFAULT_SIZE;
    this.idleMs = idleMs;
    // About a third of the logical CPUs, as for the voice (hybrid CPUs are slower on every core).
    this.threads = threads || Math.max(2, Math.min(8, Math.floor((os.availableParallelism?.() ?? os.cpus().length) / 3)));
    this.spawnFn = spawn;
    this.proc = null;
    this.ready = null;
    this.jobs = new Map();
    this.downloading = null; // { pct, loaded, total } while a download runs
    this.dl = null; // its promise
    this.dlAbort = null;
    this.idleTimer = null;
    this.lastError = null;
  }

  status() {
    const s = modelStatus(this.dir, this.size);
    return { engine: "whisper", model: `Whisper ${this.size}`, size: this.size, downloaded: s.downloaded, bytes: s.bytes, dir: s.dir,
      downloading: this.downloading ? { ...this.downloading } : null, running: !!this.proc, error: this.lastError };
  }
  get downloaded() { return modelStatus(this.dir, this.size).downloaded; }

  /** Downloads the model (resumable; a second call joins the first). onProgress({ pct, loaded, total }). */
  download(onProgress) {
    if (onProgress) this.on("progress", onProgress);
    const off = () => { if (onProgress) this.off("progress", onProgress); };
    if (this.downloaded) { off(); return Promise.resolve(this.status()); }
    if (!this.dl) {
      this.downloading = { pct: 0, loaded: 0, total: 0 };
      this.lastError = null;
      this.dlAbort = new AbortController();
      this.emit("status");
      this.dl = downloadModel({ dir: this.dir, size: this.size, signal: this.dlAbort.signal,
        onProgress: (p) => { this.downloading = { pct: p.pct, loaded: p.loaded, total: p.total }; this.emit("progress", this.downloading); } })
        .then(() => { this.downloading = null; this.emit("status"); return this.status(); },
          (err) => { this.downloading = null; this.lastError = this.dlAbort?.signal.aborted ? null : String(err?.message ?? err).slice(0, 300); this.emit("status"); throw err; })
        .finally(() => { this.dl = null; this.dlAbort = null; });
    }
    return this.dl.finally(off);
  }
  cancelDownload() { this.dlAbort?.abort(); }

  deleteModel() { this.cancelDownload(); this.stop(); deleteModel(this.dir, this.size); this.emit("status"); }

  /** Starts the process and loads the model ahead of a transcription that's coming. */
  warm() { if (!this.downloaded) return false; this.#touch(); this.#ensure().catch(() => {}); return true; }

  /** 16 kHz mono Float32 → { text, language, ms }. Rejects { code: "no-model" | "load" | "transcribe" }. */
  transcribe(pcm, { language = "en" } = {}) {
    if (!this.downloaded) return Promise.reject(Object.assign(new Error("The speech model isn't downloaded yet."), { code: "no-model" }));
    const id = `t${++seq}`;
    this.#touch();
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject });
      this.#ensure().then(() => this.#post({ type: "transcribe", id, pcm, language }), (err) => { this.jobs.delete(id); reject(err); });
    }).finally(() => this.#touch());
  }

  stop() {
    clearTimeout(this.idleTimer);
    const p = this.proc;
    this.proc = null; this.ready = null;
    const err = Object.assign(new Error("Speech-to-text stopped."), { code: "load" });
    for (const [, j] of this.jobs) j.reject(err);
    this.jobs.clear();
    if (p) { try { p.__send({ type: "exit" }); } catch {} setTimeout(() => { try { p.kill(); } catch {} }, 1500).unref?.(); }
  }

  #touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { if (!this.jobs.size) { if (this.proc) { this.stop(); this.emit("unloaded"); } } else this.#touch(); }, this.idleMs);
    this.idleTimer.unref?.();
  }

  #ensure() {
    if (this.ready) return this.ready;
    const proc = (this.spawnFn ?? spawnNodeWorker)(WORKER);
    this.proc = proc;
    this.ready = new Promise((resolve, reject) => {
      proc.__on((m) => {
        if (proc !== this.proc || !m) return;
        if (m.type === "ready") { this.lastError = null; this.emit("status"); resolve(); }
        else if (m.type === "error" && m.code === "load") { this.lastError = m.message; const e = Object.assign(new Error(m.message), { code: "load" }); this.stop(); this.emit("status"); reject(e); }
        else if (m.type === "text") { const j = this.jobs.get(m.id); this.jobs.delete(m.id); j?.resolve({ text: m.text, language: m.language, ms: m.ms }); }
        else if (m.type === "error" && m.id) { const j = this.jobs.get(m.id); this.jobs.delete(m.id); j?.reject(Object.assign(new Error(m.message), { code: "transcribe" })); }
      });
      proc.__exit((code) => {
        if (proc !== this.proc) return;
        const e = Object.assign(new Error(`The speech-to-text process stopped (${code}).`), { code: "load" });
        this.proc = null; this.ready = null;
        for (const [, j] of this.jobs) j.reject(e);
        this.jobs.clear();
        reject(e);
        this.emit("status");
      });
      proc.__send({ type: "load", dir: this.dir, size: this.size, threads: this.threads });
    });
    this.ready.catch(() => {});
    return this.ready;
  }
  #post(m) { this.proc?.__send(m); }
}

export function spawnNodeWorker(file) {
  const p = fork(file, [], { serialization: "advanced", stdio: ["ignore", "inherit", "inherit", "ipc"] });
  return Object.assign(p, { __send: (m) => { if (p.connected) p.send(m); }, __on: (fn) => p.on("message", fn), __exit: (fn) => p.on("exit", fn) });
}
export function spawnUtilityWorker(utilityProcess, file) {
  const p = utilityProcess.fork(file, [], { serviceName: "Ghost-Prime speech-to-text", stdio: "inherit" });
  return Object.assign(p, { __send: (m) => p.postMessage(m), __on: (fn) => p.on("message", fn), __exit: (fn) => p.on("exit", fn) });
}

export const STT_DEFAULTS = { engine: "auto", size: DEFAULT_SIZE, language: "en", autoDownload: true, azureRegion: "" };

/**
 * The shared service: engine choice, local Whisper, cloud fallback, the test fake.
 * prefs(): settings.stt merged with STT_DEFAULTS. providers: AiProviders (key(id), base(id)).
 */
export function createSpeechToText({ dir, prefs, providers = null, spawn = null, gaming = null }) {
  const fake = process.env.GP_TEST_STT === "fake";
  let fakeList = (() => { const t = process.env.GP_TEST_STT_TEXT ?? "What time is it in Tokyo?"; try { const j = JSON.parse(t); return Array.isArray(j) ? j.map(String) : [String(j)]; } catch { return [t]; } })();
  let fakeAt = 0;
  const emitter = new EventEmitter();
  const idle = () => (gaming?.isOn ? 20_000 : 3 * 60_000);
  let local = make(prefs().size);
  function make(size) {
    const s = new SttService({ dir, size, idleMs: idle(), spawn });
    s.on("status", () => emitter.emit("status"));
    s.on("progress", (p) => emitter.emit("progress", p));
    return s;
  }
  gaming?.on?.("change", () => { local.idleMs = idle(); if (gaming.isOn && !local.jobs.size) local.stop(); });

  const azureReady = () => !!(prefs().azureRegion && providers?.key?.("azure-speech"));
  const cloudId = () => (providers?.key?.("openai") ? "openai" : providers?.key?.("gemini") ? "gemini" : azureReady() ? "azure" : null);
  function available() {
    if (fake) return "fake";
    const p = prefs(), cloud = cloudId();
    if (p.engine === "azure" && azureReady()) return "azure";
    if (p.engine === "cloud" && cloud) return cloud;
    if (local.downloaded) return "local";
    if (p.engine !== "local" && cloud) return cloud;
    return null;
  }

  async function transcribe(input, { language, previous = "", purpose = "question" } = {}) {
    const t0 = Date.now();
    const engine = available();
    const lang = language ?? prefs().language;
    if (engine === "fake") {
      const text = fakeList[fakeAt % fakeList.length] ?? ""; fakeAt++;
      return { text, engine, language: lang === "auto" ? "en" : lang, ms: Date.now() - t0 };
    }
    if (!engine) {
      throw Object.assign(new Error(local.downloading ? `The speech model is still downloading (${local.downloading.pct}%).`
        : "Speech-to-text needs the offline speech model (ghost://voice-input) or an OpenAI, Gemini or Azure Speech key."), { code: "no-engine" });
    }
    let pcm, sampleRate;
    if (input?.pcm) ({ pcm, sampleRate = SAMPLE_RATE } = input);
    else ({ pcm, sampleRate } = decodeWav(input));
    pcm = toMono16k(pcm instanceof Float32Array ? pcm : Float32Array.from(pcm), sampleRate);
    const offline = async () => {
      const r = await local.transcribe(pcm, { language: lang });
      return { text: r.text, engine: "local", language: r.language, ms: Date.now() - t0 };
    };
    if (engine === "local") return offline();
    if (engine === "azure") {
      try { return { text: await azure(toWav16(pcm), lang), engine, language: lang, ms: Date.now() - t0 }; } catch (err) {
        const late = err.name === "TimeoutError";
        if (local.downloaded && (late || lang === "auto" || ["network", "busy"].includes(err.kind))) return offline();
        throw late ? new Error("Azure Speech didn't answer in time. Try again.") : err;
      }
    }
    const text = await cloudTranscribe(providers, engine, toWav16(pcm), { language: lang, previous, purpose });
    return { text, engine, language: lang, ms: Date.now() - t0 };
  }

  let azureTurn = Promise.resolve(); // its free tier takes one request at a time, and two features may be listening
  function azure(wav, language) {
    const mine = azureTurn.then(() => azureHear({ region: prefs().azureRegion, key: providers.key("azure-speech"), wav, language }));
    azureTurn = mine.catch(() => {});
    return mine;
  }

  function setPrefsChanged(before, after) {
    if (before.size !== after.size) { local.cancelDownload(); local.stop(); local = make(after.size); emitter.emit("status"); }
  }

  return Object.assign(emitter, {
    get local() { return local; },
    available, transcribe, setPrefsChanged, cloudId, azureReady,
    setFake: (list) => { if (fake) { fakeList = (Array.isArray(list) ? list : [list]).map(String); fakeAt = 0; } },
    get fake() { return fake; },
    dispose: () => { local.cancelDownload(); local.stop(); },
  });
}

/** OpenAI (gpt-4o-mini-transcribe) or Gemini (gemini-2.5-flash), as Show me and meeting notes do. */
export async function cloudTranscribe(providers, id, wav, { language = "en", previous = "", purpose = "question" } = {}) {
  if (id === "openai") {
    const form = new FormData();
    form.append("file", new Blob([wav], { type: "audio/wav" }), "speech.wav");
    form.append("model", "gpt-4o-mini-transcribe");
    form.append("response_format", "json");
    if (language && language !== "auto") form.append("language", language);
    if (previous) form.append("prompt", previous.slice(-400));
    const r = await fetch(`${providers.base("openai").replace(/\/+$/, "")}/audio/transcriptions`, { method: "POST", body: form,
      headers: { authorization: `Bearer ${providers.key("openai")}` }, signal: AbortSignal.timeout(60000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j?.error?.message ?? `OpenAI answered ${r.status}`);
    return String(j.text ?? "").trim();
  }
  const r = await fetch(`${providers.base("gemini").replace(/\/+$/, "")}/v1beta/models/gemini-2.5-flash:generateContent`, {
    method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": providers.key("gemini") }, signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ contents: [{ role: "user", parts: [
      { text: `Transcribe this spoken ${purpose} word for word. Reply with only the words, nothing else. If nobody speaks, reply with nothing.${previous ? `\nIt continues from: "${previous.slice(-300)}"` : ""}` },
      { inline_data: { mime_type: "audio/wav", data: Buffer.from(wav).toString("base64") } }] }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message ?? `Gemini answered ${r.status}`);
  return (j.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? "").join("").trim();
}

export { MODELS };
