// Speech-to-text, voice activity detection and the push-to-talk hook: npm run test:stt
//
//  - WAV decoding / resampling, Whisper's silence habits cleaned out
//  - the engine order (offline model → OpenAI/Gemini → a "no-engine" error) and the GP_TEST_STT fake
//  - VAD on synthetic audio: two utterances among room noise, a click discarded, silence stays silent,
//    strict mode (while Ghost-Prime talks) needs more to trigger
//  - push-to-talk: the helper's line parsing; the real helper (electron/ptt-hook.cs, compiled with
//    csc.exe) reports F24 going down and up when we press it with keybd_event (Windows only)
//  - local Whisper (base): downloads once to GP_STT_DIR (else the app's userData\models\stt), then
//    transcribes a spoken sentence (Kokoro's voice if that model is here, else test/fixtures/stt-fox.wav,
//    made with Windows' own voice) and finds the words; detects the language; idle unload
//  - the same in Electron's utilityProcess (the way the app runs it)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { decodeWav, toMono16k, toWav16, cleanText, modelStatus, megabytes } from "../electron/stt-engine.js";
import { SttService, createSpeechToText, spawnUtilityWorker } from "../electron/stt.js";
import { createVad } from "../electron/vad.js";
import { parseLine, PttHook, isPttKey, suppressedByDefault } from "../electron/ptt.js";

const HERE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(HERE), "..");
const appData = process.env.APPDATA ?? path.join(os.homedir(), ".config");
const DIR = process.env.GP_STT_DIR || path.join(appData, "Ghost-Prime Browser", "models", "stt");
const TTS_DIR = process.env.GP_TTS_DIR || path.join(appData, "Ghost-Prime Browser", "models", "tts");
const FIXTURE = path.join(ROOT, "test", "fixtures", "stt-fox.wav");

if (process.argv.includes("--electron")) electronMode();
else await nodeMode();

