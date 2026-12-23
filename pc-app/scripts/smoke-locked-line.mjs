// The locked line between the phone and the laptop (src/main/tools/locked-line.js): what goes over the Wi-Fi can't be read,
// changed or sent again. A recorder sits between the two and keeps every byte, as somebody else on the same Wi-Fi could.
// Run: node scripts/smoke-locked-line.mjs
import http from 'node:http'
import net from 'node:net'
import { once } from 'node:events'

let from = null // where the bridge sees a request coming from, if not from this computer: [that computer, this one]
const { createServer } = http
http.createServer = (serve) =>
  createServer((req, res) => {
    if (from) Object.defineProperties(req.socket, { remoteAddress: { value: from[0] }, localAddress: { value: from[1] } })
    serve(req, res)
  })

const PORT = Number(process.env.GHOST_SMOKE_LINE_PORT || 8752)
const TOKEN = 'smoke-line-token-0123456789' // the phone's
const OLD = 'smoke-bridge-token-0123456789' // the bridge's, which phone apps before version 2.0 sent in the clear
process.env.GHOST_BRIDGE_PORT = String(PORT)
process.env.GHOST_BRIDGE_TOKEN = OLD
process.env.GHOST_PHONE_TOKEN = TOKEN
process.env.GHOST_BRIDGE_HOST = '127.0.0.1'
const { startBridge, sendPhoneCommand, onBridgeTask, updateTask, setChatState } = await import('../src/main/tools/browser-bridge.js')
const { askUser, bindConfirmUi } = await import('../src/main/agent/confirm-gate.js')
const { keyFor, lock, unlock } = await import('../src/main/tools/locked-line.js')
const { pairingInfo } = await import('../src/main/tools/pairing.js')
const { phoneLine } = await import('./lib/phone-line.mjs')

let pass = 0
let fail = 0
const check = (ok, what, more = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? '✅' : '❌'} ${what}${ok || !more ? '' : ` — ${String(more).slice(0, 400)}`}`)
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const refusal = (p) => p.then(() => 'went through', (e) => e.message)

// --- The samples that the phone's own test (LineTest.kt) opens as well --------------------------------
const session = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex')
const nonce = Buffer.from('101112131415161718191a1b', 'hex')
const asked = '{"method":"POST","path":"/task","body":{"prompt":"Fungura YouTube · ouvre le été"}}'
const SAMPLE = {
  request:
    '101112131415161718191a1bc8e9b641d7dcfd2b6c010069b89ffbfd657d84b02203509f7fe01a527fb7cd9108341d2ce7111345fe2c1d9795561b17a7f3d5299c208747139f8abed7eb2116ac82f34046b6812b560e898ee07522b3fbfdd568d10eb0279386b543884db5ee3c8c6d78cc43',
  answer: '202122232425262728292a2b1f55ee193b1bed6d3ee5acd92d973d0d5dde1b5f5bb03b66fdca408233df9a189f11e521642b463e56fe34fe33cd62c0a74991f089'
}
const request = lock(keyFor('sample token', 'to the laptop'), asked, session, nonce)
const answer = lock(keyFor('sample token', 'to the phone'), '{"status":200,"body":"{\\"ok\\":true}"}', nonce, Buffer.from('202122232425262728292a2b', 'hex'))
check(request.toString('hex') === SAMPLE.request, 'a request is locked as in the sample', request.toString('hex'))
check(answer.toString('hex') === SAMPLE.answer, 'and so is an answer', answer.toString('hex'))
check(unlock(keyFor('sample token', 'to the laptop'), request, session) === asked, 'it opens again, letter for letter')

// --- Through the recorder to the real bridge ----------------------------------------------------------
startBridge()
const taken = [] // every connection: what the phone sent
let wire = Buffer.alloc(0) // everything, both ways
const recorder = net.createServer((phone) => {
  const laptop = net.connect(PORT, '127.0.0.1')
  const mine = []
  taken.push(mine)
  phone.on('data', (d) => (mine.push(d), (wire = Buffer.concat([wire, d])), laptop.write(d)))
  laptop.on('data', (d) => ((wire = Buffer.concat([wire, d])), phone.write(d)))
  for (const [a, b] of [[phone, laptop], [laptop, phone]]) a.on('close', () => b.destroy()).on('error', () => b.destroy())
})
await once(recorder.listen(0, '127.0.0.1'), 'listening')
const base = `http://127.0.0.1:${recorder.address().port}`
const ask = phoneLine(base, TOKEN)
const sendAgain = async (bytes) => {
  const s = net.connect(PORT, '127.0.0.1')
  s.end(bytes)
  let got = Buffer.alloc(0)
  for await (const d of s) got = Buffer.concat([got, d])
  return got.toString('latin1')
}

