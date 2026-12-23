// The user's own Azure: a resource that chats (Azure OpenAI, billed to them) and one that listens and talks (Azure
// Speech, with a free amount every month). What Settings → Azure saved comes first, then pc-app/.env, each as a
// whole: a key is never paired with an address it wasn't given for. Kept as JSON under userData like the Discord
// switch, with the keys encrypted by the system. The window only ever learns whether there is a key.
// Everything is read when it is needed, so a change counts from the next message on, without a restart.
import * as electron from 'electron' // a namespace, as in env.js: a stand-in without safeStorage must still load
import fs from 'node:fs'
import { dirname, join } from 'node:path'
import { azureAddress, azureCheck } from './azure.js'
import { azureUsed, setAzureLimit } from './azure-meter.js'
import { friendlyError } from './friendly-error.js'
import { azureRegion, azureVoices, AZURE_VOICES } from '../voice/azure-speech.js'

const HOW =
  "Azure isn't set up. Add your resource's address, its key and your deployment's name in Settings → Azure, or as AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_API_KEY and AZURE_OPENAI_DEPLOYMENT in pc-app/.env."
const ODD_KEY = 'has a space or an odd character in it. Copy it again from Azure.'

const env = (name) => String(process.env[name] ?? '').trim()
// Something for the user to put right. kind 'setup' is on no fallback list: another AI wouldn't fix it.
const setup = (text, more) => Object.assign(new Error(text), { kind: 'setup', friendly: text, ...more })
// A key goes into a request header, and a refused header would show up in the error with the key in it.
const cleanKey = (key) => /^[\x21-\x7e]+$/.test(key)

// --- The file ---------------------------------------------------------------
const file = () => join(electron.app.getPath('userData'), 'azure.json')

// → { chat: { address, deployment, key, sealed, trust }, voice: { region, voice, key, sealed } }, each only when it is
// whole: half a section (a file edited by hand) counts as nothing saved.
function read() {
  try {
    const { chat, voice } = JSON.parse(fs.readFileSync(file(), 'utf8'))
    return { chat: chat?.address && chat.deployment && chat.key ? chat : undefined, voice: voice?.region && voice.key ? voice : undefined }
  } catch {
    return {}
  }
}

