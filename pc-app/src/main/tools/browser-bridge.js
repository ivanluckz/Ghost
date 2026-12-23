import { log } from '../log.js'
import http from 'node:http'
import { writeBridgeConfig, writeBridgeConfigs } from './ext-config.js'
import { bridgeToken, phoneToken } from './bridge-token.js'
import { lockedLine } from './locked-line.js'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { watch, cpSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { listConfirmations, resolveConfirmationRemote } from '../agent/confirm-gate.js'

// Local bridge between Ghost-Prime and its executor clients — your real Chrome (via the extension)
// and, later, a phone connector app. Transport is plain HTTP long-poll on a loopback/LAN socket:
// each client repeatedly GETs /poll (identifying itself with id/name/kind), we hand it queued
// commands, and it POSTs results to /result. Everything is gated by a shared token.
//
// LOOPBACK / TOKEN RULE: the token defaults to the public string 'ghost-local' (same as the shipped
// extension). That is fine on 127.0.0.1, but binding off-loopback (GHOST_BRIDGE_HOST=0.0.0.0 for the
// host browser / phone) with that token would let anything reaching the port run agent tasks, so
// startBridge() refuses and falls back to 127.0.0.1 until a private GHOST_BRIDGE_TOKEN is set on
// both sides. Requests carrying a non-extension Origin are rejected regardless of bind address
// (browser-page CSRF), and the state-changing POSTs must be application/json.
//
// THE PHONE'S LINE: the same requests, locked, inside POST /line (locked-line.js), because they go over the Wi-Fi. It is
// all that other computers get to see of this bridge; plain requests are for this one only (fromHere).
//
// MULTIPLE NAMED DEVICES can connect at once (Chrome · Brave · Pixel). Each device gets its own
// command queue + held poll, so they never clobber each other; commands route to the SELECTED
// device (or an explicit one). This is the shared foundation for multi-browser AND the phone bridge.
let server = null
let cmdSeq = 0
const STALE_MS = 30000 // a device counts as "connected" if it polled within this window
const LIST_MS = 60000 // and still appears in the device list for a bit after it goes quiet

// id -> { id, name, kind, brand, lastPollAt, waiter, waiterTimer, queue: [] }
const devices = new Map()
let selectedId = null
// The DEFAULT browser is the Ghost-Prime Browser (../browser, device id below): whenever it is
// connected it gets the commands, unless the user picked another device in the app's picker.
// That choice (`userPicked`) holds until the picked device goes away. GHOST_DEFAULT_BROWSER
// overrides the id ('' = no preference, the old "most recent device" behaviour).
export const GHOST_BROWSER_ID = 'ghost-prime-browser'
const defaultBrowserId = () => process.env.GHOST_DEFAULT_BROWSER ?? GHOST_BROWSER_ID
let userPicked = false
const pending = new Map() // command id -> { resolve, reject, timer }
let deviceListeners = []

let taskHandler = null // called when a client pushes a task UP (e.g. right-click "Ask Ghost")
let taskStopper = null // called with a tracked task's id when the phone says stop

// TRACKED TASKS: "Hey Ghost, open my slides on my laptop". The phone has to know how it went, whether or
// not the chat mirror is on, so POST /task {track:true} answers with an id and GET /task?id= follows it:
// { state: queued | running | done | failed | stopped, step, reply, pending: [open "Are you sure?" cards] }.
const tasks = new Map() // id -> { id, state, step, reply, seq, waiters: [], endedAt }
const TASK_HOLD_MS = 2000
const CARD_CHECK_MS = 200 // a new "Are you sure?" card ends the hold: it has 90 s to be answered
const TASK_KEEP_MS = 10 * 60 * 1000 // a phone that lost the Wi-Fi can still collect the answer
const isOver = (t) => t.state === 'done' || t.state === 'failed' || t.state === 'stopped'
const taskView = (t) => ({
  id: t.id,
  state: t.state,
  step: t.step,
  reply: t.reply,
  seq: t.seq,
  pending: t.state === 'running' ? listConfirmations() : [] // runs are one at a time, so an open card is this task's
})

// The window reports progress here. Once a task is over, later reports for it are ignored.
export function updateTask(id, patch = {}) {
  const t = tasks.get(id)
  if (!t || isOver(t)) return false
  if (patch.state) t.state = patch.state
  if (patch.step != null) t.step = String(patch.step).slice(0, 120)
  if (patch.reply != null) t.reply = String(patch.reply).slice(0, 20000)
  if (isOver(t)) t.endedAt = Date.now()
  t.seq++
  for (const answer of t.waiters.splice(0)) answer()
  return true
}

// The window died with these in it: nobody is left to finish them.
export function failTasks(why) {
  for (const t of tasks.values()) updateTask(t.id, { state: 'failed', reply: why })
}

export function onBridgeTaskStop(cb) {
  taskStopper = cb
}

// Chat mirror: the app pushes its transcript here; the extension side panel long-polls /chat to
// render it. seq is bumped on every change so /chat?since=N can hold until there's something new.
let chatState = { seq: 0, messages: [], mirroring: false }
let chatWaiters = [] // { res, timer } held GET /chat responses awaiting the next update

// Register a handler for tasks a client sends UP to the app (reverse direction).
export function onBridgeTask(cb) {
  taskHandler = cb
}

// Subscribe to device list/selection changes (for the app's device picker). Returns an unsubscribe.
export function onDevicesChanged(cb) {
  deviceListeners.push(cb)
  return () => {
    deviceListeners = deviceListeners.filter((f) => f !== cb)
  }
}
function emitDevices() {
  const list = listDevices()
  for (const cb of deviceListeners) {
    try {
      cb(list)
    } catch {}
  }
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(obj))
}

