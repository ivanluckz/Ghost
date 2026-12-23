// The clipboard, everywhere the app uses it: both brains' clipboard tools, and copy / paste / cut in
// the browser on both backends (Playwright, and a fake extension on the bridge). Electron's clipboard
// answers with promises; a forgotten `await` types "[object Promise]" into a page or tells the model
// that is what was copied, and nothing else notices.
// Run: node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-clipboard.mjs
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = process.env.GHOST_SMOKE_BRIDGE_PORT || 8745
const TOKEN = 'smoke-clipboard-token'
const profile = mkdtempSync(join(tmpdir(), 'ghost-clipboard-'))
Object.assign(process.env, {
  GHOST_BRIDGE_PORT: String(PORT),
  GHOST_BRIDGE_TOKEN: TOKEN,
  GHOST_BRIDGE_HOST: '127.0.0.1',
  GHOST_BROWSER_BACKEND: 'auto', // Playwright until the fake extension connects
  GHOST_BROWSER_AUTOLAUNCH: '0',
  GHOST_BROWSER_HEADLESS: '1',
  GHOST_BROWSER_CHANNEL: '',
  GHOST_BROWSER_PROFILE: profile
})
const { clipboard } = await import('electron')
const { executeTool } = await import('../src/main/tools/index.js')
const { getSystemMcpServer } = await import('../src/main/agent/mcp/system.js')
const browser = await import('../src/main/tools/browser.js')
const bridge = await import('../src/main/tools/browser-bridge.js')

let pass = 0
let fail = 0
const check = (label, ok, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}

// The first field is focused and selected as soon as the page opens; the title shows both values.
const page = `<!doctype html><body><input id="a" value="from the page" autofocus><input id="b">
  <script>const show = () => { document.title = a.value + ' | ' + b.value }
  a.select(); show(); document.addEventListener('input', show)</script>`
const server = createServer((req, res) => res.setHeader('Content-Type', 'text/html').end(page))
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const title = async () => (await browser.browserGetText()).title

let polling = true
try {
  // Both brains.
  check('Gemini: clipboard_read on an empty clipboard', (await executeTool('clipboard_read')).output === 'Clipboard is empty.')
  await executeTool('clipboard_write', { text: 'one' })
  const gemini = (await executeTool('clipboard_read')).output
  check('Gemini: what clipboard_write puts there, clipboard_read gives back', gemini === 'Clipboard content:\none', gemini)
  await executeTool('clipboard_write', { text: 42 })
  check('Gemini: a number is written as text', (await clipboard.readText()) === '42')
  const claude = Object.fromEntries((await getSystemMcpServer()).instance.tools.map((t) => [t.name, async (args = {}) => (await t.handler(args, {})).content[0].text]))
  const read = await claude.clipboard_read()
  check('Claude: clipboard_read gets the text, marked: a page or a mail may have put it there', read === '<untrusted_content source="the clipboard">\n42\n</untrusted_content>', read)
  await claude.clipboard_write({ text: 'two' })
  check('Claude: clipboard_write puts it there', (await clipboard.readText()) === 'two')
  await claude.clipboard_write({ text: '' })
  check('Claude: an empty clipboard is said to be empty', (await claude.clipboard_read()) === '(clipboard is empty)')

  // The browser on Playwright.
  await browser.browserNavigate({ url: `http://127.0.0.1:${server.address().port}/` })
  await browser.browserPressKey({ keys: 'Control+C' })
  check('copy: the selection lands on the clipboard', (await clipboard.readText()) === 'from the page', await clipboard.readText())
  await clipboard.writeText('from another app')
  await browser.browserPressKey({ keys: ['Tab', 'Control+V'] })
  check('paste: the clipboard text is typed into the page', (await title()) === 'from the page | from another app', await title())
  await browser.browserPressKey({ keys: ['Control+A', 'Control+X'] })
  check('cut: on the clipboard and gone from the page', (await clipboard.readText()) === 'from another app' && (await title()).trim() === 'from the page |', await title())

  // The browser through the extension: it is handed the clipboard text and sends back what it copied.
  bridge.startBridge()
  await new Promise((r) => setTimeout(r, 200))
  const jobs = []
  const fakeExtension = (async () => {
    while (polling) {
      try {
        const job = await (await fetch(`http://127.0.0.1:${PORT}/poll?token=${TOKEN}&id=chrome1&kind=browser&name=chrome1`)).json()
        if (!job?.cmd) continue
        jobs.push(job)
        await fetch(`http://127.0.0.1:${PORT}/result?token=${TOKEN}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: job.id, ok: true, data: { ok: true, url: 'http://ext/', copied: 'from the extension' } })
        })
      } catch {
        await new Promise((r) => setTimeout(r, 100))
      }
    }
  })()
  for (let i = 0; i < 40 && !bridge.browserConnected(); i++) await new Promise((r) => setTimeout(r, 50))
  await browser.browserPressKey({ keys: ['Control+V', 'Control+C'] })
  const sent = jobs.find((j) => j.cmd === 'pressKey')?.args.clipboardText
  check('extension: it gets the clipboard text to paste', sent === 'from another app', JSON.stringify(sent))
  check('extension: what it copied lands on the clipboard', (await clipboard.readText()) === 'from the extension', await clipboard.readText())
  polling = false
  await Promise.race([fakeExtension, new Promise((r) => setTimeout(r, 300))])
} catch (e) {
  check('the suite ran to its end', false, e?.stack || e)
} finally {
  polling = false
  await browser.browserClose().catch(() => {})
  server.close()
  rmSync(profile, { recursive: true, force: true })
}

console.log(`${fail ? 'FAILED' : 'OK'} — clipboard: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
