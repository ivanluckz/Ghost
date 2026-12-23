// X11 or Wayland at startup (src/main/ozone.js) and in the launcher (bin/ghost-prime), without opening
// a window: which one is picked, when the app starts itself again, and that it never does so twice.
// It decides whether the app gets hardware graphics under Crostini, and Electron just exits when it is
// sent to a display server that is not there.
// Run: node scripts/smoke-ozone.mjs
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chooseOzone } from '../src/main/ozone.js'

let pass = 0
let fail = 0
const check = (label, ok, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}

const SOCKET = '/run/user/1000/wayland-0'
const exists = (p) => p.replaceAll('\\', '/') === SOCKET
const X = { DISPLAY: ':0' }
const W = { WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000' }
const ARGV = ['/x/electron', '.', '--remote-debugging-port=9333']
const choose = (env, current, more = {}) => chooseOzone({ env, argv: ARGV, current, exists, ...more })
const target = (r) => r.relaunchArgs?.at(-1).replace('--ozone-platform=', '') || 'stays'

// [what, environment, what Electron picked, where it should start again (or stays), the log says]
for (const [what, env, current, want, says = /./] of [
  ['plain X11 desktop', X, 'x11', 'stays', /^x11 \(the default\)$/],
  ['Crostini: both there, Electron picked Wayland', { ...X, ...W }, 'wayland', 'x11', /Electron picked wayland/],
  ['GHOST_OZONE=x11', { ...X, ...W, GHOST_OZONE: 'x11' }, 'wayland', 'x11'],
  ['GHOST_OZONE=" X11 "', { ...X, ...W, GHOST_OZONE: ' X11 ' }, 'x11', 'stays', /GHOST_OZONE=x11/],
  ['GHOST_OZONE=wayland on an X11 session', { ...X, ...W, GHOST_OZONE: 'wayland' }, 'x11', 'wayland'],
  ['GHOST_OZONE=wayland, already there', { ...X, ...W, GHOST_OZONE: 'wayland' }, 'wayland', 'stays'],
  ['GHOST_OZONE=auto keeps Wayland', { ...X, ...W, GHOST_OZONE: 'auto' }, 'wayland', 'stays', /GHOST_OZONE=auto/],
  ['GHOST_OZONE=auto keeps X11', { ...X, ...W, GHOST_OZONE: 'auto' }, 'x11', 'stays'],
  ['a typing mistake means x11, and says so', { ...X, ...W, GHOST_OZONE: 'weyland' }, 'wayland', 'x11', /'weyland' is not x11 \| wayland \| auto/],
  ['Wayland session without a Wayland server', X, 'wayland', 'x11'],
  ['the same with GHOST_OZONE=auto', { ...X, GHOST_OZONE: 'auto' }, 'wayland', 'x11', /no wayland display/],
  ['the same with GHOST_OZONE=wayland', { ...X, GHOST_OZONE: 'wayland' }, 'wayland', 'x11', /no wayland display/],
  ['WAYLAND_DISPLAY left over from a dead session', { ...X, ...W, WAYLAND_DISPLAY: 'wayland-7' }, 'wayland', 'x11'],
  ['GHOST_OZONE=wayland without a server stays on X11', { ...X, GHOST_OZONE: 'wayland' }, 'x11', 'stays', /no wayland display/],
  ['a socket given as a full path', { ...X, WAYLAND_DISPLAY: SOCKET, GHOST_OZONE: 'wayland' }, 'x11', 'wayland'],
  ['Wayland only: x11 is not possible', W, 'wayland', 'stays', /no x11 display/],
  ['no display at all', {}, 'x11', 'stays']
]) {
  const r = choose(env, current)
  check(`${what}: ${want === 'stays' ? `stays on ${current}` : `starts again on ${want}`}`, target(r) === want && says.test(r.note), JSON.stringify(r))
}

const typed = chooseOzone({ env: { ...X, ...W, GHOST_OZONE: 'x11' }, argv: [...ARGV, '--ozone-platform=wayland'], current: 'wayland', exists })
check('a flag on the command line beats GHOST_OZONE', target(typed) === 'stays' && /command line/.test(typed.note), typed.note)
const dev = choose({ ...X, ...W }, 'wayland', { dev: true })
check('no second start under electron-vite dev, the log says what to add', target(dev) === 'stays' && /-- --ozone-platform=x11/.test(dev.note), dev.note)
check('the second start keeps the other arguments', choose({ ...X, ...W }, 'wayland').relaunchArgs?.join(' ') === '. --remote-debugging-port=9333 --ozone-platform=x11')
check('the mark left for the second start is enough to stop a third', target(choose({ ...X, ...W, GHOST_OZONE_RELAUNCHED: '1' }, 'wayland')) === 'stays')

let twice = 0
for (const displays of [X, W, { ...X, ...W }, {}]) {
  for (const GHOST_OZONE of ['', 'x11', 'wayland', 'auto', 'nonsense']) {
    for (const current of ['x11', 'wayland']) {
      const env = { ...displays, GHOST_OZONE }
      const { relaunchArgs } = choose(env, current)
      // Even without the mark, and even if Electron ignored the flag.
      if (relaunchArgs && chooseOzone({ env, argv: [ARGV[0], ...relaunchArgs], current, exists }).relaunchArgs) twice++
    }
  }
}
check('no combination starts again twice', twice === 0, twice)

// The real launcher, with a fake Electron that prints how it was called (and with STAY=1 keeps running
// under its own name, like the app does).
if (process.platform !== 'win32') {
  const root = join(fileURLToPath(import.meta.url), '..', '..')
  const tmp = mkdtempSync(join(tmpdir(), 'ghost-ozone-'))
  try {
    const app = join(tmp, 'app')
    const electron = join(app, 'node_modules', 'electron', 'dist')
    for (const d of [join(app, 'bin'), electron, join(app, 'out', 'main'), join(tmp, 'run')]) mkdirSync(d, { recursive: true })
    cpSync(join(root, 'bin', 'ghost-prime'), join(app, 'bin', 'ghost-prime'))
    writeFileSync(join(electron, 'electron'), '#!/bin/bash\necho "ARGS $* / GHOST_OZONE=$GHOST_OZONE"\n[ -z "$STAY" ] || exec -a "$0 $*" sleep 20\n', { mode: 0o755 })
    writeFileSync(join(app, 'out', 'main', 'index.js'), '')
    writeFileSync(join(tmp, 'run', 'wayland-0'), '')
    const launch = (dotenv, env, args = ['-f']) => {
      writeFileSync(join(app, '.env'), dotenv)
      const r = spawnSync('bash', [join(app, 'bin', 'ghost-prime'), ...args], { env: { PATH: process.env.PATH, HOME: tmp, TMPDIR: tmp, ...env }, encoding: 'utf8' })
      return (r.stdout + r.stderr).trim()
    }
    const wayland = { XDG_RUNTIME_DIR: join(tmp, 'run') }
    for (const [what, dotenv, env, args, want] of [
      ['x11 by default', '', { ...X, ...wayland }, undefined, 'ARGS . --ozone-platform=x11 / GHOST_OZONE=x11'],
      ['GHOST_OZONE=wayland from .env', 'export GHOST_OZONE="wayland" # crisp\r\n', { ...X, ...wayland }, undefined, 'ARGS . --ozone-platform=wayland / GHOST_OZONE=wayland'],
      ['wayland without a server: no flag, the app decides', 'GHOST_OZONE=wayland\n', X, undefined, 'ARGS . / GHOST_OZONE=wayland'],
      ['auto: no flag', 'GHOST_OZONE=auto\n', { ...X, ...wayland }, undefined, 'ARGS . / GHOST_OZONE=auto'],
      ['x11 without a server: no flag, the app decides', '', wayland, undefined, 'ARGS . / GHOST_OZONE=x11'],
      ['the shell beats .env', 'GHOST_OZONE=wayland\n', { ...X, ...wayland, GHOST_OZONE: 'x11' }, undefined, 'ARGS . --ozone-platform=x11 / GHOST_OZONE=x11'],
      ['own arguments come last, so they win', '', X, ['-f', '--ozone-platform=wayland'], 'ARGS . --ozone-platform=x11 --ozone-platform=wayland / GHOST_OZONE=x11']
    ]) {
      const out = launch(dotenv, env, args)
      check(`launcher, ${what}`, out === want, out)
    }
    const typo = launch('GHOST_OZONE=weyland\n', X)
    check('launcher, a typing mistake: x11 with a warning', /ignoring GHOST_OZONE='weyland'/.test(typo) && /ARGS \. --ozone-platform=x11 /.test(typo), typo)
    const started = launch('', X, [])
    const log = join(tmp, 'ghost-prime.log')
    for (let i = 0; i < 40 && !(existsSync(log) && readFileSync(log, 'utf8').includes('ARGS')); i++) await new Promise((r) => setTimeout(r, 50))
    check('launcher, started in the background: the same flag', /display: x11/.test(started) && readFileSync(log, 'utf8').includes('ARGS . --ozone-platform=x11 '), started)

    // Electron puts the flags before the dot when the app starts itself again.
    const again = spawn(join(electron, 'electron'), ['--ozone-platform=x11', '.'], { env: { PATH: process.env.PATH, STAY: '1' }, stdio: ['ignore', 'pipe', 'ignore'] })
    let running = ''
    // It takes its app's name a moment after it started; on a busy computer that moment is long.
    for (let i = 0; i < 50 && !running.includes(`is running (pid ${again.pid})`); i++) {
      if (i) await new Promise((r) => setTimeout(r, 100))
      running = launch('', X, ['status'])
    }
    check('launcher, status knows an app that started itself again', running.includes(`is running (pid ${again.pid})`), running)
    again.kill()
    await once(again, 'exit')
    check('launcher, status after it closed', /not running/.test(launch('', X, ['status'])))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

console.log(`${fail ? 'FAILED' : 'OK'} — ozone: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
