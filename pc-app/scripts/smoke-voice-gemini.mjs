// Spoken replies in Gemini's voice on Windows (voice/index.js + renderer/voice-player.js), against a
// fake Google: the 3.x models' WAV and the 2.5 models' raw PCM both become the right PCM and rate;
// each model gets the voice in its own shape (a 400 retries with the other); out of quota moves to
// the next model; the voice picked in Settings is the one asked for; the audio goes to the window in
// order and Stop silences it, also for a chunk still downloading. Then the window's player schedules
// chunks back to back. Nothing is played or spoken aloud.
// Run: node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-voice-gemini.mjs
Object.defineProperty(process, 'platform', { value: 'win32' }) // the module reads it at import
process.env.GEMINI_API_KEY = 'test-key'
delete process.env.GEMINI_TTS_MODEL
delete process.env.GEMINI_TTS_VOICE
delete process.env.GHOST_VOICE_PROVIDER

const voice = await import('../src/main/voice/index.js')
const { resetLadder, TTS_MODELS } = await import('../src/main/gemini-ladder.js')
const { createVoicePlayer, pcmToFloat32 } = await import('../src/renderer/voice-player.js')

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}
console.warn = () => {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// A WAV the way the 3.x models send it, with an extra chunk before 'data' to be sure it's skipped.
function wav(pcm, rate) {
  const list = Buffer.concat([Buffer.from('LIST'), Buffer.from([4, 0, 0, 0]), Buffer.from('INFO')])
  const h = Buffer.alloc(36)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + list.length + 8 + pcm.length - 8, 4)
  h.write('WAVE', 8)
  h.write('fmt ', 12)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20) // PCM
  h.writeUInt16LE(1, 22) // mono
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  const dataHead = Buffer.alloc(8)
  dataHead.write('data', 0)
  dataHead.writeUInt32LE(pcm.length, 4)
  return Buffer.concat([h, list, dataHead, pcm])
}

// --- Audio formats ---
const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0])
const fromWav = voice.pcmFromAudio(wav(pcm, 24000), 'audio/wav')
check(fromWav.rate === '24000' && fromWav.pcm.equals(pcm), 'a 3.x WAV becomes its PCM (header and extra chunks skipped) at 24 kHz', JSON.stringify(fromWav))
const fromL16 = voice.pcmFromAudio(pcm, 'audio/L16;codec=pcm;rate=16000')
check(fromL16.rate === '16000' && fromL16.pcm.equals(pcm), "2.5's raw PCM keeps its rate from the mimeType")

// --- Request shapes ---
const b3 = voice.ttsBody('gemini-3.8-flash-lite-tts', 'hi', 'Puck')
const b25 = voice.ttsBody('gemini-2.5-flash-preview-tts', 'hi', 'Puck')
check(b3.generationConfig.speechConfig.voiceConfig.voice === 'Puck', '3.x models get voiceConfig.voice')
check(b25.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig?.voiceName === 'Puck', '2.5 models get prebuiltVoiceConfig.voiceName')
check(TTS_MODELS[0] === 'gemini-3.8-flash-lite-tts' && !TTS_MODELS.some((m) => /pro/.test(m)), 'the ladder starts at Flash-Lite TTS and has no paid-only model')

// --- Voices ---
check(voice.GEMINI_VOICES.length === 30 && voice.GEMINI_VOICES.some((v) => v.name === 'Sulafat' && v.style === 'Warm'), "all 30 of Gemini's voices are offered")
check(voice.setVoice('Puck') === 'Puck', 'a voice from the list is taken')
check(voice.setVoice('Nonsense') === 'Kore', 'an unknown name falls back to the default (Kore)')

// --- A fake Google ---
let calls = []
let respond = null // (model, body) => Response-like
globalThis.fetch = async (url, init) => {
  const model = /models\/([^:]+):/.exec(url)[1]
  const body = JSON.parse(init.body)
  calls.push({ model, body, key: init.headers['x-goog-api-key'] })
  return respond(model, body)
}
const ok = (data, mimeType) => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType, data: data.toString('base64') } }] } }] }) })
const httpFail = (status) => ({ ok: false, status, text: async () => `error ${status}` })
const sent = []
voice.bindAudioOut((m) => sent.push(m))
check(voice.ttsAvailable() === true, 'with a key and the window bound, replies can be spoken')
check(voice.voiceInfo().gemini === true && voice.voiceInfo().voices.length === 30, 'Settings is told Gemini is on, with the voice list')

