// node --test cli/test
// One `ghost` for two programs: a word this CLI does not know goes to the GHOST terminal's `ghost` where that
// is installed, and `status --json` counts the PC app's waiting cards for the terminal's dock.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OWN, main } from '../src/main.js'
import { terminalGhost } from '../src/terminal.js'

const BIN = fileURLToPath(new URL('../bin/ghost', import.meta.url))
const run = promisify(execFile)
const KEYS = ['GHOST_HOME', 'GHOST_PRIME_DIRECT', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'GHOST_SOCK', 'GHOST_TOKEN_FILE', 'SPECTRE_SOCK', 'SPECTRE_TOKEN_FILE', 'GHOST_TARGET']

/** Runs fn with process.env changed (undefined removes a key), then puts it back. */
async function withEnv(change, fn) {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  for (const k of KEYS) { if (change[k] === undefined) delete process.env[k]; else process.env[k] = change[k] }
  try { return await fn() } finally { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] } }
}

/** A stand-in for the GHOST terminal: bin/ghost notes its arguments and exits 7. */
function fakeTerminal(dir) {
  mkdirSync(join(dir, 'bin'), { recursive: true }); mkdirSync(join(dir, 'ghost'), { recursive: true })
  writeFileSync(join(dir, 'ghost', 'cli.py'), '')
  writeFileSync(join(dir, 'bin', 'ghost'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${join(dir, 'args')}"\nexit 7\n`)
  chmodSync(join(dir, 'bin', 'ghost'), 0o755)
  return join(dir, 'bin', 'ghost')
}

test('the GHOST terminal is found through GHOST_HOME, and never when it is the one calling', () => {
  const d = mkdtempSync(join(tmpdir(), 'ghost-cli-'))
  try {
    assert.equal(terminalGhost({}), null)
    assert.equal(terminalGhost({ GHOST_HOME: d }), null, 'an empty folder is not an install')
    const bin = fakeTerminal(d)
    assert.equal(terminalGhost({ GHOST_HOME: d }), bin)
    assert.equal(terminalGhost({ GHOST_HOME: d, GHOST_PRIME_DIRECT: '1' }), null)
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('a word that is not ours goes to the GHOST terminal with its arguments, and its exit code comes back', async () => {
  const d = mkdtempSync(join(tmpdir(), 'ghost-cli-'))
  try {
    fakeTerminal(d)
    const code = await withEnv({ GHOST_HOME: d }, () => main(['deck', '--once', 'two words']))
    assert.equal(code, 7)
    assert.equal(readFileSync(join(d, 'args'), 'utf8'), 'deck\n--once\ntwo words\n')
    // called by the terminal itself, the word is simply unknown: no bouncing back and forth
    await assert.rejects(withEnv({ GHOST_HOME: d, GHOST_PRIME_DIRECT: '1' }, () => main(['deck'])), /unknown command "deck"/)
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('without the GHOST terminal an unknown word says so, whatever is running', async () => {
  await assert.rejects(withEnv({}, () => main(['deck'])), /unknown command "deck"/)
  for (const word of OWN) assert.match(word, /^[a-z]+$/)
  assert.deepEqual([...OWN].sort(), ['ask', 'attach', 'browse', 'layout', 'open', 'pc', 'status', 'stop', 'studio'])
})

test('status --json counts the cards that wait in the PC app', async () => {
  const d = mkdtempSync(join(tmpdir(), 'ghost-cli-'))
  const seen = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    seen.push(`${url.pathname} ${url.searchParams.get('token')}`)
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/ping') return res.end(JSON.stringify({ ok: true, browser: true, phone: false, devices: [] }))
    if (url.pathname === '/confirm') return res.end(JSON.stringify({ pending: [{ id: 'a' }, { id: 'b' }] }))
    res.statusCode = 404; res.end('{}')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    mkdirSync(join(d, 'Ghost-Prime Link'))
    writeFileSync(join(d, 'Ghost-Prime Link', 'bridge.json'), JSON.stringify({ host: '127.0.0.1', port: server.address().port, token: 'tok' }))
    const env = { PATH: process.env.PATH, HOME: d, XDG_CONFIG_HOME: d, XDG_RUNTIME_DIR: d }   // no Studio, no browser
    const json = await run(process.execPath, [BIN, 'status', '--json'], { env })
    const out = JSON.parse(json.stdout)
    assert.ok(out.studio.error && out.browser.error)
    assert.equal(out.pcApp.confirms, 2)
    assert.equal(out.pcApp.browser, true)
    const text = await run(process.execPath, [BIN, 'status'], { env })
    assert.match(text.stdout, /Ghost PC app: up · browser connected · phone not connected · 0 devices · 2 cards waiting/)
    const cards = await run(process.execPath, [BIN, 'pc', 'confirms', '--json'], { env })
    assert.deepEqual(JSON.parse(cards.stdout), [{ id: 'a' }, { id: 'b' }])
    assert.ok(seen.includes('/ping tok') && seen.includes('/confirm tok'))
    assert.ok(!(json.stdout + json.stderr + text.stdout + text.stderr).includes('tok'), 'the token is never printed')
  } finally { server.close(); rmSync(d, { recursive: true, force: true }) }
})
