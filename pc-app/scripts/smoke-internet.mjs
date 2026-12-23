// No internet in the middle of a task (agent/internet.js). School Wi-Fi comes and goes; the task used to fail, with
// everything it had done, and had to be typed again. Now it waits and goes on. What has to hold:
//   - nothing is done twice: a tool that ran stays done, a sentence that broke off isn't there twice
//   - the brain hears how long it took, so "in ten minutes" and things that are too late come out right
//   - it only waits when nothing answers at all; an AI that is down or refuses is still for the other brain
//   - a line that is only slow is used, not given up for lost; a connection that drops once doesn't end the task
//   - Stop ends the waiting, the task's time cap doesn't run meanwhile, and it doesn't wait for ever
// Claude is the REAL Agent SDK here, with a stand-in for its API (shared/test/fake-internet.mjs). Offline: no login, no
// key, nothing leaves the computer. The browser has the same test: browser/test/internet.js.
// Run: node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-internet.mjs
import { fakeInternet } from '../../shared/test/fake-internet.mjs'

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 500)}` : ''}`)
}
console.warn = () => {}

const gemini = { asked: [], script: [] }
const azure = { asked: [], script: [] }
const { line, claude, close } = await fakeInternet({
  async others(url, init) {
    const side = { 'generativelanguage.googleapis.com': gemini, 'my-res.openai.azure.com': azure }[new URL(url).host]
    if (!side) return
    if (init.method === 'HEAD') return new Response(null, { status: 404 })
    side.asked.push(JSON.parse(init.body))
    let next = side.script.shift() ?? 'Nothing more.'
    if (next instanceof Function) next = await next(init)
    if (next instanceof Response) return next
    const message = typeof next === 'string' ? { role: 'assistant', content: next } : { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: next.use, arguments: JSON.stringify(next.args || {}) } }] }
    return Response.json({ choices: [{ finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }] })
  }
})
Object.assign(process.env, { GEMINI_API_KEY: 'test-key', AZURE_OPENAI_ENDPOINT: 'my-res.openai.azure.com', AZURE_OPENAI_API_KEY: 'test-key', AZURE_OPENAI_DEPLOYMENT: 'luna' })
process.env.GHOST_CANVA = '0' // npx would fetch its server from the real internet

const net = await import('../src/main/agent/internet.js')
const { capSignal } = await import('../src/main/agent/run-cap.js')
const { friendlyError } = await import('../src/main/agent/friendly-error.js')
const { streamChat, claudeToolNames } = await import('../src/main/agent/provider.js')

const UP = { down: false, silent: false, full: false }

