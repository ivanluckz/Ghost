// The phone controlling the laptop (the reverse direction of the phone connector): the Android
// app's "Control laptop" screen POSTs /task, long-polls /chat for the mirrored transcript, and
// lists / answers the "Are you sure?" cards through /confirm. This plays the phone over HTTP.
// Run: node scripts/smoke-phone-control.mjs
//
// Private port + token (8744 / smoke-phone-token) for the same reason as smoke-bridge.mjs: never
// talk to a live app's bridge on 8731.
import { startBridge, onBridgeTask, onBridgeTaskStop, updateTask, failTasks, setChatState } from '../src/main/tools/browser-bridge.js'
import { askUser, bindConfirmUi } from '../src/main/agent/confirm-gate.js'

const PORT = process.env.GHOST_SMOKE_PHONE_PORT || 8744
const TOKEN = 'smoke-phone-token'
process.env.GHOST_BRIDGE_PORT = String(PORT)
process.env.GHOST_BRIDGE_TOKEN = TOKEN
process.env.GHOST_BRIDGE_HOST = '127.0.0.1'
const base = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const occupied = await fetch(`${base}/ping?token=${TOKEN}`, { signal: AbortSignal.timeout(1500) })
  .then((r) => r.status)
  .catch(() => null)
if (occupied !== null) {
  console.error(`❌ something already answers on ${base} — refusing to run against it (set GHOST_SMOKE_PHONE_PORT).`)
  process.exit(2)
}