const deviceConnected = (d) => !!d && Date.now() - d.lastPollAt < STALE_MS
let lastRefusalLog = 0
function logRefusal(msg) {
  if (Date.now() - lastRefusalLog < 10000) return // a polling client retries every second — log once per 10s
  lastRefusalLog = Date.now()
  console.warn(`[bridge] refused: ${msg}`)
}

// DEVICE KINDS: 'browser' (the Chrome extension) and 'phone' (the connector app). They speak
// different command sets, so anything that routes a command should say which kind it wants — a
// connected phone must never make the app think "Chrome is here" and ship browser_* commands to it.
// `kind` is optional everywhere below; omitting it means "any device" (the old behaviour).
export const KIND_BROWSER = 'browser'
export const KIND_PHONE = 'phone'
const deviceKind = (d) => d.kind || KIND_BROWSER
const kindMatches = (d, kind) => !kind || deviceKind(d) === kind

// Public: is anything (or a specific device, or any device of a given kind) connected and listening?
export function bridgeConnected(deviceId, kind = null) {
  if (deviceId) {
    const d = devices.get(deviceId)
    return deviceConnected(d) && kindMatches(d, kind)
  }
  for (const d of devices.values()) if (deviceConnected(d) && kindMatches(d, kind)) return true
  return false
}

// Kind-aware conveniences for the callers that care which hands they're using.
export const browserConnected = (deviceId = null) => bridgeConnected(deviceId, KIND_BROWSER)
export const phoneConnected = (deviceId = null) => bridgeConnected(deviceId, KIND_PHONE)

// One snapshot of the bridge for the /health route and scripts/health.mjs: what it bound to, whether it
// still uses the public default token, and each device's last poll and queued commands. No secrets.
export function bridgeHealth() {
  const now = Date.now()
  const list = [...devices.values()]
    .filter((d) => now - d.lastPollAt < LIST_MS)
    .sort((a, b) => b.lastPollAt - a.lastPollAt)
    .map((d) => ({
      id: d.id,
      name: d.name || d.brand || '',
      kind: d.kind || 'browser',
      connected: deviceConnected(d),
      lastPollAgoMs: now - d.lastPollAt,
      queued: d.queue?.length || 0,
      selected: d.id === selectedId
    }))
  const warnings = []
  if (activeToken === 'ghost-local') warnings.push('using the public default token "ghost-local": fine on 127.0.0.1 only')
  if (bridgeInfo?.downgraded) warnings.push('asked to bind beyond loopback, but fell back to 127.0.0.1 (set a private GHOST_BRIDGE_TOKEN)')
  if (!list.some((d) => d.connected && d.kind === 'browser')) warnings.push('no browser is connected')
  return {
    ok: true,
    listening: !!server,
    host: bridgeInfo?.host || null,
    port: bridgeInfo?.port || null,
    uptimeS: bridgeStartedAt ? Math.round((now - bridgeStartedAt) / 1000) : 0,
    defaultToken: activeToken === 'ghost-local',
    pendingCommands: pending.size,
    devices: list,
    warnings
  }
}

