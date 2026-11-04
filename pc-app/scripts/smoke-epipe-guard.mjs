// A closed stdout must not crash the process: with the guard, writing to a pipe nobody reads any more
// is ignored; without it, "write EPIPE" is an uncaught exception. Run:
//   node scripts/smoke-epipe-guard.mjs
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'

const guard = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'epipe-guard.js')
let pass = 0, fail = 0
const check = (n, ok, extra = '') => { console.log((ok ? '✅ ' : '❌ ') + n + (!ok && extra ? `  → ${extra}` : '')); ok ? pass++ : fail++ }

function run(withGuard) {
  const code = `${withGuard ? `await import(${JSON.stringify('file://' + guard)});` : ''}
    const t = setInterval(() => console.info('x'.repeat(2000)), 5);
    setTimeout(() => { clearInterval(t); process.exit(0) }, 1500);`
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    child.stderr.on('data', (d) => { err += d })
    child.stdout.once('data', () => child.stdout.destroy()) // the reader goes away: the child's next writes hit a closed pipe
    child.on('exit', (c) => resolve({ code: c, err }))
  })
}
const bare = await run(false)
check('without the guard the closed pipe crashes the process (the bug is reproducible)', bare.code !== 0 && /EPIPE/.test(bare.err), `code=${bare.code} ${bare.err.slice(0, 80)}`)
const guarded = await run(true)
check('with the guard the process carries on and exits cleanly', guarded.code === 0 && !/EPIPE/.test(guarded.err), `code=${guarded.code} ${guarded.err.slice(0, 120)}`)
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
