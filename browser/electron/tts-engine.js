// The natural voice's engine: Kokoro-82M (Apache-2.0) through kokoro-js (ONNX via transformers.js).
// Plain Node, no Electron: electron/tts-worker.js runs it in a utility process, test/tts.js in a child.
//
//  - splitSentences(text): [{ text, start }] pieces; the first one short, so speech starts fast
//  - modelStatus(dir, dtype): is the model on disk (and how big)
//  - loadKokoro({ dir, dtype, onProgress }): downloads on first use into dir (transformers.js cache
//    layout: <dir>/onnx-community/Kokoro-82M-v1.0-ONNX/...), then loads it
//  - toWav(pcm, sampleRate): 16-bit mono WAV bytes

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
export const SAMPLE_RATE = 24000;
// Model files per dtype (sizes from the model card). q8 is the default: ~92 MB, near fp32 quality.
// fp32 is ~3.5x bigger but ~1.6x faster on CPU (q8's integer convolutions are slow in onnxruntime);
// fp16 isn't offered: on CPU it's both bigger and slower than q8.
export const DTYPES = {
  q8: { file: "onnx/model_quantized.onnx", mb: 92, label: "Standard (8-bit, ≈90 MB)" },
  fp32: { file: "onnx/model.onnx", mb: 326, label: "Faster on most PCs (32-bit, ≈330 MB)" },
};
const SIDE_FILES = ["config.json", "tokenizer.json", "tokenizer_config.json"];

// kokoro-js's English voices (its voices/*.bin ship inside the npm package; Apache-2.0 like the model).
// Grades are the model card's overall grades.
export const VOICES = [
  ["af_heart", "Heart", "American", "female", "A"], ["af_bella", "Bella", "American", "female", "A-"], ["af_nicole", "Nicole", "American", "female", "B-"],
  ["af_aoede", "Aoede", "American", "female", "C+"], ["af_kore", "Kore", "American", "female", "C+"], ["af_sarah", "Sarah", "American", "female", "C+"],
  ["af_alloy", "Alloy", "American", "female", "C"], ["af_nova", "Nova", "American", "female", "C"], ["af_sky", "Sky", "American", "female", "C-"],
  ["af_jessica", "Jessica", "American", "female", "D"], ["af_river", "River", "American", "female", "D"],
  ["am_michael", "Michael", "American", "male", "C+"], ["am_fenrir", "Fenrir", "American", "male", "C+"], ["am_puck", "Puck", "American", "male", "C+"],
  ["am_echo", "Echo", "American", "male", "D"], ["am_eric", "Eric", "American", "male", "D"], ["am_liam", "Liam", "American", "male", "D"],
  ["am_onyx", "Onyx", "American", "male", "D"], ["am_santa", "Santa", "American", "male", "D-"], ["am_adam", "Adam", "American", "male", "F+"],
  ["bf_emma", "Emma", "British", "female", "B-"], ["bf_isabella", "Isabella", "British", "female", "C"], ["bf_alice", "Alice", "British", "female", "D"],
  ["bf_lily", "Lily", "British", "female", "D"], ["bm_george", "George", "British", "male", "C"], ["bm_fable", "Fable", "British", "male", "C"],
  ["bm_lewis", "Lewis", "British", "male", "D+"], ["bm_daniel", "Daniel", "British", "male", "D"],
].map(([id, name, accent, gender, grade]) => ({ id, name, accent, gender, grade, label: `${name} · ${accent} ${gender}` }));
export const DEFAULT_VOICE = "af_heart";
export const isVoice = (id) => VOICES.some((v) => v.id === id);

const modelDir = (dir) => path.join(dir, ...MODEL_ID.split("/"));
const marker = (dir, dtype) => path.join(modelDir(dir), `.complete-${dtype}`);