const tasks = []
onBridgeTask((prompt, t) => (tasks.push(prompt), t && updateTask(t.id, { state: 'done', reply: 'The secret answer is here.' }), true))
const given = await ask('POST', '/task', { prompt: 'Open the secret folder', track: true })
check(given.status === 200 && tasks[0] === 'Open the secret folder', 'a task arrives', JSON.stringify(given))
const followed = await ask('GET', `/task?id=${given.json.id}&since=-1`)
check(followed.json.reply === 'The secret answer is here.', 'its answer comes back', JSON.stringify(followed))

setChatState([{ role: 'user', content: 'mirrored words' }])
const chat = await ask('GET', '/chat?since=-1')
const held = ask('GET', `/chat?since=${chat.json.seq}`)
await wait(150)
setChatState([{ role: 'user', content: 'newer words' }])
check((await held).json.messages[0].content === 'newer words', 'a held request is answered as soon as there is news')

bindConfirmUi({ send: () => true, attention: () => {} })
const card = askUser({ title: 'Send a message', detail: 'hi' })
const open = (await ask('GET', '/confirm')).json.pending
await ask('POST', '/confirm', { id: open[0].id, accepted: true })
check((await card) === 'confirmed' && (await ask('POST', '/confirm', { id: open[0].id, accepted: true })).status === 404, 'an "Are you sure?" card can be answered once')

const picture = 'data:image/jpeg;base64,' + Buffer.alloc(3_000_000, 7).toString('base64')
const phone = (async () => {
  const { json: cmd } = await ask('GET', '/poll?id=line-phone&name=Test%20phone&kind=phone&brand=Pixel')
  return ask('POST', '/result', { id: cmd.id, ok: true, data: { image: picture } })
})()
await wait(150)
check((await sendPhoneCommand('screenshot', {}, 8000)).image === picture && (await phone).status === 200, 'the phone gets a command, and a picture of 4 MB comes back')

const said = wire.toString('latin1')
const readable = [TOKEN, 'secret', 'words', 'Test%20phone', 'screenshot', 'prompt', '/task', '/confirm', 'image/jpeg'].filter((w) => said.includes(w))
check(!readable.length && said.length > 4_000_000, 'nothing of all this can be read on the way, the token least of all', readable.join(' '))

// --- Somebody who recorded it, or sits in between ---------------------------------------------------------
const recorded = taken.map((t) => Buffer.concat(t)).find((b) => b.includes('POST /line'))
const theTask = Buffer.concat(taken.flat()).toString('latin1').split(/(?=POST \/line)/).map((r) => Buffer.from(r, 'latin1'))
const before = tasks.length
const again = []
for (const r of theTask.slice(0, 4)) again.push((await sendAgain(r)).split('\r\n')[0])
check(recorded && tasks.length === before && again.every((a) => /^HTTP\/1.1 (403|409)/.test(a)), 'a request that was recorded and is sent again does nothing', again.join(' | '))

