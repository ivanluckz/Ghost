// Azure Speech as the voice (voice/index.js), against a stand-in for Azure and Google. What has to hold:
//   - chosen in Settings, or with GHOST_VOICE_PROVIDER=azure, Azure reads the replies and hears the user, in the language
//     of its voice; its raw 24 kHz sound goes straight to the player
//   - when Azure fails, what was used before takes over (Gemini, then the local voice), and nothing is read twice
//   - Stop and an open microphone silence it like any other voice
//   - the key goes to the region's own two addresses and nowhere else
// The voice module is loaded twice, as on Windows (sound goes to the app window) and as on Linux (aplay, arecord, which
// are fakes here: shell scripts, so a real Windows skips that half). Nothing is played aloud. Offline: no keys, no network.
// Run: node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-voice-azure.mjs
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join, delimiter } from 'node:path'
import { tmpdir } from 'node:os'

const dir = mkdtempSync(join(tmpdir(), 'ghost-voice-azure-'))
process.env.GHOST_STUB_DATA_DIR = dir // read by the electron stub: Settings are kept here
process.env.TMPDIR = dir // the app records into one fixed file in the temp folder, which another run of this suite would delete
for (const name of ['AZURE_SPEECH_REGION', 'AZURE_SPEECH_KEY', 'AZURE_SPEECH_VOICE', 'GEMINI_API_KEY', 'GEMINI_TTS_MODEL', 'GEMINI_TTS_VOICE', 'GEMINI_STT_MODEL', 'GHOST_VOICE_PROVIDER']) delete process.env[name]
const LOG = join(dir, 'played.log')
const onWindows = process.platform === 'win32'
const fake = (name, body) => {
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`)
  chmodSync(join(dir, name), 0o755)
}
fake('aplay', `n=$(wc -c); echo "aplay $* bytes=$n" >> "${LOG}"`)
fake('espeak-ng', `shift 3; echo "espeak $*" >> "${LOG}"`) // args: -s 160 -- <text>
const recording = join(dir, 'recording')
fake('arecord', `for f; do :; done; trap 'exit 1' INT; cp "${join(dir, 'said.wav')}" "$f"; : > "${recording}"; while :; do sleep 0.05; done`) // the last argument is the file
process.env.PATH = `${dir}${delimiter}${process.env.PATH}`

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 400)}` : ''}`)
}
let printed = ''
for (const f of ['warn', 'error']) console[f] = (...a) => (printed += `${a.map((x) => x?.stack || String(x)).join(' ')}\n`)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end && !what(); ) await wait(20)
  return !!what()
}

const { setAzure, removeAzure, azureVoice, azureStatus } = await import('../src/main/agent/azure-settings.js')
Object.defineProperty(process, 'platform', { value: 'win32' }) // the module reads it when it is loaded
const win = await import('../src/main/voice/index.js?windows')
Object.defineProperty(process, 'platform', { value: 'linux' })
const linux = await import('../src/main/voice/index.js?linux')

// ---- The stand-in ------------------------------------------------------------------------------------------------
const KEY = 'speech-key'
const TTS = 'https://southafricanorth.tts.speech.microsoft.com/cognitiveservices'
const STT = 'https://southafricanorth.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1'
let azure = 'ok' // or a status, or a list of them: one for each request
let heard = { RecognitionStatus: 'Success', DisplayText: 'What is the weather?' }
let calls = []
globalThis.fetch = async (url, init = {}) => {
  const u = String(url)
  const google = u.includes('googleapis.com')
  calls.push({ to: google ? 'google' : 'azure', url: u, headers: init.headers ?? {}, body: init.body })
  if (google) {
    const speech = /tts/.test(u)
    return Response.json({ candidates: [{ content: { parts: [speech ? { inlineData: { mimeType: 'audio/L16;rate=24000', data: Buffer.alloc(480).toString('base64') } } : { text: 'Heard by Google.' }] } }] })
  }
  const step = Array.isArray(azure) ? azure.shift() ?? 'ok' : azure
  if (step === 'down') throw new TypeError('fetch failed')
  if (step === 'silent') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  if (step === 'slow') await wait(200)
  if (typeof step === 'number') return Response.json({ error: { code: String(step), message: 'no' } }, { status: step })
  if (init.headers['ocp-apim-subscription-key'] !== KEY) return Response.json({ error: { code: '401', message: 'Access denied' } }, { status: 401 })
  if (u === `${TTS}/voices/list`) return Response.json([{ ShortName: 'en-US-AvaMultilingualNeural', Locale: 'en-US' }, { ShortName: 'en-KE-AsiliaNeural', Locale: 'en-KE' }])
  if (u === `${TTS}/v1`) return new Response(Buffer.alloc(4800, 1))
  if (u.startsWith(`${STT}?`)) return Response.json(heard)
  return new Response('?', { status: 404 })
}
const to = (who) => calls.filter((c) => c.to === who)
const sent = [] // to the app window
win.bindAudioOut((m) => sent.push(m))
const chunks = () => sent.filter((m) => m.type === 'chunk')
const played = () => (existsSync(LOG) ? readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean) : [])
const reset = (how) => {
  azure = how
  calls = []
  sent.length = 0
  rmSync(LOG, { force: true })
}

// ---- 1. When it is the voice ---------------------------------------------------------------------------------------
Object.assign(process.env, { AZURE_SPEECH_REGION: 'South Africa North', AZURE_SPEECH_KEY: KEY })
check(azureVoice() === '' && win.voiceInfo().azure === '' && azureStatus().voice.source === 'env' && !azureStatus().voice.inUse, 'a key in .env alone does not change the voice')
process.env.GHOST_VOICE_PROVIDER = 'azure'
check(azureVoice() === 'en-US-AvaMultilingualNeural' && win.ttsAvailable() && linux.ttsAvailable(), 'GHOST_VOICE_PROVIDER=azure chooses it')
process.env.AZURE_SPEECH_KEY = ''
check(azureVoice() === '' && azureStatus().voice.problem === 'pc-app/.env still needs AZURE_SPEECH_KEY.', "…when the key and region are there, and it says what isn't", azureStatus().voice.problem)
for (const name of ['AZURE_SPEECH_REGION', 'AZURE_SPEECH_KEY', 'GHOST_VOICE_PROVIDER']) delete process.env[name]

const save = (voice) => setAzure({ voice: { region: 'South Africa North', key: KEY, voice: 'en-KE-AsiliaNeural', ...voice } })
reset('ok')
let s = await save({ key: '' })
check(/^Enter the Speech resource's key/.test(s.error) && calls.length === 0, 'Settings: no key', s.error)
s = await save({ region: 'my-res.openai.azure.com' })
check(/^Enter the resource's region/.test(s.error) && calls.length === 0, "Settings: something that isn't a region goes nowhere", s.error)
s = await save({ key: 'wrong-key' })
check(/didn't accept the key/.test(s.error) && !s.voice.inUse && !existsSync(join(dir, 'azure.json')), 'Settings: a wrong key is not saved', s.error)
s = await save({ voice: 'sw-KE-ZuriNeural' })
check(/doesn't have that voice in southafricanorth/.test(s.error), "Settings: a voice this region doesn't have", s.error)
reset('silent')
s = await save()
check(s.error === "Azure Speech didn't answer in time. Try again in a minute." && !s.voice.inUse, 'Settings: no answer in time', s.error)
reset('ok')
s = await save()
check(!s.error && s.voice.inUse && s.voice.region === 'southafricanorth' && azureVoice() === 'en-KE-AsiliaNeural', 'saved, and from now on it is the voice', JSON.stringify(s))
check(calls.length === 1 && calls[0].url === `${TTS}/voices/list`, 'the test only asks for the list of voices, which costs nothing', calls.map((c) => c.url).join())
check(!JSON.stringify(s).includes(KEY) && !readFileSync(join(dir, 'azure.json'), 'utf8').includes(KEY), 'the key is not in the answer, nor readable on disk')
reset([429])
s = await save({ key: '', voice: 'en-US-AvaMultilingualNeural' })
check(!s.error && /couldn't be tested just now/.test(s.note) && s.voice.voice === 'en-US-AvaMultilingualNeural', 'too busy to test it: saved, and it says so', JSON.stringify(s))
await save({ key: '' })

// ---- 2. Reading a reply aloud ----------------------------------------------------------------------------------------
const long = `Hello there, this is the first sentence of the reply, <b>made up</b>. ${'And here is a much longer second part. '.repeat(10)}`
const parts = win.chunkForSpeech(win.cleanForSpeech(long)).length
reset('ok')
win.speak(long)
await until(() => chunks().length === parts)
check(parts > 1 && chunks().length === parts && chunks().every((c) => c.rate === 24000 && c.pcm.length === 4800 && c.seq === chunks()[0].seq), `Windows: the reply goes to the window part by part (${parts}), as 24 kHz sound`, JSON.stringify(sent.map((m) => [m.type, m.rate, m.pcm?.length])))
check(calls.every((c) => c.url === `${TTS}/v1` && c.headers['ocp-apim-subscription-key'] === KEY && c.headers['x-microsoft-outputformat'] === 'raw-24khz-16bit-mono-pcm'), "each part is asked of the region's own address, as raw 24 kHz sound", calls.map((c) => c.url).join())
check(/<voice name='en-KE-AsiliaNeural'>Hello there/.test(calls[0].body) && !/<b>/.test(calls[0].body), 'in the chosen voice, and markup in the text is only text', calls[0].body)

// ---- 3. When Azure fails ----------------------------------------------------------------------------------------------
process.env.GEMINI_API_KEY = 'google-key'
for (const [how, what] of [[401, 'a key that was withdrawn'], [429, 'the free amount used up'], ['down', 'no network']]) {
  reset(how)
  win.speak('Short reply.')
  await until(() => chunks().length)
  check(to('azure').length === 1 && to('google').length === 1 && chunks().length === 1, `${what}: Gemini reads the reply`, calls.map((c) => c.url).join())
}
check(calls.filter((c) => c.to === 'google').every((c) => !JSON.stringify([c.headers, c.url, c.body]).includes(KEY)), "…and doesn't get Azure's key")
delete process.env.GEMINI_API_KEY

reset('slow')
win.speak('This one gets stopped.')
await wait(50)
win.stopSpeaking()
await wait(350)
check(to('azure').length === 1 && chunks().length === 0 && sent.some((m) => m.type === 'stop'), 'Stop: a part that is still on its way is not played', JSON.stringify(sent.map((m) => m.type)))

// ---- 4. On Linux: aplay, the local voice and the microphone -----------------------------------------------------------
if (onWindows) console.log('(skipped here: the half with aplay, arecord and espeak-ng)')
else await onLinux()

async function onLinux() {
  reset('ok')
  linux.speak('Photosynthesis is how plants make food from light.')
  await until(() => played().length)
  check(played().join() === 'aplay -q -r 24000 -f S16_LE -c 1 -t raw - bytes=4800', 'the same sound goes to aplay at the right speed', played().join())

  process.env.GEMINI_API_KEY = 'google-key'
  process.env.GHOST_VOICE_PROVIDER = 'local'
  reset(401)
  linux.speak('Short reply.')
  await until(() => played().length)
  check(to('google').length === 0 && played().join() === 'espeak Short reply.', 'GHOST_VOICE_PROVIDER=local: the local voice stands in, not Gemini', `${to('google').length} ${played()}`)
  delete process.env.GHOST_VOICE_PROVIDER
  delete process.env.GEMINI_API_KEY
  reset(['ok', 429])
  linux.speak('First part of the answer is here, long enough for one chunk. Second part carries on with more detail. Third part ends it.')
  await until(() => played().some((l) => l.startsWith('espeak')))
  check(played()[0]?.startsWith('aplay') && /^espeak Second part.*Third part/.test(played()[1]) && played().length === 2, 'failing halfway: the local voice reads the rest, and nothing twice', played().join(' | '))

  // What the fake arecord leaves behind: a second of 16 kHz mono.
  const wav = Buffer.alloc(44 + 32000)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + 32000, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20) // PCM
  wav.writeUInt16LE(1, 22) // mono
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(32000, 40)
  writeFileSync(join(dir, 'said.wav'), wav)
  const listen = async () => {
    rmSync(recording, { force: true })
    linux.startRecording()
    await until(() => existsSync(recording), 10_000)
    return linux.stopRecordingAndTranscribe().catch((e) => `ERROR ${e.message}`)
  }
  reset('ok')
  let text = await listen()
  check(text === 'What is the weather?' && calls.length === 1, 'the microphone: Azure writes down what was said', text)
  check(new URL(calls[0].url).searchParams.get('language') === 'en-KE' && calls[0].url.startsWith(`${STT}?`) && calls[0].headers['content-type'] === 'audio/wav; codecs=audio/pcm; samplerate=16000', '…listening in the language of its voice', `${calls[0].url} ${calls[0].headers['content-type']}`)
  heard = { RecognitionStatus: 'NoMatch' }
  check((await listen()) === '', 'silence is no message')
  process.env.GEMINI_API_KEY = 'google-key'
  reset(429)
  text = await listen()
  check(text === 'Heard by Google.' && to('azure').length === 1, 'the free amount used up: Gemini listens instead', text)
  delete process.env.GEMINI_API_KEY
}

// ---- 5. Taken away again -----------------------------------------------------------------------------------------------
s = removeAzure('voice')
process.env.GEMINI_API_KEY = 'google-key'
reset('ok')
win.speak('Short reply.')
await until(() => chunks().length)
check(!s.voice.inUse && azureVoice() === '' && to('azure').length === 0 && to('google').length === 1 && win.voiceInfo().gemini, 'after Remove, everything is as it was before: Gemini reads the reply', calls.map((c) => c.url).join())

check(!/speech-key|wrong-key/.test(printed) && /Azure TTS failed → Gemini/.test(printed), 'no key in what the app printed', printed.slice(0, 300))

win.shutdownVoice()
linux.shutdownVoice()
rmSync(dir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
