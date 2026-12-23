// Scheduled reminders and timed actions. Persisted in SQLite (survive restarts) and fired by a
// lightweight in-process scheduler. When one is due we hand it to the onFire callback wired in
// index.js: a reminder becomes a desktop notification + optional voice + a line in the chat; a timed
// action ("in 10 minutes open YouTube") is run as a new request.
import { addReminder, dueReminders, pendingReminders, markReminderFired, cancelReminder } from '../memory/db.js'

// A reminder that comes due while the app is closed is still worth hearing late. A timed ACTION is
// not: "open YouTube at 5" should not fire the next morning. Later than this, it is reported as
// missed instead of run.
export const ACTION_GRACE_MS = 10 * 60 * 1000
const POLL_MS = 20000
export const MAX_WAIT_SECONDS = 300

let timer = null
let soon = null
let fireCb = null

function tick() {
  let due = []
  try {
    due = dueReminders(Date.now())
  } catch {
    return
  }
  for (const r of due) {
    markReminderFired(r.id) // mark first so a slow/crashing callback can't double-fire
    const missed = r.kind === 'action' && Date.now() - r.due_at > ACTION_GRACE_MS
    try {
      fireCb?.(missed ? { ...r, missed: true } : r)
    } catch {}
  }
  arm()
}

// The poll alone is up to 20 s late, which "in 30 seconds" can't afford: when the next item is due
// before the next poll, wake up exactly then.
function arm() {
  if (soon) clearTimeout(soon)
  soon = null
  if (!timer) return
  let next
  try {
    next = pendingReminders()[0]
  } catch {
    return
  }
  if (!next) return
  const ms = next.due_at - Date.now()
  if (ms >= POLL_MS) return
  soon = setTimeout(tick, Math.max(0, ms) + 25)
  if (soon.unref) soon.unref()
}

export function initReminders({ onFire } = {}) {
  fireCb = onFire
  if (timer) clearInterval(timer)
  timer = setInterval(tick, POLL_MS)
  if (timer.unref) timer.unref()
  setTimeout(tick, 3000) // catch anything already overdue from a previous run
}

export function stopReminders() {
  if (timer) clearInterval(timer)
  if (soon) clearTimeout(soon)
  timer = null
  soon = null
}

// Compute an absolute due time from either an ISO string (`at`) or a relative offset.
function resolveDueAt({ at, inMinutes, inSeconds } = {}) {
  if (at) {
    const t = Date.parse(at)
    if (!Number.isNaN(t)) return t
  }
  if (inMinutes != null && !Number.isNaN(Number(inMinutes))) return Date.now() + Number(inMinutes) * 60000
  if (inSeconds != null && !Number.isNaN(Number(inSeconds))) return Date.now() + Number(inSeconds) * 1000
  return null
}

// Used by the agent tools. Returns { id, dueAt } or throws a clear error.
// kind: null = a reminder (notify), 'action' = a task to run at that time.
export function setReminder({ text, at, inMinutes, inSeconds, kind = null } = {}) {
  const clean = String(text || '').trim()
  if (!clean) throw new Error(kind === 'action' ? 'the task to do later is required' : 'reminder text is required')
  const dueAt = resolveDueAt({ at, inMinutes, inSeconds })
  if (!dueAt) throw new Error('need a time: a date and time (ISO 8601), or how long from now')
  if (dueAt < Date.now() - 1000) throw new Error('that time is in the past')
  const id = addReminder(clean, dueAt, undefined, kind)
  // addReminder returns null when the database didn't open at startup: nothing was saved, so it
  // would never fire. Say so (the model tells the user) instead of reporting success.
  if (!id) throw new Error("reminders are unavailable right now (the app's database didn't open), so it was not saved")
  arm()
  return { id, dueAt }
}

// "Do this later": the task is saved and run as a new request when it comes due (index.js onFire).
export function scheduleAction({ task, at, inMinutes, inSeconds } = {}) {
  return setReminder({ text: task, at, inMinutes, inSeconds, kind: 'action' })
}

export function listReminders() {
  return pendingReminders().map((r) => ({ id: r.id, text: r.text, dueAt: r.due_at, kind: r.kind || 'reminder' }))
}

export function cancelReminderById(id) {
  const ok = cancelReminder(id)
  arm()
  return ok
}

// What the chat receives when a timed action comes due. The system prompt tells the model that a
// message starting like this is to be carried out now, not scheduled again.
export function actionPrompt(r) {
  const asked = r?.created_at ? new Date(r.created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }) : null
  return `⏰ Scheduled action${asked ? ` (asked for at ${asked}, due now)` : ' (due now)'}: ${r?.text || ''}`
}

// Its answer when its turn comes too late, or '' while there is still time: it waits behind other tasks like any message,
// and one of those can wait for the internet for hours.
export function lateNote(dueAt) {
  if (Date.now() - dueAt <= ACTION_GRACE_MS) return ''
  const due = new Date(dueAt).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
  return `That was due ${due}, and its turn only came now. I did not do it. Ask again if you still want it.`
}

// "Wait 30 seconds, then…": a pause inside a task. Stop ends it early.
export function waitSeconds(seconds, signal) {
  const n = Number(seconds)
  if (!Number.isFinite(n) || n <= 0) throw new Error('seconds must be a positive number')
  if (n > MAX_WAIT_SECONDS) throw new Error(`wait is for pauses up to ${MAX_WAIT_SECONDS} seconds; for anything longer use action_later`)
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('stopped'))
    const t0 = Date.now()
    const done = () => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve(Math.round((Date.now() - t0) / 100) / 10)
    }
    const onAbort = () => {
      clearTimeout(t)
      reject(new Error('stopped'))
    }
    const t = setTimeout(done, n * 1000)
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}