// Deduplicated, display-ready device list (most-recently-seen first). Duplicate names (two Chromes)
// get a numeric suffix so they're tellable apart.
export function listDevices() {
  const recent = [...devices.values()].filter((d) => Date.now() - d.lastPollAt < LIST_MS)
  recent.sort((a, b) => b.lastPollAt - a.lastPollAt)
  const counts = new Map()
  return recent.map((d) => {
    const base = d.name || d.brand || (d.kind === 'phone' ? 'Phone' : 'Browser')
    const n = (counts.get(base) || 0) + 1
    counts.set(base, n)
    return {
      id: d.id,
      name: n > 1 ? `${base} ${n}` : base,
      kind: d.kind || 'browser',
      brand: d.brand || '',
      connected: deviceConnected(d),
      selected: d.id === selectedId
    }
  })
}

export function getSelectedDeviceId() {
  return selectedId
}

// Point future commands at a specific device. Returns false if that device isn't known. A pick
// from the app's device picker beats the default browser; `{ user: false }` is an automatic choice.
export function selectDevice(id, { user = true } = {}) {
  if (!devices.has(id)) return false
  selectedId = id
  userPicked = user
  emitDevices()
  return true
}

// The default browser device, when it's connected (and of the wanted kind).
function preferredDevice(kind) {
  const d = devices.get(defaultBrowserId())
  return deviceConnected(d) && kindMatches(d, kind) ? d : null
}

// Where does a command go? explicit id → the selected device → the most-recently-active connected
// one (which then becomes the selection). Null when nothing's connected. An explicit id is all or
// nothing: if that device is unknown, stale or (with a `kind`) the wrong kind, the command is
// refused rather than silently rerouted to some other device — a phone tap must never land on a
// different phone. With a `kind`, only devices of that kind qualify at every step: a selected phone
// is skipped for a browser command (and vice versa) without disturbing the user's selection, and the
// fallback only claims the selection when nothing live is selected.
function pickTarget(deviceId, kind = null) {
  if (deviceId) {
    const d = devices.get(deviceId)
    return deviceConnected(d) && kindMatches(d, kind) ? d : null
  }
  const sel = devices.get(selectedId)
  if (!deviceConnected(sel)) userPicked = false // the user's pick went away: back to the default
  if (userPicked && kindMatches(sel, kind)) return sel
  const pref = preferredDevice(kind)
  if (pref) {
    if (!deviceConnected(sel) || !userPicked) selectedId = pref.id
    return pref
  }
  if (deviceConnected(sel) && kindMatches(sel, kind)) return sel
  let best = null
  for (const d of devices.values()) {
    if (deviceConnected(d) && kindMatches(d, kind) && (!best || d.lastPollAt > best.lastPollAt)) best = d
  }
  if (best && !deviceConnected(sel)) selectedId = best.id
  return best
}

function deliverNext(d) {
  if (d.waiter && d.queue.length) {
    clearTimeout(d.waiterTimer)
    const res = d.waiter
    d.waiter = null
    d.waiterTimer = null
    // A device can't poll while it runs a command, so count delivery as liveness — otherwise a
    // long command (readPages, waitFor) makes it look disconnected mid-flight.
    d.lastPollAt = Date.now()
    sendJson(res, 200, d.queue.shift())
  }
}

// Push the current chat transcript to any connected side panel. `mirroring=false` tells the panel
// the user has the mirror turned off (so it shows a hint instead of a stale conversation).
export function setChatState(messages, mirroring = true) {
  chatState = { seq: chatState.seq + 1, messages: Array.isArray(messages) ? messages : [], mirroring: !!mirroring }
  const waiters = chatWaiters
  chatWaiters = []
  for (const w of waiters) {
    clearTimeout(w.timer)
    try {
      sendJson(w.res, 200, chatState)
    } catch {}
  }
}

