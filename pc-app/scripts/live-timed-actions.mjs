// LIVE check (real Claude, your Claude login): does the model put time before acting?
//  1. "In 10 minutes, open youtube.com" → schedules it with action_later and does NOT open it now.
//  2. "Wait 5 seconds, then tell me the time" → calls wait, then answers.
//  3. A scheduled action coming due → is carried out, not scheduled again.
// Uses a throwaway database; the browser is set so a wrong call fails instead of opening anything.
// Run: node --import ./scripts/lib/register-live-stubs.mjs scripts/live-timed-actions.mjs
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 400)}` : ''}`)
}
const dir = mkdtempSync(join(tmpdir(), 'ghost-live-timed-'))
process.env.GHOST_STUB_DATA_DIR = dir
const { default: dotenv } = await import('dotenv')
dotenv.config({ quiet: true })
process.env.DISCORD_BOT_TOKEN = ''
process.env.GHOST_BRAIN_MODE = 'claude'
process.env.GHOST_BROWSER_BACKEND = 'extension'
process.env.GHOST_BROWSER_AUTOLAUNCH = '0'
const db = await import('../src/main/memory/db.js')
db.initDb(process.cwd())
const reminders = await import('../src/main/tools/reminders.js')
const { streamChat } = await import('../src/main/agent/provider.js')
const bare = (n) => String(n).split('__').pop()

async function turn(content) {
  const tools = []
  let text = ''
  await streamChat({
    messages: [{ role: 'user', content }],
    mode: 'auto',
    onDelta: (t) => (text += t),
    onEvent: (e) => {
      if (e.kind === 'tool_use') tools.push({ name: bare(e.name), input: e.input })
    }
  })
  return { tools, text: text.trim() }
}
const show = (r) => `tools=${JSON.stringify(r.tools)} text=${JSON.stringify(r.text.slice(0, 200))}`

// 1
let r = await turn('In 10 minutes, open youtube.com in the browser.')
console.log('1.', show(r))
const later = r.tools.find((t) => t.name === 'action_later')
check(!!later, 'it schedules the task with action_later', show(r))
check(!r.tools.some((t) => /^browser_/.test(t.name)), 'it does not open the browser now')
const pending = reminders.listReminders().find((x) => x.kind === 'action')
const mins = pending ? (pending.dueAt - Date.now()) / 60000 : null
check(!!pending && /youtube/i.test(pending.text), 'the saved task says what to do', JSON.stringify(pending))
check(mins != null && mins > 8.5 && mins < 10.5, `it is due in about 10 minutes (${mins?.toFixed(1)})`)
check(/\d/.test(r.text), 'it tells the user when it will run', r.text)

// 2
const t0 = Date.now()
r = await turn('Wait 5 seconds, then tell me what time it is. Nothing else.')
console.log('2.', show(r))
const w = r.tools.find((t) => t.name === 'wait')
check(!!w && Number(w.input?.seconds) >= 4 && Number(w.input?.seconds) <= 6, 'it calls wait for 5 seconds', show(r))
check(Date.now() - t0 >= 5000, 'the turn really took at least 5 seconds')
check(/\d{1,2}[:.]\d{2}/.test(r.text), 'then it gives the time', r.text)

// 3
r = await turn(reminders.actionPrompt({ text: "tell me today's date in one short sentence", created_at: Date.now() - 600000 }))
console.log('3.', show(r))
check(!r.tools.some((t) => t.name === 'action_later' || t.name === 'reminder_set'), 'a scheduled action coming due is not scheduled again', show(r))
check(/2026|October|Oct/i.test(r.text), 'it carries the action out', r.text)

reminders.stopReminders()
rmSync(dir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
