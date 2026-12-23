// /health: the bridge reports what it bound to, its devices and its warnings, and still needs the token.
// Private port + token so it never touches a running app. Run: node scripts/smoke-bridge-health.mjs
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startBridge, bridgeHealth } from '../src/main/tools/browser-bridge.js'

const PORT = process.env.GHOST_SMOKE_BRIDGE_PORT || 8747
const TOKEN = 'smoke-health-token'
process.env.GHOST_BRIDGE_PORT = String(PORT)
process.env.GHOST_BRIDGE_TOKEN = TOKEN
process.env.GHOST_BRIDGE_HOST = '127.0.0.1'
const base = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const check = (n, ok) => { console.log((ok ? '✅ ' : '❌ ') + n); ok ? pass++ : fail++ }

const busy = await fetch(`${base}/ping?token=${TOKEN}`, { signal: AbortSignal.timeout(1000) }).then(() => true).catch(() => false)
if (busy) { console.error(`something already answers on ${base}; pick GHOST_SMOKE_BRIDGE_PORT`); process.exit(2) }

check('before start: not listening', bridgeHealth().listening === false)
startBridge()
await sleep(250)
const h = await fetch(`${base}/health?token=${TOKEN}`).then((r) => r.json())
check('listening on the private port', h.listening === true && h.port === Number(PORT) && h.host === '127.0.0.1')
check('a private token is not flagged as the default', h.defaultToken === false && !h.warnings.some((w) => /ghost-local/.test(w)))
check('says when no browser is connected', h.warnings.some((w) => /no browser is connected/.test(w)))
check('no secrets in the report', !JSON.stringify(h).includes(TOKEN))
const refused = await fetch(`${base}/health?token=wrong`).then((r) => r.status)
check('a wrong token is refused', refused === 403)

// A fake browser polls once: it must show up as a device.
const poll = fetch(`${base}/poll?token=${TOKEN}&id=smoke-chrome&name=Smoke%20Chrome&kind=browser`).catch(() => {})
await sleep(300)
const h2 = await fetch(`${base}/health?token=${TOKEN}`).then((r) => r.json())
check('a polling browser shows as a connected device', h2.devices.some((d) => d.id === 'smoke-chrome' && d.connected && d.kind === 'browser'))
check('…and the "no browser" warning goes away', !h2.warnings.some((w) => /no browser is connected/.test(w)))

// `npm run health` finds the token by itself: a terminal doesn't have it, not even Ghost's own (src/main/env.js).
const appData = mkdtempSync(join(tmpdir(), 'ghost-health-'))
mkdirSync(join(appData, 'Ghost-Prime Link'))
writeFileSync(join(appData, 'Ghost-Prime Link', 'bridge-token'), TOKEN)
const env = { ...process.env, XDG_CONFIG_HOME: appData, APPDATA: appData, GHOST_BRIDGE_TOKEN: '' } // '' also keeps a real .env out
const report = await new Promise((done) => {
  let out = ''
  const child = spawn(process.execPath, [fileURLToPath(new URL('./health.mjs', import.meta.url))], { env })
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += d))
  child.on('close', (code) => done({ code, out }))
})
check(`npm run health reports with the token the app saved${report.code ? `  → ${report.out.trim()}` : ''}`, report.code === 0 && /Smoke Chrome/.test(report.out))
rmSync(appData, { recursive: true, force: true })

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
