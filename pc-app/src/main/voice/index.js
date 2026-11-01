import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { withModelLadder, TEXT_MODELS, TTS_MODELS } from '../gemini-ladder.js'

// Voice I/O. Two backends, chosen at call time:
//   gemini (default when GEMINI_API_KEY is set) — Google's natural neural voices over the REST
//           API. STT: send the recorded WAV to Gemini for transcription. TTS: Gemini speech
//           generation → raw PCM → aplay. Free on the AI Studio tier (rate-limited).
//   local  — fully offline: arecord → Whisper (Transformers.js), and Piper/espeak-ng → aplay.
// Capture (arecord) and playback (aplay) are shared; only the brains differ. Any Gemini error
// (no key, network, quota) falls back to the local path so voice never hard-fails.
const APP_ROOT = app.getAppPath()
const REC_PATH = join(tmpdir(), 'ghost-voice-rec.wav')
const TRANSCRIBE_SCRIPT = join(APP_ROOT, 'scripts', 'voice-transcribe.mjs')

const PIPER_DIR = join(APP_ROOT, 'vendor', 'piper')
const PIPER_BIN = join(PIPER_DIR, 'piper')
const PIPER_VOICE = join(PIPER_DIR, 'voices', 'en_US-amy-medium.onnx')
const ESPEAK_DATA = join(PIPER_DIR, 'espeak-ng-data')

// --- Gemini voice config (read at call time so dotenv has loaded) --------
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta'
const geminiKey = () => process.env.GEMINI_API_KEY || ''
const sttModel = () => process.env.GEMINI_STT_MODEL || 'gemini-2.5-flash'
const ttsModel = () => process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts'
const ttsVoice = () => process.env.GEMINI_TTS_VOICE || 'Kore'
// 'gemini' | 'local'. Default to gemini when a key is present, otherwise the offline path.
const voiceProvider = () => process.env.GHOST_VOICE_PROVIDER || (geminiKey() ? 'gemini' : 'local')
const useGemini = () => voiceProvider() === 'gemini' && !!geminiKey()

let recProc = null
let recErr = '' // arecord's stderr for the current take — surfaced if nothing was captured
let speakProcs = []
let speakSeq = 0 // bumped to cancel an in-flight Gemini TTS fetch when stopped/superseded

// Capture and playback go through ALSA's arecord / aplay, which Windows does not have. Until they
// move to the renderer (MediaRecorder / Web Audio), voice on Windows says so in plain words instead
// of failing with "spawn arecord ENOENT"; replies can still be read by espeak-ng if it is installed.
const NO_ALSA = process.platform === 'win32'
// Worded without "mic" / "audio" / "device": ChatInput's voiceProblem() maps those to ChromeOS advice.
export const WINDOWS_MIC_MESSAGE = "Voice input isn't ready on Windows yet. Type your message for now."

function commandExists(cmd) {
  try {
    const r = NO_ALSA
      ? spawnSync('where', [cmd], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      : spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: ['ignore', 'pipe', 'ignore'] })
    return r.status === 0
  } catch {
    return false
  }
}

let espeakChecked = false
let espeakOk = false
function hasEspeak() {
  if (!espeakChecked) {
    espeakOk = commandExists('espeak-ng')
    espeakChecked = true
  }
  return espeakOk
}

function hasPiper() {
  return existsSync(PIPER_BIN) && existsSync(PIPER_VOICE)
}

// True if we can speak at all: Gemini (key present), or a local engine.
export function ttsAvailable() {
  // Gemini and Piper both play through aplay; on Windows only espeak-ng speaks on its own.
  if (NO_ALSA) return hasEspeak()
  return useGemini() || hasPiper() || hasEspeak()
}

// timeoutMs bounds a stalled connection; the callers' catch paths fall back to the local engines.
// A model that is out of quota or down hands the call to the next one (gemini-ladder.js).
async function geminiGenerate(model, body, timeoutMs = 20_000) {
  const ladder = /tts/i.test(model) ? TTS_MODELS : TEXT_MODELS
  return (await withModelLadder(model, ladder, (m) => geminiGenerateOnce(m, body, timeoutMs))).result
}

