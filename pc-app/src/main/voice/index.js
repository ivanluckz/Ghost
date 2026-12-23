import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { withModelLadder, TEXT_MODELS, TTS_MODELS } from '../gemini-ladder.js'
import { azureSpeech, azureVoice } from '../agent/azure-settings.js'
import { azureHear, azureSay } from './azure-speech.js'

// Voice I/O. Three backends, chosen at call time:
//   azure  — the user's own Azure Speech resource (free up to a monthly amount), only when they chose it: saved in
//           Settings → Azure, or GHOST_VOICE_PROVIDER=azure. When it fails, one of the next two takes over.
//   gemini (default when GEMINI_API_KEY is set) — Google's natural neural voices over the REST
//           API. STT: send the recorded WAV to Gemini for transcription. TTS: Gemini speech
//           generation → PCM → aplay (Windows: the app window). Free on the AI Studio tier (rate-limited).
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
const ttsModel = () => process.env.GEMINI_TTS_MODEL || TTS_MODELS[0]
// Gemini's 30 prebuilt voices (ai.google.dev/gemini-api/docs/speech-generation), with Google's own
// one-word description of each. Picked in Settings; .env's GEMINI_TTS_VOICE is the default.
export const GEMINI_VOICES = [
  ['Zephyr', 'Bright'], ['Puck', 'Upbeat'], ['Charon', 'Informative'], ['Kore', 'Firm'], ['Fenrir', 'Excitable'],
  ['Leda', 'Youthful'], ['Orus', 'Firm'], ['Aoede', 'Breezy'], ['Callirrhoe', 'Easy-going'], ['Autonoe', 'Bright'],
  ['Enceladus', 'Breathy'], ['Iapetus', 'Clear'], ['Umbriel', 'Easy-going'], ['Algieba', 'Smooth'], ['Despina', 'Smooth'],
  ['Erinome', 'Clear'], ['Algenib', 'Gravelly'], ['Rasalgethi', 'Informative'], ['Laomedeia', 'Upbeat'], ['Achernar', 'Soft'],
  ['Alnilam', 'Firm'], ['Schedar', 'Even'], ['Gacrux', 'Mature'], ['Pulcherrima', 'Forward'], ['Achird', 'Friendly'],
  ['Zubenelgenubi', 'Casual'], ['Vindemiatrix', 'Gentle'], ['Sadachbia', 'Lively'], ['Sadaltager', 'Knowledgeable'], ['Sulafat', 'Warm']
].map(([name, style]) => ({ name, style }))
let chosenVoice = '' // from Settings; '' → .env / Kore
const ttsVoice = () => chosenVoice || process.env.GEMINI_TTS_VOICE || 'Kore'

export function setVoice(name) {
  chosenVoice = GEMINI_VOICES.some((v) => v.name === name) ? name : ''
  return ttsVoice()
}
// 'gemini' | 'local'. Default to gemini when a key is present, otherwise the offline path. (Azure comes before
// either, see azureVoice(); GHOST_VOICE_PROVIDER=azure leaves the choice behind it to the default.)
const voiceProvider = () => {
  const pinned = (process.env.GHOST_VOICE_PROVIDER || '').trim()
  return pinned && pinned.toLowerCase() !== 'azure' ? pinned : geminiKey() ? 'gemini' : 'local'
}
const useGemini = () => voiceProvider() === 'gemini' && !!geminiKey()

let recProc = null
let recErr = '' // arecord's stderr for the current take — surfaced if nothing was captured
let speakProcs = []
let speakSeq = 0 // bumped to cancel an in-flight Gemini TTS fetch when stopped/superseded

// Capture and playback go through ALSA's arecord / aplay, which Windows does not have. Push-to-talk
// on Windows says so in plain words instead of failing with "spawn arecord ENOENT". Replies are
// spoken anyway: the app window plays Gemini's audio (renderer/voice-player.js, via bindAudioOut),
// and Windows' own voice (SAPI, through PowerShell, always installed) is the local fallback.
const NO_ALSA = process.platform === 'win32'
let audioOut = null // (msg) => void, sends { type: 'chunk' | 'stop', … } to the window
let playUntil = 0 // Windows: when the audio already handed to the window will have finished

export function bindAudioOut(fn) {
  audioOut = fn
}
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