// ---- 1. is there internet? ------------------------------------------------------------------------------------------
check(net.waitMinutes({}) === 720 && net.waitMinutes({ GHOST_OFFLINE_WAIT_MINUTES: '0' }) === 0 && net.waitMinutes({ GHOST_OFFLINE_WAIT_MINUTES: 'long' }) === 720, 'it waits up to 12 hours; 0 turns it off')
check((await net.online()) === true, 'something answers: there is internet')
line.down = true
check((await net.online()) === false, 'nothing answers: there is none')
line.down = false
{
  const { GHOST_ONLINE_CHECK_URL, GHOST_ONLINE_CHECK_SECONDS, HTTPS_PROXY, https_proxy } = process.env
  const real = globalThis.fetch
  for (const name of ['GHOST_ONLINE_CHECK_URL', 'HTTPS_PROXY', 'https_proxy']) delete process.env[name]
  let tried
  const behind = (code, own) => {
    tried = []
    globalThis.fetch = async (url) => {
      tried.push(url)
      if (/^http:\/\/10\.|my-res/.test(url)) return new Response(null, { status: 404 })
      throw new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })
    }
    return net.online(own)
  }
  check(!(await behind('ENOTFOUND')) && (await behind('ENOTFOUND', 'https://my-res.openai.azure.com/openai/v1')), "a network that blocks the addresses it looks at, but not the user's Azure: there is")
  // Behind a school's filter or proxy the Claude CLI gets through and Node's fetch doesn't. That isn't "no internet".
  check((await behind('SELF_SIGNED_CERT_IN_CHAIN')) && (await behind('UNABLE_TO_GET_ISSUER_CERT_LOCALLY')), 'a filter that opens https did answer')
  check(!(await behind('ERR_TLS_CERT_ALTNAME_INVALID')) && !(await behind('DEPTH_ZERO_SELF_SIGNED_CERT')), "…a Wi-Fi's login page is still no internet")
  process.env.HTTPS_PROXY = 'http://user:secret@10.0.0.1:3128'
  check((await behind('ETIMEDOUT')) && tried.length === 4 && tried.at(-1) === 'http://10.0.0.1:3128/', 'where only a proxy gets out, it is asked too, without the password in its address', tried?.join())
  process.env.HTTPS_PROXY = '10.0.0.1:3128'
  check((await behind('ETIMEDOUT')) && tried.at(-1) === 'http://10.0.0.1:3128/', '…also when it is set without http://', tried?.join())
  delete process.env.HTTPS_PROXY
  delete process.env.GHOST_ONLINE_CHECK_SECONDS
  globalThis.fetch = (url, { signal }) => new Promise((yes, no) => {
    signal.addEventListener('abort', () => no(signal.reason))
    setTimeout(() => yes(new Response(null, { status: 204 })), 7000)
  })
  check((await net.online()) === true, 'an answer that takes seven seconds, because an upload fills the line: there is')
  globalThis.fetch = real
  Object.assign(process.env, { GHOST_ONLINE_CHECK_URL, GHOST_ONLINE_CHECK_SECONDS }, HTTPS_PROXY && { HTTPS_PROXY }, https_proxy && { https_proxy })
}
{
  Object.assign(line, { down: true, silent: true })
  process.env.GHOST_ONLINE_CHECK_SECONDS = '0.5' // so a look may take 2 s
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 800) // the first look has begun
  const from = Date.now()
  const end = await net.waitForInternet({ signal: stop.signal }).catch((e) => e.message)
  check(/abort/i.test(end) && Date.now() - from < 1600, 'Stop ends the waiting at once, also while it looks', `${end} after ${Date.now() - from} ms`)
  process.env.GHOST_ONLINE_CHECK_SECONDS = '0.15'
  Object.assign(line, UP)
}
const lost = (m, more) => net.looksLost(Object.assign(new Error(m), more))
check(lost('Connection error.', { cause: new TypeError('fetch failed') }) && lost('x', { kind: 'network' }) && lost('fetch failed', { cause: { code: 'ENOTFOUND' } }), 'a failed connection could be the internet')
check(!lost('Connection error.', { status: 503 }) && !lost('no', { kind: 'filter' }) && !lost('Unexpected token < in JSON') && !net.looksLost(null), "an answer with an error isn't, nor is anything else")
const noon = new Date(2026, 9, 29, 12, 0).getTime()
check(/no internet from 12:00 until now, 12:40 on Thursday,? 29 October\b/.test(net.backNote(noon, noon + 40 * 60_000)), 'the brain is told how long it took, and what time it is now', net.backNote(noon, noon + 40 * 60_000))
check(net.howLong(400) === '1 s' && net.howLong(42_000) === '1 min' && net.howLong(20_000) === '20 s' && net.howLong(200 * 60_000) === '3 hours', 'times in plain words')

let time = 0
let fire = null
const cap = capSignal(null, 10, { setTimer: (fn, ms) => ((fire = { fn, at: time + ms }), 1), clearTimer: () => (fire = null), now: () => time })
const work = (minutes) => {
  const end = time + minutes * 60_000
  while (fire?.at <= end) {
    const { fn, at } = fire
    fire = null
    time = at
    fn()
  }
  time = end
}
work(4)
cap.pause()
check(fire === null, "the task's time cap stands still while it waits")
time = 300 * 60_000
cap.resume()
work(5.9)
const early = cap.hit()
work(0.2)
check(!early && cap.hit(), '…and goes on with what was left')
cap.clear()