// Queue a command for a device and resolve with its result. Targets the selected device unless a
// deviceId is given; with `kind` only a device of that kind is eligible (see pickTarget). Rejects if
// nothing suitable is connected, or on the device's error/timeout.
export function sendCommand(cmd, args = {}, timeoutMs = 25000, deviceId = null, kind = null) {
  return new Promise((resolve, reject) => {
    const target = pickTarget(deviceId, kind)
    if (!target) {
      const hint =
        kind === KIND_BROWSER
          ? 'no Ghost-Prime browser is connected (open the Ghost-Prime Browser, or load the Chrome extension)'
          : kind === KIND_PHONE
            ? 'no Ghost-Prime phone is connected (open the connector app)'
            : 'no Ghost-Prime device is connected (open the Ghost-Prime Browser, load the Chrome extension, or connect the phone app)'
      const named = deviceId && devices.get(deviceId)
      const wrongKind = named && kind && deviceConnected(named) && !kindMatches(named, kind)
      // An explicit device is refused even if others of the kind are live (no rerouting); only add
      // the "nothing connected" hint when that's actually the case.
      const tail = bridgeConnected(null, kind) ? '' : ` — ${hint}`
      if (wrongKind) return reject(new Error(`device "${named.name || named.id}" is a ${deviceKind(named)}, not a ${kind}${tail}`))
      if (deviceId) return reject(new Error(`device "${(named && named.name) || deviceId}" is not connected${tail}`))
      return reject(new Error(hint))
    }
    const id = `c${++cmdSeq}`
    const timer = setTimeout(() => {
      pending.delete(id)
      // Never let a timed-out command be handed out on a later poll (device was busy / restarting / suspended).
      target.queue = target.queue.filter((c) => c.id !== id)
      reject(new Error(`device "${target.name || target.id}" did not respond to "${cmd}" in time`))
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer, deviceId: target.id })
    target.queue.push({ id, cmd, args, ts: Date.now() })
    deliverNext(target)
  })
}

// Browser-only / phone-only sends, so callers can't accidentally target the other kind of hands.
export const sendBrowserCommand = (cmd, args = {}, timeoutMs = 25000, deviceId = null) =>
  sendCommand(cmd, args, timeoutMs, deviceId, KIND_BROWSER)
export const sendPhoneCommand = (cmd, args = {}, timeoutMs = 25000, deviceId = null) =>
  sendCommand(cmd, args, timeoutMs, deviceId, KIND_PHONE)

// Fire-and-forget to EVERY connected device of a kind (used for 'reload', which restarts the
// extension worker — phones don't know that command, so they're skipped).
function broadcast(cmd, args = {}, kind = null) {
  for (const d of devices.values()) {
    if (!kindMatches(d, kind)) continue
    if (d.queue.some((c) => c.cmd === cmd)) continue // it was away or busy: one is enough when it is back
    d.queue.push({ id: 'fire', cmd, args, ts: Date.now() })
    deliverNext(d)
  }
}

// Dev convenience: watch the unpacked extension folder; when a file changes, tell the connected
// extension(s) to chrome.runtime.reload() — they re-read from disk, so edits go live with no manual
// "reload" in chrome://extensions. No-op until something connects.
export function watchExtensionForReload(dir, deployDir = null) {
  // Mirror the project's extension/ into a shared folder so it loads from a restart-safe path.
  const mirror = () => {
    try {
      writeBridgeConfigs(dir, null) // the source folder may be what Chrome loaded — keep its config current too
    } catch (e) {
      console.warn(`[bridge] couldn't write ${dir}/bridge-config.json: ${e.message}`)
    }
    if (!deployDir) return
    try {
      mkdirSync(deployDir, { recursive: true })
      cpSync(dir, deployDir, { recursive: true })
      writeBridgeConfig(deployDir) // keep the deployed copy's connection defaults in step with .env
    } catch (e) {
      console.warn(`[bridge] couldn't mirror extension → ${deployDir}: ${e.message}`)
    }
  }
  mirror() // initial sync on launch
  if (deployDir) log.info(`[ghost] mirroring extension → ${deployDir}`)
  // An event alone is not an edit: mirror() writes bridge-config.json into this very folder, and on Windows reading a
  // file can count as well. Each reload would bring the next one, for ever.
  let known = ''
  const edited = () => {
    const before = known
    try {
      known = readdirSync(dir, { recursive: true })
        .map((name) => [name, statSync(join(dir, name), { throwIfNoEntry: false })])
        .filter(([name, s]) => s?.isFile() && name !== 'bridge-config.json')
        .map(([name, s]) => `${name} ${s.size} ${s.mtimeMs}`)
        .join('\n')
    } catch {} // the folder is gone: Chrome could not load it again
    return known !== before
  }
  edited()
  let timer = null
  try {
    watch(dir, () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!edited()) return
        mirror() // keep the shared copy in sync FIRST, then reload (Chrome re-reads where it loaded)
        if (bridgeConnected(null, KIND_BROWSER)) {
          log.info('[ghost] extension changed → reloading it in Chrome')
          broadcast('reload', {}, KIND_BROWSER)
        }
      }, 300)
    })
    log.info('[ghost] watching extension/ for live reload')
  } catch (e) {
    console.warn('[bridge] cannot watch extension dir:', e.message)
  }
}

