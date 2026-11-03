import electron from 'electron'
const app = typeof electron === 'object' && electron?.app ? electron.app : { getPath: () => '/tmp' }
import { join } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'


// Per-site permissions for the browser tools — Ghost-Prime's answer to "Claude for Chrome" site
// access. Persisted as JSON under userData and enforced both app-side (navigate / read_pages) and
// inside the extension (any action on an already-open page). Shape:
//   { mode: 'open' | 'strict', allow: [domains], block: [domains] }
//   open   — act anywhere EXCEPT blocked domains (default; nothing changes for existing users)
//   strict — act ONLY on allow-listed domains (and never on blocked ones)
//   typing — { domain: msPerCharacter }: how slowly the agent types on that site (0/absent = instant).
//            Subdomains match too. For sites that drop characters or flag bot-fast input.
const DEFAULT = { mode: 'open', allow: [], block: [], typing: {} }
let cache = null

function file() {
  return join(app.getPath('userData'), 'site-policy.json')
}

function normalizeDomain(d) {
  return String(d || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.+$/, '') // "facebook.com." is the same site as "facebook.com"
    .replace(/^www\./, '')
}

function dedupe(list) {
  return [...new Set((Array.isArray(list) ? list : []).map(normalizeDomain).filter(Boolean))]
}

function cleanTyping(map) {
  const out = {}
  for (const [d, ms] of Object.entries(map && typeof map === 'object' ? map : {})) {
    const dom = normalizeDomain(d)
    const n = Math.round(Number(ms))
    if (dom && n > 0) out[dom] = Math.min(n, 1000)
  }
  return out
}

function load() {
  if (cache) return cache
  try {
    cache = existsSync(file()) ? { ...DEFAULT, ...JSON.parse(readFileSync(file(), 'utf8')) } : { ...DEFAULT }
  } catch {
    cache = { ...DEFAULT }
  }
  cache.mode = cache.mode === 'strict' ? 'strict' : 'open'
  cache.allow = dedupe(cache.allow)
  cache.block = dedupe(cache.block)
  cache.typing = cleanTyping(cache.typing)
  return cache
}

export function getPolicy() {
  return { ...load() }
}

export function setPolicy(patch = {}) {
  const cur = load()
  cache = {
    mode: patch.mode === 'strict' ? 'strict' : patch.mode === 'open' ? 'open' : cur.mode,
    allow: dedupe(patch.allow ?? cur.allow),
    block: dedupe(patch.block ?? cur.block),
    typing: cleanTyping(patch.typing ?? cur.typing)
  }
  try {
    writeFileSync(file(), JSON.stringify(cache, null, 2))
  } catch (e) {
    console.warn('[site-policy] could not save:', e?.message || e)
  }
  return { ...cache }
}

// The compact policy sent to the extension alongside every browser command.
export function policySnapshot() {
  const p = load()
  return { mode: p.mode, allow: p.allow, block: p.block, typing: p.typing }
}

// ms per character the agent should type at on this URL (0 = no pacing). Most specific domain wins.
export function typingDelayFor(url) {
  let host
  try {
    host = new URL(url).hostname
  } catch {
    return 0
  }
  let best = 0
  let bestLen = -1
  for (const [dom, ms] of Object.entries(load().typing)) {
    if (hostMatches(host, dom) && dom.length > bestLen) {
      best = ms
      bestLen = dom.length
    }
  }
  return best
}

function hostMatches(host, pattern) {
  if (!host || !pattern) return false
  // A trailing dot is the same host ("facebook.com." = "facebook.com"): strip it on both sides.
  host = host.toLowerCase().replace(/\.+$/, '').replace(/^www\./, '')
  let p = String(pattern).toLowerCase().trim().replace(/\.+$/, '').replace(/^www\./, '')
  if (p.startsWith('*.')) p = p.slice(2)
  if (!p) return false
  return host === p || host.endsWith('.' + p)
}

// Decide whether the agent may act on a URL. Non-web schemes (about:, file:, chrome:) aren't gated.
export function checkUrl(url) {
  const p = load()
  let host
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: true }
    host = u.hostname
  } catch {
    return { ok: true }
  }
  if (p.block.some((pat) => hostMatches(host, pat))) {
    return { ok: false, reason: `${host} is on your blocked-sites list. Remove it in Settings → Site access to act there.` }
  }
  if (p.mode === 'strict' && !p.allow.some((pat) => hostMatches(host, pat))) {
    return {
      ok: false,
      reason: `Site access is in strict mode and ${host} isn't on your allow-list. Add it in Settings → Site access to act there.`
    }
  }
  return { ok: true }
}
