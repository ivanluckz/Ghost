// Live voice (src/main/voice/live.js) against a stand-in for Google's Live server: the setup each
// mode sends, tasks queued while you keep talking, silence in instant mode, results spoken in talk
// mode, barge-in, cancel, reconnecting and refusals. Also the instant-mode prompt. No key, no network.
import WebSocket, { WebSocketServer } from 'ws'
import { createLive } from '../src/main/voice/live.js'
import { INSTANT_NOTE } from '../src/main/agent/provider.js'

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${extra}` : ''}`)
}
const until = async (fn, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 5))) if (fn()) return true
  return false
}

const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
await new Promise((r) => server.once('listening', r))
const conns = [] // { ws, got: [messages] }
let refuse = ''
server.on('connection', (ws) => {
  const c = { ws, got: [] }
  conns.push(c)
  ws.on('message', (d) => {
    const m = JSON.parse(d)
    c.got.push(m)
    if (!m.setup) return
    if (refuse) ws.close(1008, refuse)
    else ws.send(JSON.stringify({ setupComplete: {} })) // sent as text; Google may send binary frames
  })
})
const last = () => conns.at(-1)
const say = (m) => last().ws.send(Buffer.from(JSON.stringify(m)))
const responses = (c = last()) => c.got.flatMap((m) => m.toolResponse?.functionResponses || [])

const events = []
const of = (type) => events.filter((e) => e.type === type)
let urls = []
let key = 'test-key'
const live = createLive({
  apiKey: () => key,
  voice: () => 'Puck',
  emit: (m) => events.push(m),
  retryMs: 5,
  makeSocket: (url) => {
    urls.push(url)
    return new WebSocket(`ws://127.0.0.1:${server.address().port}`)
  }
})
const isOn = () => events.filter((e) => e.type === 'state').at(-1)?.state === 'on'
const call = (id, task) => say({ toolCall: { functionCalls: [{ id, name: 'do_task', args: { task } }] } })
const audio = { serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(8).toString('base64') } }] } } }

// Instant
live.audio(new Uint8Array(4)) // before it is open: dropped, not an error
live.start('instant')
check(await until(isOn), 'instant: connects')
check(urls[0].startsWith('wss://generativelanguage.googleapis.com/ws/') && urls[0].endsWith('?key=test-key'), 'connects to the Live endpoint with the key')
let setup = last().got[0].setup
check(setup.realtimeInputConfig.activityHandling === 'NO_INTERRUPTION', 'instant: talking on does not cut a request off')
check(/never speak/i.test(setup.systemInstruction.parts[0].text), 'instant: told never to speak')
check(setup.tools[0].functionDeclarations.every((f) => f.behavior === 'NON_BLOCKING'), 'tools never block listening')
check(!!setup.contextWindowCompression && !!setup.sessionResumption, 'long sessions: compression and resumption are on')
live.audio(new Uint8Array([1, 2, 3, 4]))
check(await until(() => last().got.some((m) => m.realtimeInput?.audio?.data === 'AQIDBA==' && m.realtimeInput.audio.mimeType === 'audio/pcm;rate=16000')), 'mic audio is streamed as 16 kHz PCM')
say({ serverContent: { inputTranscription: { text: 'open ' } } })
say({ serverContent: { inputTranscription: { text: 'youtube' } } })
check(await until(() => of('heard').at(-1)?.text === 'open youtube'), 'your words show as you say them')
say(audio)
call('a', 'open youtube')
call('b', 'then play lo-fi')
check(await until(() => of('task').length === 2), 'two requests in a row: two tasks, before either has finished')
check(of('task').map((t) => t.task).join('|') === 'open youtube|then play lo-fi', 'tasks keep their order')
check(await until(() => responses().length === 2) && responses().every((r) => r.scheduling === 'SILENT'), 'instant: calls are settled silently')
check(of('chunk').length === 0, 'instant: speech from the model is never played')
live.taskDone('a', { reply: 'Done.' })
await new Promise((r) => setTimeout(r, 40))
check(responses().length === 2, 'instant: nothing is reported back when a task ends')

// Talk
events.length = 0
live.start('talk')
check(await until(isOn), 'talk: switching mode reconnects')
setup = last().got[0].setup
check(setup.realtimeInputConfig.activityHandling === 'START_OF_ACTIVITY_INTERRUPTS', 'talk: you can talk over it')
say(audio)
check(await until(() => of('chunk').length === 1) && of('chunk')[0].rate === 24000, 'talk: speech is played')
say({ serverContent: { interrupted: true } })
check(await until(() => of('stop').some((s) => s.seq >= of('chunk')[0].seq)), 'talk: barge-in silences that answer')
say(audio)
check(await until(() => of('chunk').length === 2) && of('chunk')[1].seq > of('stop').at(-1).seq, 'talk: the next answer is heard again')
call('c', 'check the weather')
check(await until(() => of('task').length === 1) && responses().length === 0, 'talk: no result is claimed while the task runs')
live.taskDone('c', { reply: '24 degrees' })
live.taskDone('c', { reply: 'again' })
check(await until(() => responses().length > 0), 'talk: the result goes back')
await new Promise((r) => setTimeout(r, 40))
check(responses().length === 1 && responses()[0].response.output === '24 degrees' && responses()[0].scheduling === 'WHEN_IDLE', 'talk: once, to be said when you are not speaking')
call('d', 'x')
await until(() => of('task').length === 2)
say({ toolCallCancellation: { ids: ['d'] } })
check(await until(() => of('cancel')[0]?.ids[0] === 'd'), 'a call the model takes back is cancelled')
say({ toolCall: { functionCalls: [{ id: 's', name: 'stop_tasks' }] } })
check(await until(() => of('stop-tasks').length === 1), '"stop" stops the tasks')
call('e', '  ')
check(await until(() => responses().some((r) => r.id === 'e' && r.response.error)) && of('task').length === 2, 'an empty task is refused')

// Reconnecting
say({ sessionResumptionUpdate: { resumable: true, newHandle: 'h1' } })
await new Promise((r) => setTimeout(r, 30))
let n = conns.length
say({ goAway: { timeLeft: '5s' } })
check(await until(() => conns.length === n + 1 && last().got[0]?.setup.sessionResumption.handle === 'h1' && isOn()), 'time limit: moves to a new connection, same conversation')
n = conns.length
last().ws.terminate()
check(await until(() => conns.length === n + 1 && isOn()), 'a dropped connection comes back by itself')
refuse = 'API key not valid. Please pass a valid API key.'
n = conns.length
live.start('talk')
check(await until(() => of('state').at(-1).state === 'off' && /API key/.test(of('state').at(-1).error)), 'a refused key stops with the reason')
await new Promise((r) => setTimeout(r, 60))
check(conns.length === n + 1, 'and is not retried')
refuse = ''
live.start('talk')
await until(isOn)
n = conns.length
live.stop()
await new Promise((r) => setTimeout(r, 60))
check(of('state').at(-1).state === 'off' && !of('state').at(-1).error && conns.length === n, 'hanging up stays hung up')
key = ''
live.start('talk')
check(/GEMINI_API_KEY/.test(of('state').at(-1).error || '') && conns.length === n, 'no key: says so without connecting')

check(/first output is a tool call/.test(INSTANT_NOTE) && /failed/.test(INSTANT_NOTE), 'instant prompt: act first, but still report a failure')

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