async function nodeMode() {
  let failed = 0;
  const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); if (!ok) failed++; };

  // ---------- WAV + text ----------
  const tone = new Float32Array(48000).map((_, i) => Math.sin(i / 10) * 0.5);
  const wav48 = toWav16(tone, 48000);
  const dec = decodeWav(wav48);
  check("WAV decodes (rate, length)", dec.sampleRate === 48000 && dec.pcm.length === 48000);
  check("resampling 48 kHz → 16 kHz", toMono16k(dec.pcm, 48000).length === 16000);
  check("Whisper's silence habits are dropped", cleanText(" [BLANK_AUDIO] ") === "" && cleanText("(music)") === "" && cleanText("Thank you.") === "" && cleanText("Open the [BLANK_AUDIO] news") === "Open the news");

  // ---------- Engine order ----------
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "gp-stt-empty-"));
  const keys = {};
  const providers = { key: (id) => keys[id] ?? null, base: () => "http://127.0.0.1:9" };
  let p = { engine: "auto", size: "base", language: "en" };
  const svc = createSpeechToText({ dir: empty, prefs: () => p, providers });
  check("no model, no key → nothing available", svc.available() === null);
  const err = await svc.transcribe(wav48).then(() => null, (e) => e);
  check("…and transcribe says how to fix it (no-engine)", err?.code === "no-engine" && /ghost:\/\/voice-input|OpenAI/.test(err.message), err?.message);
  keys.gemini = "g";
  check("a Gemini key → Gemini", svc.available() === "gemini");
  keys.openai = "o";
  check("OpenAI before Gemini", svc.available() === "openai");
  p = { ...p, engine: "local" };
  check("'offline only' never uses a key", svc.available() === null);
  svc.dispose();
  fs.rmSync(empty, { recursive: true, force: true });
  process.env.GP_TEST_STT = "fake"; process.env.GP_TEST_STT_TEXT = JSON.stringify(["one", "two"]);
  const fk = createSpeechToText({ dir: os.tmpdir(), prefs: () => ({ engine: "auto", size: "base", language: "en" }) });
  const f1 = await fk.transcribe(wav48), f2 = await fk.transcribe(wav48);
  check("GP_TEST_STT=fake answers with the canned text in turn", fk.available() === "fake" && f1.text === "one" && f2.text === "two");
  delete process.env.GP_TEST_STT; delete process.env.GP_TEST_STT_TEXT;
  check("model sizes are what the settings say", megabytes("base") > 130 && megabytes("base") < 150 && megabytes("small") > 240);

  // ---------- VAD on synthetic audio ----------
  const SR = 16000;
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
  const noise = (ms, amp = 0.003) => Float32Array.from({ length: Math.round((SR * ms) / 1000) }, () => rand() * 2 * amp);
  // "Speech": voiced harmonics with a syllable-rate envelope, plus breath noise.
  const speech = (ms, amp = 0.12) => Float32Array.from({ length: Math.round((SR * ms) / 1000) }, (_, i) => {
    const t = i / SR, env = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t);
    return amp * env * (Math.sin(2 * Math.PI * 140 * t) + 0.5 * Math.sin(2 * Math.PI * 280 * t) + 0.25 * Math.sin(2 * Math.PI * 420 * t)) / 1.75 + rand() * 0.01;
  });
  const cat = (...parts) => { const n = parts.reduce((a, x) => a + x.length, 0), out = new Float32Array(n); let o = 0; for (const x of parts) { out.set(x, o); o += x.length; } return out; };
  const run = (audio, vad = createVad({ sampleRate: SR })) => {
    const evs = [];
    for (let i = 0; i < audio.length; i += 1024) evs.push(...vad.push(audio.subarray(i, i + 1024)));
    return evs;
  };
  const evs = run(cat(noise(800), speech(1400), noise(1200), speech(900), noise(1500)));
  const cal = evs.find((e) => e.type === "calibrated"), segs = evs.filter((e) => e.type === "speech-end"), starts = evs.filter((e) => e.type === "speech-start");
  check("VAD calibrates the noise floor", cal && cal.floor > 0.0005 && cal.floor < 0.01, cal?.floor?.toFixed(5));
  check("VAD finds the two utterances", segs.length === 2 && starts.length === 2, `${segs.length} segments`);
  check("…with about the right lengths (pre-roll included)", segs.length === 2 && Math.abs(segs[0].ms - 1400) < 700 && Math.abs(segs[1].ms - 900) < 700, segs.map((s) => s.ms).join(", "));
  check("…and starts near where speech began", starts.length === 2 && Math.abs(starts[0].at - 800) < 300 && Math.abs(starts[1].at - 3400) < 300, starts.map((s) => s.at).join(", "));
  check("silence (room noise) stays silent", run(noise(6000)).filter((e) => e.type === "speech-start").length === 0);
  const click = run(cat(noise(800), speech(140, 0.3), noise(1500)));
  check("a click is never an utterance", !click.some((e) => e.type === "speech-end"));
  check("level events for the meter, 0..1", evs.filter((e) => e.type === "level").every((e) => e.level >= 0 && e.level <= 1) && evs.some((e) => e.type === "level" && e.level > 0.5));
  const strict = createVad({ sampleRate: SR });
  strict.setStrict(true);
  const quiet = run(cat(noise(800), speech(1200, 0.05), noise(1500)), strict);
  const loud = run(cat(noise(800), speech(1200, 0.05), noise(1500)));
  check("strict mode (while Ghost-Prime talks) ignores quiet sound that normal mode takes", !quiet.some((e) => e.type === "speech-start") && loud.some((e) => e.type === "speech-start"));
  const bargeIn = createVad({ sampleRate: SR }); bargeIn.setStrict(true);
  check("…but a real voice still barges in", run(cat(noise(800), speech(1200, 0.15), noise(1500)), bargeIn).some((e) => e.type === "speech-start"));

  // ---------- Push-to-talk ----------
  check("helper lines parse", parseLine("ready RControl")?.key === "RControl" && parseLine("down\r")?.type === "down" && parseLine("up")?.type === "up"
    && parseLine("combo")?.type === "combo" && parseLine("error boom")?.message === "boom" && parseLine("noise") === null);
  check("keys: Right Ctrl, mouse side buttons, Caps Lock; Caps Lock and side buttons are swallowed, Ctrl isn't",
    isPttKey("RControl") && isPttKey("XButton1") && isPttKey("CapsLock") && !isPttKey("A") && suppressedByDefault("CapsLock") && suppressedByDefault("XButton1") && !suppressedByDefault("RControl"));
  const sim = new PttHook({ root: ROOT, key: "RControl" });
  const seen = [];
  for (const t of ["down", "up", "combo"]) sim.on(t, () => seen.push(t));
  sim.simulate("down"); sim.simulate("down"); sim.simulate("combo"); sim.simulate("up"); sim.simulate("up"); sim.simulate("combo");
  check("hold state: one down, one up, combo only while held", seen.join(",") === "down,combo,up", seen.join(","));
  if (process.platform === "win32") {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "gp-ptt-bin-"));
    const hook = new PttHook({ root: ROOT, binDir: bin, key: "F24" });
    const got = [];
    const ready = new Promise((r) => { hook.once("ready", r); hook.once("fail", (e) => { got.push(`fail ${e.message}`); r(); }); });
    for (const t of ["down", "up"]) hook.on(t, () => got.push(t));
    const t0 = Date.now();
    hook.start();
    await Promise.race([ready, new Promise((r) => setTimeout(r, 30000))]);
    check("the real hook helper compiles and starts", hook.isReady, `${Date.now() - t0} ms ${got.join(" ")}`);
    if (hook.isReady) {
      // F24: a key no keyboard has, pressed for real through Windows (SendInput's older sibling).
      const ps = "Add-Type -Name K -Namespace W -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr extra);'; [W.K]::keybd_event(0x87,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 350; [W.K]::keybd_event(0x87,0,2,[UIntPtr]::Zero)";
      await new Promise((r) => { const c = spawn("powershell.exe", ["-NoProfile", "-Command", ps], { windowsHide: true }); c.on("exit", r); });
      const end = Date.now() + 4000;
      while (Date.now() < end && got.length < 2) await new Promise((r) => setTimeout(r, 50));
      check("…and reports the key going down and up", got.slice(0, 2).join(",") === "down,up", got.join(","));
    }
    hook.stop();
    await new Promise((r) => setTimeout(r, 300));
    check("…and stops", !hook.running);
    try { fs.rmSync(bin, { recursive: true, force: true }); } catch {}
  }

  // ---------- Local Whisper ----------
  const sizeName = process.env.GP_STT_SIZE || "base";
  const stt = new SttService({ dir: DIR, size: sizeName, idleMs: 1500 });
  if (!stt.downloaded) {
    console.log(`(downloading Whisper ${sizeName}, ≈${megabytes(sizeName)} MB, to ${DIR})`);
    let last = -10;
    await stt.download((pr) => { if (pr.pct >= last + 10) { last = pr.pct; process.stdout.write(`${pr.pct}% `); } }).catch((e) => console.log(`\ndownload failed: ${e.message}`));
    console.log("");
  }
  check(`the Whisper ${sizeName} model is on disk`, stt.downloaded, modelStatus(DIR, sizeName).dir);
  if (stt.downloaded) {
    let sample = null, said = "The quick brown fox jumps over the lazy dog.", from = "fixture (Windows voice)";
    const kokoro = path.join(TTS_DIR, "onnx-community", "Kokoro-82M-v1.0-ONNX", ".complete-q8");
    if (fs.existsSync(kokoro)) {
      try {
        const { TtsService } = await import("../electron/tts.js");
        const tts = new TtsService({ dir: TTS_DIR });
        said = "Please open the weather forecast for tomorrow morning.";
        sample = await tts.wav(said);
        tts.stop();
        from = "Kokoro";
      } catch (e) { console.log(`(Kokoro failed: ${e.message}; using the fixture)`); sample = null; said = "The quick brown fox jumps over the lazy dog."; }
    }
    sample ??= fs.readFileSync(FIXTURE);
    const { pcm, sampleRate } = decodeWav(sample);
    const pcm16 = toMono16k(pcm, sampleRate);
    const words = (s) => String(s).toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter((w) => w.length > 2);
    const fuzzy = (got) => { const want = words(said), have = new Set(words(got)); return want.filter((w) => have.has(w)).length / want.length; };
    const t0 = Date.now();
    const r1 = await stt.transcribe(pcm16, { language: "en" }).catch((e) => ({ text: "", error: e.message }));
    const first = Date.now() - t0;
    check(`local Whisper transcribes a spoken sentence (${from})`, fuzzy(r1.text) >= 0.8, `"${r1.text}" ${r1.error ?? ""} · first ${first} ms incl. load`);
    const t1 = Date.now();
    const r2 = await stt.transcribe(pcm16, { language: "en" });
    const warm = Date.now() - t1;
    check("…fast once loaded", warm < 6000, `${warm} ms for ${(pcm16.length / 16000).toFixed(1)} s of audio (worker: ${r2.ms} ms)`);
    const r3 = await stt.transcribe(pcm16, { language: "auto" });
    check("…detects the language when asked", r3.language === "en" && fuzzy(r3.text) >= 0.8, `${r3.language}: "${r3.text}"`);
    const r4 = await stt.transcribe(new Float32Array(16000 * 2).map(() => (Math.random() - 0.5) * 0.002), { language: "en" });
    check("…and gives nothing (not 'Thank you.') for silence", r4.text === "", JSON.stringify(r4.text));
    await new Promise((r) => setTimeout(r, 2500));
    check("the speech process unloads itself when idle", !stt.proc);

    // The same in Electron's utilityProcess.
    const electron = (await import("electron")).default;
    const outFile = path.join(os.tmpdir(), `gp-stt-electron-${process.pid}.json`);
    await new Promise((resolve) => {
      const env = { ...process.env, GP_STT_DIR: DIR, GP_STT_OUT: outFile, GP_STT_SIZE: sizeName };
      delete env.ELECTRON_RUN_AS_NODE;
      const pr = spawn(electron, [HERE, "--electron"], { env, stdio: "inherit" });
      const kill = setTimeout(() => pr.kill(), 120_000); // only our own child
      pr.on("exit", () => { clearTimeout(kill); resolve(); });
    });
    const res = (() => { try { return JSON.parse(fs.readFileSync(outFile, "utf8")); } catch { return null; } finally { fs.rmSync(outFile, { force: true }); } })();
    check("in Electron's utilityProcess too", res?.ok && /fox|dog/i.test(res.text ?? ""), JSON.stringify(res));
  }
  stt.stop();

  console.log(failed ? `\n${failed} failed` : "\nAll passed");
  process.exit(failed ? 1 : 0);
}

async function electronMode() {
  const { app, utilityProcess } = await import("electron");
  app.disableHardwareAcceleration();
  await app.whenReady();
  const stt = new SttService({ dir: DIR, size: process.env.GP_STT_SIZE || "base", spawn: (file) => spawnUtilityWorker(utilityProcess, file) });
  const r = { utility: true, ok: false };
  try {
    const { pcm, sampleRate } = decodeWav(fs.readFileSync(FIXTURE));
    const out = await stt.transcribe(toMono16k(pcm, sampleRate), { language: "en" });
    Object.assign(r, { ok: true, text: out.text, ms: out.ms });
  } catch (err) { r.error = String(err?.message ?? err); }
  stt.stop();
  fs.writeFileSync(process.env.GP_STT_OUT, JSON.stringify(r));
  setTimeout(() => app.exit(0), 300);
}
