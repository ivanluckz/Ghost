// The natural voice (electron/tts.js, tts-worker.js, tts-engine.js): npm run test:tts
//
//  - without the model, speak() fails fast with "no-model" (the Windows-voice fallback path)
//  - the model downloads once (to GP_TTS_DIR, else the app's real userData\models\tts) and loads offline
//  - a short sentence → a non-empty 24 kHz WAV of plausible length (saved to %TEMP% to listen to)
//  - sentence streaming: the first chunk arrives well before the whole text is done
//  - cancel() stops the rest; the idle process unloads itself
//  - the same in Electron's utilityProcess (the way the app runs it)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { TtsService, spawnUtilityWorker } from "../electron/tts.js";
import { splitSentences, modelStatus } from "../electron/tts-engine.js";

const HERE = fileURLToPath(import.meta.url);
const appData = process.env.APPDATA ?? path.join(os.homedir(), ".config");
const DIR = process.env.GP_TTS_DIR || path.join(appData, "Ghost-Prime Browser", "models", "tts");

if (process.argv.includes("--electron")) electronMode(); // not awaited: Electron emits "ready" only after the ESM main's top level finishes
else await nodeMode();

async function nodeMode() {
  let failed = 0;
  const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); if (!ok) failed++; };

  // Fallback: no model → "no-model" at once, nothing started.
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "gp-tts-empty-"));
  const none = new TtsService({ dir: empty });
  const t0 = Date.now();
  const err = await none.speak("Hello there.").done.then(() => null, (e) => e);
  check("without the model, speak fails fast with no-model", err?.code === "no-model" && Date.now() - t0 < 500, `${err?.code}, ${Date.now() - t0} ms`);
  check("…and no voice process was started", !none.proc);
  fs.rmSync(empty, { recursive: true, force: true });

  check("splitter: the first piece is short, offsets match", (() => {
    const t = "When you click the big red button in the corner of the toolbar, a menu opens. It has every setting. Pick one!";
    const parts = splitSentences(t);
    return parts.length >= 3 && parts[0].text.length <= 70 && parts.every((p) => t.slice(p.start, p.start + p.text.length) === p.text);
  })());

  // The model: download once if needed.
  const tts = new TtsService({ dir: DIR, idleMs: 60_000 });
  if (!tts.downloaded) {
    console.log(`Downloading Kokoro-82M (q8, ≈92 MB) to ${DIR}…`);
    let last = -1;
    await tts.download((p) => { if (p.pct !== last && p.pct % 10 === 0) { last = p.pct; console.log(`  ${p.pct}%`); } });
  }
  check("the model is on disk", tts.downloaded, modelStatus(DIR).dir);

  // A short sentence → WAV.
  const t1 = Date.now();
  const wav = await tts.wav("Hello! This is Ghost-Prime's natural voice.", { voice: "af_heart" });
  const sr = wav.readUInt32LE(24), secs = (wav.length - 44) / 2 / sr;
  check("a short sentence makes a non-empty WAV", wav.toString("ascii", 0, 4) === "RIFF" && wav.toString("ascii", 8, 12) === "WAVE" && wav.length > 44 + 2 * sr * 0.5, `${wav.length} bytes`);
  check("…with a plausible duration", sr === 24000 && secs > 1 && secs < 6, `${secs.toFixed(2)} s at ${sr} Hz, made in ${Date.now() - t1} ms incl. load`);
  let peak = 0;
  for (let i = 44; i < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
  check("…that isn't silence", peak > 2000, `peak ${peak}`);
  const sample = path.join(os.tmpdir(), "ghost-prime-voice-sample.wav");
  fs.writeFileSync(sample, await tts.wav("Hi, I'm Ghost-Prime. This is my new natural voice. It runs entirely on your computer, so nothing you hear is sent anywhere.", { voice: "af_heart" }));
  console.log(`  sample: ${sample}`);

  // Streaming: the first sentence is ready long before the last.
  const text = "Here's the first sentence. Then a second one follows it. And finally a third sentence ends the answer.";
  const times = [];
  const s0 = Date.now();
  const h = tts.speak(text, { onChunk: (c) => times.push({ i: c.i, n: c.n, at: Date.now() - s0, secs: c.pcm.length / c.sr }) });
  await h.done;
  const total = Date.now() - s0;
  check("streaming sends one chunk per sentence", times.length === splitSentences(text).length && times.every((t, i) => t.i === i), `${times.length} chunks`);
  check("the first chunk arrives before the whole text is done", times.length > 1 && times[0].at < total * 0.7, `first after ${times[0]?.at} ms of ${total} ms`);

  // Cancel: stop after the first chunk.
  const long = "One. This is sentence two of the long text. This is sentence three of it. This is sentence four. And here is the fifth.";
  let got = 0, h2 = null;
  h2 = tts.speak(long, { onChunk: () => { got++; if (got === 1) h2.cancel(); } });
  const r2 = await h2.done;
  check("cancel stops the rest", r2.cancelled === true && got < splitSentences(long).length, `${got} of ${splitSentences(long).length} chunks`);
  const r3 = await tts.speak("Still works after a cancel.").done.then(() => true, () => false);
  check("…and the next speak still works", r3);
  tts.stop();

  // Idle unload.
  const idle = new TtsService({ dir: DIR, idleMs: 1200 });
  await idle.speak("Quick.").done;
  const up = !!idle.proc;
  await new Promise((r) => setTimeout(r, 2500));
  check("the voice process unloads itself when idle", up && !idle.proc);

  // The same in Electron's utilityProcess.
  const electron = (await import("electron")).default;
  const outFile = path.join(os.tmpdir(), `gp-tts-electron-${process.pid}.json`);
  await new Promise((resolve) => {
    const env = { ...process.env, GP_TTS_DIR: DIR, GP_TTS_OUT: outFile };
    delete env.ELECTRON_RUN_AS_NODE;
    const p = spawn(electron, [HERE, "--electron"], { env, stdio: "inherit" });
    const kill = setTimeout(() => p.kill(), 120_000); // only our own child
    p.on("exit", () => { clearTimeout(kill); resolve(); });
  });
  const res = (() => { try { return JSON.parse(fs.readFileSync(outFile, "utf8")); } catch { return null; } finally { fs.rmSync(outFile, { force: true }); } })();
  check("in Electron's utilityProcess: speech arrives as Float32 PCM", res?.ok && res.chunks > 0 && res.float32 && res.secs > 0.5, JSON.stringify(res));

  console.log(failed ? `\n${failed} failed` : "\nAll passed");
  process.exit(failed ? 1 : 0);
}

async function electronMode() {
  const { app, utilityProcess } = await import("electron");
  app.disableHardwareAcceleration();
  await app.whenReady();
  const tts = new TtsService({ dir: DIR, spawn: (file) => spawnUtilityWorker(utilityProcess, file) });
  const r = { utility: true, ok: false, chunks: 0, secs: 0, float32: false };
  try {
    await tts.speak("Hello from the utility process.", { onChunk: (c) => { r.chunks++; r.secs += c.pcm.length / c.sr; r.float32 = c.pcm instanceof Float32Array; } }).done;
    r.ok = true;
  } catch (err) { r.error = String(err?.message ?? err); }
  tts.stop();
  fs.writeFileSync(process.env.GP_TTS_OUT, JSON.stringify(r)); // electron.exe's stdout doesn't reliably reach a pipe on Windows
  setTimeout(() => app.exit(0), 300);
}
