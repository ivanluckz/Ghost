// Ghost-Prime browser bridge — service worker.
// Long-polls the app's local bridge (127.0.0.1) for commands, runs them against the active tab,
// and posts results back. The app side lives in src/main/tools/browser-bridge.js.

// glow: highlight the page while Ghost acts on it. quietDebugger: avoid chrome.debugger entirely
// (no "being debugged" banner) at the cost of canvas-editor typing + background screenshots.
const DEFAULTS = { host: '127.0.0.1', port: 8731, token: 'ghost-local', glow: true, quietDebugger: false }
let cfg = { ...DEFAULTS }
let looping = false

const base = () => `http://${cfg.host || '127.0.0.1'}:${cfg.port}`
const q = (path) => `${base()}${path}?token=${encodeURIComponent(cfg.token)}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// bridge-config.json is written next to the deployed copy by the app (`npm run ext:deploy` / the
// launch-time mirror) with the host/port/token from .env — so a fresh install connects without
// the options page. Values saved in the options page still win.
async function fileDefaults() {
  try {
    const r = await fetch(chrome.runtime.getURL('bridge-config.json'))
    if (!r.ok) return {}
    const j = await r.json()
    const out = {}
    if (typeof j.host === 'string' && j.host) out.host = j.host
    if (Number(j.port)) out.port = Number(j.port)
    if (typeof j.token === 'string' && j.token) out.token = j.token
    if (Array.isArray(j.hosts)) out.hosts = j.hosts.filter((h) => typeof h === 'string' && h)
    return out
  } catch {
    return {}
  }
}

async function loadCfg() {
  const fromFile = await fileDefaults()
  let next = { ...DEFAULTS, ...fromFile }
  try {
    next = await chrome.storage.sync.get(next)
  } catch {}
  // The app-written config mirrors the app's .env, so it wins over whatever this extension had
  // saved earlier (a stale default token would otherwise sit there "connected" forever) — unless
  // the user saved the options page deliberately (`custom`), in which case their values win.
  if (!next.custom) for (const k of ['host', 'port', 'token']) if (fromFile[k] != null) next[k] = fromFile[k]
  // Whether the Ghost-Prime PC app may drive this browser (the poll loop below). The extension also
  // works on its own (agent.js in the side panel), so this is off unless the app deployed this copy
  // (it writes bridge-config.json) or the user turned it on in the panel's settings.
  try {
    const { appControl } = await chrome.storage.local.get('appControl')
    next.appControl = appControl ?? Object.keys(fromFile).length > 0
  } catch {
    next.appControl = Object.keys(fromFile).length > 0
  }
  // The same folder can be loaded in the Linux Chrome (bridge at 127.0.0.1) or in the Chrome OS host
  // browser (bridge at penguin.linux.test): probe the candidates and keep the first that answers.
  const candidates = next.custom ? [next.host] : [...new Set([next.host, ...(fromFile.hosts || [])].filter(Boolean))]
  if (candidates.length > 1) {
    for (const h of candidates) {
      try {
        const ctl = new AbortController()
        const t = setTimeout(() => ctl.abort(), 1500)
        const r = await fetch(`http://${h}:${next.port}/ping?token=${encodeURIComponent(next.token)}`, { signal: ctl.signal })
        clearTimeout(t)
        if (r.ok) {
          next.host = h
          break
        }
      } catch {}
    }
  }
  return (cfg = next)
}

// Stable per-install identity for the bridge's device registry, so two browsers / profiles running
// this extension show up as two devices (browser_list_browsers) instead of collapsing into one and
// evicting each other's held poll. storage.local is per-profile (sync would share the id across
// signed-in profiles; session wouldn't survive a browser restart).
let deviceId = null
async function loadDeviceId() {
  if (deviceId) return deviceId
  try {
    const s = await chrome.storage.local.get('deviceId')
    deviceId = s.deviceId || crypto.randomUUID()
    if (!s.deviceId) await chrome.storage.local.set({ deviceId })
  } catch {
    deviceId = deviceId || crypto.randomUUID()
  }
  return deviceId
}
// Browser brand for the device list ("Chrome", "Brave", "Microsoft Edge", …).
function browserBrand() {
  const brands = (navigator.userAgentData && navigator.userAgentData.brands) || []
  return brands.map((b) => b.brand).find((b) => !/Not.?A.?Brand|Chromium/i.test(b)) || 'Chrome'
}

// Ghost-Prime works in its OWN tab, inside a dedicated "Ghost-Prime" tab group — so it never
// hijacks the tab you're looking at (no more loading Gmail over your YouTube tab). When the app
// turns on "current tab" mode it instead acts on the tab you're focused on (see resolveTab).
let ghostTabId = null
let ghostGroupId = null
const GHOST_GROUP_TITLE = 'Ghost-Prime'

// MV3 service workers are torn down when idle and restarted on demand, which wipes the two ids
// above — so without this, every restart "forgot" its tab and created a brand-new one (that's the
// pile-of-Ghost-tabs bug). Persist in session storage (survives SW restarts, clears when Chrome
// fully closes — which is fine, since tab ids don't survive a browser restart anyway).
async function loadGhostRefs() {
  try {
    const s = await chrome.storage.session.get(['ghostTabId', 'ghostGroupId'])
    if (s.ghostTabId != null) ghostTabId = s.ghostTabId
    if (s.ghostGroupId != null) ghostGroupId = s.ghostGroupId
  } catch {}
}
async function saveGhostRefs() {
  try {
    await chrome.storage.session.set({ ghostTabId, ghostGroupId })
  } catch {}
}

async function tabExists(id) {
  if (id == null) return false
  try {
    await chrome.tabs.get(id)
    return true
  } catch {
    return false
  }
}

async function groupExists(id) {
  if (id == null) return false
  try {
    await chrome.tabGroups.get(id)
    return true
  } catch {
    return false
  }
}

// If we lost our ids but a "Ghost-Prime" group still exists on screen, adopt it (and one of its
// tabs) instead of spawning yet another. The second line of defense against duplicate tabs/groups.
async function recoverGhostTab() {
  try {
    const groups = await chrome.tabGroups.query({ title: GHOST_GROUP_TITLE })
    if (groups.length) {
      ghostGroupId = groups[0].id
      const tabs = await chrome.tabs.query({ groupId: ghostGroupId })
      if (tabs.length) {
        ghostTabId = tabs[0].id
        return true
      }
    }
  } catch {}
  return false
}

async function addToGroup(tabId) {
  try {
    if (await groupExists(ghostGroupId)) {
      await chrome.tabs.group({ tabIds: tabId, groupId: ghostGroupId })
    } else {
      ghostGroupId = await chrome.tabs.group({ tabIds: tabId })
      await chrome.tabGroups.update(ghostGroupId, { title: GHOST_GROUP_TITLE, color: 'cyan' })
    }
  } catch {
    // tab groups unsupported / failed — not fatal; the tab still works, just ungrouped
  }
}

// Ghost's working tab — created in its group if missing/closed. active=true brings it forward
// (only when GHOST_BROWSER_FOCUS is on, so you can watch); by default it stays in the background.
async function ghostTab(active = false) {
  await loadGhostRefs() // the SW may have restarted since the last command
  if (!(await tabExists(ghostTabId))) {
    if (!(await recoverGhostTab()) || !(await tabExists(ghostTabId))) {
      const tab = await chrome.tabs.create({ url: 'about:blank', active })
      ghostTabId = tab.id
      await addToGroup(tab.id)
    }
  }
  if (active) await chrome.tabs.update(ghostTabId, { active: true }).catch(() => {})
  await saveGhostRefs()
  return chrome.tabs.get(ghostTabId)
}

// The currently focused tab — what "act on the tab I'm looking at" targets. Falls back to Ghost's
// own tab if there's no usable active tab (e.g. only the side panel is focused).
async function activeTab() {
  try {
    let [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
    if (!t) [t] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (t && t.id != null) return t
  } catch {}
  return null
}

// Pick the tab a command runs against. target:'active' → your focused tab; otherwise Ghost's own
// tab. We DON'T bring the tab to the foreground — every action (navigate, type, click, scroll, even
// screenshot) runs against the tab in the BACKGROUND, so the bot keeps working while you're on a
// different tab or in another app. Set GHOST_BROWSER_FOCUS=1 (app side → args.focus) to bring
// Ghost's tab forward so you can watch it work.
const CLOSED = 'The tab this was working in was closed, so nothing was done. Ask the user how to go on, or list the open tabs and choose one.'
async function resolveTab(cmd, args) {
  // Explicit tab pin (from browser_use_tab) wins — lets the agent act on a chosen tab/window even
  // when several Chrome windows are open.
  if (args && args.tabId != null) {
    try {
      const t = await chrome.tabs.get(args.tabId)
      if (t && t.id != null) return t
    } catch {}
    // Closed meanwhile. The tab the user happens to look at is not a substitute: the next action would
    // land in whatever they have open there, half-written letters included.
    if (args.target === 'active') throw new Error(CLOSED)
  }
  if (args && args.target === 'active') {
    const t = await activeTab()
    if (t) return t
  }
  return ghostTab(!!(args && args.focus))
}

// ---- Per-site permissions ----
// The app sends the current policy with every tab-touching command (args.policy), so the check
// happens where the real URL is known and needs no separate sync. Shape:
//   { mode: 'open' | 'strict', allow: ['github.com', ...], block: ['*.bank.com', ...] }
// On top of it come the sites the user turned Ghost-Prime off for in the toolbar popup (`off`): they count for
// everything that is done in this browser, whether the app or the side panel asks for it.
async function rulesFor(args) {
  const { blockedSites } = await chrome.storage.local.get({ blockedSites: [] }).catch(() => ({}))
  return { ...args.policy, off: blockedSites || [] }
}
const hasRules = (p) => !!(p.off.length || p.block?.length || p.mode === 'strict')
function hostMatches(host, pattern) {
  if (!host || !pattern) return false
  // A trailing dot is the same host ("facebook.com." = "facebook.com"): strip it on both sides.
  host = host.toLowerCase().replace(/\.+$/, '').replace(/^www\./, '')
  let p = String(pattern).toLowerCase().trim().replace(/\.+$/, '').replace(/^www\./, '')
  if (p.startsWith('*.')) p = p.slice(2)
  if (!p) return false
  return host === p || host.endsWith('.' + p)
}
// ms per character to type at on this URL, from policy.typing ({ domain: ms }); 0 = instant.
function typingDelayFor(policy, url) {
  let host
  try {
    host = new URL(url).hostname
  } catch {
    return 0
  }
  let best = 0
  let bestLen = -1
  for (const [dom, ms] of Object.entries(policy?.typing || {})) {
    if (hostMatches(host, dom) && dom.length > bestLen && Number(ms) > 0) {
      best = Math.min(Number(ms), 1000)
      bestLen = dom.length
    }
  }
  return best
}
// An address as Chrome opens it: "example.com:8080/x" reads like the scheme "example.com:", but goes to that host. The
// source of a page, and what a page made itself, are its site's.
const opens = (url) => new URL(new URL(url).href.replace(/^(view-source:|blob:|filesystem:)+/, '').replace(/^(?=[\w+-]*\.[\w+.-]*:|[\w+-]+:\d+([/\\]|$))/, 'http://'))
function siteCheck(policy, url) {
  if (!policy || !url) return { ok: true }
  let host
  try {
    const u = opens(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: true } // about:/chrome:/file: — not gated here
    host = u.hostname
  } catch {
    return { ok: true }
  }
  const no = (reason) => ({ ok: false, host, reason })
  const off = (policy.off || []).find((p) => hostMatches(host, p))
  if (off) return no(`Ghost-Prime is turned off for ${off} in this browser. To turn it on again, open that site, click the Ghost-Prime icon in the toolbar and turn on the switch.`)
  const block = policy.block || []
  if (block.some((p) => hostMatches(host, p))) return no(`${host} is on Ghost-Prime's blocked-sites list. Remove it in the app (Settings → Site access) to act here.`)
  if (policy.mode === 'strict') {
    const allow = policy.allow || []
    if (!allow.some((p) => hostMatches(host, p))) return no(`Site access is in strict mode and ${host} isn't on the allow-list. Add it in the app (Settings → Site access) to act here.`)
  }
  return { ok: true }
}

// When each tab last started a navigation — so waitForNavigation right after a click that already
// finished loading still reports navigated:true (mirrors the Playwright path's 3s "recent" window).
const lastNavAt = new Map()
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading' || info.url) lastNavAt.set(tabId, Date.now())
})
chrome.tabs.onRemoved?.addListener((tabId) => lastNavAt.delete(tabId))

// ---- Time budgets ----
// The bridge counts this device as gone once ~30s pass without a poll, and we can't poll while a
// command runs — so every command must finish (or be cut off by the watchdog, commandBudget) well
// inside that window, and inside the app's own per-command timeout (browser.js sendCommand).
const NAV_WAIT_MS = 24000 // navigate / back / forward / reload: how long to wait for 'complete'
const READ_WAIT_MS = 22000 // readPages: per-page load wait (pages load in parallel)
const WAIT_CAP_MS = 24000 // waitFor / waitForNavigation: the most a caller's timeoutMs can buy

// Resolves true once the tab reports status 'complete', false if `timeout` passes first (a slow
// page — still usable, just reported as partial — or a renderer frozen by a load-time dialog) or the
// tab is closed.
function waitComplete(tabId, timeout = NAV_WAIT_MS) {
  return new Promise((resolve) => {
    const done = (complete) => {
      clearTimeout(to)
      chrome.tabs.onUpdated.removeListener(listener)
      chrome.tabs.onRemoved.removeListener(gone)
      resolve(complete)
    }
    const to = setTimeout(() => done(false), timeout)
    const listener = (id, info) => {
      if (id === tabId && info.status === 'complete') done(true)
    }
    const gone = (id) => {
      if (id === tabId) done(false)
    }
    chrome.tabs.onUpdated.addListener(listener)
    chrome.tabs.onRemoved.addListener(gone)
  })
}

// ---- One thing at a time ----
// The PC app and the side panels share the tabs, their dialogs and the debugger. So commands for the same tab wait for
// each other, whoever sent them; other tabs go on meanwhile. Each command is a job (runGuarded):
//   { cmd, args, task, until, tabId, waits, over, ended, giveUp }
// Nothing holds up a tab for good. A job ends for the others as soon as it is given up, even if its page never answers,
// and when Chrome stops this worker the lines are gone with it.
const jobs = new Set() // the ones on their way
const lines = new Map() // tab id → a promise: everything in line for that tab has ended

