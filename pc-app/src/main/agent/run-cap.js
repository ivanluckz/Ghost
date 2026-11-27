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
export function capSignal(parent, minutes, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const ctrl = new AbortController()
  let hit = false
  const onParent = () => ctrl.abort()
  if (parent?.aborted) ctrl.abort()
  else parent?.addEventListener?.('abort', onParent, { once: true })
  const timer = minutes > 0
    ? setTimer(() => { hit = true; ctrl.abort() }, minutes * 60_000)
    : null
  return {
    signal: ctrl.signal,
    hit: () => hit,
    clear: () => {
      if (timer) clearTimer(timer)
      parent?.removeEventListener?.('abort', onParent)
    }
  }
}

export function capMessage(minutes) {
  return `${CAP_TIME_MARK} (${minutes} min)`
}