// ---- 2. a task on each brain ----------------------------------------------------------------------------------------
async function task(brain, script, { back = 700, stop, content = 'What are my reminders?', ...more } = {}) {
  const side = { claude, gemini, azure }[brain]
  gemini.script = [] // it also steps in for Claude, and is not to find what an earlier task left there
  side.script = [...script]
  side.asked.length = 0
  const ctrl = new AbortController()
  const events = []
  let shown = ''
  const onEvent = (ev) => {
    events.push(ev)
    if (ev.kind === 'take_back') shown = shown.slice(0, -ev.length)
    if (ev.kind === 'offline') setTimeout(() => (stop ? ctrl.abort() : Object.assign(line, UP)), back)
  }
  const t0 = Date.now()
  const end = await streamChat({ messages: [{ role: 'user', content }], mode: 'auto', brain, signal: ctrl.signal, onDelta: (t) => (shown += t), onEvent, ...more }).then((reply) => ({ reply }), (error) => ({ error }))
  Object.assign(line, UP)
  const kinds = events.map((e) => e.kind)
  return { ...end, shown, events, kinds, asked: [...side.asked], ms: Date.now() - t0, count: (k) => kinds.filter((x) => x === k).length }
}
const said = (body) => JSON.stringify(body.messages)
const LIST = 'mcp__ghost-reminders__reminder_list'
const loose = { text: 'Your list is ', open: true }

let r = await task('claude', [[{ text: 'All good.' }]])
check(r.reply === 'All good.' && r.shown === 'All good.' && !r.count('offline'), 'Claude, with internet: nothing changes', JSON.stringify([r.reply, r.error?.message]))
// (Nothing to do with the internet, but this is where the real CLI runs.) What the app's prompt calls "already loaded" has
// to be there, and no more: the CLI's own Bash runs where nobody sees it, and its timers keep a finished task open.
const offered = (r.asked[0]?.tools || []).filter((t) => t.input_schema && !/Placeholder/.test(t.name)).map((t) => t.name)
const ours = claudeToolNames()
check(ours.every((n) => offered.includes(n)) && offered.length === ours.length, "…and it gets the app's tools, with their parameters, and none of the CLI's own", `missing: ${ours.filter((n) => !offered.includes(n))} | too many: ${offered.filter((n) => !ours.includes(n))}`)

line.down = true
r = await task('claude', [[{ text: 'Here you go.' }]])
check(r.reply === 'Here you go.' && r.count('offline') === 1 && r.count('online') === 1 && !r.count('status'), 'Claude, no internet at the start: it waits and then answers', JSON.stringify([r.error?.message, r.kinds]))
check(/What are my reminders\?/.test(said(r.asked[0])) && /no internet from/.test(said(r.asked[0])), '…to the message as it was, with a note about the wait', said(r.asked[0] || {}))
check(!r.events.some((e) => e.fallback), "…and doesn't bother the other brain, which has no internet either")

r = await task('claude', [[{ text: 'Looking. ' }, { use: LIST }], [loose, { cut: 'gone' }], [{ text: 'You have none.' }]])
check(r.shown === 'Looking. You have none.' && r.reply === r.shown, 'Claude, gone in the middle of a sentence: the half is taken back, the rest stays', JSON.stringify([r.shown, r.reply, r.error?.message]))
check(r.count('tool_use') === 1 && r.count('tool_result') === 1, "…and the tool that ran isn't run again", JSON.stringify(r.kinds))
const last = said(r.asked.at(-1) || {})
check(/tool_result/.test(last) && /no internet from/.test(last) && /Go on where you left off/.test(last), '…because the same run goes on, with what it knew', last)

r = await task('claude', [[{ text: 'Looking. ' }, { cut: 'gone' }], [{ use: LIST }], [{ text: 'You have none.' }]])
check(r.reply?.endsWith('You have none.') && r.events.some((e) => e.kind === 'tool_result' && !e.isError), '…and its tools still work then', JSON.stringify([r.reply, r.error?.message, r.events.filter((e) => e.kind === 'tool_result')]))

