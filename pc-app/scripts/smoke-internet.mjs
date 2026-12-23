// No internet in the middle of a task (agent/internet.js). School Wi-Fi comes and goes; the task used to fail, with
// everything it had done, and had to be typed again. Now it waits and goes on. What has to hold:
//   - nothing is done twice: a tool that ran stays done, a sentence that broke off isn't there twice
//   - the brain hears how long it took, so "in ten minutes" and things that are too late come out right
//   - it only waits when nothing answers at all; an AI that is down or refuses is still for the other brain
//   - Stop ends the waiting, the task's time cap doesn't run meanwhile, and it doesn't wait for ever
// Claude is the REAL Agent SDK here, with a stand-in for its API on this computer: what the CLI does when a line breaks
// is its own business and can change with an update. Offline: no login, no key, nothing leaves the computer.
// Run: node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-internet.mjs
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = mkdtempSync(join(tmpdir(), 'ghost-internet-'))
for (const name of Object.keys(process.env)) if (/^(ANTHROPIC|CLAUDE|GHOST_(RUN|OFFLINE|ONLINE|BRAIN|CONTROL|MODEL)|GEMINI|AZURE)/.test(name)) delete process.env[name]
Object.assign(process.env, { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), GHOST_STUB_DATA_DIR: join(home, 'data') })
Object.assign(process.env, { ANTHROPIC_API_KEY: 'test-key', GEMINI_API_KEY: 'test-key' })
for (const name of ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_AUTOUPDATER', 'DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING']) process.env[name] = '1'
Object.assign(process.env, { GHOST_ONLINE_CHECK_URL: 'https://line.test/', GHOST_ONLINE_CHECK_SECONDS: '0.15' })

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 500)}` : ''}`)
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
console.warn = () => {}

// ---- the line: everything on this computer goes through it ---------------------------------------------------------
let down = false
let silent = false // gone without an error: the request just hangs
const real = globalThis.fetch
const gemini = { asked: [], script: [] }
globalThis.fetch = async (url, init = {}) => {
  const at = new URL(url)
  if (down && silent) return new Promise((_, no) => init.signal?.addEventListener('abort', () => no(init.signal.reason), { once: true }))
  if (down) throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' }) })
  if (at.host === 'line.test') return new Response(null, { status: 204 })
  if (at.host !== 'generativelanguage.googleapis.com') return real(url, init)
  gemini.asked.push(JSON.parse(init.body))
  const next = gemini.script.shift() ?? 'Nothing more.'
  if (next instanceof Function) return next(init)
  const message = typeof next === 'string' ? { role: 'assistant', content: next } : { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: next.use, arguments: JSON.stringify(next.args || {}) } }] }
  return Response.json({ choices: [{ finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }] })
}

// Claude's API. Each entry of the script is one answer: { text }, { use, args }, { cut } breaks the line there.
const claude = { asked: [], script: [] }
const api = createServer(async (req, res) => {
  let raw = ''
  for await (const part of req) raw += part
  if (down) return void (silent || req.socket.destroy())
  if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}')
  const body = JSON.parse(raw)
  claude.asked.push(body)
  const parts = claude.script.shift() ?? [{ text: 'Nothing more.' }]
  if (parts.status) return res.writeHead(parts.status, { 'content-type': 'application/json', 'x-should-retry': 'false' }).end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'OAuth token has expired.' } }))
  const send = (type, more) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`)
  const id = `msg_${claude.asked.length}`
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  send('message_start', { message: { id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } })
  for (const [index, p] of parts.entries()) {
    if (p.cut) {
      await wait(300)
      down = p.cut === 'gone'
      return req.socket.destroy()
    }
    const block = p.use ? { type: 'tool_use', id: `toolu_${id}_${index}`, name: p.use, input: {} } : { type: 'text', text: '' }
    send('content_block_start', { index, content_block: block })
    send('content_block_delta', { index, delta: p.use ? { type: 'input_json_delta', partial_json: JSON.stringify(p.args || {}) } : { type: 'text_delta', text: p.text } })
    if (!p.open) send('content_block_stop', { index })
  }
  send('message_delta', { delta: { stop_reason: parts.some((p) => p.use) ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 1 } })
  send('message_stop', {})
  res.end()
})
await new Promise((r) => api.listen(0, '127.0.0.1', r))
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${api.address().port}`

