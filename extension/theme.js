// Night / Day and the liquid glass for Ghost-Prime's pages (side panel, popup, bridge settings).
// Night or Day follows the browser's prefers-color-scheme unless the user picked one in Settings
// (chrome.storage.local "theme": auto | dark | day). A classic script loaded in <head>, so the first
// paint already has the right theme (the last choice is cached in localStorage; storage then
// confirms it). "glass" (auto | full | frosted | solid) works the same way and is handed to
// liquid-glass.js on the pages that load it; the others keep the solid look.
;(() => {
  const root = document.documentElement
  const light = matchMedia('(prefers-color-scheme: light)')
  let pref = 'auto'
  let glass = 'auto'
  try {
    pref = localStorage.getItem('gp-theme') || 'auto'
    glass = localStorage.getItem('gp-glass') || 'auto'
  } catch {}
  const apply = () => root.classList.toggle('theme-day', pref === 'day' || (pref === 'auto' && light.matches))
  const use = (v) => {
    pref = v === 'day' || v === 'dark' ? v : 'auto'
    try {
      localStorage.setItem('gp-theme', pref)
    } catch {}
    apply()
  }
  const useGlass = (v) => {
    const next = ['full', 'frosted', 'solid'].includes(v) ? v : 'auto'
    if (next === glass) return // choosing again would make Auto forget what it found out
    glass = next
    try {
      localStorage.setItem('gp-glass', glass)
    } catch {}
    window.GpGlass?.setQuality(glass)
  }
  apply()
  document.addEventListener('DOMContentLoaded', () => window.GpGlass?.start({ quality: glass }))
  light.addEventListener('change', apply)
  chrome.storage?.local.get({ theme: 'auto', glass: 'auto' }).then((r) => {
    use(r.theme)
    useGlass(r.glass)
  }, () => {})
  chrome.storage?.onChanged.addListener((c, area) => {
    if (area !== 'local') return
    if (c.theme) use(c.theme.newValue)
    if (c.glass) useGlass(c.glass.newValue)
  })
  window.gpTheme = {
    get: () => pref,
    set: (v) => {
      use(v)
      return chrome.storage.local.set({ theme: pref })
    },
    glass: () => glass,
    setGlass: (v) => {
      useGlass(v)
      return chrome.storage.local.set({ glass })
    }
  }
})()