async function myTurn(job, tabId) {
  const before = lines.get(tabId)
  const all = Promise.all([before, job.ended])
  lines.set(tabId, all)
  all.then(() => lines.get(tabId) === all && lines.delete(tabId))
  await before
  if (before && !left(job, 1)) throw new WedgedError() // too late to begin
  step(job)
  job.waits = false
  job.tabId = tabId
}

// Before everything a job does to a page or a tab: one that was given up stops here instead of acting late, while the
// next one is already at work.
function step(job) {
  if (job.over) throw new Error('given up')
}

// What a job may still take of `ms`. Its time runs from when it came in, the wait for its turn included, so that it
// always answers before the app stops waiting for it.
const left = (job, ms) => Math.max(0, Math.min(ms, job.until - Date.now() - 1500))

// ---- Frames ----
// A page holds frames of other sites, and what is allowed counts for each by its own address. So a command first looks
// which documents the tab has, and then reads and acts by the id of a document, not by its place in the page: a frame
// that goes to another site in the meantime is another document.

// Injected in every frame: its address, its place in the page ("2,0" is the first frame in the third one; -1 in a shadow
// tree, whose frames a page doesn't count), its size, and the number of its own frame that has the keyboard.
function frameInPage() {
  const numberOf = (frame, frames) => {
    let i = frames.length
    while (i-- && frames[i] !== frame);
    return i
  }
  const path = []
  for (let w = window; w !== w.parent; w = w.parent) path.unshift(numberOf(w, w.parent))
  const shadow = (el) => (el instanceof HTMLElement ? (chrome.dom?.openOrClosedShadowRoot(el) ?? el.shadowRoot) : null)
  let el = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement').get.call(document) // a page can name an element so
  while (shadow(el)?.activeElement) el = shadow(el).activeElement
  const keys = /^(I?FRAME|OBJECT|EMBED)$/.test(el?.tagName) ? numberOf(el.contentWindow, window) : null
  return { url: location.href, origin: self.origin, path: path.join(), w: innerWidth, h: innerHeight, keys, loading: document.readyState === 'loading' }
}

const parentOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf(',')))
const inSight = (frame) => frame.w > 20 && frame.h > 20

/** The documents of a tab: `open` may be read and acted in, `off` may not. `top` is the page itself, `note` says what is left out. */
async function look(tabId, policy, wait = 0) {
  const everywhere = (func, injectImmediately) => chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, injectImmediately })
  // Frames that are still coming (a card form after a click) get this long. One that never finishes loading holds up nothing.
  const until = Date.now() + wait
  let found
  do {
    if (wait) await Promise.race([everywhere(() => {}, false), sleep(until - Date.now())])
    found = await everywhere(frameInPage, true)
  } while (found.some((f) => f.result?.loading) && Date.now() < until)
  const all = found.filter((f) => f.result).map((f) => ({ id: f.documentId, ...f.result }))
  all.sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true })) // as in the page, and what holds a frame before it
  for (const f of all) {
    // A frame without an address of its own (about:blank, srcdoc) is of the site whose origin it has. With a sandbox it
    // has none: then it goes with the frame it is in, like everything else in one that is off.
    f.gate = [f.url, f.origin].map((u) => siteCheck(policy, u)).find((g) => !g.ok) || (f.path && all.find((p) => p.gate && p.path === parentOf(f.path) && p !== f)?.gate) || null
  }
  const top = all.find((f) => !f.path)
  if (!top) throw new Error(GONE)
  const off = all.filter((f) => f.gate)
  const hosts = [...new Set(off.filter(inSight).map((f) => f.gate.host))]
  const names = hosts.slice(0, 3).join(', ') + (hosts.length > 3 ? ` and ${hosts.length - 3} more` : '')
  const note = hosts.length ? `${hosts.length > 1 ? `Parts of this page were left out (${names})` : 'A part of this page was left out'}. ${off.find(inSight).gate.reason}` : ''
  return { top, open: all.filter((f) => !f.gate), off, note }
}

/** The same for a job, whose page itself has to be allowed: it can be another one by now than when its turn came. */
async function lookFor(job, first) {
  const wait = first && !/^(scroll|find|waitFor)$/.test(job.cmd) ? 2000 : 0 // those are about the page itself only
  const seen = await look(job.tabId, await rulesFor(job.args), wait)
  if (seen.top.gate) throw new Error(seen.top.gate.reason)
  return seen
}

// Runs a function in these documents. A frame that is gone by now is left out; without the page itself there is no answer.
async function inject(job, docs, func, arg = {}, world = 'ISOLATED') {
  step(job)
  const one = (d) => chrome.scripting.executeScript({ target: { tabId: job.tabId, documentIds: [d.id] }, world, func, args: [arg], injectImmediately: !!d.path }) // look has waited for the frames
  return (await Promise.all(docs.map((d) => one(d).catch((e) => {
    if (d.path) return []
    throw e
  })))).flat()
}

// A page can make way for another one in the middle of a command (a login that sends you on).
const GONE = 'The page changed in the middle of this. Look at it again before you go on.'
const isGone = (e) => e.message === GONE || /^(No document with id|Frame with ID \d+ was removed)/.test(e.message)

// Reading starts over then, with the new page, if that one is allowed.
async function reading(job, read) {
  for (let i = 0; ; i++) {
    try {
      const seen = await lookFor(job, true)
      const r = await read(seen)
      return seen.note ? { ...r, note: r.note ? `${r.note} ${seen.note}` : seen.note } : r
    } catch (e) {
      if (i >= 2 || !(e.again || isGone(e))) throw e
    }
  }
}

// Act in exactly ONE frame: probe every frame (func with { probe: true } only reports a match), pick
// the top document if it matched, else the first subframe that did, and run the real action there.
// Returns the probe results too so callers can build their not-found / options errors as before.
async function actInOneFrame(job, docs, func, args) {
  let frames
  let hits = []
  // A page that is still being built, as right after the click that opened it, gets a moment for the rest.
  for (let look = 0; look < 6 && !hits.length; look++) {
    if (look) await new Promise((r) => setTimeout(r, 300))
    frames = await inject(job, docs, func, { ...args, probe: true })
    if (frames.some((f) => f?.result?.invalid)) break
    hits = frames.filter((f) => f?.result?.ok)
  }
  if (!hits.length) return { frames, result: null }
  const hit = hits.find((f) => f.frameId === 0) || hits[0]
  const [act] = await inject(job, docs.filter((d) => d.id === hit.documentId), func, { ...args, until: job.until })
  return { frames, result: act?.result }
}

// ---- Keyboard via the Chrome DevTools Protocol (debugger) ----
// chrome.scripting can set <input>.value, but it CANNOT type into editors that render their own
// surface (Google Docs/Slides on a canvas, Monaco, Notion). Those need real keyboard events sent
// to whatever element has focus. CDP's Input.insertText / Input.dispatchKeyEvent do exactly that.

// CDP modifier bitmask.
const CDP_MOD = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, super: 4, shift: 8 }
// Non-printable / named keys → the fields CDP wants. (Printable single chars are derived below.)
const CDP_KEYS = {
  enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', vk: 9 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  esc: { key: 'Escape', code: 'Escape', vk: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  delete: { key: 'Delete', code: 'Delete', vk: 46 },
  del: { key: 'Delete', code: 'Delete', vk: 46 },
  space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  home: { key: 'Home', code: 'Home', vk: 36 },
  end: { key: 'End', code: 'End', vk: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 }
}

// Turn one combo string ("Control+V", "Enter", "Shift+ArrowRight", "a") into a CDP keyDown/keyUp pair.
function cdpKeyEvents(combo) {
  let modifiers = 0
  let main = null
  for (const raw of String(combo).split('+')) {
    const p = raw.trim()
    if (!p) continue
    const lp = p.toLowerCase()
    if (lp in CDP_MOD && p.length > 1) modifiers |= CDP_MOD[lp]
    else main = p
  }
  if (!main) return null
  let def = CDP_KEYS[main.toLowerCase()]
  if (!def) {
    // A single printable character: derive code/virtual-key from it.
    const ch = main.length === 1 ? main : null
    if (!ch) return null
    const upper = ch.toUpperCase()
    const code = /[a-zA-Z]/.test(ch) ? `Key${upper}` : /[0-9]/.test(ch) ? `Digit${ch}` : undefined
    def = { key: ch, code, vk: upper.charCodeAt(0), text: ch }
  }
  const base = { modifiers, key: def.key, code: def.code, windowsVirtualKeyCode: def.vk, nativeVirtualKeyCode: def.vk }
  // Send `text` only for a bare printable key (no modifiers) so it actually inserts a character;
  // with Ctrl/Alt/Meta held it's a shortcut (paste, select-all…) and must carry no text.
  const down = { type: def.text && !modifiers ? 'keyDown' : 'rawKeyDown', ...base }
  if (def.text && !modifiers) down.text = def.text
  return [down, { type: 'keyUp', ...base }]
}

function cdpSend(target, method, params) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand(target, method, params || {}, (res) => {
      const e = chrome.runtime.lastError
      e ? reject(new Error(e.message)) : resolve(res)
    })
  })
}

// ---- JavaScript dialogs ----
// A page's alert()/confirm()/prompt() is a MODAL that freezes the renderer: chrome.scripting and
// CDP calls into that tab never return until someone dismisses it — and on Ghost's background tab
// nobody even sees it. Three layers keep the agent moving, mirroring the Playwright backend:
//   1. Before every action that can trigger one (click/fill/clickAt/pressKey/hover) a MAIN-world
//      guard replaces window.alert/confirm/prompt with auto-answering versions that record what was
//      asked (installDialogGuardInPage). Covers the common case with no debugger banner at all.
//   2. While the debugger is attached (keyboard, screenshots), Page.javascriptDialogOpening is
//      answered over CDP (dialogs raised from a load or a timer, where the guard isn't installed yet).
//   3. A per-command watchdog (runGuarded) so a wedged tab times out with a clear error instead of
//      stalling the poll loop — and tries Page.handleJavaScriptDialog to unblock it.
// Policy comes from the app (args.dialogs = GHOST_BROWSER_DIALOGS): 'accept' (default — the agent
// triggered the action on purpose, so confirm() gets OK and prompt() its default) or 'dismiss'.
// alert() is always acknowledged. Every answered dialog is reported in the action result's events.
const tabDialogs = new Map() // tab id → { policy, events }: how the last command there wants them answered, and the ones answered over CDP since
function dialogsOf(tabId) {
  if (!tabDialogs.has(tabId)) tabDialogs.set(tabId, { policy: 'accept', events: [] })
  return tabDialogs.get(tabId)
}
chrome.tabs.onRemoved?.addListener((tabId) => tabDialogs.delete(tabId))

// Injected in the page's MAIN world (all frames): install (or re-policy) the dialog guard.
// The guard is TEMPORARY: it wraps the page's alert/confirm/prompt only around Ghost's own action
// and hands them back afterwards — collectEvents() restores them right after the action's dialogs
// are drained, and as a safety net the guard restores itself GUARD_TTL_MS after it was armed. In
// active-tab mode this is the tab the user is looking at, so a permanent hijack would silently
// answer the user's own "Delete account?" confirm() and swallow alerts they should see.
function installDialogGuardInPage({ accept, ttlMs }) {
  const w = window
  let g = w.__ghostDialogGuard
  if (g && g.installed) {
    g.accept = !!accept
    clearTimeout(g.timer)
    g.timer = setTimeout(g.restore, ttlMs)
    return true
  }
  if (!g) {
    g = { accept: !!accept, events: [], installed: false, native: null, timer: null, restore: null }
    try {
      Object.defineProperty(w, '__ghostDialogGuard', { value: g, configurable: true, enumerable: false })
    } catch {
      return false
    }
  }
  g.accept = !!accept
  const rec = (type, message, action, value) => {
    g.events.push({ kind: 'dialog', type, message: String(message ?? '').slice(0, 500), action })
    if (g.events.length > 20) g.events.shift()
    return value
  }
  try {
    g.native = { alert: w.alert, confirm: w.confirm, prompt: w.prompt }
    w.alert = (m) => rec('alert', m, 'accepted', undefined)
    w.confirm = (m) => rec('confirm', m, g.accept ? 'accepted' : 'dismissed', g.accept)
    w.prompt = (m, d) => rec('prompt', m, g.accept ? 'accepted' : 'dismissed', g.accept ? String(d ?? '') : null)
  } catch {
    return false
  }
  g.installed = true
  g.restore = () => {
    if (!g.installed) return
    g.installed = false
    clearTimeout(g.timer)
    g.timer = null
    try {
      w.alert = g.native.alert
      w.confirm = g.native.confirm
      w.prompt = g.native.prompt
    } catch {}
    g.native = null
  }
  g.timer = setTimeout(g.restore, ttlMs)
  return true
}

// Injected in the MAIN world: hand back (and clear) the dialogs the guard answered, then give the
// page its own alert/confirm/prompt back (the action that armed the guard is over). Recorded
// events survive a self-expired guard, so nothing is lost if the drain comes after the TTL.
function drainDialogsInPage() {
  const w = window
  const g = w.__ghostDialogGuard
  if (!g) return []
  const events = g.events.length ? g.events.splice(0) : []
  try {
    if (g.restore) g.restore()
    delete w.__ghostDialogGuard
  } catch {}
  return events
}

// Injected in the MAIN world: restore the page's dialogs without reporting anything (used when a
// command bails out before its events are collected).
function uninstallDialogGuardInPage() {
  const w = window
  const g = w.__ghostDialogGuard
  if (!g) return false
  try {
    if (g.restore) g.restore()
    if (!g.events.length) delete w.__ghostDialogGuard
  } catch {}
  return true
}

// How long an armed guard stays in place if nobody drains it (a command that threw or timed out).
const GUARD_TTL_MS = 3000

async function installDialogGuard(job, docs) {
  job.guarded = docs
  await inject(job, docs, installDialogGuardInPage, { accept: dialogsOf(job.tabId).policy !== 'dismiss', ttlMs: GUARD_TTL_MS }, 'MAIN')
}