// One reply, two chunks: WAV from 3.8 Flash-Lite, in Puck's voice.
voice.setVoice('Puck')
respond = () => ok(wav(Buffer.alloc(4800), 24000), 'audio/wav') // 0.1 s each
const long = 'Hello there, this is the first sentence of the reply. ' + 'And here is a much longer second part. '.repeat(10)
const expected = voice.chunkForSpeech(voice.cleanForSpeech(long)).length
voice.speak(long)
await sleep(100)
const chunks = sent.filter((m) => m.type === 'chunk')
check(expected > 1 && chunks.length === expected, `a long reply is fetched and sent to the window chunk by chunk (${expected})`, JSON.stringify(sent.map((m) => m.type)))
check(chunks.every((c, i) => i === 0 || c.seq === chunks[0].seq), 'all chunks of one reply carry the same reply number')
check(chunks.every((c) => c.rate === 24000 && c.pcm.length === 4800), 'each chunk arrives as 16-bit PCM at 24 kHz', JSON.stringify(chunks.map((c) => [c.rate, c.pcm.length])))
check(calls[0]?.model === 'gemini-3.8-flash-lite-tts' && calls[0].body.generationConfig.speechConfig.voiceConfig.voice === 'Puck', 'it asked Flash-Lite TTS for Puck', JSON.stringify(calls[0]))
check(calls[0]?.key === 'test-key', 'the key goes in the header')

// Out of quota on Flash-Lite → the next model answers.
resetLadder()
calls = []
sent.length = 0
respond = (model) => (model === 'gemini-3.8-flash-lite-tts' ? httpFail(429) : ok(wav(Buffer.alloc(480), 24000), 'audio/wav'))
voice.speak('Short reply.')
await sleep(100)
check(calls.map((c) => c.model).join() === 'gemini-3.8-flash-lite-tts,gemini-3.8-flash-tts' && sent.some((m) => m.type === 'chunk'), 'Flash-Lite out of quota → 3.8 Flash TTS speaks instead', calls.map((c) => c.model).join())

// A 400 on the first voice shape → the same model again with the other shape.
resetLadder()
calls = []
sent.length = 0
respond = (model, body) => (body.generationConfig.speechConfig.voiceConfig.voice ? httpFail(400) : ok(Buffer.alloc(480), 'audio/L16;rate=24000'))
voice.speak('Short reply.')
await sleep(100)
check(
  calls.length === 2 && calls[0].model === calls[1].model && calls[1].body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig,
  'a 400 retries the same model once with the other voice shape',
  JSON.stringify(calls.map((c) => c.body.generationConfig.speechConfig))
)
check(sent.some((m) => m.type === 'chunk'), '…and that reply is spoken')

// Stop while a chunk is still downloading: nothing plays afterwards, and the window is told to stop.
resetLadder()
sent.length = 0
respond = async () => {
  await sleep(150)
  return ok(wav(Buffer.alloc(480), 24000), 'audio/wav')
}
voice.speak('This one gets stopped.')
await sleep(30)
voice.stopSpeaking()
await sleep(250)
const stopAt = sent.findIndex((m) => m.type === 'stop')
check(stopAt >= 0 && !sent.slice(stopAt).some((m) => m.type === 'chunk'), 'Stop: the window is told to stop and a late chunk is never sent', JSON.stringify(sent.map((m) => m.type)))

// --- The window's player ---
check(Array.from(pcmToFloat32(new Uint8Array([0, 0x40, 0, 0xc0]))).join() === '0.5,-0.5', '16-bit samples become -1…1 floats')
const started = []
let now = 10
const fakeCtx = () => ({
  state: 'running',
  get currentTime() {
    return now
  },
  destination: {},
  createBuffer: (ch, len, rate) => ({ duration: len / rate, copyToChannel() {} }),
  createBufferSource: () => {
    const s = { connect() {}, start: (at) => started.push(['start', at]), stop: () => started.push(['stop']) }
    return s
  },
  close: async () => {}
})
const player = createVoicePlayer({ makeContext: fakeCtx })
const half = new Uint8Array(24000) // 12000 samples at 24 kHz = 0.5 s
player.handle({ type: 'chunk', seq: 5, pcm: half, rate: 24000 })
player.handle({ type: 'chunk', seq: 5, pcm: half, rate: 24000 })
check(started[0][1] === 10.05 && Math.abs(started[1][1] - 10.55) < 1e-9, 'chunks are scheduled back to back (0.5 s apart), not on top of each other', JSON.stringify(started))
player.handle({ type: 'stop', seq: 6 })
check(started.filter((s) => s[0] === 'stop').length === 2, 'stop silences everything that was queued')
started.length = 0
player.handle({ type: 'chunk', seq: 5, pcm: half, rate: 24000 })
check(started.length === 0, 'a chunk from the stopped reply is dropped')
now = 20
player.handle({ type: 'chunk', seq: 7, pcm: half, rate: 24000 })
check(started[0]?.[1] === 20.05, 'the next reply starts fresh, right away', JSON.stringify(started))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