const send = async (bytes) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/line`, { method: 'POST', body: bytes })
  return { status: r.status, body: Buffer.from(await r.arrayBuffer()) }
}
const now = (await send(Buffer.alloc(16))).body
const fresh = Buffer.concat([now, lock(keyFor(TOKEN, 'to the laptop'), JSON.stringify({ method: 'POST', path: '/task', body: { prompt: 'changed' } }), now)])
const bent = [16, 40, fresh.length - 1].map((at) => Buffer.from(fresh.map((b, i) => (i === at ? b ^ 1 : b))))
check((await Promise.all(bent.map(send))).every((r) => r.status === 403) && tasks.length === before, 'one with a single changed bit is refused, wherever it is')
check((await send(fresh)).status === 200 && tasks.at(-1) === 'changed' && (await send(fresh)).status === 403 && tasks.length === before + 1, '…while the untouched one works, once')
check((await send(Buffer.from('short'))).status === 409 && (await send(Buffer.concat([now, Buffer.from('short')]))).status === 403, 'a stump is refused as well')
check(/another token/.test(await refusal(phoneLine(base, OLD)('POST', '/task', { prompt: 'x' }))) && tasks.length === before + 1, 'another token is refused, also the one that older phone apps sent in the clear, and it says that this is why')

// The one in between hands the phone the answer to another question of its own.
const swapper = net.createServer((s) => s.once('data', () => s.end(Buffer.concat([Buffer.from(`HTTP/1.1 200 OK\r\nContent-Length: ${stale.length}\r\nConnection: close\r\n\r\n`), stale]))))
const stale = lock(keyFor(TOKEN, 'to the phone'), '{"status":200,"body":"{\\"pending\\":[]}"}', nonce)
await once(swapper.listen(0, '127.0.0.1'), 'listening')
check(/authenticate/.test(await refusal(phoneLine(`http://127.0.0.1:${swapper.address().port}`, TOKEN)('GET', '/confirm'))), 'the answer to another question is no answer')
swapper.close()

// After a while the laptop wants another session, and the phone goes along without a word.
const { now: clock } = Date
Date.now = () => clock() + 11 * 60_000
const late = await sendAgain(theTask[1])
check(late.startsWith('HTTP/1.1 409') && (await ask('GET', '/confirm')).status === 200, 'after ten minutes what was recorded before is from an old session, and the phone takes the new one')
Date.now = clock

// --- What it doesn't let in -----------------------------------------------------------------------------
const huge = await send(Buffer.alloc(40 * 1024 * 1024)).then((r) => r.status, () => 'cut off')
check(huge === 'cut off' && (await ask('GET', '/confirm')).status === 200, 'more than 32 MB is cut off, and the line goes on', huge)

const plain = async (path, sender) => {
  from = sender
  return fetch(`http://127.0.0.1:${PORT}${path}${path.includes('?') ? '&' : '?'}token=${OLD}`, { headers: { Connection: 'close' }, signal: AbortSignal.timeout(400) })
    .then((r) => r.status, () => 'held')
    .finally(() => (from = null))
}
const wifi = ['192.168.1.20', '192.168.1.5']
const outside = []
for (const path of ['/chat?since=-1', '/confirm', '/devices', '/health', '/poll?id=somebody']) outside.push(await plain(path, wifi))
check(outside.every((s) => s === 403), 'in the clear, another computer gets nothing, even with the right token', outside.join(' '))
check((await plain('/confirm', ['192.168.1.5', '192.168.1.5'])) === 200 && (await plain('/confirm', ['::1', '::1'])) === 200 && (await plain('/confirm')) === 200, '…while this one can go on as before')
if (process.platform === 'linux') check((await plain('/confirm', ['100.115.92.25', '100.115.92.204'])) === 200, "…and so can a Chromebook's own Chrome, outside the Linux container")

process.env.GHOST_PHONE_HOST = '192.168.1.5'
const pairing = () => pairingInfo().then((p) => p.problems.join(' '))
const quiet = await pairing()
const old = [await plain('/poll?id=old-phone&kind=phone', wifi), await plain('/poll?id=old-phone&kind=phone', ['100.115.92.25', '100.115.92.204'])]
check(old.every((s) => s === 426) && !/older/.test(quiet) && /older Ghost-Prime app/.test(await pairing()), 'a phone app from before the locked line is turned away, and the pairing screen says why', old.join(' '))
const { uri } = await pairingInfo()
check(uri.includes(`&key=${TOKEN}`) && !uri.includes('token='), "the pairing code holds the phone's own token, in a form that such an app doesn't take", uri)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