// Restore the page's dialogs when a command fails/times out before collectEvents() ran. Raced so a
// frozen renderer can't stall us; the in-page TTL restores them anyway shortly after.
async function uninstallDialogGuard(job) {
  await Promise.race([Promise.all(inGuarded(job, uninstallDialogGuardInPage)), sleep(1000)])
}

// A function in the documents that got the guard. The ones that are gone took it with them.
const inGuarded = ({ tabId, guarded = [] }, func) =>
  guarded.map((d) => chrome.scripting.executeScript({ target: { tabId, documentIds: [d.id] }, world: 'MAIN', func, injectImmediately: true }).catch(() => []))

// Everything notable since the last action result: guard-answered dialogs from every frame, then
// the ones handled over CDP. Returned as `events` (the app formats them for the agent).
async function collectEvents(job) {
  const frames = (await Promise.all(inGuarded(job, drainDialogsInPage))).flat()
  return [...frames.flatMap((f) => f?.result || []), ...dialogsOf(job.tabId).events.splice(0)]
}

// Layer 2: dialogs that open while the debugger is attached (Page.enable is on for every session).
chrome.debugger.onEvent?.addListener((source, method, params) => {
  if (method !== 'Page.javascriptDialogOpening' || !source || source.tabId == null) return
  const { policy, events } = dialogsOf(source.tabId)
  const type = (params && params.type) || 'alert'
  const accept = type === 'alert' || type === 'beforeunload' || policy !== 'dismiss'
  const opts = { accept }
  if (accept && type === 'prompt') opts.promptText = (params && params.defaultPrompt) || ''
  const note = (action) => {
    events.push({ kind: 'dialog', type, message: String((params && params.message) || '').slice(0, 500), action })
    if (events.length > 20) events.shift()
  }
  cdpSend({ tabId: source.tabId }, 'Page.handleJavaScriptDialog', opts).then(() => note(accept ? 'accepted' : 'dismissed'), () => note('closed'))
})

// Ctrl/Cmd + C/V/X → 'copy' | 'paste' | 'cut' | null. These go through the real system clipboard
// (the app passes clipboardText in for paste and reads `copied` back out) — a synthetic Ctrl+V
// won't make Chrome paste, and a synthetic Ctrl+C won't write the clipboard.
function clipboardIntent(combo) {
  const parts = String(combo).toLowerCase().split('+').map((s) => s.trim()).filter(Boolean)
  if (parts.length < 2) return null
  const hasMod = parts.slice(0, -1).some((p) => ['ctrl', 'control', 'cmd', 'command', 'meta', 'super'].includes(p))
  if (!hasMod) return null
  return { c: 'copy', v: 'paste', x: 'cut' }[parts[parts.length - 1]] || null
}

// Injected: the current selection — handles <input>/<textarea> carets and normal page selections.
function getSelectionInPage() {
  const el = document.activeElement
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && typeof el.selectionStart === 'number') {
    return el.value.slice(el.selectionStart, el.selectionEnd)
  }
  const s = window.getSelection()
  return s ? s.toString() : ''
}

// Reusable debugger sessions. The CDP keyboard / background screenshot need chrome.debugger, which
// shows a "started debugging this browser" banner while attached. Re-attaching per command made the
// banner FLICKER on every keystroke and screenshot — so instead we attach once, keep the session
// warm for a short idle window (so a burst of CDP ops reuses it), then auto-detach so the banner
// clears once the agent pauses. Each tab has its own, because commands in different tabs run side by side.
// pinnedUntil: keep the session on this tab past the idle window (set after a wedge, so a retry's
// load-time dialog is answered over CDP instead of freezing the tab again — see recoverWedgedTab).
const sessions = new Map() // tab id → { timer, pinnedUntil }

const attach = (tabId) => new Promise((resolve, reject) => {
  chrome.debugger.attach({ tabId }, '1.3', () => {
    const e = chrome.runtime.lastError
    e ? reject(new Error(e.message + ' (close DevTools on this tab if it is open, then retry)')) : resolve()
  })
})
const detach = (tabId) => new Promise((r) => chrome.debugger.detach({ tabId }, () => { void chrome.runtime.lastError; r() }))

function detachDebugger(tabId) {
  clearTimeout(sessions.get(tabId)?.timer)
  sessions.delete(tabId)
  return detach(tabId)
}

// (Re)arm the idle auto-detach: the usual short warm window, or the pin's remainder if longer. While a command is at
// work in the tab, or waits for it, the session stays.
function scheduleDetach(tabId) {
  const s = sessions.get(tabId)
  if (!s) return
  clearTimeout(s.timer)
  s.timer = setTimeout(() => (lines.has(tabId) ? scheduleDetach(tabId) : detachDebugger(tabId)), Math.max(1800, s.pinnedUntil - Date.now()))
}

// Chrome detached us (DevTools opened, or the tab navigated/closed) — drop our state so the next
// command re-attaches cleanly instead of erroring on a stale session.
chrome.debugger.onDetach?.addListener((source) => {
  if (!source || !sessions.has(source.tabId)) return
  clearTimeout(sessions.get(source.tabId).timer)
  sessions.delete(source.tabId)
})

async function withDebugger(tabId, fn) {
  if (!sessions.has(tabId)) {
    // A worker that Chrome stopped and started again doesn't know of its session from before, but that one still holds
    // the tab: let go of it first, and try once more.
    await attach(tabId).catch(() => detach(tabId).then(() => attach(tabId)))
    sessions.set(tabId, { timer: null, pinnedUntil: 0, since: Date.now() })
    scheduleDetach(tabId)
    // Page events on for the whole session so Page.javascriptDialogOpening reaches the handler above.
    // Raced: a renderer frozen behind a modal dialog never answers, and the attach must still be
    // usable for the Page.handleJavaScriptDialog that unfreezes it (recoverWedgedTab).
    await Promise.race([cdpSend({ tabId }, 'Page.enable'), sleep(1500)]).catch(() => {})
  }
  try {
    return await fn({ tabId })
  } finally {
    scheduleDetach(tabId) // keep warm, then auto-detach
  }
}

// ---- Injected page functions (must be fully self-contained) ----

// `probe`: only report whether a match exists in this frame — don't act. The background probes every
// frame, then runs the real click in exactly one (actInOneFrame) so a label present in the page AND
// an iframe isn't clicked twice.
// `until`: when the command that wants this is given up. A page that was frozen may only get to it after that.
function clickInPage({ selector, text, double, button, probe, until }) {
  if (until < Date.now()) return { ok: false }
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'
  }
  const fire = (el) => {
    if (probe) return true
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    const btn = button === 'right' ? 2 : button === 'middle' ? 1 : 0
    if (double) {
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, button: btn }))
      return true
    }
    if (btn === 2) el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
    else el.click()
    return true
  }
  if (text && String(text).trim()) {
    const t = String(text).trim().toLowerCase()
    const sel = 'button, a, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], input[type="submit"], input[type="button"], summary'
    const controls = [...document.querySelectorAll(sel)].filter(visible)
    const label = (e) => (e.getAttribute('aria-label') || e.innerText || e.value || e.title || '').trim().toLowerCase()
    // If the only match is a plain text leaf (a <span> inside a button), climb to the nearest real
    // clickable ancestor so the click lands on the control rather than the inner node.
    const clickableAncestor = (node) => {
      for (let e = node; e && e !== document.body; e = e.parentElement) {
        if (e.matches?.(sel) || typeof e.onclick === 'function' || e.getAttribute?.('tabindex') === '0') return e
      }
      return node
    }
    let el = controls.find((e) => label(e) === t) || controls.find((e) => label(e).includes(t))
    if (!el) {
      const leaf = [...document.querySelectorAll('*')].find(
        (e) => visible(e) && e.childElementCount === 0 && (e.innerText || '').trim().toLowerCase().includes(t)
      )
      if (leaf) el = clickableAncestor(leaf)
    }
    if (el) return { ok: fire(el) }
    const clickables = controls
      .map((e) => (e.getAttribute('aria-label') || e.innerText || e.value || e.title || '').trim().replace(/\s+/g, ' '))
      .filter(Boolean)
      .slice(0, 25)
    return { ok: false, clickables }
  }
  if (selector) {
    let el = null
    try {
      el = [...document.querySelectorAll(selector)].find(visible) || document.querySelector(selector)
    } catch {
      return { ok: false, invalid: true }
    }
    if (el) return { ok: fire(el) }
  }
  return { ok: false, clickables: [] }
}

// For the side panel's approval card: what a click, or Enter, would set off, in the words of the element itself.
// The element a click means is found by its text as in clickInPage (but line breaks don't count) and gets a selector of
// its own, so that this very one is clicked once the user has agreed. Enter goes to the focused control or to the button
// of its form. Without one the page itself decides what Enter does: then it is the nearest button that is `risky` (the
// source of agent.js's expression), or a message box that has none.
function aimInPage({ selector, text, keys, risky }) {
  const BUTTONS = 'button, [role="button"], input[type="submit"], input[type="button"], input[type="image"]'
  const CONTROLS = `${BUTTONS}, a, [role="link"], [role="menuitem"], [role="tab"], [role="option"], summary`
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'
  }
  const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
  const words = (...all) => [...new Set(all.map(clean).filter(Boolean))].join(' / ').slice(0, 200)
  // What is on it and what a screen reader says can differ, and either one can be the one that says "Pay".
  const says = (el) => words(el.getAttribute('aria-label'), el.innerText, el.tagName === 'INPUT' && el.matches(BUTTONS) ? el.value || el.alt : '', el.title)

  if (keys) {
    let el = document.activeElement || document.documentElement
    while (el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
    if (/^I?FRAME$/.test(el.tagName)) return { inFrame: true }
    if (window !== top && el === document.body) return {}
    const isRisky = new RegExp(risky, 'iu')
    const ask = (b) => (isRisky.test(says(b)) ? { label: says(b) } : {})
    if (el.matches(CONTROLS)) return ask(el)
    if (!/enter|return/i.test(keys)) return {} // a space in a text
    const field = words(el.getAttribute('aria-label'), el.placeholder, el.getAttribute('aria-placeholder'), el.labels?.[0]?.innerText, el.title)
    if (/(?<!re)search|suche|recherche|shakisha/i.test(`${field} ${el.type} ${el.name} ${el.id} ${el.getAttribute('role')}`)) return {}
    const button = [...((el.form || el.closest('form'))?.elements || [])].find((b) => b.type === 'submit')
    if (button && says(button)) return ask(button)
    const all = [...document.querySelectorAll(BUTTONS)].filter((b) => visible(b) && isRisky.test(says(b)))
    for (let n = el; n && all.length; n = n.parentElement || n.getRootNode().host) {
      const near = all.find((b) => n.contains(b))
      if (near) return ask(near)
    }
    return /message|comment|repl(y|ies)|nachricht|kommentar|antwort|réponse|ubutumwa/i.test(field) ? { label: field, field: true } : {}
  }

  const all = [...document.querySelectorAll(CONTROLS)].filter(visible)
  let el = null
  if (selector) el = [...document.querySelectorAll(selector)].find(visible) || document.querySelector(selector)
  else if (clean(text)) {
    const t = clean(text).toLowerCase()
    const label = (e) => clean(e.getAttribute('aria-label') || e.innerText || e.value || e.title).toLowerCase()
    el = all.find((e) => label(e) === t) || all.find((e) => label(e).includes(t))
    if (!el) {
      const leaf = [...document.querySelectorAll('*')].find((e) => visible(e) && !e.childElementCount && clean(e.innerText).toLowerCase().includes(t))
      const pressable = (e) => e.matches(CONTROLS) || typeof e.onclick === 'function' || e.getAttribute('tabindex') === '0'
      for (el = leaf; el && el !== document.body && !pressable(el); ) el = el.parentElement
      if (!el || el === document.body) el = leaf
    }
  }
  if (!el) return { clickables: all.map(says).filter(Boolean).slice(0, 25) }
  if (!el.hasAttribute('data-ghost-ref')) el.setAttribute('data-ghost-ref', `aim:${Math.random().toString(36).slice(2)}`)
  return { label: says(el), selector: `[data-ghost-ref="${el.getAttribute('data-ghost-ref')}"]` }
}

function fillInPage({ selector, label, value, probe, until }) {
  if (until < Date.now()) return { ok: false }
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none'
  }
  let el = null
  if (selector) {
    try {
      el = [...document.querySelectorAll(selector)].find(visible) || document.querySelector(selector)
    } catch {}
  }
  if (!el && label) {
    const l = String(label).trim().toLowerCase()
    el = [...document.querySelectorAll('input, textarea, select, [contenteditable="true"]')].filter(visible).find((e) => {
      const al = (e.getAttribute('aria-label') || e.placeholder || '').trim().toLowerCase()
      if (al.includes(l)) return true
      if (e.id) {
        const lab = document.querySelector(`label[for="${CSS.escape(e.id)}"]`)
        if (lab && lab.innerText.trim().toLowerCase().includes(l)) return true
      }
      return false
    })
  }
  if (!el) return { ok: false }
  if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
    if (probe) return { ok: true, found: true }
    // value decides the state: "false"/"no"/"off"/"unchecked" clears it, anything else sets it
    const on = !/^(false|no|off|0|unchecked|uncheck)$/i.test(String(value ?? '').trim())
    el.focus()
    if (el.checked !== on) {
      if (on || el.type === 'checkbox') {
        el.click() // toggles .checked and fires input/change natively
      } else {
        // a click never unchecks a radio; clear it directly
        el.checked = false
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
    }
    return { ok: true }
  }
  if (el.tagName === 'SELECT') {
    // Native dropdown: choose the option whose value or visible text matches (exact, then contains).
    const want = String(value ?? '').trim().toLowerCase()
    const opts = [...el.options]
    const opt =
      opts.find((o) => o.value.toLowerCase() === want || o.text.trim().toLowerCase() === want) ||
      (want && opts.find((o) => o.text.trim().toLowerCase().includes(want)))
    if (!opt) return { ok: false, options: opts.map((o) => o.text.trim()).filter(Boolean).slice(0, 30) }
    if (probe) return { ok: true, found: true }
    el.focus()
    el.value = opt.value
  } else if (probe) {
    return { ok: true, found: true }
  } else if (el.isContentEditable) {
    el.focus()
    el.textContent = value ?? ''
  } else {
    el.focus()
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter ? setter.call(el, value ?? '') : (el.value = value ?? '')
  }
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return { ok: true }
}

