// Offline speech-to-text: OpenAI's Whisper (MIT) as ONNX through transformers.js, on this computer.
// Plain Node, no Electron: electron/stt-worker.js runs it in a utility process, test/stt.js in a child.
//
//  - MODELS: the sizes on offer (onnx-community/whisper-{tiny,base,small}, multilingual)
//  - modelStatus(dir, size): is it on disk (and how big)
//  - downloadModel({ dir, size, onProgress, signal }): resumable (<file>.part + HTTP Range), into
//    <dir>/onnx-community/whisper-<size>/… (transformers.js's local layout), then a "complete" marker
//  - loadWhisper({ dir, size, threads }): the ASR pipeline, offline (allowRemoteModels: false)
//  - decodeWav(buf) / toMono16k(pcm, sr): any PCM/float WAV → Float32 mono at 16 kHz
//  - runWhisper(asr, pcm16k, { language }): → text ("auto" lets Whisper detect the language)

import fs from "node:fs";
import path from "node:path";
import { ensureVcRuntime } from "./tts-engine.js";

export const SAMPLE_RATE = 16000;
// Files per size. The encoder stays fp32 for base (its 8-bit version loses words noticeably); the
// decoder is 8-bit everywhere (no measurable loss, 4x smaller). Sizes in bytes, from the model repos.
export const MODELS = {
  tiny: { repo: "onnx-community/whisper-tiny", label: "Tiny (fastest, ≈75 MB)", dtype: { encoder_model: "fp32", decoder_model_merged: "q8" },
    files: { "onnx/encoder_model.onnx": 32904992, "onnx/decoder_model_merged_quantized.onnx": 30719241 } },
  base: { repo: "onnx-community/whisper-base", label: "Base (recommended, ≈140 MB)", dtype: { encoder_model: "fp32", decoder_model_merged: "q8" },
    files: { "onnx/encoder_model.onnx": 82468078, "onnx/decoder_model_merged_quantized.onnx": 53693315 } },
  small: { repo: "onnx-community/whisper-small", label: "Small (most accurate, slower, ≈250 MB)", dtype: { encoder_model: "q8", decoder_model_merged: "q8" },
    files: { "onnx/encoder_model_quantized.onnx": 92326160, "onnx/decoder_model_merged_quantized.onnx": 156750845 } },
};
export const DEFAULT_SIZE = "base";
const SIDE_FILES = { "config.json": 2300, "generation_config.json": 3900, "preprocessor_config.json": 339, "tokenizer.json": 2480466, "tokenizer_config.json": 282683 };
export const sizeOk = (s) => Object.hasOwn(MODELS, s);
export const megabytes = (size) => Math.round((Object.values(MODELS[size].files).reduce((a, b) => a + b, 0) + 2_800_000) / 1e6);

// Languages offered in the settings (Whisper knows ~100; these are the ones it's best at).
export const LANGUAGES = [["en", "English"], ["auto", "Detect automatically"], ["de", "German"], ["fr", "French"], ["es", "Spanish"], ["it", "Italian"],
  ["pt", "Portuguese"], ["nl", "Dutch"], ["pl", "Polish"], ["ru", "Russian"], ["uk", "Ukrainian"], ["tr", "Turkish"], ["ar", "Arabic"], ["hi", "Hindi"],
  ["zh", "Chinese"], ["ja", "Japanese"], ["ko", "Korean"], ["sw", "Swahili"]];
const WHISPER_NAME = { en: "english", de: "german", fr: "french", es: "spanish", it: "italian", pt: "portuguese", nl: "dutch", pl: "polish", ru: "russian",
  uk: "ukrainian", tr: "turkish", ar: "arabic", hi: "hindi", zh: "chinese", ja: "japanese", ko: "korean", sw: "swahili" };

const modelDir = (dir, size) => path.join(dir, ...MODELS[size].repo.split("/"));
const marker = (dir, size) => path.join(modelDir(dir, size), ".complete");
const filesOf = (size) => [...Object.keys(SIDE_FILES), ...Object.keys(MODELS[size].files)];

