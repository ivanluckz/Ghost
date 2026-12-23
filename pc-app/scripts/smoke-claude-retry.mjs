// When Claude can't be reached (a school firewall, Anthropic down), the bundled CLI retries about 10
// times with backoff, roughly 3 minutes, and only reports each retry as an 'api_retry' system message.
// The app ignored those: "working…" for 3 minutes, no hint, and the run slot blocked every other
// message. Now each retry is shown, and a turn where Claude hasn't said or done anything yet gives up
// after 2 network retries (3 server errors), so the router can switch to Gemini or explain that it's
// the internet. (Without any internet at all the task waits: smoke-internet.mjs.)
// The same when Claude refuses (allowance used up, login gone): what the real SDK 0.3.356 hands over then is
// copied below. Bug found 23 Dec: the reason was lost ("claude-agent error: rate_limit", and "The free AI
// service is busy" for a used-up allowance), and background jobs did not switch to Gemini.
// Offline: the Agent SDK is replaced by scripts/lib/claude-sdk-stub.mjs.
// Run: node --import ./scripts/lib/register-sdk-stub.mjs scripts/smoke-claude-retry.mjs
process.env.GHOST_BRAIN_MODE = 'claude'
delete process.env.GEMINI_API_KEY // the fallback brain has no key here: its error is the final one
const { streamChat } = await import('../src/main/agent/provider.js')
const { friendlyError } = await import('../src/main/agent/friendly-error.js')

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}
const retry = (attempt, status = null) => ({ type: 'system', subtype: 'api_retry', attempt, max_retries: 10, retry_delay_ms: 1000, error_status: status, error: 'unknown' })
async function run(script, mode = 'auto', ms = 5000) {
  globalThis.__sdkScript = script
  const events = []
  let text = ''
  const t0 = Date.now()
  const p = streamChat({ messages: [{ role: 'user', content: 'How much free space is left?' }], mode, onDelta: (t) => (text += t), onEvent: (e) => events.push(e) })
  const out = await Promise.race([
    p.then((r) => ({ ok: true, r }), (e) => ({ ok: false, e })),
    new Promise((r) => setTimeout(() => r({ hung: true }), ms))
  ])
  return { ...out, events, text, ms: Date.now() - t0 }
}

// 1. Can't be reached: two retries, then give up quickly (the real CLI would keep going for ~3 minutes).
let r = await run([retry(1), retry(2), retry(3), 'hang'])
check(!r.hung, "can't be reached: the turn ends in seconds, not minutes", `${r.ms} ms`)
const status = r.events.filter((e) => e.kind === 'status')
check(status.length >= 1 && /reach Claude/i.test(status[0].text) && /internet|Wi-?Fi/i.test(status[0].text), 'each retry is shown to the user', JSON.stringify(status))
check(r.events.some((e) => e.kind === 'brain' && e.brain === 'gemini' && e.fallback), 'it tries the other brain (Gemini)', JSON.stringify(r.events))
check(r.ok === false, 'with no Gemini key either, it ends with an error (not a hang)')
check(globalThis.__sdkCalls.at(-1).options.abortController.signal.aborted === true, 'the stuck Claude request is cancelled')

// 2. Anthropic overloaded (529): three retries, then switch brains.
r = await run([retry(1, 529), retry(2, 529), retry(3, 529), retry(4, 529), 'hang'])
check(!r.hung && r.events.some((e) => e.kind === 'brain' && e.fallback), 'Claude overloaded: switches brains after 3 retries', `${r.ms} ms ${JSON.stringify(r.events)}`)
check(r.events.filter((e) => e.kind === 'status').length === 3, 'three retry notices were shown', JSON.stringify(r.events.filter((e) => e.kind === 'status')))

