// The Ghost-Prime Browser is the default browser: with it and Chrome both connected, browser
// commands go to it, unless the user picked Chrome in the device picker. Two fake devices long-poll
// a private bridge and answer with their own name. Also checks findGhostBrowser() finds ../browser.
// Run: node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-default-browser.mjs
const PORT = Number(process.env.GHOST_SMOKE_DEFAULT_PORT || 8744)
const TOKEN = 'smoke-default-token'
process.env.GHOST_BRIDGE_PORT = String(PORT)
process.env.GHOST_BRIDGE_TOKEN = TOKEN
process.env.GHOST_BRIDGE_HOST = '127.0.0.1'
process.env.GHOST_BROWSER_BACKEND = 'extension' // the offline runner asks for Playwright
process.env.GHOST_BROWSER_AUTOLAUNCH = '0'
delete process.env.GHOST_DEFAULT_BROWSER
delete process.env.GHOST_PRIME_BROWSER_BIN // the offline runner turns the launch off; this suite checks the lookup itself
const base = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const occupied = await fetch(`${base}/ping?token=${TOKEN}`, { signal: AbortSignal.timeout(1500) }).then((r) => r.status, () => null)
if (occupied !== null) {
  console.error(`port ${PORT} is already answering; set GHOST_SMOKE_DEFAULT_PORT to a free port`)
  process.exit(1)
}

const bridge = await import('../src/main/tools/browser-bridge.js')
const { browserCloseTab, findGhostBrowser, getTargetTab, setTargetTab } = await import('../src/main/tools/browser.js')
bridge.startBridge()

let pass = 0
let fail = 0
const check = (name, ok, extra = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)
}

// A fake device: polls until stopped and answers every command with its id.
function device(id, name, kind = 'browser') {
  const d = { stop: false, ctrl: null }
  ;(async () => {
    while (!d.stop) {
      d.ctrl = new AbortController()
      try {
        const r = await fetch(`${base}/poll?token=${TOKEN}&id=${id}&kind=${kind}&name=${encodeURIComponent(name)}`, { signal: d.ctrl.signal })
        const job = await r.json()
        if (job?.cmd && job.id !== 'fire') {
          await fetch(`${base}/result?token=${TOKEN}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: job.id, ok: true, data: { by: id } }) })
        }
      } catch {
        await sleep(50)
      }
    }
  })()
  return d
}
const who = async () => (await bridge.sendBrowserCommand('getText', {}, 5000)).by
const waitFor = async (fn) => {
  for (let i = 0; i < 40 && !fn(); i++) await sleep(100)
}

const chrome = device('chrome-1', 'Chrome')
await waitFor(() => bridge.browserConnected('chrome-1'))
check('Chrome alone gets the commands', (await who()) === 'chrome-1')

const ghost = device(bridge.GHOST_BROWSER_ID, 'Ghost-Prime Browser')
await waitFor(() => bridge.browserConnected(bridge.GHOST_BROWSER_ID))
check('the Ghost-Prime Browser takes over when it connects', (await who()) === bridge.GHOST_BROWSER_ID)
check('…and shows as selected', bridge.getSelectedDeviceId() === bridge.GHOST_BROWSER_ID)

bridge.selectDevice('chrome-1')
check('picking Chrome in the picker wins over the default', (await who()) === 'chrome-1')
check('…and stays picked', (await who()) === 'chrome-1')

bridge.selectDevice(bridge.GHOST_BROWSER_ID)
check('picking it again goes back to it', (await who()) === bridge.GHOST_BROWSER_ID)

// The extension answers "that tab was closed" for a pinned tab that is gone. After Ghost closed it itself that was the
// answer to everything that came next.
setTargetTab(77)
await browserCloseTab()
check('a pinned tab that Ghost closes is not pinned any more', getTargetTab() === null, String(getTargetTab()))

const phone = device('phone-1', 'Pixel', 'phone')
await waitFor(() => bridge.phoneConnected('phone-1'))
bridge.selectDevice('phone-1')
check('a picked phone never gets browser commands; the default browser does', (await who()) === bridge.GHOST_BROWSER_ID)

process.env.GHOST_DEFAULT_BROWSER = ''
bridge.selectDevice('chrome-1', { user: false })
check("GHOST_DEFAULT_BROWSER='' turns the preference off", (await who()) === 'chrome-1')
delete process.env.GHOST_DEFAULT_BROWSER

const found = findGhostBrowser(process.cwd())
check('findGhostBrowser finds the installed browser or the ../browser checkout', !!found && /ghost-prime-browser\/current|browser/.test(found.args[0] || found.cmd), JSON.stringify(found))
process.env.GHOST_PRIME_BROWSER_BIN = ''
check("GHOST_PRIME_BROWSER_BIN='' turns it off", findGhostBrowser(process.cwd()) === null)
delete process.env.GHOST_PRIME_BROWSER_BIN

for (const d of [chrome, ghost, phone]) {
  d.stop = true
  d.ctrl?.abort()
}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