const net = await import('../src/main/agent/internet.js')
const { capSignal } = await import('../src/main/agent/run-cap.js')
const { friendlyError } = await import('../src/main/agent/friendly-error.js')
const { streamChat } = await import('../src/main/agent/provider.js')

// ---- 1. is there internet? ------------------------------------------------------------------------------------------
check(net.waitMinutes({}) === 720 && net.waitMinutes({ GHOST_OFFLINE_WAIT_MINUTES: '0' }) === 0 && net.waitMinutes({ GHOST_OFFLINE_WAIT_MINUTES: 'long' }) === 720, 'it waits up to 12 hours; 0 turns it off')
check((await net.online()) === true, 'something answers: there is internet')
down = true
check((await net.online()) === false, 'nothing answers: there is none')
down = false
const lost = (m, more) => net.looksLost(Object.assign(new Error(m), more))
check(lost('Connection error.', { cause: new TypeError('fetch failed') }) && lost('x', { kind: 'network' }) && lost('fetch failed', { cause: { code: 'ENOTFOUND' } }), 'a failed connection could be the internet')
check(!lost('Connection error.', { status: 503 }) && !lost('no', { kind: 'filter' }) && !lost('Unexpected token < in JSON') && !net.looksLost(null), "an answer with an error isn't, nor is anything else")
const noon = new Date(2026, 9, 29, 12, 0).getTime()
check(/no internet from 12:00 until now, 12:40 on Thursday,? 29 October\b/.test(net.backNote(noon, noon + 40 * 60_000)), 'the brain is told how long it took, and what time it is now', net.backNote(noon, noon + 40 * 60_000))
check(net.howLong(400) === '1 s' && net.howLong(42_000) === '1 min' && net.howLong(20_000) === '20 s' && net.howLong(200 * 60_000) === '3 hours', 'times in plain words')

let time = 0
let fire = null
const cap = capSignal(null, 10, { setTimer: (fn, ms) => ((fire = { fn, ms }), 1), clearTimer: () => (fire = null), now: () => time })
time = 4 * 60_000
cap.pause()
check(fire === null, "the task's time cap stands still while it waits")
time = 300 * 60_000
cap.resume()
check(fire?.ms === 6 * 60_000, '…and goes on with what was left', fire?.ms)
cap.clear()

// ---- 2. a task on each brain ----------------------------------------------------------------------------------------
async function task(brain, script, { back = 700, stop, content = 'What are my reminders?', ...more } = {}) {
  const side = brain === 'claude' ? claude : gemini
  side.script = [...script]
  side.asked.length = 0
  const ctrl = new AbortController()
  const events = []
  let shown = ''
  const onEvent = (ev) => {
    events.push(ev)
    if (ev.kind === 'take_back') shown = shown.slice(0, -ev.length)
    if (ev.kind === 'offline') setTimeout(() => (stop ? ctrl.abort() : (down = silent = false)), back)
  }
  const t0 = Date.now()
  const end = await streamChat({ messages: [{ role: 'user', content }], mode: 'auto', brain, signal: ctrl.signal, onDelta: (t) => (shown += t), onEvent, ...more }).then((reply) => ({ reply }), (error) => ({ error }))
  down = silent = false
  const kinds = events.map((e) => e.kind)
  return { ...end, shown, events, kinds, asked: [...side.asked], ms: Date.now() - t0, count: (k) => kinds.filter((x) => x === k).length }
}
const said = (body) => JSON.stringify(body.messages)
const LIST = 'mcp__ghost-reminders__reminder_list'
const loose = { text: 'Your list is ', open: true }

let r = await task('claude', [[{ text: 'All good.' }]])
check(r.reply === 'All good.' && r.shown === 'All good.' && !r.count('offline'), 'Claude, with internet: nothing changes', JSON.stringify([r.reply, r.error?.message]))

down = true
r = await task('claude', [[{ text: 'Here you go.' }]])
check(r.reply === 'Here you go.' && r.count('offline') === 1 && r.count('online') === 1 && !r.count('status'), 'Claude, no internet at the start: it waits and then answers', JSON.stringify([r.error?.message, r.kinds]))
check(/What are my reminders\?/.test(said(r.asked[0])) && /no internet from/.test(said(r.asked[0])), '…to the message as it was, with a note about the wait', said(r.asked[0] || {}))
check(!r.events.some((e) => e.fallback), "…and doesn't bother the other brain, which has no internet either")