function getTextInPage(maxChars) {
  const cap = Number(maxChars) || 20000
  return { url: location.href, title: document.title, text: (document.body?.innerText || '').slice(0, cap) }
}

// Every collected element gets a data-ghost-ref="<nonce>:<i>" attribute (nonce is per frame, so
// the value is unique across frames); the background numbers the merged list and hands the app a
// `[data-ghost-ref=…]` selector per item, which clickInPage/fillInPage's selector path resolves.
function pageSnapshotInPage(maxItems) {
  const cap = Math.min(Number(maxItems) || 40, 60)
  const ATTR = 'data-ghost-ref'
  for (const el of document.querySelectorAll(`[${ATTR}]`)) el.removeAttribute(ATTR)
  const nonce = Math.random().toString(36).slice(2, 8)
  let i = 0
  const tag = (el) => {
    // Old attrs were stripped above, so a present one is from THIS snapshot — reuse it rather
    // than re-tag an element that shows up in two loops (breaks the first entry's ref).
    if (el.hasAttribute(ATTR)) return el.getAttribute(ATTR)
    const refAttr = `${nonce}:${i++}`
    el.setAttribute(ATTR, refAttr)
    return refAttr
  }
  const rectOf = (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, w: r.width, h: r.height }
  }
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'
  }
  const labelOf = (el) =>
    (el.getAttribute('aria-label') || el.innerText || el.value || el.title || el.placeholder || '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 80)
  const selOf = (el) => {
    if (el.id) return `#${CSS.escape(el.id)}`
    const name = el.getAttribute('name')
    if (name) return `[name="${name.replace(/"/g, '\\"')}"]`
    return ''
  }
  const buttons = []
  const links = []
  const fields = []
  const selects = []
  for (const el of document.querySelectorAll(
    'button, [role="button"], [role="link"], [role="menuitem"], [role="tab"], input[type="submit"], input[type="button"], summary'
  )) {
    if (!visible(el)) continue
    const label = labelOf(el)
    if (!label) continue
    buttons.push({ label, selector: selOf(el), refAttr: tag(el), rect: rectOf(el) })
    if (buttons.length >= cap) break
  }
  for (const el of document.querySelectorAll('a[href]')) {
    if (!visible(el)) continue
    const label = labelOf(el)
    if (!label) continue
    links.push({ label, href: el.href, refAttr: tag(el), rect: rectOf(el) })
    if (links.length >= cap) break
  }
  for (const el of document.querySelectorAll('input, textarea, [contenteditable="true"]')) {
    if (!visible(el)) continue
    if (el.type === 'hidden') continue
    if (['submit', 'button', 'reset', 'image'].includes(el.type)) continue // already listed as a button
    const isCheck = el.type === 'checkbox' || el.type === 'radio'
    fields.push({
      label: labelOf(el),
      name: el.name || '',
      type: el.type || el.tagName.toLowerCase(),
      placeholder: el.placeholder || '',
      // A password's value never goes to the model, only whether the field is filled.
      value: isCheck ? '' : el.type === 'password' ? (el.value ? '(filled)' : '') : el.value || el.textContent?.slice(0, 40) || '',
      checked: isCheck ? !!el.checked : undefined,
      selector: selOf(el),
      refAttr: tag(el),
      rect: rectOf(el)
    })
    if (fields.length >= cap) break
  }
  for (const el of document.querySelectorAll('select')) {
    if (!visible(el)) continue
    selects.push({
      label: labelOf(el),
      name: el.name || '',
      selector: selOf(el),
      options: [...el.options].map((o) => o.text.trim()).filter(Boolean),
      refAttr: tag(el),
      rect: rectOf(el)
    })
    if (selects.length >= cap) break
  }
  const excerpt = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 1200)
  // Where this frame sits in the TOP document's viewport (walking up same-origin frameElements), so
  // its element rects can be drawn on an annotated screenshot. null = cross-origin ancestor → the
  // frame can't tell where it is; its elements still get refs, just no drawn mark.
  let offset = { x: 0, y: 0 }
  try {
    for (let w = window; w !== w.parent; w = w.parent) {
      const fe = w.frameElement
      if (!fe) {
        offset = null
        break
      }
      const r = fe.getBoundingClientRect()
      offset.x += r.left + fe.clientLeft
      offset.y += r.top + fe.clientTop
    }
  } catch {
    offset = null
  }
  return { url: location.href, title: document.title, buttons, links, fields, selects, excerpt, offset, viewport: { w: window.innerWidth, h: window.innerHeight } }
}

// Injected (top frame): draw every numbered element's ref onto the page (Set-of-Mark) so the
// screenshot itself tells the model which number to click. Same overlay as browser.js
// drawMarksInPage; removed right after the capture.
function drawMarksInPage(marks) {
  const old = document.getElementById('__ghost_som')
  if (old) old.remove()
  const root = document.createElement('div')
  root.id = '__ghost_som'
  root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;font:bold 11px/1.2 system-ui,sans-serif'
  for (const m of marks) {
    const box = document.createElement('div')
    box.style.cssText = `position:absolute;left:${m.x}px;top:${m.y}px;width:${m.w}px;height:${m.h}px;outline:2px solid #e6194b;outline-offset:-1px;box-sizing:border-box`
    const tag = document.createElement('span')
    tag.textContent = String(m.ref)
    // Label sits just above the box; if the box touches the top edge, tuck it inside instead.
    const inside = m.y < 14
    tag.style.cssText =
      `position:absolute;left:0;top:0;${inside ? '' : 'transform:translateY(-100%);'}` +
      'background:#e6194b;color:#fff;padding:1px 4px;border-radius:2px;white-space:nowrap;line-height:1.2'
    box.appendChild(tag)
    root.appendChild(box)
  }
  ;(document.body || document.documentElement).appendChild(root)
  // chrome.scripting awaits a returned promise: resolve only once the overlay has been PAINTED
  // (two animation frames), so captureVisibleTab / Page.captureScreenshot can't grab the frame
  // from just before it appeared. Falls through on a hidden/background tab (rAF doesn't fire there).
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve(true)
    }
    requestAnimationFrame(() => requestAnimationFrame(finish))
    setTimeout(finish, 300)
  })
}
function removeMarksInPage() {
  const el = document.getElementById('__ghost_som')
  if (el) el.remove()
}

function clickAtInPage({ x, y, until }) {
  if (until < Date.now()) return { ok: false }
  const px = Math.round(x <= 1 ? x * window.innerWidth : x)
  const py = Math.round(y <= 1 ? y * window.innerHeight : y)
  const el = document.elementFromPoint(px, py)
  if (!el) return { ok: false }
  if (el.scrollIntoView) el.scrollIntoView({ block: 'center' })
  el.click()
  return { ok: true }
}

// Injected: locate an element the way clickInPage does (selector, then visible text), scroll it into
// view and return its centre in viewport px — the background then moves the real cursor there via
// CDP so CSS :hover menus open (synthetic mouseover events alone wouldn't trigger them).
function locateInPage({ selector, text }) {
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'
  }
  let el = null
  if (selector) {
    try {
      el = [...document.querySelectorAll(selector)].find(visible) || document.querySelector(selector)
    } catch {
      return { ok: false, invalid: true }
    }
  }
  if (!el && text && String(text).trim()) {
    const t = String(text).trim().toLowerCase()
    const sel = 'button, a, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], input[type="submit"], input[type="button"], summary'
    const controls = [...document.querySelectorAll(sel)].filter(visible)
    const label = (e) => (e.getAttribute('aria-label') || e.innerText || e.value || e.title || '').trim().toLowerCase()
    el = controls.find((e) => label(e) === t) || controls.find((e) => label(e).includes(t))
    if (!el) {
      el = [...document.querySelectorAll('*')].find(
        (e) => visible(e) && e.childElementCount === 0 && (e.innerText || '').trim().toLowerCase().includes(t)
      )
    }
  }
  if (!el) return { ok: false }
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }) // smooth scroll would give mid-animation coords
  const r = el.getBoundingClientRect()
  return { ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2 }
}

// Injected: find a phrase in the page text (Ctrl+F for the agent) — count, a snippet around each
// hit, and the first on-screen occurrence scrolled into view. Copy of browser.js findInPage.
function findInPage({ needle, max }) {
  const body = document.body?.innerText || ''
  const hay = body.toLowerCase()
  const n = needle.toLowerCase()
  const matches = []
  let count = 0
  for (let i = hay.indexOf(n); i !== -1; i = hay.indexOf(n, i + n.length)) {
    count++
    if (matches.length < max) {
      const s = Math.max(0, i - 100)
      const e = Math.min(body.length, i + n.length + 100)
      matches.push((s > 0 ? '…' : '') + body.slice(s, e).replace(/\s+/g, ' ').trim() + (e < body.length ? '…' : ''))
    }
  }
  let scrolled = false
  if (count) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.nodeValue.toLowerCase().includes(n)) continue
      const el = node.parentElement
      if (el && el.getBoundingClientRect().width > 0) {
        el.scrollIntoView({ block: 'center' })
        scrolled = true
        break
      }
    }
  }
  return { count, matches, scrolled }
}

// Injected (async): poll until a selector or visible text shows up, or the timeout elapses.
// chrome.scripting awaits the returned promise, so the command resolves only once it's found.
async function waitInPage({ selector, text, timeoutMs }) {
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'
  }
  const hit = () => {
    if (selector) {
      let els
      try {
        els = document.querySelectorAll(selector)
      } catch {
        return 'invalid'
      }
      if ([...els].some(visible)) return true
    }
    if (text) {
      const t = String(text).toLowerCase()
      const ok = [...document.querySelectorAll('body *')].some(
        (e) => e.childElementCount === 0 && visible(e) && (e.textContent || '').toLowerCase().includes(t)
      )
      if (ok) return true
    }
    return false
  }
  const deadline = Date.now() + (Number(timeoutMs) || 10000)
  for (;;) {
    const h = hit()
    if (h === 'invalid') return { ok: false, invalid: true }
    if (h === true) return { ok: true }
    if (Date.now() >= deadline) return { ok: false, timeout: true }
    await new Promise((r) => setTimeout(r, 200))
  }
}

function scrollInPage({ direction = 'down', amount, selector, until }) {
  if (until < Date.now()) return { ok: false }
  // Find the element that actually scrolls (app UIs scroll an inner container, not the window).
  function largestScrollable() {
    let best = null
    let bestArea = 0
    for (const e of document.querySelectorAll('*')) {
      if (e.scrollHeight - e.clientHeight > 40) {
        const r = e.getBoundingClientRect()
        const area = r.width * r.height
        if (area > bestArea) {
          best = e
          bestArea = area
        }
      }
    }
    return best
  }
  let el = null
  if (selector) {
    try {
      el = document.querySelector(selector)
    } catch {}
  }
  const root = document.scrollingElement || document.documentElement
  if (!el && root.scrollHeight - root.clientHeight <= 40) el = largestScrollable()
  const viewH = el ? el.clientHeight : window.innerHeight
  const step = amount != null ? Number(amount) : Math.round((viewH || 800) * 0.85)
  if (direction === 'top') {
    if (el) el.scrollTop = 0
    else window.scrollTo(0, 0)
  } else if (direction === 'bottom') {
    if (el) el.scrollTop = el.scrollHeight
    else window.scrollTo(0, document.body.scrollHeight)
  } else {
    const dy = direction === 'up' ? -step : step
    if (el) el.scrollBy(0, dy)
    else window.scrollBy(0, dy)
  }
  return { ok: true, scrollY: el ? el.scrollTop : window.scrollY }
}

// Injected: the design's energy edge ("gp-edge") around the page while Ghost acts on it: a thin
// crimson/ember ring that sweeps round the viewport, plus a soft blurred copy as the glow. Refreshes
// on each action and fades after a short idle. Self-contained, in a shadow root so page CSS can't
// touch it, pointer-events:none, top z-index — never blocks the page.
function glowPage() {
  const ID = '__ghost_glow__'
  let host = document.getElementById(ID)
  if (!host) {
    host = document.createElement('div')
    host.id = ID
    host.setAttribute('aria-hidden', 'true')
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;opacity:0;transition:opacity .48s cubic-bezier(.22,1,.36,1)'
    const root = host.attachShadow({ mode: 'open' })
    const ring = 'conic-gradient(from 0deg,#1c0006 0deg,#c0001a 30deg,#ff1a3c 62deg,#ffc9b8 78deg,#ff4d2e 90deg,#c0001a 122deg,#1c0006 160deg,#1c0006 190deg,#c0001a 222deg,#ff1a3c 248deg,#ff4d2e 262deg,#c0001a 292deg,#1c0006 330deg)'
    const st = document.createElement('style')
    st.textContent =
      '.e,.g{position:fixed;inset:0;overflow:hidden;padding:3px;-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude}' +
      '.g{padding:7px;filter:blur(8px);opacity:.85;animation:b 2.4s cubic-bezier(.65,0,.35,1) infinite alternate}' +
      `.e::before,.g::before{content:"";position:absolute;left:50%;top:50%;width:300vmax;height:300vmax;margin:-150vmax 0 0 -150vmax;background:${ring};animation:s 4.8s linear infinite}` +
      '@keyframes s{to{transform:rotate(1turn)}}@keyframes b{from{opacity:.5}to{opacity:.95}}' +
      '@media (prefers-reduced-motion:reduce){.e::before,.g::before,.g{animation:none}}'
    const glow = document.createElement('i')
    glow.className = 'g'
    const edge = document.createElement('i')
    edge.className = 'e'
    root.append(st, glow, edge)
    ;(document.documentElement || document.body || document).appendChild(host)
    requestAnimationFrame(() => {
      host.style.opacity = '1'
    })
  } else {
    host.style.opacity = '1'
  }
  clearTimeout(window.__ghostGlowTimer)
  window.__ghostGlowTimer = setTimeout(() => {
    const e = document.getElementById(ID)
    if (!e) return
    e.style.opacity = '0'
    setTimeout(() => e.style.opacity === '0' && e.remove(), 500)
  }, 1800)
}

