// Extension-only mode, extension not connected: "open X" still opens the page in the user's own,
// already-running Chrome (like clicking a link), and says reading/clicking needs the extension.
// When Chrome is closed nothing is opened (he never wants a browser started for him).
// A fake Chrome profile (its lock file) and a fake shell.openExternal: no real browser opens.
// Run: node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-browser-native-open.mjs
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'ghost-native-open-'))
process.env.LOCALAPPDATA = home // Windows profile root
process.env.HOME = home // Linux profile root (~/.config/google-chrome)
process.env.USERPROFILE = home
process.env.GHOST_BROWSER_BACKEND = 'extension'
process.env.GHOST_BROWSER_AUTOLAUNCH = '0'
const profile = process.platform === 'win32' ? join(home, 'Google', 'Chrome', 'User Data') : join(home, '.config', 'google-chrome')
const lock = join(profile, process.platform === 'win32' ? 'lockfile' : 'SingletonLock')
mkdirSync(profile, { recursive: true })

const opened = []
const electron = (await import('electron')).default
electron.shell = { ...(electron.shell || {}), openExternal: async (u) => opened.push(u) }
const browser = await import('../src/main/tools/browser.js')

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}

writeFileSync(lock, '') // Chrome is "running"
const r = await browser.browserNavigate({ url: 'youtube.com' })
check(opened.at(-1) === 'https://youtube.com', 'Chrome open, extension missing: the page opens in the user’s Chrome', JSON.stringify(opened))
const text = browser.formatActionResult('Navigated', { ...r, navigated: false })
check(/own Chrome/.test(text) && /extension is not connected/.test(text), 'the model is told it opened but cannot read or click yet', text)

rmSync(lock)
opened.length = 0
let err = null
try {
  await browser.browserNavigate({ url: 'youtube.com' })
} catch (e) {
  err = e
}
check(opened.length === 0 && /extension isn.t connected/i.test(err?.message || ''), 'Chrome closed: nothing is opened, the usual "load the extension" message', err?.message)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