r = await task('claude', [[{ text: 'Looking. ' }, { use: LIST }], [loose, { cut: 'gone' }], [{ text: 'You have none.' }]])
check(r.shown === 'Looking. You have none.' && r.reply === r.shown, 'Claude, gone in the middle of a sentence: the half is taken back, the rest stays', JSON.stringify([r.shown, r.reply, r.error?.message]))
check(r.count('tool_use') === 1 && r.count('tool_result') === 1, "…and the tool that ran isn't run again", JSON.stringify(r.kinds))
const last = said(r.asked.at(-1) || {})
check(/tool_result/.test(last) && /no internet from/.test(last) && /Go on where you left off/.test(last), '…because the same run goes on, with what it knew', last)

r = await task('claude', [[{ text: 'Looking. ' }, { use: LIST }], [loose, { cut: 'short' }], [{ text: 'Your list is empty.' }]])
check(r.shown === 'Looking. Your list is empty.' && r.reply === r.shown && !r.count('offline'), 'Claude, a break of a second: the sentence is there once, not one and a half times', JSON.stringify([r.shown, r.kinds]))

r = await task('claude', [[{ text: 'Looking. ' }, { use: LIST }, { cut: 'short' }], [{ text: 'You have none.' }]])
check(r.reply?.endsWith('You have none.') && !r.error, 'Claude, cut off right after a tool call: the CLI goes on by itself, so the task does too', JSON.stringify([r.shown, r.error?.message, r.kinds]))

down = silent = true
r = await task('claude', [[{ text: 'Here you go.' }]])
check(r.reply === 'Here you go.' && r.count('offline') === 1, 'Claude, the line is dead without a word: noticed all the same', JSON.stringify([r.error?.message, r.kinds, r.ms]))

down = true
r = await task('claude', [], { stop: true })
check(/abort/i.test(r.error?.message) && r.asked.length === 0 && !r.count('online'), 'Claude: Stop ends the waiting, and nothing is sent', JSON.stringify([r.error?.message, r.kinds]))

r = await task('claude', [{ status: 401 }], { brain: 'claude' })
check(!r.count('offline') && r.events.some((e) => e.fallback && e.brain === 'gemini'), 'Claude refuses while there is internet: no waiting, the other brain answers', JSON.stringify([r.kinds, r.error?.message]))

down = true
r = await task('gemini', ['Here you go.'])
check(r.reply === 'Here you go.' && r.count('offline') === 1 && r.asked.length === 1 && /no internet from/.test(said(r.asked[0])), 'Gemini, no internet at the start: it waits and then answers', JSON.stringify([r.error?.message, r.kinds]))

const breaks = () => {
  down = true
  throw new TypeError('fetch failed')
}
r = await task('gemini', [{ use: 'reminder_list' }, breaks, 'You have none.'])
check(r.reply === 'You have none.' && r.count('tool_use') === 1 && r.asked.at(-1).messages.some((m) => m.role === 'tool'), 'Gemini, gone halfway: the same conversation goes on, no tool runs twice', JSON.stringify([r.reply, r.error?.message, r.kinds]))
check(new Set(r.asked.map((b) => b.model)).size === 1, '…and on the same model: the others had no internet either', r.asked.map((b) => b.model).join())

const hangs = (init) => {
  down = silent = true
  return globalThis.fetch('https://hang.test/', init)
}
r = await task('gemini', [hangs, 'Here you go.'])
check(r.reply === 'Here you go.' && r.count('offline') === 1, 'Gemini, the line is dead without a word: noticed all the same', JSON.stringify([r.error?.message, r.kinds, r.ms]))

down = true
r = await task('gemini', [], { stop: true })
check(/abort/i.test(r.error?.message) && r.asked.length === 0, 'Gemini: Stop ends the waiting, and nothing is sent', r.error?.message)

process.env.GHOST_OFFLINE_WAIT_MINUTES = '0.01'
down = true
r = await task('gemini', [], { back: 5000 })
check(/^There was no internet for \d+ s, so I stopped waiting\. Send it again/.test(friendlyError(r.error)) && !r.events.some((e) => e.fallback), "it doesn't wait for ever, and says so", friendlyError(r.error))
process.env.GHOST_OFFLINE_WAIT_MINUTES = '0'
down = true
r = await task('gemini', [])
check(r.error && !r.count('offline'), 'switched off, it fails at once as before', JSON.stringify(r.kinds))

console.log(`\n${pass} passed, ${fail} failed`)
api.closeAllConnections()
api.close()
rmSync(home, { recursive: true, force: true })
process.exit(fail ? 1 : 0)
