// Per-task spending cap (src/main/agent/run-cap.js): env parsing, the combined signal, and the
// sentence the user sees when a run is stopped at the cap.
// Run: node scripts/smoke-run-cap.mjs
const { readRunCap, capSignal, capMessage } = await import('../src/main/agent/run-cap.js')
const { friendlyError } = await import('../src/main/agent/friendly-error.js')

let pass = 0
let fail = 0
const check = (ok, label) => { ok ? pass++ : fail++; console.log(`${ok ? '✓' : '✗'} ${label}`) }

check(readRunCap({}).minutes === 15 && readRunCap({}).turns === 60, 'defaults: 15 min, 60 turns')
check(readRunCap({ GHOST_RUN_MAX_MINUTES: '0', GHOST_RUN_MAX_TURNS: '0' }).minutes === 0, '0 turns the cap off')
check(readRunCap({ GHOST_RUN_MAX_MINUTES: 'lots' }).minutes === 15, 'junk falls back to the default')
check(readRunCap({ GHOST_RUN_MAX_TURNS: '12.7' }).turns === 12, 'turns are whole numbers')

// A fake clock and timer so the test doesn't wait minutes. pass() lets time go by, and the timers with it.
let fire = null
let time = 0
const fake = { setTimer: (fn, ms) => { fire = { fn, at: time + ms }; return 1 }, clearTimer: () => { fire = null }, now: () => time }
const later = (min) => {
  const end = time + min * 60_000
  while (fire && fire.at <= end) {
    const { fn, at } = fire
    fire = null
    time = Math.max(time, at)
    fn()
  }
  time = end
}

let c = capSignal(null, 5, fake)
later(4.9)
check(!c.signal.aborted && fire, 'cap armed, not aborted yet')
later(0.2)
check(c.signal.aborted && c.hit(), 'time cap aborts and says it was the cap')

// The lid is closed for three hours after two minutes of work: the clock goes on, and on Windows the timers do too.
// That counts as a minute at most, so two are left.
for (const wakesUp of ['with internet', 'without internet']) {
  c = capSignal(null, 5, fake)
  later(2)
  time += 180 * 60_000
  if (wakesUp === 'without internet') {
    c.pause()
    time += 60_000
    c.resume()
  }
  later(1.9)
  check(!c.signal.aborted, `a laptop that slept and wakes up ${wakesUp}: the task goes on`)
  later(0.2)
  check(c.hit(), '…and is stopped when its own minutes are over')
}

const user = new AbortController()
c = capSignal(user.signal, 5, fake)
user.abort()
check(c.signal.aborted && !c.hit(), 'user Stop aborts but is not counted as the cap')
c.clear()
check(fire === null, 'clear() disarms the timer')

c = capSignal(null, 0, fake)
fire = null
check(fire === null && !c.signal.aborted, 'minutes 0: no timer at all')

const pre = new AbortController(); pre.abort()
check(capSignal(pre.signal, 5, fake).signal.aborted, 'an already-stopped run starts aborted')

const t = friendlyError(new Error(capMessage(15)))
check(/time cap/i.test(t) && /continue/i.test(t) && !/too long|internet/i.test(t), 'time cap: plain sentence, not the timeout one')
check(/step cap/i.test(friendlyError(new Error('Reached maximum number of turns (60) (error_max_turns)'))), 'turn cap: plain sentence')

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