/** { downloaded, bytes, files } for this dtype. "downloaded" means a load finished (a marker file). */
export function modelStatus(dir, dtype = "q8") {
  const d = modelDir(dir);
  let bytes = 0;
  const files = [DTYPES[dtype]?.file, ...SIDE_FILES].filter(Boolean);
  for (const f of files) { try { bytes += fs.statSync(path.join(d, f)).size; } catch {} }
  let all = 0;
  try { for (const f of walk(d)) all += fs.statSync(f).size; } catch {}
  return { downloaded: fs.existsSync(marker(dir, dtype)) && files.every((f) => fs.existsSync(path.join(d, f))), bytes, allBytes: all, dir: d };
}
function* walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) yield* walk(p); else yield p;
  }
}

/** Deletes every downloaded model file. */
export function deleteModel(dir) {
  fs.rmSync(modelDir(dir), { recursive: true, force: true });
}

/**
 * Windows: onnxruntime-node needs the Visual C++ 2015-2022 runtime (MSVCP140_1.dll, VCRUNTIME140_1.dll
 * and a current MSVCP140.dll). PCs without the redistributable (or with only the 2015 one in System32)
 * fail with "The specified module could not be found". We ship the x64 runtime DLLs in
 * electron/vendor/vcruntime-x64 (app-local deployment, allowed by the VC++ redistributable licence)
 * and copy them beside onnxruntime_binding.node, which Windows searches first. Returns what it did.
 */
export function ensureVcRuntime() {
  if (process.platform !== "win32" || process.arch !== "x64") return "n/a";
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "vendor", "vcruntime-x64");
  let bin;
  try { bin = path.join(path.dirname(createRequire(import.meta.url).resolve("onnxruntime-node/package.json")), "bin", "napi-v3", "win32", "x64"); } catch { return "no onnxruntime-node"; }
  if (!fs.existsSync(src) || !fs.existsSync(bin)) return "skipped";
  let copied = 0;
  for (const f of fs.readdirSync(src)) {
    if (!/\.dll$/i.test(f)) continue;
    const to = path.join(bin, f);
    try { if (!fs.existsSync(to) || fs.statSync(to).size !== fs.statSync(path.join(src, f)).size) { fs.copyFileSync(path.join(src, f), to); copied++; } } catch {}
  }
  return copied ? `copied ${copied}` : "ok";
}

const HUB = process.env.GP_TTS_HUB || "https://huggingface.co"; // tests may point this elsewhere

/**
 * Downloads the model's files into dir, resumably: each file goes to <file>.part with HTTP Range and
 * is renamed when whole; then the "complete" marker is written. onProgress({ file, loaded, total, pct })
 * with pct across all files. signal: an optional AbortSignal.
 */
export async function downloadModel({ dir, dtype = "q8", onProgress, signal } = {}) {
  if (!DTYPES[dtype]) dtype = "q8";
  const base = modelDir(dir);
  const files = [...SIDE_FILES, DTYPES[dtype].file];
  const sizes = Object.fromEntries(files.map((f) => [f, f === DTYPES[dtype].file ? DTYPES[dtype].mb * 1_000_000 : 50_000])); // until the server says
  const got = Object.fromEntries(files.map((f) => [f, 0]));
  let lastSent = 0;
  const report = (file, force) => {
    const now = Date.now();
    if (!force && now - lastSent < 250) return;
    lastSent = now;
    const total = files.reduce((a, f) => a + sizes[f], 0), loaded = files.reduce((a, f) => a + Math.min(got[f], sizes[f]), 0);
    onProgress?.({ file, loaded, total, pct: Math.min(100, Math.floor((loaded / total) * 100)) });
  };
  for (const f of files) {
    const dest = path.join(base, ...f.split("/")), part = dest + ".part";
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    // A file left by an unfinished download (no marker) is resumed rather than trusted.
    if (fs.existsSync(dest) && !fs.existsSync(part)) fs.renameSync(dest, part);
    let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    const res = await fetch(HUB + "/" + MODEL_ID + "/resolve/main/" + f, { headers: have ? { range: "bytes=" + have + "-" } : {}, signal, redirect: "follow" });
    if (res.status !== 416) { // 416: the part is already whole
      if (!res.ok) throw new Error("Download failed: " + f + " (HTTP " + res.status + ")");
      if (res.status !== 206) have = 0; // the server sent the whole file
      const len = Number(res.headers.get("content-length")) || 0;
      if (len) sizes[f] = have + len;
      got[f] = have;
      const out = fs.createWriteStream(part, { flags: have ? "a" : "w" });
      try {
        for await (const chunk of res.body) {
          if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
          got[f] += chunk.length;
          report(f);
        }
      } finally { await new Promise((r) => out.end(r)); }
    }
    got[f] = sizes[f] = fs.statSync(part).size;
    fs.renameSync(part, dest);
    report(f, true);
  }
  fs.writeFileSync(marker(dir, dtype), new Date().toISOString());
}

