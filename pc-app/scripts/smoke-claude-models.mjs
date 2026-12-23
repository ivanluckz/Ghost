// Which Claude model a name means, and how much it is asked to think. Bug found 23 Dec: since Sonnet 5.5
// and Opus 5.5 Claude always thinks, and for "thinking off" alone the Agent SDK quietly sends medium
// effort. /thinking off, /fast and "Just do it" were therefore slower than a normal message, which runs
// at low effort. The effort now always goes along (seen on the wire with the real SDK 0.3.356).
// Run: node --import ./scripts/lib/register-sdk-stub.mjs scripts/smoke-claude-models.mjs
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Made-up keys in a .env, read as in the app (env.js), to see which ones Claude's program is given.
const dir = mkdtempSync(join(tmpdir(), 'ghost-claude-env-'))
writeFileSync(join(dir, '.env'), 'GEMINI_API_KEY=made-up-key\nDISCORD_BOT_TOKEN=made-up-token\nCLAUDE_CODE_OAUTH_TOKEN=made-up-login\nHTTPS_PROXY=http://made-up-proxy\n')
for (const k of ['GEMINI_API_KEY', 'DISCORD_BOT_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'HTTPS_PROXY']) delete process.env[k]
const [here, inElectron] = [process.cwd(), 'electron' in process.versions]
process.chdir(dir)
if (!inElectron) process.versions.electron = 'pretended'
await import('../src/main/env.js')
if (!inElectron) delete process.versions.electron
process.chdir(here)
rmSync(dir, { recursive: true, force: true })

process.env.GHOST_BRAIN_MODE = 'claude'
process.env.GHOST_PROVIDER = 'claude-agent'
for (const k of ['CLAUDE_AGENT_MODEL', 'CLAUDE_AGENT_EFFORT', 'CLAUDE_AGENT_THINKING']) delete process.env[k]
const { streamChat, resolveModel, KNOWN_MODELS, summarizeConversation } = await import('../src/main/agent/provider.js')

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}

/** What the SDK is given for one message: [model, effort, thinking]. */
async function asked(settings = {}, env = {}) {
  Object.assign(process.env, env)
  await streamChat({ messages: [{ role: 'user', content: 'hi' }], mode: 'auto', ...settings, onDelta() {}, onEvent() {} })
  for (const k of Object.keys(env)) delete process.env[k]
  const o = globalThis.__sdkCalls.at(-1).options
  return [o.model, o.effort, o.thinking?.type].join(' ')
}

const sonnet = 'claude-sonnet-5-6'
for (const [label, want, settings, env] of [
  ['a normal message: Sonnet, low effort', `${sonnet} low `],
  ['/thinking off thinks as little as it can', `${sonnet} low disabled`, { thinking: 'off' }],
  ['/fast and "Just do it" too', `${sonnet} low disabled`, { effort: 'low', thinking: 'off', style: 'instant' }],
  ['/smart', `${sonnet} high `, { effort: 'high', thinking: 'adaptive' }],
  ['an effort asked for wins over thinking off', `${sonnet} high disabled`, { effort: 'high', thinking: 'off' }],
  ['CLAUDE_AGENT_EFFORT', `${sonnet} high `, {}, { CLAUDE_AGENT_EFFORT: 'high' }],
  ['CLAUDE_AGENT_EFFORT does not undo /thinking off', `${sonnet} low disabled`, { thinking: 'off' }, { CLAUDE_AGENT_EFFORT: 'high' }],
  ['CLAUDE_AGENT_THINKING=0', `${sonnet} low disabled`, {}, { CLAUDE_AGENT_THINKING: '0' }],
  ['/thinking adaptive wins over CLAUDE_AGENT_THINKING=0', `${sonnet} low `, { thinking: 'adaptive' }, { CLAUDE_AGENT_THINKING: '0' }],
  ['Haiku gets an effort too (5.5 takes one, the SDK drops it for 4.5)', 'claude-haiku-5-5 low ', { model: 'haiku' }],
  ['CLAUDE_AGENT_MODEL', 'claude-opus-5-6 low ', {}, { CLAUDE_AGENT_MODEL: 'opus' }]
]) {
  const got = await asked(settings, env)
  check(got === want, label, `${got} instead of ${want}`)
}

globalThis.__sdkReply = '["Likes short answers."]'
const facts = await summarizeConversation([{ role: 'user', content: 'Keep your answers short from now on, please.' }, { role: 'assistant', content: 'I will.' }])
const job = globalThis.__sdkCalls.at(-1).options
check(facts.length === 1 && job.model === 'haiku' && job.effort === 'low', 'the background summary: Haiku, low effort', JSON.stringify([facts, job.model, job.effort]))

// Claude's program starts other people's packages (Canva's): the keys in .env are not for them.
for (const [what, { env = {} }] of [['a message', globalThis.__sdkCalls[0].options], ['the summary', job]]) {
  check(process.env.GEMINI_API_KEY === 'made-up-key' && !('GEMINI_API_KEY' in env || 'DISCORD_BOT_TOKEN' in env), `${what}: Claude's program gets no other key from .env`, Object.keys(env))
  check(env.CLAUDE_CODE_OAUTH_TOKEN === 'made-up-login' && env.HTTPS_PROXY === 'http://made-up-proxy' && !!env.PATH, `${what}: …but its own login, the proxy and the rest`)
}

const { models, default: best } = JSON.parse(readFileSync(new URL('../../shared/models.json', import.meta.url), 'utf8'))
for (const family of ['opus', 'sonnet', 'haiku', 'fable']) {
  const newest = models.filter((m) => m.startsWith(`claude-${family}-`)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0]
  check(resolveModel(family) === newest, `/model ${family} is the newest one in shared/models.json`, `${resolveModel(family)} instead of ${newest}`)
}
check(resolveModel('opus') === best, 'and Opus is the default every app shares', best)
check(resolveModel(' Opus55 ') === 'claude-opus-5-5' && resolveModel('claude-new-9') === 'claude-new-9', 'an older one by its short name, and an id newer than this app')
const unknown = KNOWN_MODELS.map(resolveModel).filter((m) => !/mythos/.test(m) && !models.includes(m))
check(!unknown.length, 'every model offered is in shared/models.json', unknown.join(', '))

// What the window writes: the picker's names ("Opus 5.6") and the ids in the /model help are typed by hand,
// and stayed behind when the short names moved on to newer models.
const src = (f) => readFileSync(new URL(`../src/renderer/${f}`, import.meta.url), 'utf8')
const picker = [...src('components/chat/ModelPicker.jsx').matchAll(/\['(opus|sonnet|haiku|fable)', '(\w+ [\d.]+)',/g)]
const wrong = picker.filter(([, id, name]) => resolveModel(id) !== `claude-${name.toLowerCase().replace(/[ .]/g, '-')}`)
check(picker.length === 4 && !wrong.length, 'the /model picker names the model you get', wrong.map(([, id, name]) => `${id}: "${name}" is ${resolveModel(id)}`).join(', ') || `${picker.length} names found`)
const typed = [...`${src('components/chat/ChatInput.jsx')}${src('screens/Main.jsx')}`.matchAll(/claude-(opus|sonnet|haiku|fable|mythos)-[\d-]+/g)]
const stale = typed.filter(([id, family]) => resolveModel(family) !== id)
check(typed.length > 4 && !stale.length, 'the help names the newest ones too', stale.map(([id]) => id).join(', '))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
