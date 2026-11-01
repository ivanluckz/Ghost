// Night / Day for Ghost-Prime's pages (side panel, popup). Follows the browser's
// prefers-color-scheme unless the user picked one in Settings (chrome.storage.local "theme":
// auto | dark | day). A classic script loaded in <head>, so the first paint already has the right
// theme (the last choice is cached in localStorage; storage then confirms it).
;(() => {
  const root = document.documentElement
  const light = matchMedia('(prefers-color-scheme: light)')
  let pref = 'auto'
  try {
    pref = localStorage.getItem('gp-theme') || 'auto'
  } catch {}
  const apply = () => root.classList.toggle('theme-day', pref === 'day' || (pref === 'auto' && light.matches))
  const use = (v) => {
    pref = v === 'day' || v === 'dark' ? v : 'auto'
    try {
      localStorage.setItem('gp-theme', pref)
    } catch {}
    apply()
  }
  apply()
  light.addEventListener('change', apply)
  chrome.storage?.local.get({ theme: 'auto' }).then((r) => use(r.theme), () => {})
  chrome.storage?.onChanged.addListener((c, area) => {
    if (area === 'local' && c.theme) use(c.theme.newValue)
  })
  window.gpTheme = {
    get: () => pref,
    set: (v) => {
      use(v)
      return chrome.storage.local.set({ theme: pref })
    }
  }
})()