/** { downloaded, bytes, dir } for this size. "downloaded": every file is whole and the marker is there. */
export function modelStatus(dir, size = DEFAULT_SIZE) {
  if (!sizeOk(size)) size = DEFAULT_SIZE;
  const d = modelDir(dir, size);
  let bytes = 0;
  for (const f of filesOf(size)) { for (const p of [path.join(d, f), path.join(d, f) + ".part"]) { try { bytes += fs.statSync(p).size; } catch {} } }
  return { downloaded: fs.existsSync(marker(dir, size)) && filesOf(size).every((f) => fs.existsSync(path.join(d, f))), bytes, dir: d };
}

/** Deletes one size's files. */
export function deleteModel(dir, size = DEFAULT_SIZE) {
  if (sizeOk(size)) fs.rmSync(modelDir(dir, size), { recursive: true, force: true });
}

const HUB = () => process.env.GP_STT_HUB || "https://huggingface.co"; // tests may point this elsewhere

/** Downloads one size's files, resumably. onProgress({ file, loaded, total, pct }). signal: optional AbortSignal. */
export async function downloadModel({ dir, size = DEFAULT_SIZE, onProgress, signal } = {}) {
  if (!sizeOk(size)) size = DEFAULT_SIZE;
  const base = modelDir(dir, size), m = MODELS[size];
  const files = filesOf(size);
  const sizes = Object.fromEntries(files.map((f) => [f, m.files[f] ?? SIDE_FILES[f]]));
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
    if (fs.existsSync(dest) && !fs.existsSync(part)) {
      // A whole file from an earlier, unfinished download is kept; a short one is resumed.
      if (fs.statSync(dest).size === sizes[f] || !m.files[f] && fs.statSync(dest).size > 0) { got[f] = sizes[f] = fs.statSync(dest).size; report(f, true); continue; }
      fs.renameSync(dest, part);
    }
    let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    got[f] = have;
    const res = await fetch(`${HUB()}/${m.repo}/resolve/main/${f}`, { headers: have ? { range: `bytes=${have}-` } : {}, signal, redirect: "follow" });
    if (res.status !== 416) { // 416: the part is already whole
      if (!res.ok) throw new Error(`Download failed: ${f} (HTTP ${res.status})`);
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
  fs.writeFileSync(marker(dir, size), new Date().toISOString());
}

/** The ASR pipeline for one size, from dir (downloads first if needed). Needs no network once downloaded. */
export async function loadWhisper({ dir, size = DEFAULT_SIZE, threads = 0, onProgress, signal } = {}) {
  if (!sizeOk(size)) size = DEFAULT_SIZE;
  fs.mkdirSync(dir, { recursive: true });
  if (!modelStatus(dir, size).downloaded) await downloadModel({ dir, size, onProgress, signal });
  ensureVcRuntime();
  const { env, pipeline } = await import("@huggingface/transformers");
  env.localModelPath = dir.endsWith(path.sep) ? dir : dir + path.sep;
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.useFSCache = false;
  const session_options = threads > 0 ? { intraOpNumThreads: threads, interOpNumThreads: 1 } : undefined;
  return pipeline("automatic-speech-recognition", MODELS[size].repo, { dtype: MODELS[size].dtype, device: "cpu", session_options });
}

/**
 * Text from 16 kHz mono Float32 samples. language: "en", "de"… or "auto" (Whisper's own language
 * guess from the first 30 s: transformers.js would otherwise assume English). → { text, language }
 */
export async function runWhisper(asr, pcm, { language = "en" } = {}) {
  if (!pcm?.length) return { text: "", language };
  const head = pcm.length > SAMPLE_RATE * 30 ? pcm.subarray(0, SAMPLE_RATE * 30) : pcm;
  const feats = await asr.processor(head);
  let lang = WHISPER_NAME[language] ? language : null;
  if (!lang) lang = await detectLanguage(asr, feats.input_features).catch(() => "en");
  if (pcm.length > SAMPLE_RATE * 29) { // long audio: the pipeline's 30 s windows with overlap
    const out = await asr(pcm, { language: lang, task: "transcribe", chunk_length_s: 30, stride_length_s: 5 });
    return { text: cleanText(Array.isArray(out) ? out.map((o) => o.text).join(" ") : out?.text), language: lang };
  }
  const ids = await asr.model.generate({ input_features: feats.input_features, language: lang, task: "transcribe", max_new_tokens: 220 });
  return { text: cleanText(asr.tokenizer.decode(ids[0], { skip_special_tokens: true })), language: lang };
}

/** The most likely language code ("en", "de"…): one decoder step after <|startoftranscript|>. */
export async function detectLanguage(asr, inputFeatures) {
  const { Tensor } = await import("@huggingface/transformers");
  const gc = asr.model.generation_config;
  const out = await asr.model({ input_features: inputFeatures, decoder_input_ids: new Tensor("int64", [BigInt(gc.decoder_start_token_id)], [1, 1]) });
  const L = out.logits.data, V = out.logits.dims.at(-1), at = L.length - V;
  let best = null;
  for (const [tok, id] of Object.entries(gc.lang_to_id ?? {})) { const v = L[at + id]; if (!best || v > best[1]) best = [tok, v]; }
  return best ? best[0].replace(/[<|>]/g, "") : "en";
}

// Whisper's habits on silence or noise: "[BLANK_AUDIO]", "(music)", "Thank you." on its own…
const HALLUCINATION = /^(?:\s*(?:\[[^\]]*\]|\([^)]*\)|♪+|\*[^*]*\*))+\s*$|^\s*(?:thanks?(?: you)?(?: (?:for watching|so much))?|you|bye|\.+)[.!\s]*$/i;
export function cleanText(t) {
  const s = String(t ?? "").replace(/\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE)\]|\((?:music|noise|silence|applause|inaudible)\)/gi, " ").replace(/\s+/g, " ").trim();
  return HALLUCINATION.test(s) ? "" : s;
}