async function geminiGenerateOnce(model, body, timeoutMs) {
  const res = await fetch(`${GEMINI_API_BASE}/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey() },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 200)
    throw Object.assign(new Error(`Gemini ${res.status} (${model}): ${detail}`), { status: res.status })
  }
  return res.json()
}

// --- Speech-to-text (push-to-talk) ---------------------------------------
export function startRecording() {
  if (NO_ALSA) return // listen-stop answers with WINDOWS_MIC_MESSAGE
  if (recProc) return
  stopSpeaking() // never record Ghost-Prime's own voice: the mic would transcribe the reply back
  recErr = ''
  try {
    unlinkSync(REC_PATH) // don't let a stale WAV from a previous take mask a failed capture
  } catch {}
  // S16_LE / 16 kHz / mono — what Whisper wants, and valid WAV input for Gemini too.
  recProc = spawn('arecord', ['-q', '-f', 'S16_LE', '-r', '16000', '-c', '1', '-t', 'wav', REC_PATH])
  recProc.stderr.on('data', (d) => (recErr += d))
  recProc.on('error', (e) => {
    recErr += e.message
    console.error('[voice] arecord error:', e.message)
  })
}

export function stopRecordingAndTranscribe() {
  return new Promise((resolve, reject) => {
    if (NO_ALSA) return reject(new Error(WINDOWS_MIC_MESSAGE))
    if (!recProc) return reject(new Error('not recording'))
    const p = recProc
    recProc = null
    const err = () => recErr.trim().split('\n').pop() || 'arecord failed'
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // NOTE: arecord exits 1 on SIGINT even on success (its handler calls prg_exit(EXIT_FAILURE)
      // after finalizing the header), so judge by the output file, not the exit code.
      let size = 0
      try {
        size = statSync(REC_PATH).size
      } catch {}
      if (size <= 44) return reject(new Error(err())) // header-only or missing → nothing captured
      transcribe(REC_PATH)
        .then(resolve, reject)
        .finally(() => {
          try {
            unlinkSync(REC_PATH) // don't keep the user's speech around
          } catch {}
        })
    }
    // Already dead (mic disabled/missing → immediate exit, or ENOENT): 'close' has already fired
    // and a late listener would never run, so settle now instead of hanging the IPC call.
    if (p.exitCode !== null || p.signalCode !== null) return reject(new Error(err()))
    // Safety net: if arecord ignores SIGINT, force it down so the mic button can never get stuck.
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        p.kill('SIGKILL')
      } catch {}
      reject(new Error('recording failed: arecord did not stop'))
    }, 5000)
    p.once('close', finish)
    if (!p.kill('SIGINT')) finish() // kill() false ⇒ it exited between the check and the signal
  })
}

// Route to Gemini when enabled, with a clean fall back to local Whisper on any failure.
function transcribe(wavPath) {
  const heard = useGemini()
    ? geminiTranscribe(wavPath).catch((e) => {
        console.warn('[voice] Gemini STT failed → local Whisper:', e.message)
        return transcribeLocal(wavPath)
      })
    : transcribeLocal(wavPath)
  return heard.then(spokenWords)
}

// Speech recognisers describe silence and noise instead of returning nothing — Whisper's
// "[BLANK_AUDIO]", "(music)", "[inaudible]", or just "." — and that used to be sent as a message.
export function spokenWords(text) {
  const t = String(text || '').trim()
  const words = t.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  return words ? t : ''
}

async function geminiTranscribe(wavPath) {
  const data = readFileSync(wavPath).toString('base64')
  const j = await geminiGenerate(sttModel(), {
    contents: [
      {
        parts: [
          {
            text:
              'Transcribe this audio verbatim. Output ONLY the spoken words as plain text — no quotes, ' +
              'no labels, no commentary. If there is no clear speech, output nothing.'
          },
          { inlineData: { mimeType: 'audio/wav', data } }
        ]
      }
    ],
    generationConfig: { temperature: 0 }
  })
  const parts = j?.candidates?.[0]?.content?.parts || []
  return parts
    .map((p) => p.text)
    .filter(Boolean)
    .join(' ')
    .trim()
}

const LOCAL_STT_TIMEOUT_MS = 90_000 // first run loads the model (slow on a Chromebook); never hang "Transcribing…"

function transcribeLocal(wavPath) {
  return new Promise((resolve, reject) => {
    // Run the model outside Electron's process: the Electron binary as plain Node.
    const proc = spawn(process.execPath, [TRANSCRIBE_SCRIPT, wavPath], {
      cwd: APP_ROOT,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {}
      reject(new Error('offline transcription timed out'))
    }, LOCAL_STT_TIMEOUT_MS)
    proc.stdout.on('data', (d) => (out += d))
    proc.stderr.on('data', (d) => (err += d))
    proc.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    proc.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) return reject(new Error(err.trim() || `transcribe exited ${code}`))
      try {
        resolve((JSON.parse(out).text || '').trim())
      } catch {
        resolve(out.trim())
      }
    })
  })
}

// --- Text-to-speech ------------------------------------------------------
// What gets read aloud: markdown noise stripped, links read as their words (never a URL spelled
// out), line breaks kept as sentence breaks so a list is spoken item by item, capped in length.
export function cleanForSpeech(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' code block. ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // [Wikipedia](https://…) → "Wikipedia"
    .replace(/https?:\/\/(?:www\.)?([^\s/)]+)[^\s)]*/g, '$1') // bare URL → its site name
    .replace(/[`*_#>|]/g, '')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n[\n ]*/g, '\n')
    .trim()
    .slice(0, 1200)
}

export function speak(text) {
  stopSpeaking()
  // The mic is open: speaking now would be recorded and sent back as the user's words.
  if (recProc) return
  const seq = ++speakSeq
  const clean = cleanForSpeech(text)
  if (!clean) return
  if (NO_ALSA) {
    // No aplay for Gemini's audio or Piper's: espeak-ng plays by itself, else stay quiet.
    if (hasEspeak()) speakWithEspeak(String(clean).replace(/\s*\n\s*/g, '. '))
    return
  }
  if (useGemini()) {
    speakWithGemini(clean, seq).catch((e) => {
      console.warn('[voice] Gemini TTS failed → local voice:', e.message)
      if (seq === speakSeq) speakLocal(clean)
    })
  } else {
    speakLocal(clean)
  }
}

function speakLocal(text) {
  const t = String(text).replace(/\s*\n\s*/g, '. ')
  if (hasPiper()) speakWithPiper(t)
  else if (hasEspeak()) speakWithEspeak(t)
  else console.warn('[voice] no local voice (Piper or espeak-ng) to fall back to')
}

// Split into small chunks so the FIRST audio starts after one sentence's worth of TTS, not the
// whole reply — much snappier. Split only where a terminator is followed by whitespace so decimals/
// versions like "1.5.0" stay intact (short abbreviations like "e.g." may still split, but the ~60-char
// merge below usually rejoins them), then merge consecutive sentences until a chunk is ~60+ chars so
// short sentences don't each cost a request.
// The first chunk stays short (~60 chars) so speech starts quickly; later chunks are longer (~300)
// because every chunk is one request against the free tier's small TTS quota. Line breaks (list
// items) are split points too.
export function chunkForSpeech(text) {
  const parts = String(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
  const chunks = []
  let buf = ''
  for (const p of parts) {
    buf = buf ? buf + (/[.!?:;,]$/.test(buf) ? ' ' : '. ') + p : p
    if (buf.length >= (chunks.length ? 300 : 60)) {
      chunks.push(buf)
      buf = ''
    }
  }
  if (buf) chunks.push(buf)
  return chunks.length ? chunks : [String(text)]
}

// Play raw PCM via aplay; resolves when playback finishes, so chunks play back-to-back.
function playPcm(pcm, rate, seq) {
  return new Promise((resolve) => {
    if (seq !== speakSeq) return resolve()
    const play = spawn('aplay', ['-q', '-r', rate, '-f', 'S16_LE', '-c', '1', '-t', 'raw', '-'])
    speakProcs = [play]
    play.on('error', () => resolve())
    play.on('close', () => resolve())
    play.stdin.on('error', () => {}) // ignore EPIPE if killed mid-write
    play.stdin.write(pcm)
    play.stdin.end()
  })
}

async function speakWithGemini(text, seq) {
  let played = false
  const chunks = chunkForSpeech(text)
  // Anything Gemini didn't voice is read by the local engine, so a reply never just stops.
  const rest = (i) => {
    if (seq !== speakSeq) return
    const left = chunks.slice(i).join(' ')
    if (left) speakLocal(left)
  }
  for (const [i, chunk] of chunks.entries()) {
    if (seq !== speakSeq) return // stopped or superseded
    let j
    try {
      j = await geminiGenerate(
        ttsModel(),
        {
          contents: [{ parts: [{ text: chunk }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: ttsVoice() } } }
          }
        },
        15_000
      )
    } catch (e) {
      if (!played) throw e // nothing spoken yet → let speak() fall back to the local voice
      console.warn('[voice] TTS chunk failed mid-reply → local voice for the rest:', e.message)
      return rest(i)
    }
    if (seq !== speakSeq) return
    const part = (j?.candidates?.[0]?.content?.parts || []).find((p) => p?.inlineData?.data)
    if (!part) {
      console.warn('[voice] Gemini TTS returned no audio → local voice for the rest')
      if (!played) throw new Error('Gemini TTS returned no audio')
      return rest(i)
    }
    const pcm = Buffer.from(part.inlineData.data, 'base64')
    // mimeType is like "audio/L16;codec=pcm;rate=24000" — use the real rate so pitch is correct.
    const rate = (/rate=(\d+)/.exec(part.inlineData.mimeType || '') || [])[1] || '24000'
    await playPcm(pcm, rate, seq) // play this chunk fully before fetching the next
    played = true
  }
}

function speakWithPiper(text) {
  const piper = spawn(PIPER_BIN, ['--model', PIPER_VOICE, '--espeak_data', ESPEAK_DATA, '--output-raw'], {
    cwd: PIPER_DIR,
    env: { ...process.env, LD_LIBRARY_PATH: PIPER_DIR }
  })
  // amy-medium is 22050 Hz, 16-bit mono raw PCM.
  const play = spawn('aplay', ['-q', '-r', '22050', '-f', 'S16_LE', '-t', 'raw', '-'])
  speakProcs = [piper, play]
  piper.on('error', (e) => console.error('[voice] piper error:', e.message))
  play.on('error', (e) => console.error('[voice] aplay error:', e.message))
  // Stop/kill mid-sentence closes these pipes: an unhandled EPIPE would crash the main process.
  play.stdin.on('error', () => {})
  piper.stdin.on('error', () => {})
  piper.stdout.on('error', () => {})
  piper.stdout.pipe(play.stdin)
  piper.stdin.write(text)
  piper.stdin.end()
}

function speakWithEspeak(text) {
  const proc = spawn('espeak-ng', ['-s', '160', '--', text]) // '--' so a reply starting with '-' isn't a flag
  proc.on('error', (e) => console.error('[voice] espeak-ng error:', e.message))
  speakProcs = [proc]
}

export function stopSpeaking() {
  speakSeq++ // invalidate any in-flight Gemini TTS fetch so it won't start playing
  for (const p of speakProcs) {
    try {
      p.kill('SIGKILL')
    } catch {}
  }
  speakProcs = []
}

// App shutdown: Node doesn't kill children on exit, so an arecord left 'listening' would keep
// writing REC_PATH forever and aplay/piper/espeak would keep talking after the window is gone.
export function shutdownVoice() {
  if (recProc) {
    try {
      recProc.kill('SIGKILL')
    } catch {}
    recProc = null
  }
  stopSpeaking()
}