/**
 * Loads Kokoro from dir, downloading it first if needed (onProgress as for downloadModel).
 * Once downloaded, loading needs no network at all.
 */
export async function loadKokoro({ dir, dtype = "q8", onProgress, signal, threads = 0 } = {}) {
  if (!DTYPES[dtype]) dtype = "q8";
  fs.mkdirSync(dir, { recursive: true });
  if (!modelStatus(dir, dtype).downloaded) await downloadModel({ dir, dtype, onProgress, signal });
  ensureVcRuntime();
  const { env, StyleTextToSpeech2Model, AutoTokenizer } = await import("@huggingface/transformers");
  env.localModelPath = dir.endsWith(path.sep) ? dir : dir + path.sep;
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.useFSCache = false;
  const { KokoroTTS } = await import("kokoro-js");
  // KokoroTTS.from_pretrained, plus session options (thread count) it doesn't pass through.
  const session_options = threads > 0 ? { intraOpNumThreads: threads, interOpNumThreads: 1 } : undefined;
  const model = await StyleTextToSpeech2Model.from_pretrained(MODEL_ID, { dtype, device: "cpu", session_options });
  const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID);
  return new KokoroTTS(model, tokenizer);
}

/**
 * Splits text into pieces to synthesise one at a time, each { text, start } (start: its offset in
 * text). Sentences, with long ones broken at commas or spaces; the first piece is kept short so the
 * first audio arrives quickly.
 */
export function splitSentences(text, { first = 70, max = 220 } = {}) {
  const src = String(text ?? "");
  const out = [];
  const re = /[^.!?…\n]+(?:[.!?…]+["'”’)\]]*|\n+|$)|[.!?…\n]+/g;
  let m;
  while ((m = re.exec(src))) {
    if (!m[0]) { re.lastIndex++; continue; }
    push(m[0], m.index);
  }
  function push(s, at) {
    const lead = s.length - s.trimStart().length;
    const t = s.trim();
    if (!t || !/[\p{L}\p{N}]/u.test(t)) return;
    const limit = out.length ? max : first;
    if (t.length <= limit) {
      // A fragment like "Dr." or "OK." joins the next piece instead of being said on its own.
      const prev = out[out.length - 1], end = at + lead + t.length;
      // (The first piece stays short unless it's tiny: it's what makes speech start quickly.)
      if (prev && prev.text.length < (out.length === 1 ? 5 : 14) && end - prev.start <= (out.length === 1 ? first : max)) prev.text = src.slice(prev.start, end);
      else out.push({ text: t, start: at + lead });
      return;
    }
    // Break at the last comma/semicolon/dash before the limit (not too early), else the last space.
    const head = t.slice(0, limit);
    let cut = -1;
    for (const mm of head.matchAll(/[,;:—–]\s/g)) if (mm.index > 25) cut = mm.index + 1;
    if (cut < 0) cut = head.lastIndexOf(" ");
    if (cut < 15) cut = limit;
    out.push({ text: t.slice(0, cut).trim(), start: at + lead });
    push(t.slice(cut), at + lead + cut);
  }
  return out;
}

/** 16-bit PCM mono WAV from Float32 samples. */
export function toWav(pcm, sampleRate = SAMPLE_RATE) {
  const n = pcm.length, buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, pcm[i])); buf.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), 44 + i * 2); }
  return buf;
}