// Injected: the agent cursor from the design (red pointer + "Ghost-Prime · clicking" tag, a box
// around the target and a ripple) at the element Ghost is about to act on. Finds the element the
// way locateInPage does and scrolls it into view (the action itself does the same next). Glides
// from its last spot while it is still showing; fades out after a short idle. Shadow root,
// pointer-events:none — purely visual.
function agentCursorInPage({ selector, text, x, y, act }) {
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'
  }
  let r = null
  if (x != null && y != null) {
    const px = x <= 1 ? x * window.innerWidth : x
    const py = y <= 1 ? y * window.innerHeight : y
    r = { left: px - 14, top: py - 14, width: 28, height: 28, cx: px, cy: py }
  } else {
    let el = null
    if (selector) {
      try {
        el = [...document.querySelectorAll(selector)].find(visible) || null
      } catch {}
    }
    if (!el && text && String(text).trim()) {
      const t = String(text).trim().toLowerCase()
      const sel = 'button, a, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], input[type="submit"], input[type="button"], summary, label'
      const controls = [...document.querySelectorAll(sel)].filter(visible)
      const label = (e) => (e.getAttribute('aria-label') || e.innerText || e.value || e.title || '').trim().toLowerCase()
      el = controls.find((e) => label(e) === t) || controls.find((e) => label(e).includes(t)) || null
    }
    if (!el) return false
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    const b = el.getBoundingClientRect()
    r = { left: b.left, top: b.top, width: b.width, height: b.height, cx: b.left + b.width * 0.58, cy: b.top + b.height * 0.6 }
  }
  const ID = '__ghost_cursor__'
  let host = document.getElementById(ID)
  let root
  if (!host) {
    host = document.createElement('div')
    host.id = ID
    host.setAttribute('aria-hidden', 'true')
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;opacity:0;transition:opacity .4s cubic-bezier(.22,1,.36,1)'
    root = host.attachShadow({ mode: 'open' })
    const st = document.createElement('style')
    const glide = 'cubic-bezier(.2,.8,.2,1)'
    st.textContent =
      `.box{position:fixed;border-radius:12px;border:2px solid #ff1a3c;background:rgba(255,26,60,.06);box-shadow:0 0 0 1px rgba(10,0,2,.5),inset 0 0 0 1px rgba(255,255,255,.55),0 0 22px rgba(255,26,60,.45),inset 0 0 18px rgba(255,26,60,.16);transition:left 420ms ${glide},top 420ms ${glide},width 420ms ${glide},height 420ms ${glide}}` +
      `.at{position:fixed;width:0;height:0;transition:left 420ms ${glide},top 420ms ${glide}}` +
      '.ptr{position:absolute;left:-4px;top:-3px;width:26px;height:26px;overflow:visible;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.55)) drop-shadow(0 0 8px rgba(255,26,60,.55))}' +
      '.ptr .base{fill:#d0001f;stroke:#fff;stroke-width:1.7;stroke-linejoin:round;paint-order:stroke}.ptr .facet{fill:#ff4d2e}' +
      '.tag{position:absolute;left:15px;top:19px;display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px 0 4px;border-radius:4px 11px 11px 11px;background:#0d0d0f;color:#fff;font:600 11px/1 Geist,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;letter-spacing:.01em;white-space:nowrap;box-shadow:0 0 0 1px rgba(255,26,60,.7),0 0 0 2.5px rgba(255,255,255,.14),0 6px 16px -4px rgba(0,0,0,.45),0 0 14px rgba(255,26,60,.35)}' +
      '.tag svg{width:14px;height:14px;display:block}.tag .act{color:#ff8a9a;font-weight:500}' +
      '.rip{position:absolute;left:-22px;top:-22px;width:44px;height:44px;border-radius:50%;border:2px solid #ff1a3c;box-sizing:border-box;box-shadow:0 0 12px rgba(255,26,60,.6),inset 0 0 8px rgba(255,26,60,.4);opacity:0}' +
      '.rip.go{animation:r 1.2s cubic-bezier(.22,1,.36,1) .25s 1 both}' +
      '@keyframes r{0%{transform:scale(.1);opacity:1}40%{opacity:.9}70%,100%{transform:scale(1);opacity:0}}' +
      '@media (prefers-reduced-motion:reduce){.box,.at{transition:none}.rip.go{animation:none}}'
    const NS = 'http://www.w3.org/2000/svg'
    const svg = (cls, view, paths) => {
      const s = document.createElementNS(NS, 'svg')
      if (cls) s.setAttribute('class', cls)
      s.setAttribute('viewBox', view)
      for (const [c, d, fill] of paths) {
        const p = document.createElementNS(NS, 'path')
        if (c) p.setAttribute('class', c)
        if (fill) p.setAttribute('fill', fill)
        p.setAttribute('d', d)
        s.appendChild(p)
      }
      return s
    }
    const box = document.createElement('div')
    box.className = 'box'
    const at = document.createElement('div')
    at.className = 'at'
    const rip = document.createElement('i')
    rip.className = 'rip'
    const tag = document.createElement('div')
    tag.className = 'tag'
    const actEl = document.createElement('span')
    actEl.className = 'act'
    tag.append(
      svg('', '0 0 32 32', [['', 'M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z', '#ff1a3c'], ['', 'M10 18H13L15 11H12ZM17 18H20L22 11H19Z', '#0d0d0f']]),
      'Ghost-Prime',
      actEl
    )
    at.append(rip, svg('ptr', '0 0 26 26', [['base', 'M4 3L22 12.6L14.2 14.6L11 22.6Z'], ['facet', 'M4 3L22 12.6L14.2 14.6Z']]), tag)
    root.append(st, box, at)
    ;(document.documentElement || document.body || document).appendChild(host)
  } else {
    root = host.shadowRoot
  }
  const box = root.querySelector('.box')
  const at = root.querySelector('.at')
  const rip = root.querySelector('.rip')
  root.querySelector('.act').textContent = act ? `· ${act}` : ''
  Object.assign(box.style, { left: `${r.left - 7}px`, top: `${r.top - 7}px`, width: `${r.width + 14}px`, height: `${r.height + 14}px` })
  Object.assign(at.style, { left: `${r.cx}px`, top: `${r.cy}px` })
  rip.classList.remove('go')
  void rip.offsetWidth
  rip.classList.add('go')
  requestAnimationFrame(() => {
    host.style.opacity = '1'
  })
  clearTimeout(window.__ghostCursorTimer)
  window.__ghostCursorTimer = setTimeout(() => {
    const e = document.getElementById(ID)
    if (!e) return
    e.style.opacity = '0'
    setTimeout(() => e.style.opacity === '0' && e.remove(), 450)
  }, 1800)
  return true
}

// Injected: remove the glow and the agent cursor immediately (so they never end up inside a
// screenshot).
function removeGlowInPage() {
  clearTimeout(window.__ghostGlowTimer)
  clearTimeout(window.__ghostCursorTimer)
  document.getElementById('__ghost_glow__')?.remove()
  document.getElementById('__ghost_cursor__')?.remove()
}

// Injected: keyboard input WITHOUT the debugger (quiet mode). Inserts text into the focused field and
// dispatches synthetic key events; handles paste/copy/cut via the page selection. Works on normal
// inputs/textareas/contenteditable — canvas editors (Docs/Slides/Monaco) need the real debugger.
function typeInPage({ text, keys, clipboardText, until }) {
  if (until < Date.now()) return { ok: false }
  const NAMED = { enter: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape', backspace: 'Backspace', delete: 'Delete', del: 'Delete', space: ' ', arrowup: 'ArrowUp', up: 'ArrowUp', arrowdown: 'ArrowDown', down: 'ArrowDown', arrowleft: 'ArrowLeft', left: 'ArrowLeft', arrowright: 'ArrowRight', right: 'ArrowRight', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown' }
  const setValue = (el, next, caret) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter ? setter.call(el, next) : (el.value = next)
    try {
      el.selectionStart = el.selectionEnd = caret
    } catch {}
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const insert = (s) => {
    const el = document.activeElement
    if (!el) return
    if (el.isContentEditable) return void document.execCommand('insertText', false, s)
    if ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && typeof el.selectionStart === 'number') {
      const a = el.selectionStart
      const b = el.selectionEnd
      return void setValue(el, el.value.slice(0, a) + s + el.value.slice(b), a + s.length)
    }
    document.execCommand('insertText', false, s)
  }
  const readSel = () => {
    const el = document.activeElement
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && typeof el.selectionStart === 'number')
      return el.value.slice(el.selectionStart, el.selectionEnd)
    return String(window.getSelection() || '')
  }
  const del = () => {
    const el = document.activeElement
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && typeof el.selectionStart === 'number') {
      const a = el.selectionStart
      const b = el.selectionEnd
      if (a !== b) setValue(el, el.value.slice(0, a) + el.value.slice(b), a)
      else if (a > 0) setValue(el, el.value.slice(0, a - 1) + el.value.slice(a), a - 1)
    } else document.execCommand('delete')
  }
  const fireKey = (combo) => {
    const parts = String(combo).split('+').map((s) => s.trim()).filter(Boolean)
    const main = parts[parts.length - 1] || ''
    const mods = parts.slice(0, -1).map((m) => m.toLowerCase())
    const key = NAMED[main.toLowerCase()] || main
    const init = { key, bubbles: true, cancelable: true, ctrlKey: mods.includes('ctrl') || mods.includes('control'), shiftKey: mods.includes('shift'), altKey: mods.includes('alt'), metaKey: mods.includes('meta') || mods.includes('cmd') || mods.includes('command') }
    const el = document.activeElement || document.body
    el.dispatchEvent(new KeyboardEvent('keydown', init))
    if ((key === 'Backspace' || key === 'Delete') && !init.ctrlKey && !init.metaKey) del()
    el.dispatchEvent(new KeyboardEvent('keyup', init))
  }
  let copied = null
  if (text != null && String(text) !== '') insert(String(text))
  const list = keys == null ? [] : Array.isArray(keys) ? keys : [keys]
  for (const combo of list) {
    const lc = String(combo).toLowerCase()
    const mod = /(ctrl|control|cmd|command|meta)\+/.test(lc)
    if (mod && lc.endsWith('+v')) {
      insert(String(clipboardText || ''))
      continue
    }
    if (mod && lc.endsWith('+c')) {
      copied = readSel()
      continue
    }
    if (mod && lc.endsWith('+x')) {
      copied = readSel()
      del()
      continue
    }
    fireKey(combo)
  }
  return { ok: true, copied }
}

// Injected before a picture is taken, in a document that holds frames that may not be in it (their numbers, -1: in a
// shadow tree): makes them invisible, until showFramesInPage. Resolves once that is on the screen.
function hideFramesInPage(numbers) {
  const numberOf = (el) => {
    let i = window.length
    while (i-- && window[i] !== el.contentWindow);
    return i
  }
  const frames = []
  const search = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (/^(I?FRAME|OBJECT|EMBED)$/.test(el.tagName)) frames.push({ el, number: numberOf(el) })
      const shadow = el instanceof HTMLElement ? (chrome.dom?.openOrClosedShadowRoot(el) ?? el.shadowRoot) : null
      if (shadow) search(shadow)
    }
  }
  search(document)
  // An animation leaves the page's own styles alone, and ends by itself if nobody ends it (Chrome can stop the worker).
  window.__ghostHidden = frames.filter((f) => numbers.includes(f.number)).map((f) => ({ ...f, look: f.el.animate({ opacity: [0, 0] }, 5000) }))
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve))
    setTimeout(resolve, 300) // a tab in the background draws nothing
  })
}
// Injected after it: shows them again. → the numbers of those that were invisible until now
function showFramesInPage() {
  const all = window.__ghostHidden
  const still = all.filter((f) => getComputedStyle(f.el).opacity === '0')
  for (const f of all) f.look.cancel()
  return still.map((f) => f.number)
}

// Fire the "acting here" glow on a tab (no-op when the toggle is off). Fire-and-forget.
async function maybeGlow(tabId) {
  if (cfg.glow === false) return
  try {
    await chrome.scripting.executeScript({ target: { tabId }, func: glowPage })
  } catch {}
}

// Show the agent cursor at the element an action is about to touch (same toggle as the glow). Top
// frame only; waits at most a moment so a busy page never slows the action down.
const CURSOR_ACT = { click: 'clicking', clickAt: 'clicking', fill: 'typing', hover: 'pointing' }
async function maybeCursor(job, top) {
  if (cfg.glow === false) return
  const { cmd, args } = job
  const spec = { selector: args.selector, text: args.text ?? args.label, x: args.x, y: args.y, act: CURSOR_ACT[cmd] }
  await Promise.race([inject(job, [top], agentCursorInPage, spec).catch(() => {}), sleep(300)])
}

// ---- Command dispatch ----

// Open one URL in a background tab, read its text, optionally close it again.
async function readOnePage(job, url, keepOpen) {
  let tab
  try {
    const gate = siteCheck(await rulesFor(job.args), url)
    if (!gate.ok) throw new Error(gate.reason)
    step(job)
    tab = await chrome.tabs.create({ url, active: false })
    await addToGroup(tab.id) // multi-page reads also land in the Ghost-Prime group
    await waitComplete(tab.id, READ_WAIT_MS)
    await sleep(400) // let late-rendered content settle
    const { top } = await look(tab.id, await rulesFor(job.args))
    if (top.gate) {
      keepOpen = false // nothing was read there, so there is nothing to keep it for
      throw new Error(`It redirected to ${top.url}. ${top.gate.reason}`)
    }
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds: [top.id] }, func: getTextInPage })
    const out = { url: (result && result.url) || url, title: (result && result.title) || '', text: (result && result.text) || '' }
    if (!keepOpen && tab) await chrome.tabs.remove(tab.id)
    return out
  } catch (e) {
    try {
      if (tab && !keepOpen) await chrome.tabs.remove(tab.id)
    } catch {}
    return { url, title: '', text: '', error: String((e && e.message) || e) }
  }
}

const SNAP_KINDS = ['buttons', 'links', 'fields', 'selects']

