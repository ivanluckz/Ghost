// Per-task spending cap (ROADMAP "Next up"). A run that loops on a page or keeps retrying must not
// burn the whole allowance while he is away, so every run gets a hard stop on wall-clock minutes
// (both brains) and on agent turns (Claude; Gemini already stops after 30 tool rounds).
//
//   GHOST_RUN_MAX_MINUTES   default 15, 0 = no time cap
//   GHOST_RUN_MAX_TURNS     default 60, 0 = no turn cap
//
// Pure module apart from process.env, so scripts/smoke-run-cap.mjs can test it without Electron.

const num = (v, dflt) => {
  if (v == null || String(v).trim() === '') return dflt
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : dflt
}

export function readRunCap(env = process.env) {
  return {
    minutes: num(env.GHOST_RUN_MAX_MINUTES, 15),
    turns: Math.floor(num(env.GHOST_RUN_MAX_TURNS, 60))
  }
}

export const CAP_TIME_MARK = 'ghost run cap: time'

// A signal that aborts when the caller's signal does or when the time cap runs out. `hit()` says
// which one it was, so the caller can tell the user "stopped at the cap" instead of "you pressed Stop".
// pause() and resume() leave out the time a task only waits for the internet (internet.js).
// It counts a minute at a time, and never more than that minute, because a laptop can sleep in between: the clock goes
// on meanwhile (on Windows the timers too), and opening the lid would stop the task.
const STEP_MS = 60_000
export function capSignal(parent, minutes, { setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now } = {}) {
  const ctrl = new AbortController()
  let hit = false
  const onParent = () => ctrl.abort()
  if (parent?.aborted) ctrl.abort()
  else parent?.addEventListener?.('abort', onParent, { once: true })
  let left = minutes * 60_000
  let step = 0
  let since = 0
  let timer = null
  const resume = () => {
    if (!(minutes > 0) || timer != null || hit) return
    since = now()
    step = Math.min(STEP_MS, Math.max(0, left))
    timer = setTimer(() => {
      timer = null
      left -= step
      if (left > 0) return resume()
      hit = true
      ctrl.abort()
    }, step)
  }
  const pause = () => {
    if (timer == null) return
    clearTimer(timer)
    timer = null
    left -= Math.min(step, now() - since)
  }
  resume()
  return {
    signal: ctrl.signal,
    hit: () => hit,
    pause,
    resume,
    clear: () => {
      pause()
      parent?.removeEventListener?.('abort', onParent)
    }
  }
}

export function capMessage(minutes) {
  return `${CAP_TIME_MARK} (${minutes} min)`
}