r = await task('claude', [[{ text: 'Looking. ' }, { use: LIST }], [loose, { cut: 'short' }], [{ text: 'Your list is empty.' }]])
check(r.shown === 'Looking. Your list is empty.' && r.reply === r.shown && !r.count('offline'), 'Claude, a break of a second: the sentence is there once, not one and a half times', JSON.stringify([r.shown, r.kinds]))

r = await task('claude', [[{ text: 'Looking. ' }, { use: LIST }, { cut: 'short' }], [{ text: 'You have none.' }]])
check(r.reply?.endsWith('You have none.') && !r.error, 'Claude, cut off right after a tool call: the CLI goes on by itself, so the task does too', JSON.stringify([r.shown, r.error?.message, r.kinds]))

line.down = line.silent = true
r = await task('claude', [[{ text: 'Here you go.' }]], { back: 2000 }) // (back sooner than that, it would count as a false alarm)
check(r.reply === 'Here you go.' && r.count('offline') === 1, 'Claude, the line is dead without a word: noticed all the same', JSON.stringify([r.error?.message, r.kinds, r.ms]))

line.down = true
r = await task('claude', [], { stop: true })
check(/abort/i.test(r.error?.message) && r.asked.length === 0 && !r.count('online'), 'Claude: Stop ends the waiting, and nothing is sent', JSON.stringify([r.error?.message, r.kinds]))

r = await task('claude', [{ status: 401 }], { brain: 'claude' })
check(!r.count('offline') && r.events.some((e) => e.fallback && e.brain === 'gemini'), 'Claude refuses while there is internet: no waiting, the other brain answers', JSON.stringify([r.kinds, r.error?.message]))

line.down = true
r = await task('gemini', ['Here you go.'])
check(r.reply === 'Here you go.' && r.count('offline') === 1 && r.asked.length === 1 && /no internet from/.test(said(r.asked[0])), 'Gemini, no internet at the start: it waits and then answers', JSON.stringify([r.error?.message, r.kinds]))

const breaks = () => {
  line.down = true
  throw new TypeError('fetch failed')
}
r = await task('gemini', [{ use: 'reminder_list' }, breaks, 'You have none.'])
check(r.reply === 'You have none.' && r.count('tool_use') === 1 && r.asked.at(-1).messages.some((m) => m.role === 'tool'), 'Gemini, gone halfway: the same conversation goes on, no tool runs twice', JSON.stringify([r.reply, r.error?.message, r.kinds]))
check(new Set(r.asked.map((b) => b.model)).size === 1, '…and on the same model: the others had no internet either', r.asked.map((b) => b.model).join())

const hangs = (init) => {
  line.down = line.silent = true
  return globalThis.fetch('https://hang.test/', init)
}
r = await task('gemini', [hangs, 'Here you go.'], { back: 2000 })
check(r.reply === 'Here you go.' && r.count('offline') === 1, 'Gemini, the line is dead without a word: noticed all the same', JSON.stringify([r.error?.message, r.kinds, r.ms]))

line.down = true
r = await task('gemini', [], { stop: true })
check(/abort/i.test(r.error?.message) && r.asked.length === 0, 'Gemini: Stop ends the waiting, and nothing is sent', r.error?.message)

