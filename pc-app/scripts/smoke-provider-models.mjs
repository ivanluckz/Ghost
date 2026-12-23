// Gemini through the real openai SDK, against a fake Google (fetch is
// replaced, nothing leaves the machine). Bugs found 2 Nov:
//  1. A retired model id pinned in .env (GEMINI_MODEL) switched the brain off: no other model was
//     ever tried. Now the chat brain and the background jobs move down Gemini's model ladder and the
//     chat stays on the model that answered.
//  3. A tool call without an id went back with no tool_call_id.
//  5. Stop during a call must not walk down the ladder.
// Run: node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-provider-models.mjs
process.env.GEMINI_API_KEY = 'test-key'
process.env.GHOST_BRAIN_MODE = 'gemini'
delete process.env.GHOST_MODEL

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}
console.warn = () => {}

// The fake servers. `answer(host, body)` returns [status, json] for each request; every request is kept.
let answer = () => [500, {}]
let seen = []
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url))
  const body = JSON.parse(init.body || '{}')
  seen.push({ host: u.host, path: u.pathname, body })
  if (init.signal?.aborted) throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })
  const [status, json] = await answer(u.host, body)
  return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } })
}
const completion = (message, finish = message.tool_calls ? 'tool_calls' : 'stop') => ({
  id: 'x', object: 'chat.completion', created: 0, model: 'm', choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', ...message } }]
})
// Google sends errors as an array.
const googleGone = (m) => [404, [{ error: { code: 404, message: `models/${m} is not found for API version v1beta`, status: 'NOT_FOUND' } }]]
const routerGone = (m) => [400, { error: { code: 400, message: `${m} is not a valid model ID` } }]

const provider = await import('../src/main/agent/provider.js')
const { resetLadder, TEXT_MODELS } = await import('../src/main/gemini-ladder.js')

// ---- 1 + 3. Gemini chat: a retired GEMINI_MODEL, then a tool call without an id ------------------
process.env.GEMINI_MODEL = 'gemini-1.0-retired'
answer = (host, b) => {
  if (b.model === 'gemini-1.0-retired') return googleGone(b.model)
  if (!b.messages.some((m) => m.role === 'tool')) return [200, completion({ content: null, tool_calls: [{ type: 'function', function: { name: 'reminder_list', arguments: '{}' } }] })]
  return [200, completion({ content: 'You have no reminders.' })]
}
let text = ''
const tools = []
let out = await provider.streamChat({
  messages: [{ role: 'user', content: 'any reminders?' }],
  mode: 'auto',
  onDelta: (t) => (text += t),
  onEvent: (e) => e.kind === 'tool_use' && tools.push(e)
})
const chat = seen.filter((r) => r.host === 'generativelanguage.googleapis.com')
check(chat[0]?.path === '/v1beta/openai/chat/completions', 'Gemini chat goes to the OpenAI-compatible endpoint', chat[0]?.path)
check(/no reminders/.test(out), 'a retired GEMINI_MODEL: the next model answers instead of an error', out)
check(chat[1]?.body.model === TEXT_MODELS[0] && chat.at(-1)?.body.model === TEXT_MODELS[0], 'the next model is the ladder top, and the turn stays on it', chat.map((r) => r.body.model).join())
const asked = chat.at(-1)?.body.messages || []
const callId = asked.find((m) => m.tool_calls)?.tool_calls?.[0]?.id
const toolMsg = asked.find((m) => m.role === 'tool')
check(!!callId && toolMsg?.tool_call_id === callId && tools[0]?.id === callId, 'a tool call without an id gets one, and its result names it', JSON.stringify({ callId, result: toolMsg?.tool_call_id, card: tools[0]?.id }))
check(asked[0]?.role === 'system' && Array.isArray(chat[0]?.body.tools) && chat[0].body.tools.length > 10, 'system prompt first, tools sent')

