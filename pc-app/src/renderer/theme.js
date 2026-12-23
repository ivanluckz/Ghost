// Look and feel, per device: the Night/Day theme, the accent hue and how much glass is drawn.
//
// Theme: 'system' (follow the OS, the default), 'night' or 'day'. The kit's tokens live on `.gp`
// (styles/kit/ghost-prime.css) and Day is `.gp.theme-day`, so this only toggles classes on <html>.
//
// Accent: recolours the kit's accent family (--gp-accent, --gp-accent-2, --gp-ember; every accent
// tint in the stylesheets is a color-mix() of these) from a single hue. The rest of the UI updates
// instantly; styles.css mixes the readable "ink" form for Night or Day.
const KEY = 'ghost.accentHue'
const THEME_KEY = 'ghost.theme'
export const DEFAULT_HUE = 352 // the kit's crimson (#FF1A3C)

// The colours a hue turns into. Saturation/lightness match the kit: crimson #FF1A3C is
// hsl(352 100% 55%), blood #C0001A is hsl(352 100% 38%), ember #FF4D2E sits 17 degrees warmer.
export const accentFor = (h) => `hsl(${h}, 100%, 55%)`
const accent2For = (h) => `hsl(${h}, 100%, 38%)`
const accent3For = (h) => `hsl(${(h + 17) % 360}, 100%, 59%)`
// Words on the accent are white, but on orange, yellow, green and cyan white has less than 3:1: near-black there.
const wordsFor = (h) => (h > 18 && h < 207 ? `hsl(${h}, 100%, 6%)` : '')

export function getSavedHue() {
  try {
    const v = localStorage.getItem(KEY)
    return v == null ? null : Number(v)
  } catch {
    return null
  }
}

export function applyAccent(hue, { persist = true } = {}) {
  const h = (((Number(hue) || 0) % 360) + 360) % 360
  const root = document.documentElement
  const s = root.style
  s.setProperty('--gp-accent', accentFor(h))
  s.setProperty('--gp-accent-2', accent2For(h))
  s.setProperty('--gp-ember', accent3For(h))
  s.setProperty('--gp-text-on-accent', wordsFor(h)) // '' leaves it to the kit
  root.classList.add('has-hue')
  if (persist) {
    try {
      localStorage.setItem(KEY, String(h))
    } catch {}
  }
  return h
}

export function resetAccent() {
  const root = document.documentElement
  const s = root.style
  s.removeProperty('--gp-accent')
  s.removeProperty('--gp-accent-2')
  s.removeProperty('--gp-ember')
  s.removeProperty('--gp-text-on-accent')
  root.classList.remove('has-hue')
  try {
    localStorage.removeItem(KEY)
  } catch {}
}

// Apply the saved hue on launch (no-op if the user never customized it).
export function initAccent() {
  const h = getSavedHue()
  if (h != null && !Number.isNaN(h)) applyAccent(h, { persist: false })
}

// ---------- Night / Day ----------
const darkQuery = () => (typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null)
const themeListeners = new Set()

export function getThemePref() {
  try {
    const v = localStorage.getItem(THEME_KEY)
    return v === 'night' || v === 'day' ? v : 'system'
  } catch {
    return 'system'
  }
}

// What the window shows right now: 'night' or 'day'.
export function resolvedTheme(pref = getThemePref()) {
  if (pref === 'night' || pref === 'day') return pref
  const q = darkQuery()
  return q && !q.matches ? 'day' : 'night'
}

function paint() {
  const t = resolvedTheme()
  const root = document.documentElement
  root.classList.add('gp')
  root.classList.toggle('theme-day', t === 'day')
  root.dataset.theme = t
  for (const cb of themeListeners) cb(t)
}

export function setThemePref(pref) {
  const p = pref === 'night' || pref === 'day' ? pref : 'system'
  try {
    if (p === 'system') localStorage.removeItem(THEME_KEY)
    else localStorage.setItem(THEME_KEY, p)
  } catch {}
  paint()
  return p
}

export function onThemeChange(cb) {
  themeListeners.add(cb)
  return () => themeListeners.delete(cb)
}

// Called once before the first render; keeps following the OS while the preference is 'system'.
export function initTheme() {
  paint()
  darkQuery()?.addEventListener?.('change', () => getThemePref() === 'system' && paint())
}

// ---------- Liquid glass ----------
// 'auto' (the default) draws what this computer can keep smooth; 'full', 'frosted' and 'solid' are his
// choice. The drawing, and remembering what auto found out, is styles/kit/liquid-glass.js.
const GLASS_KEY = 'ghost.glass'
const GLASS = ['full', 'frosted', 'solid']

export function getGlassPref() {
  try {
    const v = localStorage.getItem(GLASS_KEY)
    return GLASS.includes(v) ? v : 'auto'
  } catch {
    return 'auto'
  }
}

export function setGlassPref(pref) {
  const p = GLASS.includes(pref) ? pref : 'auto'
  try {
    if (p === 'auto') localStorage.removeItem(GLASS_KEY)
    else localStorage.setItem(GLASS_KEY, p)
  } catch {}
  window.GpGlass.setQuality(p)
  return p
}

export const initGlass = () => window.GpGlass.start({ quality: getGlassPref() })
