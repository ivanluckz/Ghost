// Time awareness: "put in some time before acting".
//  - action_later saves a task and runs it when it comes due (not as a notification, and not now).
//  - It fires on time: the 20 s poll alone would make "in 2 seconds" up to 20 s late.
//  - One that came due while the app was closed is reported as missed, not run hours late. So is one that had to wait
//    that long for the task before it.
//  - It keeps the mode of the run that asked: what the phone may only do with an OK, it can't put off to be done without.
//  - wait pauses inside a task, refuses long waits, and ends when the user presses Stop.
//  - PLAN mode: wait changes nothing (allowed); action_later would act later (blocked).
// Offline (sqlite via node:sqlite). About 12 s.
// Run: node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-timed-actions.mjs
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}
try {
  await import('node:sqlite')
} catch {
  console.log('SKIP: this Node has no node:sqlite (needs Node 22.5+)')
  process.exit(0)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dir = mkdtempSync(join(tmpdir(), 'ghost-timed-'))
process.env.GHOST_STUB_DATA_DIR = dir
const db = await import('../src/main/memory/db.js')
const reminders = await import('../src/main/tools/reminders.js')
const { executeTool, toolSpecs } = await import('../src/main/tools/index.js')
const { isReadOnlyCall } = await import('../src/main/agent/plan-gate.js')
db.initDb(process.cwd())

// ---- 1. saved as an action, listed as one, a plain reminder stays a reminder ------------------------
const a = reminders.scheduleAction({ task: 'open YouTube and play lofi', inMinutes: 30 })
const r = reminders.setReminder({ text: 'drink water', inMinutes: 31 })
const list = reminders.listReminders()
check(list.find((x) => x.id === a.id)?.kind === 'action', 'action_later saves the task as an action', JSON.stringify(list))
check(list.find((x) => x.id === r.id)?.kind === 'reminder', 'a plain reminder is still a reminder')
check(Math.abs(a.dueAt - (Date.now() + 30 * 60000)) < 2000, 'it is due when asked (30 minutes from now)')
reminders.cancelReminderById(a.id)
reminders.cancelReminderById(r.id)

// ---- 2. overdue at startup: a late action is reported as missed, a slightly late one still runs -------
db.addReminder('send the homework email', Date.now() - reminders.ACTION_GRACE_MS - 60000, null, 'action') // app was closed
db.addReminder('open the timetable', Date.now() - 30000, null, 'action') // 30 s late: fine
db.addReminder('stretch', Date.now() - 3600000, null, null) // a reminder an hour late is still delivered
const fired = []
reminders.initReminders({ onFire: (x) => fired.push({ text: x.text, kind: x.kind || 'reminder', missed: !!x.missed, at: Date.now() }) })
await sleep(3600)
const by = (t) => fired.find((f) => f.text === t)
check(by('send the homework email')?.missed === true, 'an action that came due while the app was closed is reported as missed', JSON.stringify(fired))
check(by('open the timetable') && by('open the timetable').missed === false, 'an action that is only seconds late still runs')
check(by('stretch')?.kind === 'reminder' && !by('stretch').missed, 'an overdue reminder is still delivered as a reminder')

// ---- 3. fires on time, as an action, with the prompt the model is told to act on ---------------------
const t0 = Date.now()
const soon = reminders.scheduleAction({ task: 'check my email', inSeconds: 2 })
await sleep(3200)
const hit = by('check my email')
check(!!hit && !hit.missed && hit.kind === 'action', 'a 2-second action fires as an action', JSON.stringify(fired))
check(!!hit && hit.at - t0 >= 1900 && hit.at - t0 < 3000, `it fires on time, not on the next 20 s poll (${hit ? hit.at - t0 : '-'} ms)`)
check(!reminders.listReminders().some((x) => x.id === soon.id), 'once fired it is no longer pending')
const prompt = reminders.actionPrompt({ text: 'check my email', created_at: t0 })
check(/^⏰ Scheduled action \(asked for at \d\d:\d\d, due now\): check my email$/.test(prompt), 'the chat gets it as a "Scheduled action" request', prompt)

// ---- 4. the tools (Gemini side; the Claude side calls the same functions) ----------------------------
check(['action_later', 'wait'].every((n) => toolSpecs.some((s) => s.function.name === n)), 'action_later and wait are offered to the model')
const later = await executeTool('action_later', { task: 'open Wikipedia', delay_seconds: 600 })
check(!later.isError && /Scheduled for/.test(later.output) && /Do not do it now/.test(later.output), 'action_later confirms the time and says not to act now', JSON.stringify(later))
check(reminders.listReminders().some((x) => x.text === 'open Wikipedia' && x.kind === 'action'), 'the tool really saved it')
const noTime = await executeTool('action_later', { task: 'open Wikipedia' })
check(noTime.isError && /need a time: .*or how long from now$/.test(noTime.output) && !/inMinutes/.test(noTime.output), 'without a time it refuses and says what it needs, in words that fit every AI', JSON.stringify(noTime))
const past = await executeTool('action_later', { task: 'open Wikipedia', at_time: '2020-01-01T10:00:00' })
check(past.isError && /past/.test(past.output), 'a time in the past is refused', JSON.stringify(past))
const listed = await executeTool('reminder_list', {})
check(/\[action\] open Wikipedia/.test(listed.output), 'reminder_list marks it as an action', listed.output)

const w0 = Date.now()
const waited = await executeTool('wait', { seconds: 1 })
check(!waited.isError && Date.now() - w0 >= 950 && /Waited 1 s/.test(waited.output), 'wait pauses for the time asked', JSON.stringify(waited))
const tooLong = await executeTool('wait', { seconds: 3600 })
check(tooLong.isError && /action_later/.test(tooLong.output), 'a long wait is refused and points to action_later', JSON.stringify(tooLong))
const ac = new AbortController()
setTimeout(() => ac.abort(), 300)
const s0 = Date.now()
const stopped = await executeTool('wait', { seconds: 30 }, { signal: ac.signal })
check(stopped.isError && Date.now() - s0 < 2000, 'Stop ends a wait at once', `${Date.now() - s0} ms ${JSON.stringify(stopped)}`)

// ---- 5. What the run that asked was allowed, and whether there is still time when its turn comes ------------
const { streamChat } = await import('../src/main/agent/provider.js')
const ask = async (more) => {
  let said = ''
  let ctx = null
  const reply = await streamChat({ messages: [{ role: 'user', content: 'hi' }], brain: 'claude', onDelta: (t) => ((said += t), (ctx = db.getRunContext())), onEvent() {}, ...more })
  return { said, reply, ctx }
}
for (const mode of ['auto', 'full']) {
  db.setRunContext((await ask({ mode })).ctx)
  const id = reminders.scheduleAction({ task: `tidy up (${mode})`, inMinutes: 60 }).id
  db.setRunContext(null)
  check(db.dueReminders(Date.now() + 61 * 60000).find((x) => x.id === id)?.mode === mode, `an action asked for in ${mode.toUpperCase()} mode keeps it`)
}
const inTime = await ask({ mode: 'auto', dueAt: Date.now() - 60000 })
check(inTime.reply === 'ok', 'its turn came a minute late: it is done', inTime.reply)
const late = await ask({ mode: 'auto', dueAt: Date.now() - reminders.ACTION_GRACE_MS - 60000 })
check(/^That was due .*I did not do it/.test(late.reply) && late.said === late.reply, 'its turn came too late, after a long task: it is not done, and says so', late.reply)

// ---- 6. PLAN mode ----------------------------------------------------------------------------------
check(isReadOnlyCall('wait', { seconds: 5 }) && isReadOnlyCall('mcp__ghost-reminders__wait', { seconds: 5 }), 'PLAN mode allows wait (it changes nothing)')
check(!isReadOnlyCall('action_later', { task: 'x' }) && !isReadOnlyCall('mcp__ghost-reminders__action_later', { task: 'x' }), 'PLAN mode blocks action_later (it would act later)')

reminders.stopReminders()
rmSync(dir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