/** Float32 mono samples and their rate from a WAV (PCM 8/16/24/32-bit or float32, any channels). */
export function decodeWav(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input instanceof ArrayBuffer ? new Uint8Array(input) : input);
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw new Error("Not a WAV file.");
  let off = 12, fmt = null, data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4), len = buf.readUInt32LE(off + 4), body = off + 8;
    if (id === "fmt ") fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    else if (id === "data") { data = buf.subarray(body, Math.min(buf.length, body + len)); break; }
    off = body + len + (len & 1);
  }
  if (!fmt || !data) throw new Error("The WAV file has no audio.");
  const { channels, bits } = fmt, float = fmt.format === 3;
  const step = (bits / 8) * channels, n = Math.floor(data.length / step), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const o = i * step + c * (bits / 8);
      sum += float ? data.readFloatLE(o) : bits === 16 ? data.readInt16LE(o) / 32768 : bits === 8 ? (data[o] - 128) / 128
        : bits === 24 ? data.readIntLE(o, 3) / 8388608 : data.readInt32LE(o) / 2147483648;
    }
    out[i] = sum / channels;
  }
  return { pcm: out, sampleRate: fmt.rate };
}

/** Linear resampling to 16 kHz (fine for speech). */
export function toMono16k(pcm, sr) {
  if (!sr || sr === SAMPLE_RATE) return pcm;
  const ratio = sr / SAMPLE_RATE, n = Math.floor(pcm.length / ratio), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * ratio, j = Math.floor(x), f = x - j;
    out[i] = pcm[j] * (1 - f) + (pcm[j + 1] ?? pcm[j]) * f;
  }
  return out;
}

/** 16-bit mono WAV from Float32 samples. */
export function toWav16(pcm, sampleRate = SAMPLE_RATE) {
  const n = pcm.length, buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, pcm[i])); buf.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), 44 + i * 2); }
  return buf;
}