// Constant-time token compare (a plain !== leaks the matching prefix length via timing).
function tokenMatches(given, expected) {
  if (typeof given !== 'string') return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

const isJson = (req) => String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')

// Whether a request comes from this computer. That includes a Chromebook's own Chrome: it is outside the Linux container
// that the app runs in, and comes in over ChromeOS's virtual network (100.115.92.0/23), which no Wi-Fi sees.
const LOOPBACK = /^(::ffff:)?127\./
const CHROMEBOOK = process.platform === 'linux' ? /^(::ffff:)?100\.115\.9[23]\./ : /^$/
const fromHere = ({ remoteAddress: from, localAddress }) => from === localAddress || LOOPBACK.test(from) || CHROMEBOOK.test(from)

let bridgeInfo = null // { port, host, downgraded, oldPhone } — what startBridge() actually bound, and whether a phone app from before the locked line came by
let bridgeStartedAt = 0
let activeToken = ''

// What the bridge is actually listening on (null before startBridge()). Lets browser.js explain a
// "not connected" error when the cause is the loopback downgrade below, not a missing extension.
export function getBridgeInfo() {
  return bridgeInfo
}

// Returns { port, host, downgraded } so index.js / the UI can surface a loopback fallback.
export function startBridge() {
  if (server) return bridgeInfo
  // Read at call time (after dotenv has loaded — module-top would run before .env is applied).
  const port = Number(process.env.GHOST_BRIDGE_PORT || 8731)
  const token = bridgeToken()
  let host = (process.env.GHOST_BRIDGE_HOST || '127.0.0.1').trim() // 0.0.0.0 lets a phone / host browser reach it
  // Any loopback spelling (LOCALHOST, 127.0.0.2, ::1) is fine with the default token.
  const h = host.toLowerCase()
  const isLoopback = h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h)
  let downgraded = false
  if (token === 'ghost-local') {
    console.warn('[bridge] using the default token "ghost-local" — set a private GHOST_BRIDGE_TOKEN in .env (and the same in the extension)')
    if (!isLoopback) {
      console.error(`[bridge] GHOST_BRIDGE_HOST=${host} with the default token "ghost-local" would let anything that can reach this port run tasks in the agent. Binding to 127.0.0.1 instead — set a private GHOST_BRIDGE_TOKEN (and the same token in the extension) to enable ${host}.`)
      host = '127.0.0.1'
      downgraded = true
    }
  }
  bridgeInfo = { port, host, downgraded }
  bridgeStartedAt = Date.now()
  activeToken = token
  const serve = (req, res, locked) => {
    let url
    try {
      url = new URL(req.url, 'http://127.0.0.1')
    } catch {
      return sendJson(res, 400, { error: 'bad url' })
    }
    if (!locked && !tokenMatches(url.searchParams.get('token'), token)) {
      // Say so in the log: a client with a stale token looks "connected" on its own side while the
      // app never sees it — this line is the tell.
      if (url.pathname === '/poll') logRefusal(`bad token from ${req.socket.remoteAddress || '?'} (id=${url.searchParams.get('id') || '?'}). The extension must have the one this app has`)
      return sendJson(res, 403, { error: 'bad token' })
    }
    if (!locked) {
      // A phone can come in through the Chromebook's port forwarding, and then looks as if it came from there.
      const phone = url.searchParams.get('kind') === KIND_PHONE && !LOOPBACK.test(req.socket.remoteAddress)
      if (phone) bridgeInfo.oldPhone = true
      if (phone || !fromHere(req.socket)) {
        logRefusal(phone ? 'a phone app that is too old: it sends everything in the clear. Install the new one' : `${req.socket.remoteAddress}: other computers can only use the phone's locked line`)
        return sendJson(res, phone ? 426 : 403, { error: phone ? 'update the phone app' : 'only from this computer' })
      }
    }
    // Browser-page CSRF guard: the extension's worker/panel/options send Origin chrome-extension://…,
    // the phone app and scripts send none; any other Origin is a web page and gets refused.
    const origin = req.headers.origin
    if (origin && !origin.startsWith('chrome-extension://')) return sendJson(res, 403, { error: 'bad origin' })

    // A client polls for its next command, identifying itself. Id-less pollers (the older extension)
    // collapse to a single default browser device, so nothing breaks before the extension reports id.
    if (req.method === 'GET' && url.pathname === '/poll') {
      const id = url.searchParams.get('id') || 'browser-default'
      let d = devices.get(id)
      if (!d) {
        d = { id, name: '', kind: 'browser', brand: '', lastPollAt: 0, waiter: null, waiterTimer: null, queue: [] }
        devices.set(id, d)
      }
      const wasConnected = deviceConnected(d)
      d.lastPollAt = Date.now()
      if (!wasConnected) log.info(`[bridge] device connected: ${d.name || url.searchParams.get('name') || id} (${url.searchParams.get('kind') || 'browser'}) from ${req.socket.remoteAddress || '?'}`)
      // Normalise the kind so an unknown/capitalised value can't produce a device that is neither
      // browser nor phone (invisible to every kind-aware route yet still "connected").
      const k = String(url.searchParams.get('kind') || d.kind || KIND_BROWSER).trim().toLowerCase()
      d.kind = k === KIND_PHONE ? KIND_PHONE : KIND_BROWSER
      d.brand = url.searchParams.get('brand') || d.brand || ''
      d.name = url.searchParams.get('name') || d.name || d.brand || (d.kind === 'phone' ? 'Phone' : 'Chrome')
      // Auto-select the first/only live device; the default browser takes over an automatic choice.
      if (!deviceConnected(devices.get(selectedId))) {
        selectedId = id
        userPicked = false
      } else if (id === defaultBrowserId() && !userPicked) selectedId = id
      if (!wasConnected) emitDevices() // a (re)connection — refresh the app's picker

      // Drop any stale held poll for this same device before holding a new one.
      if (d.waiter) {
        clearTimeout(d.waiterTimer)
        try {
          sendJson(d.waiter, 200, {})
        } catch {}
        d.waiter = null
        d.waiterTimer = null
      }
      if (d.queue.length) return sendJson(res, 200, d.queue.shift())
      d.waiter = res
      d.waiterTimer = setTimeout(() => {
        if (d.waiter === res) {
          d.waiter = null
          d.waiterTimer = null
          sendJson(res, 200, {})
        }
      }, 25000)
      res.on('close', () => {
        if (d.waiter === res) {
          clearTimeout(d.waiterTimer)
          d.waiter = null
          d.waiterTimer = null
        }
      })
      return
    }

    if (req.method === 'POST' && url.pathname === '/result') {
      if (!isJson(req)) return sendJson(res, 415, { error: 'expected application/json' })
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        try {
          const { id, ok, data, error } = JSON.parse(body || '{}')
          const p = pending.get(id)
          if (p) {
            clearTimeout(p.timer)
            pending.delete(id)
            if (p.deviceId && devices.has(p.deviceId)) devices.get(p.deviceId).lastPollAt = Date.now() // answered → alive
            ok ? p.resolve(data) : p.reject(new Error(error || 'device error'))
          }
          sendJson(res, 200, { ok: true })
        } catch {
          sendJson(res, 400, { error: 'bad result body' })
        }
      })
      return
    }

    if (req.method === 'POST' && url.pathname === '/task') {
      if (!isJson(req)) return sendJson(res, 415, { error: 'expected application/json' })
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        try {
          const { prompt, track, style, page } = JSON.parse(body || '{}') // page: what the user clicked on, { url, title, text, kind }
          if (track !== true) {
            if (prompt && taskHandler) taskHandler(String(prompt), { page })
            return sendJson(res, 200, { ok: true })
          }
          if (!String(prompt || '').trim()) return sendJson(res, 400, { error: 'empty task' })
          for (const [k, t] of tasks) if (t.endedAt && Date.now() - t.endedAt > TASK_KEEP_MS) tasks.delete(k)
          const id = `remote-${randomUUID()}`
          tasks.set(id, { id, state: 'queued', step: '', reply: '', seq: 0, waiters: [], endedAt: 0 })
          // false = there is no window to run it in. Saying "ok" then would leave the phone waiting forever.
          if (!taskHandler || taskHandler(String(prompt), { id, style: style === 'instant' ? 'instant' : undefined, page }) === false) {
            tasks.delete(id)
            return sendJson(res, 503, { error: 'Ghost-Prime has no window open' })
          }
          sendJson(res, 200, { ok: true, id })
        } catch {
          sendJson(res, 400, { error: 'bad task' })
        }
      })
      return
    }

    // Follow a tracked task: answers at once when there is news since ?since, else after a short hold.
    if (req.method === 'GET' && url.pathname === '/task') {
      const t = tasks.get(url.searchParams.get('id'))
      if (!t) return sendJson(res, 404, { error: 'no such task' })
      const news = t.seq > Number(url.searchParams.get('since') ?? -1)
      if (isOver(t) || news || taskView(t).pending.length) return sendJson(res, 200, taskView(t))
      const until = Date.now() + TASK_HOLD_MS
      const drop = () => {
        clearInterval(timer)
        t.waiters = t.waiters.filter((w) => w !== answer)
      }
      const answer = () => {
        drop()
        sendJson(res, 200, taskView(t))
      }
      const timer = setInterval(() => {
        if (Date.now() >= until || taskView(t).pending.length) answer()
      }, CARD_CHECK_MS)
      t.waiters.push(answer)
      res.on('close', drop)
      return
    }

    if (req.method === 'POST' && url.pathname === '/task/stop') {
      if (!isJson(req)) return sendJson(res, 415, { error: 'expected application/json' })
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        try {
          const t = tasks.get(JSON.parse(body || '{}').id)
          if (!t) return sendJson(res, 404, { error: 'no such task' })
          if (!isOver(t)) taskStopper?.(t.id)
          sendJson(res, 200, { ok: true })
        } catch {
          sendJson(res, 400, { error: 'bad stop' })
        }
      })
      return
    }

    // The paired phone's Confirm / Cancel for the "Are you sure?" cards (agent/confirm-gate.js).
    // GET lists what is waiting; POST {id, accepted} answers one. Same token gate as /task.
    if (req.method === 'GET' && url.pathname === '/confirm') {
      return sendJson(res, 200, { pending: listConfirmations() })
    }
    if (req.method === 'POST' && url.pathname === '/confirm') {
      if (!isJson(req)) return sendJson(res, 415, { error: 'expected application/json' })
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        try {
          const { id, accepted } = JSON.parse(body || '{}')
          const found = resolveConfirmationRemote(Number(id), accepted === true)
          sendJson(res, found ? 200 : 404, found ? { ok: true } : { error: 'that card is no longer open' })
        } catch {
          sendJson(res, 400, { error: 'bad confirm body' })
        }
      })
      return
    }

    // Side panel pulls the mirrored chat. Long-poll: respond now if there's something newer than
    // ?since, otherwise hold the connection until setChatState() fires or it times out.
    if (req.method === 'GET' && url.pathname === '/chat') {
      const since = Number(url.searchParams.get('since') || -1)
      if (chatState.seq > since) return sendJson(res, 200, chatState)
      const timer = setTimeout(() => {
        chatWaiters = chatWaiters.filter((w) => w.res !== res)
        sendJson(res, 200, chatState)
      }, 25000)
      const entry = { res, timer }
      chatWaiters.push(entry)
      res.on('close', () => {
        clearTimeout(timer)
        chatWaiters = chatWaiters.filter((w) => w !== entry)
      })
      return
    }

    if (url.pathname === '/health') return sendJson(res, 200, bridgeHealth())
    if (url.pathname === '/ping') {
      return sendJson(res, 200, {
        ok: true,
        connected: bridgeConnected(),
        browser: bridgeConnected(null, KIND_BROWSER),
        phone: bridgeConnected(null, KIND_PHONE),
        devices: listDevices(),
        page: true // a task may bring a page along: the extension asks before it sends one
      })
    }
    sendJson(res, 404, { error: 'not found' })
  }
  const line = lockedLine(phoneToken(), (req, res) => serve(req, res, true), (why) => logRefusal(`${why}. If it is your phone, pair it again`))
  server = http.createServer((req, res) => (req.method === 'POST' && req.url === '/line' ? line(req, res) : serve(req, res, false)))
  server.on('error', (e) => console.error('[bridge] error:', e.message))
  server.listen(port, host, () => log.info(`[ghost] browser bridge listening on ${host}:${port}`))
  return bridgeInfo
}
