// The Ghost-Prime Browser (../browser) as a bridge device: start the real bridge on a private port,
// launch the real browser under Xvfb, and drive its tabs with the same commands the Chrome extension
// answers (navigate, getPage, fill, click, getText, screenshot, pressKey, dialogs, frames, tabs…).
// Skips (exit 0) when ../browser isn't installed or there is no xvfb-run (Windows, CI without X).
// Run: node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-browser-link.mjs
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { writeBrowserLink } from '../src/main/tools/ext-config.js'

const BROWSER = resolve(process.env.GHOST_BROWSER_DIR || '../browser')
// Windows has no Xvfb, so the browser window shows on the real screen: run there only when asked.
const win = process.platform === 'win32'
const ELECTRON = join(BROWSER, 'node_modules/electron/dist', win ? 'electron.exe' : 'electron')
const display = win ? process.env.GHOST_SMOKE_LINK_VISIBLE === '1' : spawnSync('which', ['xvfb-run']).status === 0
if (!existsSync(ELECTRON) || !display) {
  console.log(`SKIP: needs the Ghost-Prime Browser installed at ${BROWSER} and ${win ? 'GHOST_SMOKE_LINK_VISIBLE=1 (it opens a window)' : 'xvfb-run'}`)
  process.exit(0)
}

// A private port + token, like smoke-bridge: never the live app's 8731.
const PORT = Number(process.env.GHOST_SMOKE_LINK_PORT || 8743)
const TOKEN = 'smoke-link-token'
process.env.GHOST_BRIDGE_PORT = String(PORT)
process.env.GHOST_BRIDGE_TOKEN = TOKEN
process.env.GHOST_BRIDGE_HOST = '127.0.0.1'
const occupied = await fetch(`http://127.0.0.1:${PORT}/ping?token=${TOKEN}`, { signal: AbortSignal.timeout(1500) }).then((r) => r.status, () => null)
if (occupied !== null) {
  console.error(`port ${PORT} is already answering; set GHOST_SMOKE_LINK_PORT to a free port`)
  process.exit(1)
}
const bridge = await import('../src/main/tools/browser-bridge.js')
bridge.startBridge()

let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`) }

// A small test site.
const page1 = `<!doctype html><title>Link Test</title><h1>Hello link</h1>
<label>Name <input id="name"></label><button id="go" onclick="document.getElementById('out').textContent='clicked:'+document.getElementById('name').value; if(window.confirmIt) confirm('sure?')">Go</button>
<p id="out"></p><button onclick="document.getElementById('ans').textContent='answer:'+confirm('Really?')">Ask</button><p id="ans"></p><a href="/two">Second page</a><div style="height:3000px"></div><p>bottom text</p>`
const site = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html')
  if (req.url === '/endless') return res.end('<title>Endless</title><body style="margin:0"><div style="height:20000px"></div>')
  if (req.url === '/two') return res.end('<title>Two</title><p>second page body</p><iframe src="/frame"></iframe>')
  if (req.url === '/frame') return res.end('<p>inside the iframe there is enough text to count as real frame content here</p><button>Frame button</button>')
  res.end(page1)
}).listen(0, '127.0.0.1')
await new Promise((r) => site.once('listening', r))
const SITE = `http://127.0.0.1:${site.address().port}`