let sapiChecked = false
let sapiOk = false
function hasSapi() {
  if (!sapiChecked) {
    sapiOk = NO_ALSA && commandExists('powershell.exe')
    sapiChecked = true
  }
  return sapiOk
}

// True if we can speak at all: Azure or Gemini (key present), or a local engine.
export function ttsAvailable() {
  const cloud = !!azureVoice() || useGemini()
  if (NO_ALSA) return (cloud && !!audioOut) || hasSapi() || hasEspeak()
  return cloud || hasPiper() || hasEspeak()
}

// For Settings: which voice reads replies, and the choice of Gemini voices.
export function voiceInfo() {
  return {
    azure: azureVoice(), // the Azure voice in use, '' when it isn't Azure
    gemini: useGemini(),
    hasKey: !!geminiKey(),
    voice: ttsVoice(),
    voices: GEMINI_VOICES,
    local: NO_ALSA ? (hasSapi() ? 'Windows voice' : hasEspeak() ? 'espeak-ng' : '') : hasPiper() ? 'Piper' : hasEspeak() ? 'espeak-ng' : ''
  }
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

// Azure when it was chosen, then Gemini when enabled, with a clean fall back to local Whisper on any failure.
async function transcribe(wavPath) {
  if (azureVoice()) {
    try {
      return spokenWords(await azureTranscribe(wavPath))
    } catch (e) {
      console.warn(`[voice] Azure Speech failed → ${useGemini() ? 'Gemini' : 'local Whisper'}:`, e.message)
    }
  }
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

// Azure has to be told the language, so it listens in the one its voice speaks. The longest wait grows with the
// recording: 20 s, and half a second for every second of it (16 kHz, 16-bit: 32,000 bytes).
async function azureTranscribe(wavPath) {
  const wav = readFileSync(wavPath)
  const { region, key, voice } = await azureSpeech()
  const language = voice.split('-').slice(0, 2).join('-') // en-KE-AsiliaNeural → en-KE
  return azureHear({ region, key, wav, language, signal: AbortSignal.timeout(20_000 + Math.round(wav.length / 64)) })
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
  // Windows plays the cloud voices' audio in the app window, so it needs that window to be bound.
  const clouds = NO_ALSA && !audioOut ? [] : [azureVoice() && ['Azure', azureSynth], useGemini() && ['Gemini', geminiSynth]].filter(Boolean)
  speakWithFirst(clouds, clean, seq).catch((e) => console.warn("[voice] couldn't speak:", e.message))
}

// The first cloud voice that works reads the reply, the local one when none of them could start.
async function speakWithFirst([cloud, ...others], text, seq) {
  if (!cloud) return speakLocal(text)
  const [name, synth] = cloud
  try {
    await speakWithCloud(text, seq, synth)
  } catch (e) {
    console.warn(`[voice] ${name} TTS failed → ${others[0]?.[0] || 'local voice'}:`, e.message)
    if (seq === speakSeq) await speakWithFirst(others, text, seq)
  }
}

function speakLocal(text) {
  const t = String(text).replace(/\s*\n\s*/g, '. ')
  if (NO_ALSA) {
    // Piper needs aplay; Windows' built-in voice plays by itself.
    if (hasSapi()) speakWithSapi(t)
    else if (hasEspeak()) speakWithEspeak(t)
    return
  }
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

// Gemini's speech comes back two ways: the 2.5 models send raw 16-bit PCM ("audio/L16;rate=24000"),
// the 3.x models a whole WAV file. Either way → { pcm (16-bit mono little-endian), rate }.
export function pcmFromAudio(buf, mimeType = '') {
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
    let rate = 24000
    for (let at = 12; at + 8 <= buf.length; ) {
      const id = buf.toString('ascii', at, at + 4)
      const size = buf.readUInt32LE(at + 4)
      if (id === 'fmt ' && at + 16 <= buf.length) rate = buf.readUInt32LE(at + 12)
      // A streamed WAV can say 0 or 0xFFFFFFFF for "until the end".
      if (id === 'data') return { pcm: buf.subarray(at + 8, size && at + 8 + size <= buf.length ? at + 8 + size : buf.length), rate: String(rate) }
      at += 8 + size + (size % 2)
    }
    return { pcm: buf.subarray(44), rate: String(rate) }
  }
  return { pcm: buf, rate: (/rate=(\d+)/i.exec(mimeType) || [])[1] || '24000' }
}

// The request for one chunk of speech. The 2.5 models name the voice as
// prebuiltVoiceConfig.voiceName, the 3.x ones as voiceConfig.voice; `flip` tries the other shape.
export function ttsBody(model, text, voice, flip = false) {
  const legacy = /^gemini-2\./.test(model) !== flip
  return {
    contents: [{ parts: [{ text }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: legacy ? { prebuiltVoiceConfig: { voiceName: voice } } : { voice } }
    }
  }
}

// One chunk of speech, down the TTS ladder. A 400 (bad request) is retried once with the other
// voice shape, in case Google changes which shape a model takes.
async function geminiSpeech(text) {
  const { result } = await withModelLadder(ttsModel(), TTS_MODELS, async (m) => {
    try {
      return await geminiGenerateOnce(m, ttsBody(m, text, ttsVoice()), 15_000)
    } catch (e) {
      if (e?.status !== 400) throw e
      return geminiGenerateOnce(m, ttsBody(m, text, ttsVoice(), true), 15_000)
    }
  })
  return result
}

// Play raw PCM; resolves when the next chunk may be fetched. Linux: aplay, resolving when playback
// finishes, so chunks play back-to-back. Windows: hand it to the window, which queues the chunks
// gaplessly, and resolve at once so the next chunk downloads while this one plays.
function playPcm(pcm, rate, seq) {
  if (NO_ALSA) {
    if (seq === speakSeq && audioOut) {
      audioOut({ type: 'chunk', seq, pcm: new Uint8Array(pcm), rate: Number(rate) })
      playUntil = Math.max(playUntil, Date.now()) + (pcm.length / 2 / Number(rate)) * 1000
    }
    return Promise.resolve()
  }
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

// One chunk of text → { pcm (16-bit mono), rate }, from either cloud.
async function geminiSynth(text) {
  const j = await geminiSpeech(text)
  const part = (j?.candidates?.[0]?.content?.parts || []).find((p) => p?.inlineData?.data)
  if (!part) throw new Error('Gemini TTS returned no audio')
  // The real sample rate (from the WAV header or "audio/L16;rate=24000") keeps the pitch right.
  return pcmFromAudio(Buffer.from(part.inlineData.data, 'base64'), part.inlineData.mimeType || '')
}

async function azureSynth(text) {
  const pcm = await azureSay({ ...(await azureSpeech()), text, signal: AbortSignal.timeout(15_000) })
  return { pcm, rate: '24000' } // azureSay asks for raw 24 kHz
}

async function speakWithCloud(text, seq, synth) {
  let played = false
  const chunks = chunkForSpeech(text)
  // Anything the cloud didn't voice is read by the local engine, so a reply never just stops.
  const rest = (i) => {
    if (seq !== speakSeq) return
    const left = chunks.slice(i).join(' ')
    if (!left) return
    // Windows: the window may still be playing earlier chunks; start the local voice after them.
    const wait = NO_ALSA ? Math.max(0, playUntil - Date.now()) : 0
    setTimeout(() => seq === speakSeq && speakLocal(left), wait)
  }
  for (const [i, chunk] of chunks.entries()) {
    if (seq !== speakSeq) return // stopped or superseded
    let said
    try {
      said = await synth(chunk)
    } catch (e) {
      if (!played) throw e // nothing spoken yet → let the next voice read all of it
      console.warn('[voice] TTS chunk failed mid-reply → local voice for the rest:', e.message)
      return rest(i)
    }
    if (seq !== speakSeq) return
    await playPcm(said.pcm, said.rate, seq)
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

// Windows' built-in voice. The text goes in on stdin (never inside the command, so nothing in a
// reply can be run), read as UTF-8 so ’ and é aren't mangled by the console code page.
function speakWithSapi(text) {
  const script =
    '[Console]::InputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.Speech; ' +
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Speak([Console]::In.ReadToEnd())'
  const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true })
  proc.on('error', (e) => console.error('[voice] Windows voice error:', e.message))
  proc.stdin.on('error', () => {}) // killed mid-write by Stop
  proc.stdin.end(text, 'utf8')
  speakProcs = [proc]
}

export function stopSpeaking() {
  speakSeq++ // invalidate any in-flight cloud TTS fetch so it won't start playing
  playUntil = 0
  if (audioOut) audioOut({ type: 'stop', seq: speakSeq })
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
