// Gemini and OpenRouter through the real openai SDK, against a fake Google / OpenRouter (fetch is
// replaced, nothing leaves the machine). Bugs found 2 Nov:
//  1. A retired model id pinned in .env (GEMINI_MODEL, OPENROUTER_MODEL) switched the brain off:
//     no other model was ever tried. Now the chat brain and the background jobs move down the model
//     ladder (Gemini's list, or OpenRouter's free router) and the chat stays on the model that answered.
//  2. OpenRouter's default model, openai/gpt-oss-120b:free, no longer exists. Default is openrouter/free.
//  3. A tool call without an id went back with no tool_call_id.
//  4. GHOST_PROVIDER=openrouter never fell back to GHOST_FALLBACK_PROVIDER.
//  5. Stop during a call must not walk down the ladder.
// Run: node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-provider-models.mjs
process.env.GEMINI_API_KEY = 'test-key'
process.env.OPENROUTER_API_KEY = 'test-key'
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
// Google sends errors as an array; OpenRouter as an object.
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

// ---- 1 + 2. OpenRouter background job: retired OPENROUTER_MODEL → openrouter/free -----------------
resetLadder()
seen = []
process.env.GHOST_PROVIDER = 'openrouter'
process.env.GHOST_FALLBACK_PROVIDER = 'openrouter'
process.env.OPENROUTER_MODEL = 'openai/gpt-oss-120b:free'
answer = (host, b) => (b.model === 'openrouter/free' ? [200, completion({ content: 'Morning!' })] : routerGone(b.model))
out = await provider.generateShort('Be brief.', 'Say good morning.')
check(seen[0]?.host === 'openrouter.ai' && seen[0]?.path === '/api/v1/chat/completions', 'OpenRouter calls go to openrouter.ai/api/v1', seen[0]?.host + seen[0]?.path)
check(out === 'Morning!' && seen.map((r) => r.body.model).join() === 'openai/gpt-oss-120b:free,openrouter/free', 'a retired OPENROUTER_MODEL falls to openrouter/free', `${JSON.stringify(out)} via ${seen.map((r) => r.body.model).join()}`)

resetLadder()
seen = []
delete process.env.OPENROUTER_MODEL
answer = () => [200, completion({ content: 'Hi.' })]
await provider.generateShort('Be brief.', 'Hi')
check(seen[0]?.body.model === 'openrouter/free', 'with no OPENROUTER_MODEL the default is openrouter/free', seen[0]?.body.model)

// ---- 4. GHOST_PROVIDER=openrouter with a dead key → GHOST_FALLBACK_PROVIDER=gemini ---------------
resetLadder()
seen = []
process.env.GHOST_FALLBACK_PROVIDER = 'gemini'
answer = (host) => (host === 'openrouter.ai' ? [401, { error: { code: 401, message: 'User not found.' } }] : [200, completion({ content: 'From Gemini.' })])
out = await provider.generateShort('Be brief.', 'Hi')
check(out === 'From Gemini.' && seen.map((r) => r.host).join() === 'openrouter.ai,generativelanguage.googleapis.com', 'OpenRouter refused → the fallback provider answers', `${JSON.stringify(out)} via ${seen.map((r) => r.host).join()}`)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