const userData = mkdtempSync(join(tmpdir(), 'gp-link-'))
// The browser finds the bridge through the link file alone (no GP_LINK_* variables): Electron's
// appData on Linux is $XDG_CONFIG_HOME, so pointing that at our temp folder is the real lookup.
const appData = mkdtempSync(join(tmpdir(), 'gp-link-appdata-'))
const linkFile = writeBrowserLink(appData, { host: '0.0.0.0', port: PORT })
const written = JSON.parse(readFileSync(linkFile, 'utf8'))
check('link file: loopback for a 0.0.0.0 bind, port, token', written.host === '127.0.0.1' && written.port === PORT && written.token === TOKEN, JSON.stringify({ ...written, token: written.token === TOKEN ? '(matches)' : '(wrong)' }))
check('link file is private (0600)', (statSync(linkFile).mode & 0o777) === 0o600)
// The browser's own link setting stays off (its default): --ghost-link, which auto-launch
// passes (tools/browser.js), must be enough to join the bridge.
const env = { ...process.env, GP_USER_DATA: userData, GP_DOWNLOADS: userData, XDG_CONFIG_HOME: appData, XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '' }
for (const k of ['GP_LINK_HOST', 'GP_LINK_PORT', 'GP_LINK_TOKEN']) delete env[k]
// Windows ignores XDG_CONFIG_HOME (appData is the real %APPDATA%), so the settings go in directly.
if (win) Object.assign(env, { GP_LINK_HOST: written.host, GP_LINK_PORT: String(written.port), GP_LINK_TOKEN: written.token })
const child = win
  ? spawn(ELECTRON, ['.', '--ghost-link'], { cwd: BROWSER, env, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn('xvfb-run', ['-a', ELECTRON, '--ozone-platform=x11', '.', '--ghost-link'], {
    cwd: BROWSER,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  })
let log = ''
child.stdout.on('data', (d) => (log += d))
child.stderr.on('data', (d) => (log += d))

const cmd = (c, a = {}, ms = 25000) => bridge.sendBrowserCommand(c, a, ms)

try {
  for (let i = 0; i < 60 && !bridge.browserConnected(); i++) await new Promise((r) => setTimeout(r, 500))
  const dev = bridge.listDevices()
  check('browser connects as a device', bridge.browserConnected(), JSON.stringify(dev))
  check('device name', dev[0]?.name === 'Ghost-Prime Browser' && dev[0]?.kind === 'browser')

  let r = await cmd('navigate', { url: SITE + '/' }, 35000)
  check('navigate', r.title === 'Link Test', JSON.stringify(r))
  r = await cmd('getPage', { limit: 40 })
  const field = (r.fields || [])[0]
  check('getPage lists field + button', !!field && (r.buttons || []).some((b) => /Go/.test(b.label)), JSON.stringify({ f: r.fields?.length, b: r.buttons?.length, l: r.links?.length }))
  check('getPage refSelector', !!field?.refSelector)
  r = await cmd('fill', { selector: field.refSelector, value: 'Ivan' })
  check('fill', r.ok)
  r = await cmd('click', { text: 'Go' })
  check('click by text', r.ok)
  r = await cmd('getText', {})
  check('getText sees click result', /clicked:Ivan/.test(r.text), r.text.slice(0, 80))
  r = await cmd('find', { needle: 'bottom text' })
  check('find', r.count === 1)
  await cmd('scroll', { direction: 'up', amount: 99999 })
  const vp = (await cmd('getPage', {})).viewport
  r = await cmd('screenshot', { annotate: true })
  console.log('viewport', JSON.stringify(vp))
  check('screenshot annotated', r.base64?.length > 1000 && r.marks?.length > 0, `${r.base64?.length} bytes, ${r.marks?.length} marks`)
  r = await cmd('click', { text: 'Ask' })
  check('confirm() answered, reported', (r.events || []).some((e) => e.kind === 'dialog' && e.type === 'confirm'), JSON.stringify(r.events))
  r = await cmd('getText', {})
  check('confirm() returned true', /answer:true/.test(r.text))
  r = await cmd('scroll', { direction: 'down', amount: 500 })
  check('scroll', !!r)
  r = await cmd('screenshot', { fullPage: true })
  const high = (b64) => Buffer.from(b64 || '', 'base64').readUInt32BE(20)
  check('screenshot full page', high(r.base64) > 3000 && !r.note, JSON.stringify([high(r.base64), r.note]))
  // Dialog guard: confirm() during a click is answered and reported.
  await cmd('click', { selector: '#name' })
  await cmd('pressKey', { text: 'xyz', keys: ['Control+A'] }, 30000)
  r = await cmd('pressKey', { keys: ['Control+C'] }, 30000)
  check('pressKey types + copy reads selection', r.copied === 'Ivanxyz', JSON.stringify(r.copied))
  r = await cmd('getText', {})
  // Set the flag then click: the confirm must not block.
  await cmd('pressKey', { keys: 'Escape' }, 30000)
  r = await cmd('clickAt', { x: 1, y: 1 }).catch((e) => ({ err: e.message }))
  check('clickAt answers', !!r)
  r = await cmd('click', { text: 'Second page' })
  r = await cmd('waitForNavigation', { timeoutMs: 8000 }, 15000)
  check('click link + waitForNavigation', r.navigated && /\/two$/.test(r.url), JSON.stringify(r))
  r = await cmd('getText', {})
  check('getText includes iframe text', /inside the iframe/.test(r.text))
  r = await cmd('click', { text: 'Frame button' })
  check('click inside iframe', r.ok)
  r = await cmd('waitFor', { text: 'second page body', timeoutMs: 3000 })
  check('waitFor', r.ok)
  r = await cmd('goBack', {}, 35000)
  check('goBack', /Link Test/.test(r.title), r.title)
  r = await cmd('goForward', {}, 35000)
  check('goForward', /Two/.test(r.title), r.title)
  r = await cmd('reloadTab', {}, 35000)
  check('reloadTab', /Two/.test(r.title))
  r = await cmd('readPages', { urls: [SITE + '/', SITE + '/two'], keepOpen: false }, 60000)
  check('readPages', r.pages.length === 2 && /Hello link/.test(r.pages[0].text) && /second page/.test(r.pages[1].text))
  r = await cmd('listTabs', {}, 15000)
  check('listTabs numeric ids', r.tabs.length >= 1 && r.tabs.every((t) => Number.isFinite(t.tabId)), JSON.stringify(r.tabs.map((t) => [t.tabId, t.url])))
  const own = r.tabs.find((t) => /\/two$/.test(t.url))
  r = await cmd('getText', { tabId: own.tabId })
  check('tabId pin', /second page/.test(r.text))
  r = await cmd('getText', { tabId: 9999, target: 'active' }).catch((e) => ({ err: e.message }))
  check('a pinned tab that was closed is not replaced by the one you look at', /was closed, so nothing was done/.test(r.err || ''), JSON.stringify(r).slice(0, 200))
  r = await cmd('navigate', { url: 'https://blocked.example/', policy: { mode: 'open', block: ['blocked.example'] } }).catch((e) => ({ err: e.message }))
  check('site policy blocks', /blocked-sites/.test(r.err || ''), r.err)
  r = await cmd('navigate', { url: 'http://127.0.0.1:1/' }, 35000).catch((e) => ({ err: e.message }))
  check('navigate failure is reported', /Couldn't open/.test(r.err || ''), r.err)
  // Its own pages hold buttons like "Remove all passwords", and a file:// page can be any file of yours: the link works on web pages only.
  r = await cmd('navigate', { url: 'ghost://vault' }).catch((e) => ({ err: e.message }))
  check("the link won't open the browser's own pages (ghost://)", /own pages or a local file/.test(r.err || ''), r.err)
  r = await cmd('readPages', { urls: ['file:///etc/hostname'], keepOpen: false }, 60000).catch((e) => ({ err: e.message }))
  check('…or read local files', /own pages or a local file/.test(r.err || r.pages?.[0]?.error || '') && !r.pages?.[0]?.text, JSON.stringify(r).slice(0, 200))
  await cmd('navigate', { url: SITE + '/endless' }, 35000)
  r = await cmd('screenshot', { fullPage: true })
  check('of a page that is far too long the first 8,000 pixels, and it says so', high(r.base64) === 8000 && /^The page is 20000 pixels long, too much for one picture/.test(r.note || ''), JSON.stringify([high(r.base64), r.note]))
  r = await cmd('closeTab', {}, 15000)
  check('closeTab', r.ok)
  r = await cmd('nope', {}).catch((e) => ({ err: e.message }))
  check('unknown command error', /unknown command/.test(r.err || ''))
} catch (err) {
  check('no exception', false, err.stack)
} finally {
  try {
    if (win) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']) // the whole tree, by PID
    else process.kill(-child.pid, 'SIGTERM')
  } catch {}
  site.close()
  setTimeout(() => {
    console.log(`\n${pass} passed, ${fail} failed`)
    if (fail) console.log('--- browser log tail ---\n' + log.slice(-3000))
    rmSync(userData, { recursive: true, force: true })
    rmSync(appData, { recursive: true, force: true })
    process.exit(fail ? 1 : 0)
  }, 1500)
}