let pass = 0
let fail = 0
const check = (n, ok) => {
  console.log((ok ? '✅ ' : '❌ ') + n)
  ok ? pass++ : fail++
}
const post = (path, body, headers = {}) =>
  fetch(`${base}${path}?token=${TOKEN}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  })

startBridge()
await sleep(200)

// --- /task: what the Send button and the mic do ---
const tasks = []
onBridgeTask((p) => tasks.push(p))
let r = await post('/task', { prompt: 'Open YouTube' })
check('POST /task answers 200', r.status === 200)
check('the prompt reaches the app as a task', tasks[0] === 'Open YouTube')
r = await fetch(`${base}/task?token=wrong`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"prompt":"x"}' })
check('a wrong token is refused (403) and runs nothing', r.status === 403 && tasks.length === 1)
r = await post('/task', { prompt: 'x' }, { Origin: 'https://evil.example' })
check('a web page Origin is refused (403)', r.status === 403 && tasks.length === 1)

// A task can bring along what the user right-clicked in Chrome. The extension asks /ping first, and an older one sends it in the prompt.
{
  const page = { url: 'https://a.example/', title: 'A', text: 'selected', kind: 'selection' }
  const got = []
  onBridgeTask((p, t) => got.push([p, t?.page]))
  check('/ping says that a task may bring a page along', (await (await fetch(`${base}/ping?token=${TOKEN}`)).json()).page === true)
  await post('/task', { prompt: 'Help me with this', page })
  await post('/task', { prompt: 'Help me with this', page, track: true })
  await post('/task', { prompt: 'The user selected this text: "x"' })
  check('the page comes apart from the prompt, and not at all from an older extension', JSON.stringify(got) === JSON.stringify([['Help me with this', page], ['Help me with this', page], ['The user selected this text: "x"', undefined]]))
}

// --- tracked tasks: "Hey Ghost, ... on my laptop" follows its own task ---
{
  const got = []
  let window = true
  onBridgeTask((p, t) => (got.push([p, t]), window))
  const follow = async (id, since = -1) => (await fetch(`${base}/task?token=${TOKEN}&id=${id}&since=${since}`)).json()
  const give = async (body) => (await post('/task', { track: true, ...body })).json()
  const { id } = await give({ prompt: 'Open my slides', style: 'instant' })
  check('a tracked task gets an id, and the app gets it with the phone\'s style', !!id && got[0][0] === 'Open my slides' && got[0][1].id === id && got[0][1].style === 'instant')
  check('it starts as queued', (await follow(id)).state === 'queued')
  let t0 = Date.now()
  const news = follow(id, 0)
  setTimeout(() => updateTask(id, { state: 'running', step: 'Browser open' }), 150)
  let v = await news
  check('a held GET /task wakes on progress', v.state === 'running' && v.step === 'Browser open' && Date.now() - t0 < 1500)
  bindConfirmUi({ send: () => true, attention: () => {} })
  const asked = askUser({ title: 'Send a message', detail: 'hi' })
  v = await follow(id, v.seq)
  check('an open "Are you sure?" card comes with it', v.pending.length === 1 && v.pending[0].title === 'Send a message')
  await post('/confirm', { id: v.pending[0].id, accepted: false })
  await asked
  updateTask(id, { state: 'done', reply: 'Opened.' })
  updateTask(id, { state: 'stopped' })
  v = await follow(id, 99)
  check('done brings the reply, and nothing changes it afterwards', v.state === 'done' && v.reply === 'Opened.' && v.pending.length === 0)
  const stops = []
  onBridgeTaskStop((x) => stops.push(x))
  const b = (await give({ prompt: 'x' })).id
  await post('/task/stop', { id: b })
  await post('/task/stop', { id })
  check('stop reaches the app, but not for a finished task', stops.join() === b)
  failTasks('crashed')
  check('a crashed window fails the task instead of leaving the phone waiting', (await follow(b)).state === 'failed')
  window = false
  check('no window open: 503, not a false "ok"', (await post('/task', { prompt: 'x', track: true })).status === 503)
  check('an unknown task is 404', (await fetch(`${base}/task?token=${TOKEN}&id=nope`)).status === 404)
  check('following needs the token', (await fetch(`${base}/task?token=wrong&id=${b}`)).status === 403)
}

// --- /chat: the transcript the phone shows ---
setChatState([{ role: 'user', content: 'Open YouTube' }, { role: 'assistant', content: 'Opening it.' }], true)
let chat = await (await fetch(`${base}/chat?token=${TOKEN}&since=-1`)).json()
check('GET /chat returns the mirrored messages', chat.mirroring === true && chat.messages.length === 2 && chat.messages[1].content === 'Opening it.')
const seq = chat.seq
const held = fetch(`${base}/chat?token=${TOKEN}&since=${seq}`).then((x) => x.json())
await sleep(150)
setChatState([...chat.messages, { role: 'assistant', content: 'Done.' }], true)
chat = await held
check('a held /chat wakes on the next update', chat.seq === seq + 1 && chat.messages.length === 3)
setChatState([], false)
chat = await (await fetch(`${base}/chat?token=${TOKEN}&since=${seq + 1}`)).json()
check('mirror off is reported (mirroring=false)', chat.mirroring === false)

// --- /confirm: the phone's Confirm / Cancel ---
const sent = []
bindConfirmUi({ send: (ch, p) => (sent.push([ch, p]), true), attention: () => {} })
let list = await (await fetch(`${base}/confirm?token=${TOKEN}`)).json()
check('GET /confirm is empty when nothing waits', Array.isArray(list.pending) && list.pending.length === 0)

const outcome1 = askUser({ title: 'Delete a file', detail: '/tmp/x.txt' })
list = await (await fetch(`${base}/confirm?token=${TOKEN}`)).json()
const card = list.pending[0]
check('GET /confirm lists the open card with its words', list.pending.length === 1 && card.title === 'Delete a file' && card.detail === '/tmp/x.txt' && card.expiresAt > Date.now())
r = await post('/confirm', { id: card.id, accepted: true })
check('POST /confirm accepted=true answers 200', r.status === 200)
check('the waiting call goes ahead (confirmed)', (await outcome1) === 'confirmed')
check('the card in the window is closed too', sent.some(([ch, p]) => ch === 'confirm:close' && p.id === card.id))
list = await (await fetch(`${base}/confirm?token=${TOKEN}`)).json()
check('the answered card is gone from the list', list.pending.length === 0)

const outcome2 = askUser({ title: 'Run a risky command', detail: 'rm -rf build' })
const id2 = (await (await fetch(`${base}/confirm?token=${TOKEN}`)).json()).pending[0].id
r = await post('/confirm', { id: id2, accepted: false })
check('POST /confirm accepted=false cancels', r.status === 200 && (await outcome2) === 'cancelled')
r = await post('/confirm', { id: id2, accepted: true })
check('answering a closed card again is a 404 (no double run)', r.status === 404)

const outcome3 = askUser({ title: 'Power: shutdown', detail: 'This affects the whole computer.' })
const id3 = (await (await fetch(`${base}/confirm?token=${TOKEN}`)).json()).pending[0].id
r = await post('/confirm', { id: id3, accepted: 'yes' })
check('only accepted === true confirms (a truthy string cancels)', (await outcome3) === 'cancelled')
r = await fetch(`${base}/confirm?token=wrong`)
check('GET /confirm with a wrong token is refused (403)', r.status === 403)
const outcome4 = askUser({ title: 'Delete a file', detail: '/tmp/y' })
const id4 = (await (await fetch(`${base}/confirm?token=${TOKEN}`)).json()).pending[0].id
r = await fetch(`${base}/confirm?token=wrong`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id4, accepted: true }) })
check('POST /confirm with a wrong token is refused and the card stays open', r.status === 403 && (await (await fetch(`${base}/confirm?token=${TOKEN}`)).json()).pending.length === 1)
await post('/confirm', { id: id4, accepted: false })
await outcome4

console.log(`\nphone-control: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