// A bad key stops at once (every model would say the same) and the user is told so.
resetLadder()
seen = []
process.env.GEMINI_MODEL = 'gemini-2.5-flash'
answer = () => [400, [{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }]]
let err = null
try {
  await provider.streamChat({ messages: [{ role: 'user', content: 'hi' }], mode: 'auto', onDelta() {}, onEvent() {} })
} catch (e) {
  err = e
}
check(seen.length === 1 && /API key not valid/.test(err?.message || ''), "a bad key: one request, Google's reason comes through", `${seen.length} requests, ${err?.message}`)

// ---- 5. Stop mid-call: no other model is tried -----------------------------------------------------
resetLadder()
seen = []
const ctl = new AbortController()
answer = async () => {
  ctl.abort()
  return [503, [{ error: { code: 503, message: 'overloaded' } }]]
}
err = null
try {
  await provider.streamChat({ messages: [{ role: 'user', content: 'hi' }], mode: 'auto', signal: ctl.signal, onDelta() {}, onEvent() {} })
} catch (e) {
  err = e
}
check(!!err && seen.length === 1, 'Stop during a call ends the turn without trying the next model', `${seen.length} requests`)

// ---- 6. A leftover GHOST_PROVIDER=openrouter in .env now means Gemini ----------------------------
resetLadder()
seen = []
process.env.GHOST_PROVIDER = 'openrouter'
process.env.GHOST_FALLBACK_PROVIDER = 'openrouter'
answer = () => [200, completion({ content: 'Hi from Gemini.' })]
out = await provider.generateShort('Be brief.', 'Hi')
check(out === 'Hi from Gemini.' && seen[0]?.host === 'generativelanguage.googleapis.com', 'GHOST_PROVIDER=openrouter falls back to Gemini', `${JSON.stringify(out)} via ${seen[0]?.host}`)

// ---- 7. The model button: which Gemini answers, and what the list offers -------------------------
resetLadder()
delete process.env.GEMINI_MODEL
const by = async (opts) => {
  seen = []
  answer = () => [200, completion({ content: 'ok' })]
  await provider.streamChat({ messages: [{ role: 'user', content: 'hi' }], mode: 'auto', brain: 'gemini', ...opts, onDelta() {}, onEvent() {} })
  return seen[0]?.body.model
}
check((await by({ model: 'opus', geminiModel: 'gemini-3.8-flash' })) === 'gemini-3.8-flash', 'the picked Gemini model answers', seen[0]?.body.model)
check((await by({ model: 'opus' })) === TEXT_MODELS[0], "nothing picked: the usual one, never Claude's name", seen[0]?.body.model)
check((await by({ geminiModel: '../evil' })) === TEXT_MODELS[0], 'and only a Gemini name counts', seen[0]?.body.model)
const { geminiModels, modelsLook } = await import('../src/main/agent/models.js')
const can = (name, displayName, how = 'generateContent') => ({ name: `models/${name}`, displayName, supportedGenerationMethods: [how] })
const google = { models: [can('gemini-3.8-flash', 'Gemini 3.8 Flash'), can('gemini-3.10-pro', 'Gemini 3.10 Pro'), can('gemini-3.10-pro-001', 'Gemini 3.10 Pro'), can('gemini-3.8-flash-tts', 'Speech'), can('gemini-embedding-2', 'E', 'embedContent'), can('gemma-4', 'Gemma')] }
check(JSON.stringify(geminiModels(google).map((m) => m.name)) === '["gemini-3.10-pro-001","gemini-3.10-pro","Gemini 3.8 Flash"]', 'the newest first, only those that can work, no name twice', JSON.stringify(geminiModels(google)))
answer = () => [403, { error: { message: 'no' } }]
let look = await modelsLook()
check(look.gemini.ready && look.gemini.models.length === TEXT_MODELS.length && look.gemini.error, 'without the list there are the usual ones, and the reason', JSON.stringify(look))
answer = () => [200, google]
look = await modelsLook()
check(look.gemini.models.length === 3 && !look.gemini.error && !JSON.stringify(look).includes('test-key'), 'the list never holds the key', JSON.stringify(look))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