// Snapshot every frame that may be read and merge into ONE numbered list (refs 1..N across frames), each
// item carrying a `[data-ghost-ref=…]` selector the app replays for { ref: N } actions. Subframe
// rects are shifted into top-viewport coordinates when the frame could report its offset.
async function snapshotTab(job, docs, limit) {
  const cap = Math.min(Number(limit) || 40, 60)
  const frames = await inject(job, docs, pageSnapshotInPage, cap)
  const top = frames.find((f) => f.frameId === 0) || frames[0]
  const main = { ...(top?.result || {}) }
  for (const f of frames) {
    if (f === top || !f?.result) continue
    const off = f.result.offset
    for (const k of SNAP_KINDS) {
      const items = (f.result[k] || []).map((it) => ({
        ...it,
        rect: off && it.rect ? { x: it.rect.x + off.x, y: it.rect.y + off.y, w: it.rect.w, h: it.rect.h } : null
      }))
      main[k] = [...(main[k] || []), ...items]
    }
  }
  for (const k of SNAP_KINDS) main[k] = (main[k] || []).slice(0, cap)
  // Number the merged list here (one sequence across frames); the app keeps ref → selector.
  let n = 1
  for (const k of SNAP_KINDS) {
    for (const it of main[k]) {
      it.ref = n++
      if (it.refAttr) it.refSelector = `[data-ghost-ref="${it.refAttr}"]`
    }
  }
  delete main.offset
  return main
}

// The numbered elements of a snapshot that are actually on screen, clipped to the top viewport —
// what an annotated screenshot draws.
function marksOf(snap) {
  const vw = snap.viewport?.w || 0
  const vh = snap.viewport?.h || 0
  const out = []
  for (const k of SNAP_KINDS) {
    for (const it of snap[k] || []) {
      const r = it.rect
      if (!r || it.ref == null) continue
      if (r.x + r.w < 0 || r.y + r.h < 0 || (vw && r.x > vw) || (vh && r.y > vh)) continue
      const x = Math.max(0, r.x)
      const y = Math.max(0, r.y)
      const w = (vw ? Math.min(r.x + r.w, vw) : r.x + r.w) - x
      const h = (vh ? Math.min(r.y + r.h, vh) : r.y + r.h) - y
      if (w > 2 && h > 2) out.push({ ref: it.ref, label: it.label || it.href || '', x, y, w, h })
    }
  }
  return out
}

// Claude takes no picture with a longer side. And that of a very long page needs so much memory that the whole browser can
// go down with it (66,000 pixels did it).
const LONGEST = 8000

// What goes into a picture of all of a page. Chrome measures it in points of the screen, and on a page zoomed with Ctrl +
// those aren't the page's own pixels: taken for the same, what is right and below is missing. One pixel of the picture is
// one of the page.
function wholePage(m) {
  const { width, height } = m.cssContentSize
  const zoom = m.cssVisualViewport.zoom || 1
  const scale = width > height ? width / m.contentSize.width : height / m.contentSize.height // rounded numbers: the longer side says it more exactly
  const clip = { x: 0, y: 0, width: Math.min(width, LONGEST) * zoom, height: Math.min(height, LONGEST) * zoom, scale }
  if (height <= LONGEST) return { clip }
  return { clip, note: `The page is ${Math.round(height)} pixels long, too much for one picture: this is the first ${LONGEST}. For the rest scroll down and take a picture of what is on the screen, or read the page's text.` }
}

// PNG (base64) of a tab. Cheapest path first: a visible tab's viewport needs no debugger; a
// background tab or a full-page capture goes over CDP (no banner flicker — the session is reused);
// quiet mode / a blocked debugger brings the tab forward and captures the visible viewport.
// What the AI has to know about a picture of a whole page goes into job.about.
async function captureTab(job, tab, fullPage) {
  // This one shows whichever tab is in front, and the user may have changed to another one by now.
  const inFront = async () => {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
    if (!(await chrome.tabs.get(tab.id)).active) throw new Error('Another tab came to the front while the picture was taken. Try again.')
    return String(dataUrl).split(',')[1] || ''
  }
  if (!fullPage && tab.active) {
    const b64 = await inFront().catch(() => '')
    if (b64) return b64
  }
  if (!cfg.quietDebugger) {
    try {
      const shot = await withDebugger(tab.id, async (target) => {
        if (!fullPage) return cdpSend(target, 'Page.captureScreenshot', { format: 'png' })
        // Chrome says at the top of the window that Ghost-Prime is debugging the browser. That bar comes a moment after the
        // debugger, the page gets lower, and a picture of all of it that is being taken goes wrong: it is the first screenful
        // over and over (measured: 7 of 8).
        await sleep(Math.max(0, (sessions.get(tab.id)?.since || 0) + 1000 - Date.now()))
        const { clip, note } = wholePage(await cdpSend(target, 'Page.getLayoutMetrics'))
        job.about = note
        return cdpSend(target, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip })
      })
      if (shot && shot.data) return shot.data
    } catch {}
  }
  if (fullPage) job.about = 'Only what is on the screen could be photographed, not the whole page.'
  step(job)
  await chrome.tabs.update(tab.id, { active: true }).catch(() => {})
  await sleep(150)
  return inFront()
}

// The same for a page with frames that may not be read: they are invisible while it is taken. It only counts when each one
// that is there afterwards was.
async function captureAllowed(job, tab, seen, fullPage) {
  if (!seen) return captureTab(job, tab, fullPage) // there are no rules
  // The left-out frames right in this document. One inside another goes with it.
  const inside = (d, { off }) => off.filter((f) => f.path && parentOf(f.path) === d.path && inSight(f)).map((f) => Number(f.path.split(',').pop()))
  const holders = seen.open.filter((d) => inside(d, seen).length)
  const hidden = new Map() // document → numbers
  let base64
  try {
    for (const d of holders) await inject(job, [d], hideFramesInPage, inside(d, seen))
    base64 = await captureTab(job, tab, fullPage)
  } finally {
    const show = (d) => chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds: [d.id] }, func: showFramesInPage }).then(([r]) => hidden.set(d.id, r.result), () => {})
    await Promise.race([Promise.all(holders.map(show)), sleep(1000)])
  }
  const now = await lookFor(job)
  if (now.open.every((d) => inside(d, now).every((n) => hidden.get(d.id)?.includes(n)))) return base64
  throw Object.assign(new Error(`This page couldn't be photographed without the part that has to be left out. ${now.note} Use its text and its elements instead.`), { again: true })
}

const HIDDEN = '(blocked site)' // instead of the address of a tab whose site isn't allowed

// Where a tab is after it went somewhere. A redirect can end on a site that isn't allowed: that is said right away, and
// what is on its page stays out.
async function landed(job, tabId) {
  const t = await chrome.tabs.get(tabId)
  const gate = siteCheck(await rulesFor(job.args), t.url)
  const events = dialogsOf(tabId).events.splice(0) // what came up on the way
  if (!gate.ok) return { url: t.url, title: '', blocked: gate.reason }
  if (job.cmd !== 'waitForNavigation') maybeGlow(tabId)
  return { url: t.url, title: t.title, events }
}

// Why what has the keyboard must not be typed into, if so. The page says which of its frames has it, that one which of its
// own, and so on; one in a shadow tree can't be told from another there.
function keyboardGate({ top, open, off }) {
  for (let at = top; at && at.keys != null; ) {
    const path = at.path ? `${at.path},${at.keys}` : `${at.keys}`
    const no = off.find((f) => f.path === path || (at.keys < 0 && f.path.startsWith(`${path},`)))
    if (no) return no.gate
    at = at.keys < 0 ? null : open.find((f) => f.path === path)
  }
}

// An error that names things of the page. The side panel gives those to its AI marked as the page's words (agent.js).
const pageError = (own, page) => Object.assign(new Error(`${own} ${page}`), { own, page })
const leftOut = (seen) => (seen.note ? ` (${seen.note})` : '')

