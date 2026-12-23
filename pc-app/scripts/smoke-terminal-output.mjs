// A command that prints a lot (src/main/tools/shell-sessions.js). The terminal here only pretends: no node-pty, no shell,
// so it can print hundreds of megabytes at once and cut its markers in two wherever it likes. Every piece used to be put
// behind all the others and searched again from the start, which froze the whole app; and everything stayed in memory.
// Run: node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-terminal-output.mjs
import { register } from 'node:module'

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(spec, ctx, next) {
      if (spec === 'node-pty') return { url: 'data:text/javascript,export const spawn = (...args) => globalThis.__spawn(...args)', shortCircuit: true }
      return next(spec, ctx)
    }`)
)
const sh = await import('../src/main/tools/shell-sessions.js')

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const [START, end, PROMPT] = ['\x1b]133;C\x07', (code) => `\x1b]133;D;${code}\x07`, 'me@laptop:~$ ']

// One terminal. `print` is what the shell writes; `onTyped` gets every line that is typed.
const open = async (hello, onTyped) => {
  let term
  globalThis.__spawn = () => {
    term = {
      typed: [],
      onData: (f) => (term.print = f),
      onExit() {},
      resize() {},
      kill() {},
      write(text) {
        term.typed.push(text)
        setTimeout(() => onTyped(text.replace(/\r$/, ''), term.print))
      }
    }
    return term
  }
  const { id } = await sh.createSession({ agent: true })
  term.print(hello)
  return { id, term }
}
const size = (text) => `${Math.round(text.length / 1000)} KB`

// Prints `total` characters in pieces of a thousand, each with its number at the front. Gives up after `limit` seconds.
const PIECE = 1000
const flood = (print, total, limit) => {
  const t0 = Date.now()
  for (let i = 0; i < total / PIECE; i++) {
    print(`${String(i).padStart(9, '0')} ${'x'.repeat(PIECE - 12)}\r\n`)
    if (Date.now() - t0 > limit * 1000) return `gave up after ${Math.round((i * PIECE) / 1e6)} MB in ${limit} s`
  }
  return ''
}

try {
  // A shell without our markers takes 8 s to be found out, so this one starts now and is looked at last.
  let plainSlow = ''
  const plain = await open(PROMPT, (line, print) => {
    const token = /G[0-9A-Z]{4,}/.exec(line)?.[0]
    if (/BEG/.test(line)) print(`${line}\r\n__BEG_${token}__\r\n${PROMPT}`)
    else if (/END/.test(line)) print(`${line}\r\n__END_${token}_4__\r\n${PROMPT}`)
    else {
      print(`${line}\r\n`)
      plainSlow = flood(print, 100e6, 20)
      print(PROMPT)
    }
  })
  const plainRun = sh.runForAgent({ id: plain.id, command: 'make noise', timeoutMs: 60000 })

  const MB = 300
  let slow = ''
  const before = process.memoryUsage().heapUsed
  const loud = await open(end(0) + PROMPT, (line, print) => {
    print(`${line}\r\n${START}`)
    slow = flood(print, MB * 1e6, 20)
    print(end(3) + PROMPT)
  })
  const r = await sh.runForAgent({ id: loud.id, command: 'make noise', timeoutMs: 60000 })
  const grown = Math.round((process.memoryUsage().heapUsed - before) / 1e6)
  check(!slow, `${MB} MB in small pieces come through`, slow)
  check(r.exitCode === 3 && r.output.length < 60_000 && grown < 100, 'they are not all kept, and the exit code is there', `exit ${r.exitCode}, ${size(r.output)} for the agent, ${grown} MB more memory`)
  const left = Number(/\n\[… ([\d,]+) characters left out/.exec(r.output)?.[1].replaceAll(',', ''))
  const last = String((MB * 1e6) / PIECE - 1).padStart(9, '0')
  check(/^000000000 x/.test(r.output) && r.output.slice(-PIECE).includes(last) && left > (MB - 1) * 1e6, 'the agent gets the start and the end, and is told how much is missing', `${r.output.slice(0, 40)} … ${r.output.slice(-40)}, left out: ${left}`)

  // A binary file is full of starts without an end: each one was followed to the end of the text.
  const odd = await open(end(0) + PROMPT, () => {})
  for (let i = 0; i < 200; i++) odd.term.print('\x1b]'.repeat(500))
  let t0 = Date.now()
  sh.readSession({ id: odd.id })
  check(Date.now() - t0 < 1000, 'shell_read of a terminal full of broken control codes answers at once', `${Date.now() - t0} ms`)

  // The markers, cut in two at every place.
  const stream = `echo hi\r\n${START}hi\r\n${end(7)}${PROMPT}`
  const wrong = []
  for (let at = 1; at < stream.length; at++) {
    const cut = await open(end(0) + PROMPT, (_line, print) => {
      print(stream.slice(0, at))
      print(stream.slice(at))
    })
    const c = await sh.runForAgent({ id: cut.id, command: 'echo hi', timeoutMs: 1000 })
    if (c.exitCode !== 7 || c.output !== 'hi') wrong.push(`${at}: ${JSON.stringify(c)}`)
  }
  check(!wrong.length, 'a marker that comes in two pieces is still seen', wrong[0])

  const p = await plainRun
  check(!plainSlow && p.exitCode === 4 && /^\[… [\d,]+ characters left out/m.test(p.output) && p.output.length < 60_000 && !/__(BEG|END)_/.test(p.output), 'the same without the shell integration', plainSlow || `exit ${p.exitCode}, ${size(p.output)}: ${p.output.slice(0, 100)}`)
} catch (e) {
  fail++
  console.log('✗ unexpected error:', e?.stack || e)
}
sh.killAll()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