function write(part, value) {
  opened.clear()
  const all = { ...read(), [part]: value }
  try {
    if (!all.chat && !all.voice) return fs.rmSync(file(), { force: true })
    // A new file each time: "mode" only counts when a file is created.
    const next = `${file()}.new`
    fs.rmSync(next, { force: true })
    fs.writeFileSync(next, JSON.stringify(all), { mode: 0o600 })
    fs.renameSync(next, file())
  } catch (e) {
    const full = ['ENOSPC', 'EDQUOT'].includes(e?.code)
    throw setup(`${full ? 'The disk is full' : `The folder ${dirname(file())} can't be written to`}, so nothing was saved.`)
  }
}

// --- The keys ---------------------------------------------------------------
const opened = new Map() // encrypted key -> key, so a keyring is asked once and not for every sentence spoken

async function seal(key) {
  const box = electron.safeStorage
  const can = await Promise.resolve(box?.isAsyncEncryptionAvailable?.()).catch(() => false)
  if (!can) return { key, sealed: false }
  return { key: (await box.encryptStringAsync(key)).toString('base64'), sealed: true }
}

async function open({ key, sealed }) {
  if (!sealed) return key || ''
  if (!opened.has(key)) {
    const { result } = await electron.safeStorage.decryptStringAsync(Buffer.from(key, 'base64')).catch(() => {
      throw setup("The saved Azure key can't be read on this computer any more. Enter it again in Settings → Azure.")
    })
    opened.set(key, result)
  }
  return opened.get(key)
}

// Without a keyring, Linux "encrypts" with a password that is built into every Chromium (the result starts with
// v10), so what protects the key there is that only this user can read the file.
const onlyFile = (saved) =>
  !!saved && (!saved.sealed || (process.platform === 'linux' && Buffer.from(String(saved.key), 'base64').toString('latin1').startsWith('v10')))

// --- What is set up ---------------------------------------------------------
const missing = (have) => {
  const names = Object.keys(have).filter((name) => !have[name])
  return names.length ? `pc-app/.env still needs ${names.join(' and ')}.` : ''
}

// source: 'settings', 'env' or null. problem: why it can't be used as it is.
function chat() {
  const saved = read().chat
  const c = saved
    ? { ...saved, source: 'settings' }
    : { address: env('AZURE_OPENAI_ENDPOINT'), key: env('AZURE_OPENAI_API_KEY'), deployment: env('AZURE_OPENAI_DEPLOYMENT'), trust: env('AZURE_OPENAI_TRUST_HOST').toLowerCase(), source: 'env' }
  if (!c.address && !c.key && !c.deployment) return { source: null, problem: HOW }
  let at = null
  let wrong = ''
  try {
    if (c.address) at = azureAddress(c.address)
  } catch (e) {
    wrong = c.source === 'env' ? `AZURE_OPENAI_ENDPOINT in pc-app/.env can't be used. ${e.message}` : e.message
  }
  const deployment = c.deployment || at?.deployment || ''
  const problem =
    wrong ||
    missing({ AZURE_OPENAI_ENDPOINT: c.address, AZURE_OPENAI_API_KEY: c.key, AZURE_OPENAI_DEPLOYMENT: deployment }) ||
    (!at.known && c.trust !== at.host && `${at.host} isn't one of Microsoft's own addresses, and it would get your key. If you trust it, add AZURE_OPENAI_TRUST_HOST=${at.host} to pc-app/.env.`) ||
    (!c.sealed && !cleanKey(c.key) && `The Azure key ${ODD_KEY}`) ||
    ''
  return { ...c, base: at?.base ?? '', host: at?.host ?? '', deployment, problem }
}

function speech() {
  const saved = read().voice
  const v = saved
    ? { ...saved, source: 'settings' }
    : { region: env('AZURE_SPEECH_REGION'), key: env('AZURE_SPEECH_KEY'), voice: env('AZURE_SPEECH_VOICE'), source: 'env' }
  if (!v.region && !v.key) return { source: null, problem: '' }
  let problem = missing({ AZURE_SPEECH_REGION: v.region, AZURE_SPEECH_KEY: v.key })
  if (!problem) {
    try {
      v.region = azureRegion(v.region)
    } catch (e) {
      problem = e.friendly
    }
  }
  if (!problem && !v.sealed && !cleanKey(v.key)) problem = `The Azure Speech key ${ODD_KEY}`
  return { ...v, voice: v.voice || AZURE_VOICES[0].id, problem }
}

// Can the Azure brain be asked at all? (The key is only opened, and the address only called, when it is used.)
export function azureReady() {
  return !chat().problem
}

// { base, key, deployment } for one run. Throws a sentence that says what to do when it isn't set up.
export async function azureSettings() {
  const c = chat()
  if (c.problem) throw setup(`${c.problem} Or pick another brain: /brain auto.`)
  return { base: c.base, key: await open(c), deployment: c.deployment }
}

// The voice Azure speaks with, or '' when Azure isn't the voice. Saving it in Settings chooses it; what is only in
// .env needs GHOST_VOICE_PROVIDER=azure as well.
export function azureVoice() {
  const v = speech()
  const chosen = v.source === 'settings' || (v.source === 'env' && env('GHOST_VOICE_PROVIDER').toLowerCase() === 'azure')
  return chosen && !v.problem ? v.voice : ''
}

// { region, key, voice } for one recording or sentence.
export async function azureSpeech() {
  const v = speech()
  return { region: v.region, key: await open(v), voice: v.voice }
}

// --- Settings → Azure -------------------------------------------------------
// For the window: never a key, nor an address that couldn't be read (it might have a password in it).
export function azureStatus() {
  const c = chat()
  const v = speech()
  const { chat: savedChat, voice: savedVoice } = read()
  return {
    address: c.base || '',
    deployment: c.deployment || '',
    hasKey: !!c.key,
    source: c.source,
    problem: c.problem,
    voice: { region: v.region || '', voice: v.voice || AZURE_VOICES[0].id, hasKey: !!v.key, source: v.source, problem: v.problem, inUse: !!azureVoice() },
    voices: AZURE_VOICES,
    used: azureUsed(),
    onlyFile: onlyFile(savedChat) || onlyFile(savedVoice)
  }
}

// The same for Settings and /brain azure, which look first whether the saved keys can still be read: on another computer,
// or when the keyring is gone, they can't, and "Ready" would be wrong.
export async function azureLook() {
  const lost = {}
  for (const [part, saved] of Object.entries(read())) if (saved) await open(saved).catch((e) => (lost[part] = e.message))
  const s = azureStatus()
  return { ...s, problem: s.problem || lost.chat || '', voice: { ...s.voice, problem: s.voice.problem || lost.voice || '' } }
}

// Tests what was typed and, when it works, saves it. trustHost: the address the user ticked "use anyway" for.
// → a sentence when Azure was too busy to tell (it is saved all the same), else null.
async function saveChat({ address, key, deployment, trustHost }) {
  let at
  try {
    at = azureAddress(address)
  } catch (e) {
    throw setup(e.message)
  }
  const now = chat()
  const trusted = at.known || trustHost === at.host || now.trust === at.host
  if (!trusted) throw setup(`${at.host} isn't one of Microsoft's own addresses, and it would get your key and your chats. Only go on if it's yours.`, { unknownHost: at.host })
  const model = String(deployment ?? '').trim() || at.deployment
  if (!model) throw setup("Enter the deployment's name: the one it was given in Azure, like gpt-6-luna.")
  const typed = String(key ?? '').trim()
  if (!typed && !now.key) throw setup("Enter the key. In the Azure portal it's on your resource's Keys and Endpoint page.")
  if (!typed && now.host !== at.host) throw setup('That is another address than before, so enter its key as well.')
  const use = typed || (await open(now))
  if (!cleanKey(use)) throw setup(`That key ${ODD_KEY}`)
  const note = await azureCheck({ base: at.base, key: use, model })
  write('chat', { address: at.base, deployment: model, ...(at.known ? {} : { trust: at.host }), ...(await seal(use)) })
  return note
}

async function saveVoice({ region, key, voice }) {
  const now = speech()
  const at = azureRegion(region)
  const typed = String(key ?? '').trim()
  if (!typed && !now.key) throw setup("Enter the Speech resource's key. It isn't the key of the chat above.")
  const use = typed || (await open(now))
  if (!cleanKey(use)) throw setup(`That key ${ODD_KEY}`)
  const name = String(voice || now.voice || AZURE_VOICES[0].id)
  let note = null
  try {
    const list = await azureVoices({ region: at, key: use }) // checks key and region, and costs nothing
    if (!list.some((v) => v.id === name)) throw setup(`Azure doesn't have that voice in ${at}. Pick another one.`)
  } catch (e) {
    if (e?.name === 'TimeoutError') throw setup("Azure Speech didn't answer in time. Try again in a minute.")
    if (e?.kind !== 'busy') throw e
    note = `${e.friendly} It couldn't be tested just now.`
  }
  write('voice', { region: at, voice: name, ...(await seal(use)) })
  return note
}

// input: { chat: { address, key, deployment, trustHost } }, { voice: { region, key, voice } } or { limit: tokens a month }.
// A blank key keeps the saved one. Answers with the new status, plus error (nothing was saved), unknownHost or note.
export async function setAzure(input) {
  try {
    if (input?.limit !== undefined) {
      setAzureLimit(input.limit)
      return azureStatus()
    }
    const note = input?.voice ? await saveVoice(input.voice) : await saveChat(input?.chat ?? {})
    return { ...azureStatus(), note }
  } catch (e) {
    return { ...azureStatus(), error: friendlyError(e), unknownHost: e?.unknownHost ?? null }
  }
}

export function removeAzure(part) {
  if (part === 'chat' || part === 'voice') write(part, undefined)
  return azureStatus()
}