// 3. Mid-task (a tool already ran): keep waiting, just show the notices. Replaying would repeat the tool.
r = await run([
  { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__ghost-shell__shell_run', input: { command: 'df -h' } }] } },
  retry(1),
  retry(2),
  retry(3),
  { type: 'assistant', message: { content: [{ type: 'text', text: 'You have 28 GB free.' }] } },
  { type: 'result', subtype: 'success', is_error: false, result: 'You have 28 GB free.' }
])
check(r.ok && /28 GB/.test(r.text), 'mid-task retries do not cancel the task', JSON.stringify({ ok: r.ok, e: r.e?.message, text: r.text }))
check(!r.events.some((e) => e.kind === 'brain' && e.fallback), 'mid-task: no brain switch (the tool would run twice)')
check(r.events.filter((e) => e.kind === 'status').length === 3, 'mid-task: the retries are still shown')

// 4. What the user finally reads when both brains are out is plain and actionable.
r = await run([retry(1), retry(2), 'hang'])
const shown = friendlyError(r.e)
check(r.ok === false && !/claude-agent error|stack|\{/.test(shown) && shown.length < 200, 'the final message is short and plain', shown)

// 5. A normal answer is untouched.
r = await run(undefined)
check(r.ok && r.text === 'ok' && !r.events.some((e) => e.kind === 'status'), 'a normal answer shows no retry notice')

// 6. The allowance is used up. The SDK writes the answer itself, and says when it is back.
const limit = "You've hit your 5-hour limit · resets 5:42am (Africa/Kigali)"
const refused = (error, text) => [
  { type: 'assistant', error, message: { model: '<synthetic>', content: [{ type: 'text', text }] } },
  { type: 'result', subtype: 'success', is_error: true, result: text }
]
r = await run(refused('rate_limit', limit))
check(r.events.some((e) => e.kind === 'brain' && e.brain === 'gemini' && e.fallback), 'allowance used up: Gemini takes over', JSON.stringify(r.events))
check(r.text.includes(`claude was unavailable (${limit}). Using gemini`), '…and the chat says why, and when Claude is back', r.text)

// Halfway through a task nothing may start over, so the reason is the last thing said.
r = await run([{ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__ghost-shell__shell_run', input: { command: 'df -h' } }] } }, ...refused('rate_limit', limit)])
check(!r.ok && !r.events.some((e) => e.fallback) && /^Claude's usage allowance is used up/.test(friendlyError(r.e)) && friendlyError(r.e).includes(limit), 'allowance used up mid-task: no switch, and it says when Claude is back', friendlyError(r.e))

for (const [error, text, other] of [
  ['authentication_failed', 'Failed to authenticate. API Error: 401 OAuth token has expired.', true],
  ['oauth_org_not_allowed', 'Your organization does not allow this sign-in.', true],
  ['billing_error', 'Credit balance is too low', true],
  ['server_error', 'API Error: 500 Internal server error', true],
  ['model_not_found', "There's an issue with the selected model (claude-nope-9). It may not exist or you may not have access to it.", false],
  ['invalid_request', 'Prompt is too long', false]
]) {
  r = await run(refused(error, text))
  check(r.events.some((e) => e.fallback) === other, `${error}: ${other ? 'Gemini takes over' : 'yours to put right, so no switch'}`, JSON.stringify(r.events))
}

// 7. Background jobs switch too, and never take the refusal for the answer.
process.env.GHOST_PROVIDER = 'claude-agent'
process.env.GEMINI_API_KEY = 'test-key'
const asked = []
globalThis.fetch = async (url, init) => {
  asked.push(String(url))
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '["Likes short answers."]' } }] }), { headers: { 'content-type': 'application/json' } })
}
const { generateShort, summarizeConversation } = await import('../src/main/agent/provider.js')
globalThis.__sdkScript = refused('rate_limit', limit)
const facts = await summarizeConversation([{ role: 'user', content: 'Keep your answers short, please.' }, { role: 'assistant', content: 'I will.' }])
check(facts?.length === 1 && /generativelanguage/.test(asked[0]), 'allowance used up: Gemini writes the chat summary', JSON.stringify([facts, asked]))
delete process.env.GEMINI_API_KEY
const brief = await generateShort('Write a morning briefing.', 'Two reminders today.')
check(brief === '', 'and without Gemini the refusal is not read out as the briefing', brief)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