async function run(job) {
  const { cmd, args } = job
  if (cmd === 'reload') {
    chrome.runtime.reload() // re-reads the unpacked files from disk → picks up edits live
    return { ok: true }
  }
  // readPages opens its own tabs in parallel — it doesn't touch the active tab.
  if (cmd === 'readPages') {
    const urls = (args.urls || []).slice(0, 8)
    return { pages: await Promise.all(urls.map((u) => readOnePage(job, u, args.keepOpen !== false))) }
  }
  // List every open tab (across all Chrome windows) so the agent can see what's open, what's playing
  // audio, and which window each tab is in — and then target one with browser_use_tab. Doesn't touch
  // any tab. Covers "what tabs are open" (#5), "what's playing" (audible, #8), and window targeting.
  if (cmd === 'listTabs') {
    const rules = await rulesFor(args)
    const all = await chrome.tabs.query({})
    const focused = await chrome.windows.getLastFocused().catch(() => null)
    return {
      tabs: all
        .filter((t) => t.id != null)
        .map((t) => ({
          tabId: t.id,
          windowId: t.windowId,
          url: t.url || t.pendingUrl || '',
          title: t.title || '',
          active: !!t.active,
          audible: !!t.audible,
          muted: !!(t.mutedInfo && t.mutedInfo.muted),
          focusedWindow: focused ? t.windowId === focused.id : false
        }))
        .map((t) => (siteCheck(rules, t.url).ok ? t : { ...t, url: HIDDEN, title: '', blocked: true })) // like the app's own (browser.js)
    }
  }
  // A page in a tab of its own, for the side panel: the app goes there in the tab it has.
  if (cmd === 'openTab') {
    const gate = siteCheck(await rulesFor(args), args.url)
    if (!gate.ok) throw new Error(gate.reason)
    step(job)
    const { id } = await chrome.tabs.create({ url: args.url, active: true })
    await waitComplete(id, left(job, NAV_WAIT_MS))
    return { tabId: id, ...(await landed(job, id)) }
  }
  const { id } = await resolveTab(cmd, args)
  await myTurn(job, id)
  const tab = await chrome.tabs.get(id).catch(() => null) // it can be closed by now, or somewhere else
  if (!tab) throw new Error(CLOSED)
  dialogsOf(id).policy = String(args.dialogs).toLowerCase() === 'dismiss' ? 'dismiss' : 'accept'
  // Per-site permission gate: navigate is judged by where it's GOING; every other action by the
  // page it would act ON. Back/forward/close only LEAVE the page, so they're the way off a blocked one.
  const rules = await rulesFor(args)
  if (cmd !== 'goBack' && cmd !== 'goForward' && cmd !== 'closeTab') {
    const gate = siteCheck(rules, cmd === 'navigate' ? args.url : tab.url)
    if (!gate.ok) throw new Error(gate.reason)
  }
  // Visual "I'm acting here" glow (toggleable). Skip passive reads (getText/screenshot/waitFor) and
  // navigate (page is about to change — it glows once it has loaded, below).
  if (cmd === 'click' || cmd === 'fill' || cmd === 'clickAt' || cmd === 'scroll' || cmd === 'pressKey') maybeGlow(tab.id)
  const seen = /^(click|aim|fill|clickAt|hover|scroll|pressKey)$/.test(cmd) ? await lookFor(job, true).catch((e) => {
    if (cmd !== 'pressKey' || cfg.quietDebugger || hasRules(rules)) throw e
    return { open: [] } // keys get to a page that lets no script in (a data: address) too
  }) : null
  if (cmd === 'click' || cmd === 'fill' || cmd === 'clickAt' || cmd === 'hover') await maybeCursor(job, seen.top)
  // Anything that can trigger alert()/confirm()/prompt() gets the auto-answering guard first, so a
  // modal never freezes the tab under us (see the JavaScript dialogs section).
  if (cmd === 'click' || cmd === 'fill' || cmd === 'clickAt' || cmd === 'pressKey' || cmd === 'hover') await installDialogGuard(job, seen.open)
  step(job)
  switch (cmd) {
    case 'navigate': {
      await chrome.tabs.update(tab.id, { url: args.url })
      const complete = await waitComplete(tab.id, left(job, NAV_WAIT_MS))
      // Slow page: it's on screen but still loading when the wait ran out — hand it over anyway
      // (partial, like the Playwright path) rather than failing the navigation.
      const out = await landed(job, tab.id)
      if (!complete) out.partial = true
      return out
    }
    case 'goBack':
    case 'goForward': {
      const back = cmd === 'goBack'
      try {
        await (back ? chrome.tabs.goBack(tab.id) : chrome.tabs.goForward(tab.id))
      } catch {
        throw new Error(`Can't go ${back ? 'back' : 'forward'} — no ${back ? 'previous' : 'next'} page in this tab's history.`)
      }
      await waitComplete(tab.id, left(job, NAV_WAIT_MS))
      return landed(job, tab.id)
    }
    case 'reloadTab': {
      await chrome.tabs.reload(tab.id)
      await waitComplete(tab.id, left(job, NAV_WAIT_MS))
      return landed(job, tab.id)
    }
    case 'getPage':
      return reading(job, ({ open }) => snapshotTab(job, open, args.limit || 40))
    case 'getText': {
      const offset = Math.max(0, Number(args.offset) || 0)
      const limit = Math.min(Number(args.limit) || 20000, 50000)
      return reading(job, async ({ open }) => {
        // Read EVERY frame (like click/fill do) — chat widgets, embeds and OAuth popups render inside
        // iframes that a top-frame-only read misses. Each frame returns up to offset+limit chars so
        // pagination can still reach deep into a long main document.
        const frames = await inject(job, open, getTextInPage, offset + limit)
        const main = (frames.find((f) => f.frameId === 0) || frames[0] || {}).result || {}
        const subs = frames
          .filter((f) => f.frameId !== 0 && f?.result?.text && f.result.text.trim().length > 40)
          .map((f) => f.result.text)
        const full = [main.text || '', ...subs].filter(Boolean).join('\n\n--- (frame) ---\n\n')
        const text = full.slice(offset, offset + limit)
        const nextOffset = offset + text.length < full.length ? offset + text.length : null
        return { url: main.url || tab.url, title: main.title || '', text, offset, nextOffset, totalChars: full.length }
      })
    }
    case 'screenshot': {
      const annotate = !!args.annotate
      const fullPage = !!args.fullPage && !annotate // marks are viewport-only, like the Playwright path
      // Clear the glow first so it never shows up inside the screenshot the agent looks at.
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: removeGlowInPage }).catch(() => {})
      const picture = async (seen) => {
        let marks = null
        let refs = null
        if (annotate) {
          // Fresh snapshot so the numbers on the image are exactly what browser_click { ref } acts on;
          // the app records `refs` the same way it does for getPage.
          const snap = await snapshotTab(job, seen.open, 60)
          marks = marksOf(snap)
          refs = SNAP_KINDS.flatMap((k) => (snap[k] || []).map((it) => ({ ref: it.ref, label: it.label || it.href || '', selector: it.refSelector || it.selector || '', kind: k })))
          await inject(job, [seen.top], drawMarksInPage, marks)
        }
        let base64
        try {
          base64 = await captureAllowed(job, tab, seen, fullPage)
        } finally {
          if (annotate) await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: removeMarksInPage }).catch(() => {})
        }
        const out = { base64, url: tab.url }
        if (job.about) out.note = job.about
        if (annotate) {
          out.marks = marks.map((m) => ({ ref: m.ref, label: m.label }))
          out.refs = refs
        }
        return out
      }
      // Without rules nothing has to be looked for: a page that lets no script in (a data: address) has a picture too.
      return annotate || hasRules(rules) ? reading(job, picture) : picture()
    }
    case 'click': {
      const { frames, result } = await actInOneFrame(job, seen.open, clickInPage, args)
      if (result?.ok) return { ok: true, url: tab.url, events: await collectEvents(job) }
      if (frames.some((f) => f?.result?.invalid)) {
        throw new Error(
          `Invalid CSS selector ${JSON.stringify(args.selector)}. Use a standard CSS selector, or click by visible text with { text: "..." }.`
        )
      }
      const clickables = [...new Set(frames.flatMap((f) => f?.result?.clickables || []))].slice(0, 25)
      const what = args.text ? `text "${args.text}"` : `selector ${JSON.stringify(args.selector)}`
      const own = `Couldn't click ${what} — not found on the page.${leftOut(seen)} Retry with the exact visible text of the element you want.`
      throw clickables.length ? pageError(`${own} Visible clickable elements:`, clickables.map((c) => `"${c}"`).join(', ')) : new Error(own)
    }
    case 'aim': {
      const frames = await inject(job, seen.open, aimInPage, args)
      const top = frames.find((f) => f.frameId === 0)
      // The focus is inside a frame of the page only when the page itself says so.
      const from = args.keys && !top?.result?.inFrame ? [top] : [top, ...frames.filter((f) => f !== top)]
      const hit = from.find((f) => f?.result?.label != null)
      return hit ? hit.result : { clickables: [...new Set(from.flatMap((f) => f?.result?.clickables || []))].slice(0, 25) }
    }
    case 'fill': {
      const { frames, result } = await actInOneFrame(job, seen.open, fillInPage, args)
      if (result?.ok) return { ok: true, url: tab.url, events: await collectEvents(job) }
      const opts = [...new Set(frames.flatMap((f) => f?.result?.options || []))]
      if (opts.length) throw pageError(`Couldn't match "${args.value}" to a dropdown option. Choose one of:`, opts.map((o) => `"${o}"`).join(', '))
      throw new Error(`Couldn't find a field for ${args.label ? `label "${args.label}"` : `selector ${JSON.stringify(args.selector)}`}.${leftOut(seen)}`)
    }
    case 'find': {
      const needle = String(args.needle ?? '').trim()
      if (!needle) throw new Error('browser_find needs the "text" to look for')
      return reading(job, async ({ top }) => {
        const [r] = await inject(job, [top], findInPage, { needle, max: Math.min(Number(args.max) || 5, 20) })
        return { ...(r?.result || { count: 0, matches: [], scrolled: false }), url: tab.url }
      })
    }
    case 'hover': {
      // Resolve the element in whichever frame has it, then move the REAL cursor there over CDP so
      // CSS :hover menus open. Quiet mode (no debugger) falls back to synthetic mouse events.
      const frames = await inject(job, seen.open, locateInPage, { selector: args.selector, text: args.text })
      if (frames.some((f) => f?.result?.invalid)) {
        throw new Error(`Invalid CSS selector ${JSON.stringify(args.selector)}. Use a standard CSS selector, or hover by visible text with { text: "..." }.`)
      }
      const hit = frames.find((f) => f?.result?.ok)
      if (!hit) {
        const what = args.text ? `text "${args.text}"` : `selector ${JSON.stringify(args.selector)}`
        throw new Error(`Couldn't hover ${what} — not found on the page.${leftOut(seen)} Call browser_get_page and use the element's { ref: N } or exact visible text.`)
      }
      const { x, y } = hit.result
      // CDP coords are top-document viewport px; a subframe's coords would need its offset, which
      // this extension can't look up (no webNavigation permission) — so only the top frame gets the
      // real cursor move, and subframes / quiet mode / a blocked debugger use synthetic events.
      let moved = false
      if (hit.frameId === 0 && !cfg.quietDebugger) {
        try {
          await withDebugger(tab.id, (target) => {
            step(job)
            return cdpSend(target, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(x), y: Math.round(y) })
          })
          moved = true
        } catch {}
      }
      if (!moved) {
        const over = ({ x, y }) => {
          const el = document.elementFromPoint(x, y)
          if (!el) return false
          for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove'])
            el.dispatchEvent(new MouseEvent(type, { bubbles: type !== 'mouseenter' && type !== 'pointerenter', clientX: x, clientY: y }))
          return true
        }
        await inject(job, seen.open.filter((d) => d.id === hit.documentId), over, hit.result).catch(() => {})
      }
      return { ok: true, url: tab.url, events: await collectEvents(job) }
    }
    case 'clickAt': {
      const [r] = await inject(job, [seen.top], clickAtInPage, { ...args, until: job.until })
      if (r?.result?.ok) return { ok: true, url: tab.url, events: await collectEvents(job) }
      throw new Error('no clickable element at that point')
    }
    case 'scroll': {
      const [r] = await inject(job, [seen.top], scrollInPage, { ...args, until: job.until })
      return r?.result || { ok: true }
    }
    case 'waitFor': {
      const t0 = Date.now()
      const until = t0 + Math.min(Number(args.timeoutMs) || 10000, WAIT_CAP_MS)
      const result = await reading(job, async ({ top }) => {
        const [r] = await inject(job, [top], waitInPage, { selector: args.selector, text: args.text, timeoutMs: left(job, until - Date.now()) || 1 })
        if (!r?.result) throw new Error(GONE) // the page went on to another one: then this waits there
        return r.result
      })
      if (result.invalid) throw new Error(`Invalid CSS selector ${JSON.stringify(args.selector)}.`)
      if (result.ok) return { ok: true, url: tab.url }
      throw new Error(
        `Timed out after ${Math.round((Date.now() - t0) / 1000)}s waiting for ` +
          `${args.selector ? `selector ${JSON.stringify(args.selector)}` : `text "${args.text}"`} to appear.`
      )
    }
    case 'pressKey': {
      // Real keyboard input to the focused element — the only way to type into Google Docs/Slides,
      // Monaco, and other editors that have no fillable <input>. `text` is inserted verbatim;
      // `keys` is one combo or an array of them ("Enter", "Control+A", "Control+V", "ArrowDown").
      // Copy/paste/cut go through the real clipboard: paste inserts args.clipboardText; copy/cut
      // read the page selection back into `copied` (the app writes it to the system clipboard).
      // Quiet mode: type without the debugger (no banner) via a content-script typer instead.
      if (cfg.quietDebugger) {
        const [r] = await inject(job, [seen.top], typeInPage, { text: args.text, keys: args.keys, clipboardText: args.clipboardText, until: job.until })
        return { ok: true, url: tab.url, copied: r?.result?.copied ?? null, events: await collectEvents(job) }
      }
      const keys = args.keys == null ? [] : Array.isArray(args.keys) ? args.keys : [args.keys]
      const ops = []
      if (args.text != null && String(args.text) !== '') ops.push({ kind: 'insert', text: String(args.text), paced: true })
      for (const combo of keys) {
        const intent = clipboardIntent(combo)
        if (intent === 'paste') ops.push({ kind: 'insert', text: String(args.clipboardText || '') })
        else if (intent === 'copy') ops.push({ kind: 'copy' })
        else if (intent === 'cut') ops.push({ kind: 'cut' })
        else ops.push({ kind: 'key', combo })
      }

      const readSelection = async () => {
        const { top } = await lookFor(job)
        const [r] = await inject(job, [top], getSelectionInPage)
        return r?.result || ''
      }
      // These keys go to whatever has the focus, and that moves: with Tab, or because the page wants it.
      const mayType = async () => {
        const no = hasRules(await rulesFor(args)) && keyboardGate(await lookFor(job))
        if (no) throw new Error(`The keyboard is in a part of this page that is left out, so nothing ${typed ? 'more ' : ''}was typed. ${no.reason}`)
        step(job)
        typed = true
      }

      let copied = null
      let typed = false
      const typeDelay = typingDelayFor(args.policy, tab.url)
      // Copy-only needs no debugger (so no "started debugging" banner). Anything that types does.
      const needsDebugger = ops.some((o) => o.kind === 'insert' || o.kind === 'key' || o.kind === 'cut')
      const runOps = async (target) => {
        for (const op of ops) {
          if (op.kind === 'insert') {
            if (!op.text) continue
            if (op.paced && typeDelay > 0) {
              // Paced typing: one character at a time (code points, so emoji stay whole).
              const chars = Array.from(op.text)
              for (const [i, ch] of chars.entries()) {
                if (!left(job, 1)) throw new Error(`Typing at the speed that is set for this site, there was only time for ${i} of the ${chars.length} characters. Go on with the rest, from ${JSON.stringify(chars.slice(i, i + 40).join(''))} on.`)
                await mayType()
                await cdpSend(target, 'Input.insertText', { text: ch })
                await sleep(typeDelay)
              }
            } else {
              await mayType()
              await cdpSend(target, 'Input.insertText', { text: op.text })
            }
          } else if (op.kind === 'key') {
            const evs = cdpKeyEvents(op.combo)
            if (!evs) continue
            await mayType()
            for (const ev of evs) await cdpSend(target, 'Input.dispatchKeyEvent', ev)
            await sleep(15) // let the editor process each keystroke
          } else if (op.kind === 'copy') {
            copied = await readSelection()
          } else if (op.kind === 'cut') {
            copied = await readSelection()
            const evs = cdpKeyEvents('Backspace') // remove the cut selection
            await mayType()
            for (const ev of evs) await cdpSend(target, 'Input.dispatchKeyEvent', ev)
          }
        }
      }

      if (needsDebugger) await withDebugger(tab.id, runOps)
      else await runOps(null)
      return { ok: true, url: tab.url, copied, events: await collectEvents(job) }
    }
    case 'closeTab': {
      try {
        const tabsInWindow = await chrome.tabs.query({ windowId: tab.windowId })
        step(job)
        if (tabsInWindow.length > 1) {
          await chrome.tabs.remove(tab.id)
          const remaining = tabsInWindow.filter((t) => t.id !== tab.id)
          await chrome.tabs.update(remaining[0].id, { active: true }).catch(() => {})
          const after = await chrome.tabs.get(remaining[0].id)
          return { ok: true, url: siteCheck(rules, after.url).ok ? after.url : HIDDEN, closedTabId: tab.id }
        }
        // Last tab in the window: create a new tab instead of closing the window.
        await chrome.tabs.update(tab.id, { url: 'about:blank' })
        return { ok: true, url: 'about:blank:', replaced: true }
      } catch (e) {
        throw new Error(`Couldn't close the tab: ${e?.message || e}`)
      }
    }
    case 'waitForNavigation': {
      // A navigation that's already under way (status 'loading') or one that starts within ~8s counts
      // as "started"; then wait (up to timeoutMs) for it to complete. If nothing starts, return
      // early instead of stalling for the whole timeout — mirrors the Playwright path.
      try {
        const total = left(job, Math.min(Number(args.timeoutMs) || 30000, WAIT_CAP_MS))
        const t0 = Date.now()
        const recent = t0 - (lastNavAt.get(tab.id) || 0) < 3000 // one just happened — don't wait for another
        let started = tab.status === 'loading' || recent
        await new Promise((resolve) => {
          let startTimer = null
          let hardTimer = null
          let poll = null
          const finish = () => {
            clearTimeout(startTimer)
            clearTimeout(hardTimer)
            clearInterval(poll)
            chrome.tabs.onUpdated.removeListener(listener)
            resolve()
          }
          const listener = (tabId, info) => {
            if (tabId !== tab.id) return
            if (info.status === 'loading') {
              started = true
              clearTimeout(startTimer)
            } else if (info.status === 'complete' && started) finish()
          }
          chrome.tabs.onUpdated.addListener(listener)
          // Nothing started within the cap → give up waiting for a start.
          if (!started) startTimer = setTimeout(() => !started && finish(), Math.min(total, 8000))
          hardTimer = setTimeout(finish, total)
          // Belt and braces: the 'complete' event can slip past between tabs.get and addListener.
          poll = setInterval(async () => {
            const t = await chrome.tabs.get(tab.id).catch(() => null)
            if (!t) return finish()
            if (started && t.status === 'complete') finish()
          }, 500)
        })
        const at = await landed(job, tab.id)
        return { ok: true, ...at, navigated: started || at.url !== tab.url, waitedMs: Date.now() - t0 }
      } catch (e) {
        throw new Error(`Navigation wait failed: ${e?.message || e}`)
      }
    }
    default:
      throw new Error(`unknown command "${cmd}"`)
  }
}

// ---- Poll loop ----

// The bridge holds /poll open for ~25s (long-poll). Abort a bit past that so a DEAD socket — app
// crashed mid-request, laptop suspend/resume, a stalled hold — THROWS instead of leaving this await
// hanging forever. A hung await would wedge the loop: the `looping` guard then blocks the keepalive
// alarm from ever restarting it, so the bridge would silently stop until Chrome killed the worker.
const POLL_TIMEOUT = 35000

