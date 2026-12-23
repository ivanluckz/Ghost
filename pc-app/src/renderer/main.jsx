import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import { initAccent, initGlass, initTheme } from './theme.js'
// The shared Ghost-Prime kit first (tokens on .gp, Night/Day, glass, buttons, menus, the mark),
// then the renderer's base layer, which bundles the kit's fonts (Geist, Geist Mono, Bodoni Moda).
import './styles/kit/ghost-prime.css'
// The liquid glass on top of it: the material, and the script that cuts the lenses.
import './styles/kit/liquid-glass.css'
import './styles/kit/liquid-glass.js'
import './styles.css'
// Per-area design layers, loaded after the base sheet so they refine it.
import './styles/shell.css'
import './styles/chat.css'
import './styles/tools.css'
import './styles/activity.css'
import './styles/panels.css'
import './styles/confirm.css' // "Are you sure?" cards

// Defence in depth: never let Chromium's default drop action navigate the app window to a dropped
// URL/file (covers every screen, incl. Intro). Main.jsx's React onDragOver/onDrop still run first.
document.addEventListener('dragover', (e) => e.preventDefault())
document.addEventListener('drop', (e) => e.preventDefault())

// Design preview (`npm run design`): outside Electron there is no preload, so dev builds install
// a mock window.ghost with demo data. Dead code in production builds (import.meta.env.DEV is false).
const mock = import.meta.env.DEV && !window.ghost ? import('./dev/mock-ghost.js') : Promise.resolve()
// The terminal (xterm) measures its cells once, in Geist Mono: have the bundled faces ready first,
// but never hold the window up for more than a moment if they are slow.
const fonts = Promise.race([
  Promise.all(['400 12px "Geist Mono"', '400 14px "Geist"', 'italic 600 18px "Bodoni Moda"'].map((f) => document.fonts?.load(f))).catch(() => {}),
  new Promise((r) => setTimeout(r, 600))
])
const boot = Promise.all([mock, fonts])

// Theme and the saved accent go on before the first render, so nothing flashes in the wrong colours.
initTheme()
initAccent()
initGlass()

boot.then(() =>
  createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
)