// An upload fills a slow line, and as long as it lasts no look gets an answer. Still it must get through: each one that
// is hung up on is sent, and on Azure paid, once more. With 0.05 s for 5, a second here is almost two minutes.
process.env.GHOST_ONLINE_CHECK_SECONDS = '0.05'
let latest = 0
const slowly = (ms, answer) => (init) => new Promise((done, stop) => {
  const mine = ++latest
  line.full = true
  init?.signal.addEventListener('abort', () => stop(init.signal.reason), { once: true })
  setTimeout(() => {
    if (mine === latest) line.full = false
    done(answer)
  }, ms)
})
for (const [brain, answer] of [['gemini', 'Here you go.'], ['azure', 'Here you go.'], ['claude', [{ text: 'Here you go.' }]]]) {
  r = await task(brain, Array(4).fill(slowly(4000, answer)))
  check(r.reply === 'Here you go.' && r.asked.length === 2, `${brain}, a line that is only slow: it hangs up once at most, and then lets the answer come`, JSON.stringify([r.reply, r.error?.message, r.kinds, r.asked.length]))
}
r = await task('gemini', [...Array(4).fill(slowly(1500, { use: 'reminder_list' })), slowly(1500, 'You have none.')], { back: 100 })
check(r.count('offline') <= 1, 'after one false alarm the next requests of the task get more time', JSON.stringify([r.reply, r.error?.message, r.kinds, r.asked.length]))
process.env.GHOST_ONLINE_CHECK_SECONDS = '0.15'
{
  const { GHOST_ONLINE_CHECK_URL } = process.env
  const real = globalThis.fetch
  delete process.env.GHOST_ONLINE_CHECK_URL
  process.env.GHOST_OFFLINE_WAIT_MINUTES = '0.05' // or it would wait here for ever
  globalThis.fetch = async (url, init) => {
    if (init?.method === 'HEAD' && new URL(url).host !== 'my-res.openai.azure.com') throw new TypeError('fetch failed')
    return real(url, init)
  }
  r = await task('azure', [slowly(2500, 'Here you go.')])
  check(r.reply === 'Here you go.' && r.asked.length === 1 && !r.count('offline'), 'Azure, on a network that blocks the addresses it looks at: nobody hangs up', JSON.stringify([r.reply, r.error?.message, r.kinds]))
  globalThis.fetch = real
  process.env.GHOST_ONLINE_CHECK_URL = GHOST_ONLINE_CHECK_URL
  delete process.env.GHOST_OFFLINE_WAIT_MINUTES
}

// The internet is there, and one connection drops: before the answer, or in the middle of it.
const fails = (code) => () => {
  throw new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code }) })
}
const drops = fails('UND_ERR_SOCKET')
const half = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) }), { headers: { 'content-type': 'application/json' } })
for (const [brain, how, name] of [['azure', drops, 'before the answer'], ['azure', half, 'in the middle of it'], ['gemini', half, 'in the middle of it']]) {
  r = await task(brain, [{ use: 'reminder_list' }, how, 'You have none.'])
  check(r.reply === 'You have none.' && r.count('tool_use') === 1 && !r.count('offline'), `${brain}, one connection drops ${name}: the task goes on`, JSON.stringify([r.reply, r.error?.message, r.kinds]))
}
r = await task('azure', [{ use: 'reminder_list' }, drops, drops])
check(/^Couldn't reach my-res/.test(r.error?.message) && r.asked.length === 3, '…with one more try, not more: then the user is told', JSON.stringify([r.reply, r.error?.message, r.asked.length]))
r = await task('azure', [fails('UND_ERR_HEADERS_TIMEOUT')])
check(/azure was unavailable/.test(r.reply) && r.asked.length === 1, '…and none when the answer took longer than the five minutes Node waits: it would take them again, and cost the same again', JSON.stringify([r.reply, r.error?.message, r.asked.length]))

process.env.GHOST_OFFLINE_WAIT_MINUTES = '0.01'
line.down = true
r = await task('gemini', [], { back: 5000 })
check(/^There was no internet for \d+ s, so I stopped waiting\. Send it again/.test(friendlyError(r.error)) && !r.events.some((e) => e.fallback), "it doesn't wait for ever, and says so", friendlyError(r.error))
process.env.GHOST_OFFLINE_WAIT_MINUTES = '0'
line.down = true
r = await task('gemini', [])
check(r.error && !r.count('offline'), 'switched off, it fails at once as before', JSON.stringify(r.kinds))

console.log(`\n${pass} passed, ${fail} failed`)
close()
process.exit(fail ? 1 : 0)