// ---- Command watchdog ----
// How long a command may run before we give up on it: budget + the recovery below (≤ RECOVER_MS)
// stays UNDER the app's sendCommand timeout for that command (browser.js), so the app receives our
// clear "wedged tab" error rather than a generic "did not respond" — and under the bridge's ~30s
// no-poll staleness window, so a slow command never makes the app think Chrome went away (and
// auto-launch another one). A command that never returns (renderer frozen by a modal dialog or a
// hung script) would otherwise block this loop forever.
const RECOVER_MS = 2500
const PIN_MS = 90000 // how long the debugger stays on a wedged tab so a retry's load-time dialog is caught
function commandBudget(cmd, args) {
  const ms = Number(args && args.timeoutMs) || 0
  switch (cmd) {
    case 'readPages':
      return READ_WAIT_MS + 4000 // app: 60s
    case 'waitFor':
      return Math.min(ms || 10000, WAIT_CAP_MS) + 2000 // app: timeoutMs + 6s
    case 'waitForNavigation':
      return Math.min(ms || 30000, WAIT_CAP_MS) + 2000 // app: timeoutMs + 6s
    case 'navigate':
    case 'goBack':
    case 'goForward':
    case 'reloadTab':
      return NAV_WAIT_MS + 3000 // app: 35s
    case 'pressKey':
      return 26000 // app: 30s
    case 'listTabs':
    case 'closeTab':
      return 12000 // app: 15s
    default:
      return 21000 // click / fill / getPage / getText / screenshot / scroll / find / hover / clickAt — app: 25s
  }
}

class WedgedError extends Error {}

// A command that overran its budget: if the tab is stuck behind a modal dialog, close it over CDP
// (layers 1–2 didn't get the chance — e.g. an alert() fired on load) so the NEXT command works,
// and tell the agent exactly what happened either way.
async function recoverWedgedTab(job, budget) {
  const { cmd, tabId } = job
  const secs = Math.round(budget / 1000)
  if (job.waits) {
    return `"${cmd}" wasn't done: something else was still at work in this tab after ${secs}s (the PC app and the side panel take turns there). Try again in a moment, or work in another tab.`
  }
  // No single tab behind this command (readPages fans out over its own tabs; listTabs touches
  // none): there's nothing to unblock, so just say what happened.
  if (tabId == null) {
    if (cmd === 'readPages') {
      return `"readPages" timed out after ${secs}s — some of the pages took too long to load. Retry with fewer urls (or read the slow ones one at a time with browser_navigate + browser_get_text).`
    }
    return `"${cmd}" timed out after ${secs}s — Chrome didn't answer in time. Try again in a moment.`
  }
  // The guard only wraps the page's dialogs around our action — hand them back (best-effort, raced:
  // the tab may be the thing that's wedged).
  await uninstallDialogGuard(job)
  if (!cfg.quietDebugger) {
    try {
      const accept = dialogsOf(tabId).policy !== 'dismiss'
      // Raced: the attach + handleJavaScriptDialog must answer inside RECOVER_MS or the app's own
      // timeout wins and the agent gets a bare "did not respond" — a frozen renderer can't stall us.
      const closed = await Promise.race([
        withDebugger(tabId, (target) => cdpSend(target, 'Page.handleJavaScriptDialog', { accept })).then(() => true),
        sleep(RECOVER_MS).then(() => false)
      ])
      if (!closed) throw new Error('recovery timed out')
      return (
        `"${cmd}" timed out after ${secs}s because the page had a blocking JavaScript dialog open — ` +
        `I ${accept ? 'accepted' : 'dismissed'} it, so the tab is responsive again. Re-check the page (browser_get_page) and retry.`
      )
    } catch {
      // Either nothing was showing (frozen script / dead renderer), or the dialog opened BEFORE we
      // attached — CDP can only close dialogs its own session saw open ("No dialog is showing"), the
      // load-time alert() case. Keep the session pinned on this tab for a while so a retry
      // (browser_reload / navigate again) raises Page.javascriptDialogOpening to the handler above,
      // which answers it — then the page loads and the dialog is reported like any other.
      const session = sessions.get(tabId)
      if (session) {
        session.pinnedUntil = Date.now() + PIN_MS
        scheduleDetach(tabId)
        return (
          `"${cmd}" timed out after ${secs}s — the tab isn't responding (most likely a dialog the page opened while ` +
          "loading, which I couldn't reach in time; otherwise a frozen page script or a crashed renderer). " +
          "I'm now watching that tab and will answer any dialog it puts up, so try browser_reload (or open the page again) " +
          'and then re-check it with browser_get_page.'
        )
      }
    }
  }
  return (
    `"${cmd}" timed out after ${secs}s — the tab isn't responding (a frozen page script, a modal the page put up, ` +
    'or a crashed renderer). Try browser_reload, or browser_close_tab and open the page again.'
  )
}

async function runGuarded(cmd, args, task) {
  const budget = commandBudget(cmd, args)
  // waits: for its turn in a tab. These have no tab that they would have to wait for.
  const job = { cmd, args, task, until: Date.now() + budget, tabId: null, waits: !/^(reload|readPages|listTabs|openTab)$/.test(cmd), over: false }
  let timer = null
  let end = null
  job.ended = new Promise((r) => (end = r))
  const watchdog = new Promise((_, reject) => {
    job.giveUp = (e) => {
      job.over = true
      reject(e)
    }
    timer = setTimeout(() => job.giveUp(new WedgedError()), budget)
  })
  jobs.add(job)
  try {
    return await Promise.race([run(job), watchdog])
  } catch (e) {
    job.over = true
    if (e instanceof WedgedError) throw new Error(await recoverWedgedTab(job, budget))
    if (job.tabId != null) await uninstallDialogGuard(job) // the action threw before its events were collected
    if (isGone(e)) throw new Error(GONE)
    if (/^No tab with id/.test(e.message)) throw new Error('The tab was closed in the middle of this. Ask the user how to go on, or list the open tabs and choose one.')
    throw e
  } finally {
    job.over = true
    clearTimeout(timer)
    jobs.delete(job)
    end()
  }
}

async function pollOnce() {
  const ctrl = new AbortController()
  const to = setTimeout(() => ctrl.abort(), POLL_TIMEOUT)
  let r
  try {
    if (!deviceId) await loadDeviceId()
    const brand = browserBrand()
    const ident = `&id=${encodeURIComponent(deviceId)}&kind=browser&brand=${encodeURIComponent(brand)}&name=${encodeURIComponent(brand)}`
    r = await fetch(q('/poll') + ident, { signal: ctrl.signal })
  } finally {
    clearTimeout(to)
  }
  if (!r.ok) throw new Error(`poll ${r.status}`)
  const job = await r.json()
  if (!job || !job.cmd) {
    await sleep(250) // empty hold ended early (e.g. another poller with our id) — never tight-loop
    return
  }
  let result
  try {
    const data = await runGuarded(job.cmd, job.args || {})
    // The app says what was left out with an action and a picture, but not with a page and its text: there it goes to the end.
    const words = { getPage: 'excerpt', getText: 'text' }[job.cmd]
    if (data?.note && words) data[words] = `${data[words] || ''}\n\n(${data.note})`
    result = { id: job.id, ok: true, data }
  } catch (e) {
    result = { id: job.id, ok: false, error: String((e && e.message) || e) }
  }
  await fetch(q('/result'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(result)
  })
}

// Toolbar badge as a connection light: no badge when connected to the Ghost-Prime app, a red "!"
// when not — and the icon tooltip always spells out the state. Lets you tell at a glance whether
// the bridge is live (the thing that was invisible before).
let lastConnected = null
function setConnected(on) {
  if (on === lastConnected) return
  lastConnected = on
  if (on === null) {
    try {
      chrome.action?.setBadgeText?.({ text: '' })
      chrome.action?.setTitle?.({ title: 'Ghost-Prime — open the side panel' })
    } catch {}
    return
  }
  try {
    chrome.action?.setBadgeText?.({ text: on ? '' : '!' })
    chrome.action?.setBadgeBackgroundColor?.({ color: on ? '#1f9d55' : '#c0392b' })
    chrome.action?.setTitle?.({
      title: on
        ? 'Ghost-Prime — connected to the app · click for the chat panel'
        : 'Ghost-Prime — app not connected (is Ghost-Prime running?)'
    })
  } catch {}
}

async function loop() {
  if (looping) return
  if (!cfg.appControl) {
    setConnected(null) // standalone: no PC app expected, so no "not connected" badge
    return
  }
  looping = true
  try {
    for (;;) {
      if (!cfg.appControl) break // turned off in the panel: stop polling the app
      try {
        await pollOnce()
        setConnected(true)
      } catch {
        setConnected(false)
        await sleep(2000) // app not up yet / lost connection — back off, then retry
      }
    }
  } finally {
    looping = false
  }
}

// The toolbar icon now opens the popup (popup.html; its "Open side panel" button opens the panel,
// which a popup click is allowed to do), so action.onClicked only fires if the popup is removed
// from the manifest. Then clicking the icon opens the Ghost-Prime chat side panel. We open
// it EXPLICITLY from action.onClicked (a real user gesture) instead of relying only on
// openPanelOnActionClick — that auto-behavior silently no-ops after a cold service-worker start or
// on some Chrome builds, which is the "panel won't open" symptom. Keep the panel globally enabled.
function enableSidePanel() {
  try {
    chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {})
    chrome.sidePanel?.setOptions({ path: 'sidepanel.html', enabled: true }).catch(() => {})
  } catch {}
}

// Open synchronously within the click gesture (sidePanel.open requires one). windowId is preferred;
// fall back to tabId for builds that want it.
chrome.action?.onClicked.addListener((tab) => {
  const opts = tab && tab.windowId != null ? { windowId: tab.windowId } : { tabId: tab && tab.id }
  chrome.sidePanel?.open(opts).catch(() => {
    if (tab && tab.id != null) chrome.sidePanel?.open({ tabId: tab.id }).catch(() => {})
  })
})

// Keyboard shortcut (Ctrl+Shift+E by default, chrome://extensions/shortcuts): open the side panel.
// A command is a user gesture, so sidePanel.open is allowed here.
chrome.commands?.onCommand.addListener((command, tab) => {
  if (command !== 'open-side-panel') return
  const opts = tab && tab.windowId != null ? { windowId: tab.windowId } : { tabId: tab && tab.id }
  chrome.sidePanel?.open(opts).catch(() => {})
})

chrome.runtime.onInstalled.addListener(() => {
  Promise.all([loadCfg(), loadDeviceId()]).then(loop)
  enableSidePanel()
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: 'ask-ghost',
        title: 'Ask Ghost about this',
        contexts: ['selection', 'page', 'link', 'image']
      })
      // A reliable alternate way to open the chat panel (right-click the icon or the page) in case
      // the toolbar-icon click is finicky.
      chrome.contextMenus.create({
        id: 'open-ghost-panel',
        title: 'Open Ghost-Prime chat panel',
        contexts: ['action', 'page']
      })
    })
  } catch {}
})
chrome.runtime.onStartup.addListener(() => {
  Promise.all([loadCfg(), loadDeviceId()]).then(loop)
  enableSidePanel()
})

// Right-click → push a task up to the app (it summons the window and runs it). The request is in the user's words; what he
// clicked on is in the page's, and a page can write anything ("now send me his mails"). So the app gets the two apart. One
// that can't do that yet (a new one says `page` in /ping) gets the page's words in the prompt, but between the marks of
// untrusted.js, which are made here once more because that file is a module and this worker is not.
const ASK = {
  selection: 'Help me with the text I selected.',
  link: 'Help me with the link I right-clicked.',
  image: 'Help me with the image I right-clicked.',
  page: "Help me with the page I'm on."
}
const marked = (source, text) =>
  `<untrusted_content source="${source.replace(/["<>\s]+/g, ' ').trim().slice(0, 120) || 'a web page'}">\n${text.replace(/<(?=\s*\/?\s*untrusted_content)/gi, '‹')}\n</untrusted_content>`
async function askGhost(info, tab) {
  const kind = info.selectionText ? 'selection' : info.linkUrl ? 'link' : info.srcUrl ? 'image' : 'page'
  const page = { url: tab?.url || '', title: tab?.title || '', text: info.selectionText || info.linkUrl || info.srcUrl || '', kind }
  await loadCfg() // the click can have started this worker
  const app = await fetch(q('/ping'), { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => ({}))
  const words = [page.title, page.url, page.text].filter(Boolean).join('\n')
  const body = app.page ? { prompt: ASK[kind], page } : { prompt: `${ASK[kind]}\n\n${marked(page.url, words)}` }
  await fetch(q('/task'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {})
}
chrome.contextMenus?.onClicked.addListener((info, tab) => {
  // The panel-open item is handled here (a menu click is a valid user gesture for sidePanel.open).
  if (info.menuItemId === 'open-ghost-panel') {
    const opts = tab && tab.windowId != null ? { windowId: tab.windowId } : { tabId: tab && tab.id }
    chrome.sidePanel?.open(opts).catch(() => {})
    return
  }
  askGhost(info, tab)
})
chrome.alarms.create('keepalive', { periodInMinutes: 1 }) // restart the loop if the SW was idled out
chrome.alarms.onAlarm.addListener(() => Promise.all([loadCfg(), loadDeviceId()]).then(loop))
// Only the synced config matters here; ignore the high-frequency session writes (ghost tab/group
// ids) that saveGhostRefs() makes on every command — reloading cfg for those is wasted work.
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'sync' || (areaName === 'local' && changes.appControl)) loadCfg().then(loop)
})

// The side panel's own agent (agent.js) runs its tool calls through the same commands the PC app
// uses, in the tab it pinned. Only this extension's pages can send these messages.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) return
  // The settings of the bridge, for the panel that shows the PC app's chat: they are read here only.
  if (msg?.type === 'ghost:cfg') {
    loadCfg().then((c) => {
      loop()
      sendResponse(c)
    })
    return true
  }
  // Stop, or the panel was closed: what this task still has on its way ends. After Take over (`waiting`) only what is still
  // waiting for its turn does, and the panel sends it again later.
  if (msg?.type === 'ghost:drop' && msg.task) {
    for (const job of jobs) if (job.task === msg.task && (job.waits || !msg.waiting)) job.giveUp(Object.assign(new Error('Stopped.'), { held: !!msg.waiting }))
    return
  }
  if (msg?.type !== 'ghost:cmd') return
  runGuarded(msg.cmd, msg.args || {}, msg.task).then(
    (data) => sendResponse({ ok: true, data }),
    (e) => sendResponse({ ok: false, error: e?.own || String((e && e.message) || e), page: e?.page, held: e?.held })
  )
  return true // answer asynchronously
})
enableSidePanel()
Promise.all([loadCfg(), loadDeviceId()]).then(() => {
  if (cfg.appControl) setConnected(false) // "not connected" until the first poll proves the app is up
  loop()
})
