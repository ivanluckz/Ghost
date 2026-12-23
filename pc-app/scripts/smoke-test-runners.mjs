// The two test runners, run-offline-tests.sh and its twin for Windows (.mjs), on a made-up list of suites: both have to
// say the same. A suite that couldn't run was counted as OK. And with the line endings Git for Windows gives to text files
// the twin found no suites and bash couldn't read its own runner.
// Run: node scripts/smoke-test-runners.mjs
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 600)}` : ''}`)
}

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, name), 'utf8').replaceAll('\r\n', '\n')
const SUITES = { good: "console.log('✓ it works\\n3 passed, 0 failed')", skips: "console.log('SKIP: needs a screen')", bad: "console.log('✗ it broke'); process.exit(1)", named: '' }
const EXPECTED = `  [ OK ] good               3 checks
  [SKIP] skips              needs a screen
  [FAIL] bad                exit 1 — last lines:
           ✗ it broke
  [SKIP] named              named in GHOST_TEST_SKIP

2 suites, 3 checks, 1 failed, 2 skipped. Logs: … (1)`
const FILTERED = `  [SKIP] skips              needs a screen

0 suites, 0 checks, 0 failed, 1 skipped. Logs: … (0)`

const dir = mkdtempSync(join(tmpdir(), 'ghost-runners-'))
// Both runners with the made-up suites, their lines ending as `eol` says.
const run = (runner, eol, ...filter) => {
  const scripts = join(dir, 'scripts')
  mkdirSync(scripts, { recursive: true })
  const list = Object.keys(SUITES).map((name) => `  "${name}||${name}.mjs"\n`).join('')
  const files = { 'run-offline-tests.sh': read('run-offline-tests.sh').replace(/^SUITES=\([^]*?^\)/m, `SUITES=(\n${list})`), 'run-offline-tests.mjs': read('run-offline-tests.mjs') }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(scripts, name), text.replaceAll('\n', eol))
  for (const [name, text] of Object.entries(SUITES)) writeFileSync(join(scripts, `${name}.mjs`), text)
  const r = spawnSync(runner === 'sh' ? 'bash' : process.execPath, [join(scripts, `run-offline-tests.${runner}`), ...filter], { encoding: 'utf8', env: { ...process.env, GHOST_TEST_SKIP: 'x named', TMPDIR: dir, TEMP: dir } })
  return `${(r.stdout + r.stderr).trimEnd().replace(/Logs: .*/, 'Logs: …')} (${r.status})`.replace(/^\n+/, '')
}

const twin = run('mjs', '\r\n')
check(twin === EXPECTED, 'the runner for Windows reads the list with either line ending, and counts skipped suites apart', twin)
const one = run('mjs', '\n', 'ski')
check(one === FILTERED, '…and with a filter', one)
if (process.platform !== 'win32') {
  const bash = run('sh', '\n')
  check(bash === EXPECTED, 'the bash runner says the same', bash)
  const oneBash = run('sh', '\n', 'ski')
  check(oneBash === FILTERED, '…and with a filter', oneBash)
}
// Every script that a shell runs keeps its line endings, whatever Git is set to. (A download without .git has no say in it.)
const git = (...args) => spawnSync('git', args, { cwd: join(here, '..', '..'), encoding: 'utf8' }).stdout?.trim().split('\n').filter(Boolean) ?? []
const scripts = git('grep', '-lE', '^#!.*sh$')
if (scripts.length) {
  const changed = git('check-attr', 'eol', '--', ...scripts).filter((line) => !line.endsWith(': lf'))
  check(!changed.length, `Git leaves the line endings of ${scripts.length} shell scripts alone`, changed.join('  '))
}

rmSync(dir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
