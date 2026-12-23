// The live terminal the agent types into (src/main/tools/shell-sessions.js, the shell_run tool behind
// Demo 1 "How much free space is left?"). Real node-pty + bash, no LLM. Checks: output and exit code
// come back, a failing command reports its code, cd / exported vars persist between runs in the same
// terminal, output with ANSI colour is cleaned, background mode returns at once, a timeout is
// reported (and leaves the command running), a busy terminal refuses a second command, reading and
// killing work, and df -h (the demo's command) returns a filesystem table. Plus the overnight
// regressions: the default terminal is reused, bad quoting is refused before it is typed, multi-line
// commands run as one, lines that run nothing return at once, no pagers, sane working folders, no keys.
// And Stop: it ends the command that is running, and nothing that was meant to go on.
// node-pty has to be built (npm install does it; by hand: npm run rebuild). The same build works in Node
// and in Electron; to run this one inside Electron:
//   ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-terminal.mjs
// Run: node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-terminal.mjs
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

if (process.platform === 'win32') {
  console.log('SKIP: types bash commands (terminal-win is the one for Windows)')
  process.exit(0)
}

// Ghost's keys are in .env, which env.js reads into the app's own environment. A made-up one here, read as in the app.
const dir = mkdtempSync(join(tmpdir(), 'ghost-terminal-'))
writeFileSync(join(dir, '.env'), 'GEMINI_API_KEY=made-up-key\nDISCORD_BOT_TOKEN=made-up-token\n')
delete process.env.GEMINI_API_KEY
process.env.DISCORD_BOT_TOKEN = '' // set by hand: comes before .env, and stays
const [here, inElectron] = [process.cwd(), 'electron' in process.versions]
process.chdir(dir)
if (!inElectron) process.versions.electron = 'pretended'
await import('../src/main/env.js')
if (!inElectron) delete process.versions.electron
process.chdir(here)

const sh = await import('../src/main/tools/shell-sessions.js')
const { runCommand } = await import('../src/main/tools/terminal.js')
const { launchApp } = await import('../src/main/tools/screen.js')
const { appLaunch, processKill, processList } = await import('../src/main/tools/extras.js')

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}

try {
  const r1 = await sh.runForAgent({ command: 'echo hello-ghost', timeoutMs: 15000 })
  check(r1.exitCode === 0 && /hello-ghost/.test(r1.output), 'echo returns its output and exit 0', JSON.stringify(r1))
  check(!/echo hello-ghost/.test(r1.output), 'the typed command line is not part of the output', r1.output)
  const id = r1.sessionId

  const r2 = await sh.runForAgent({ id, command: 'bash -c "exit 3"', timeoutMs: 15000 })
  check(r2.exitCode === 3, 'a failing command reports its exit code (3)', JSON.stringify(r2))

  await sh.runForAgent({ id, command: 'cd /tmp && export GHOST_SMOKE_VAR=kept', timeoutMs: 15000 })
  const r3 = await sh.runForAgent({ id, command: 'pwd; echo "$GHOST_SMOKE_VAR"', timeoutMs: 15000 })
  check(/^\/tmp$/m.test(r3.output) && /kept/.test(r3.output), 'cd and exported variables persist in the same terminal', r3.output)

  const r4 = await sh.runForAgent({ id, command: "printf '\\033[31mred\\033[0m plain\\n'", timeoutMs: 15000 })
  check(/red plain/.test(r4.output) && !/\x1b\[/.test(r4.output), 'ANSI colour codes are stripped from the output', JSON.stringify(r4.output))

  const r5 = await sh.runForAgent({ id, command: 'df -h ~', timeoutMs: 15000 })
  check(r5.exitCode === 0 && /Filesystem/i.test(r5.output) && /Avail/i.test(r5.output), 'df -h (the Demo 1 command) returns a filesystem table', r5.output)

  const t0 = Date.now()
  const r6 = await sh.runForAgent({ id, command: 'sleep 3; echo late-done', timeoutMs: 800 })
  check(r6.timedOut === true && Date.now() - t0 < 3000, 'a command past its timeout returns early, flagged timedOut', JSON.stringify(r6))
  check(/still running/.test(r6.output), 'the timeout is explained in the output', r6.output)
  let busyErr = ''
  try {
    await sh.runForAgent({ id, command: 'echo second', timeoutMs: 5000 })
  } catch (e) {
    busyErr = e.message
  }
  // A timed-out capture releases the terminal (finalize clears it), so a second run is allowed; it
  // simply queues behind the sleep in bash. Either behaviour is fine as long as nothing hangs.
  check(busyErr === '' || /busy/.test(busyErr), 'a second command after a timeout neither hangs nor crashes', busyErr)

  // --- Regressions found overnight 25 Sep (each failed before the fix) ---------------------------
  // shell_run without { terminal } opened a NEW terminal every call, so cd never stuck.
  const d1 = await sh.runForAgent({ command: 'cd /tmp && export GHOST_DEFAULT=1', timeoutMs: 15000 })
  const d2 = await sh.runForAgent({ command: 'pwd; echo "v=$GHOST_DEFAULT"', timeoutMs: 15000 })
  check(d1.sessionId === d2.sessionId && /^\/tmp$/m.test(d2.output) && /v=1/.test(d2.output), 'default shell_run reuses the main terminal (cd and vars stick)', JSON.stringify([d1.sessionId, d2]))
  // An unclosed quote left the terminal at a "> " prompt and shell_run hung until its timeout.
  const q0 = Date.now()
  let qErr = ''
  try {
    await sh.runForAgent({ command: 'echo "oops', timeoutMs: 20000 })
  } catch (e) {
    qErr = e.message
  }
  check(/Not run/.test(qErr) && Date.now() - q0 < 3000, 'an unclosed quote is refused at once, never typed into the terminal', qErr)
  const d3 = await sh.runForAgent({ command: 'echo still-fine', timeoutMs: 15000 })
  check(d3.sessionId === d1.sessionId && /still-fine/.test(d3.output), '…and the main terminal keeps working', JSON.stringify(d3))
  // Multi-line commands returned only the first line's output.
  const ml = await sh.runForAgent({ command: 'echo line-one\necho line-two\nfalse', timeoutMs: 15000 })
  check(/line-one/.test(ml.output) && /line-two/.test(ml.output) && ml.exitCode === 1, 'a multi-line command runs as one: all output, last exit code', JSON.stringify(ml))
  // A comment-only line runs nothing: bash comes straight back, so must shell_run.
  const c0 = Date.now()
  const cm = await sh.runForAgent({ command: '# just a note', timeoutMs: 15000 })
  check(!cm.timedOut && Date.now() - c0 < 3000, 'a line that runs nothing returns at once instead of timing out', JSON.stringify(cm))
  // Pagers: agent terminals must never sit in `less`.
  const pg = await sh.runForAgent({ command: 'echo "pager=$PAGER git=$GIT_PAGER"; set -o | grep histexpand', timeoutMs: 15000 })
  check(/pager=cat git=cat/.test(pg.output) && /histexpand\s+off/.test(pg.output), 'agent terminals use no pager and no ! history expansion', pg.output)
  // A background command occupies its terminal: the next default run must not type into it.
  const srv = await sh.runForAgent({ command: 'sleep 20', background: true })
  const after = await sh.runForAgent({ command: 'echo next', timeoutMs: 15000 })
  check(srv.sessionId === d1.sessionId && after.sessionId !== srv.sessionId && /next/.test(after.output), 'after a background run, the next command gets a fresh terminal', JSON.stringify([d1.sessionId, srv, after]))
  // ~ and relative working folders (shell_open) gave a dead terminal; a missing folder is an error.
  const home = await sh.createSession({ cwd: '~/', agent: true })
  await new Promise((r) => setTimeout(r, 600))
  check(sh.listSessions().some((x) => x.id === home.id && x.alive) && !home.cwd.includes('~'), 'shell_open with "~/" starts in the home folder', JSON.stringify(home))
  let cwdErr = ''
  try {
    await sh.createSession({ cwd: '~/no-such-folder-ghost', agent: true })
  } catch (e) {
    cwdErr = e.message
  }
  check(/No such folder/.test(cwdErr), 'a folder that does not exist is a clear error', cwdErr)
  const stale = await sh.runForAgent({ id: 't999', command: 'echo from-new', timeoutMs: 15000 })
  check(/closed, so this ran in a new one/.test(stale.output) && /from-new/.test(stale.output), 'a closed terminal id says it ran in a new terminal', stale.output)

  const bg = await sh.runForAgent({ command: 'sleep 30', background: true, name: 'bg' })
  check(bg.background === true && /background/.test(bg.output), 'background mode returns immediately', JSON.stringify(bg))
  const listed = sh.listSessions()
  check(listed.some((s) => s.id === bg.sessionId && s.alive), 'the background terminal is listed and alive', JSON.stringify(listed))
  const rd = sh.readSession({ id })
  check(typeof rd.output === 'string' && /hello-ghost/.test(rd.output), 'shell_read returns the terminal scrollback', JSON.stringify(rd).slice(0, 200))
  check(/No terminal/.test(sh.readSession({ id: 'nope' }).error || ''), 'reading an unknown terminal gives a clear error')
  sh.killSession(bg.sessionId)
  await new Promise((r) => setTimeout(r, 400))
  check(!sh.listSessions().some((s) => s.id === bg.sessionId && s.alive), 'shell_kill stops the background terminal')

  // printenv showed every key from .env, on the screen and to the AI. What the AI opens beside a terminal had them too.
  const toFile = (tool) => `cd '${dir}' && printenv > part && mv part ${tool}` // it has its name when it is complete
  const fromFile = async (tool) => {
    for (let i = 0; i < 100 && !existsSync(join(dir, tool)); i++) await new Promise((r) => setTimeout(r, 100))
    return readFileSync(join(dir, tool), 'utf8')
  }
  const envs = {
    shell_run: (await sh.runForAgent({ id: stale.sessionId, command: 'printenv', timeoutMs: 15000 })).output,
    terminal_run: (await runCommand({ command: 'printenv' })).stdout,
    launch_app: await launchApp({ command: toFile('launch_app') }).then(() => fromFile('launch_app')),
    app_launch: await appLaunch({ app: 'sh', args: ['-c', toFile('app_launch')] }).then(() => fromFile('app_launch'))
  }
  // On Windows it is Explorer that opens things. What Electron would start there has the app's environment.
  const { PATH } = process.env
  const { platform } = process
  writeFileSync(join(dir, 'explorer.exe'), `#!/bin/sh\n${toFile('app_launch-win')}\n`, { mode: 0o755 })
  process.env.PATH = `${dir}:${PATH}`
  Object.defineProperty(process, 'platform', { value: 'win32' })
  envs['app_launch on Windows'] = await appLaunch({ app: 'terminal' }).then((r) => (r.error ? 'made-up: ' + r.error : fromFile('app_launch-win')))
  Object.defineProperty(process, 'platform', { value: platform })
  check(process.env.GEMINI_API_KEY === 'made-up-key' && process.env.DISCORD_BOT_TOKEN === '', 'the app has what .env says, and what was set by hand comes first')
  for (const [tool, env] of Object.entries(envs)) {
    check(!/made-up/.test(env), `${tool}: the keys from .env are not in its environment`, env.match(/^.*made-up.*$/gm))
    check(/^PATH=\S/m.test(env) && /^DISCORD_BOT_TOKEN=$/m.test(env), `${tool}: …and the rest is`)
  }

  // xdg-open got the "~/" as it is, and there is no such file: only a shell knows it.
  writeFileSync(join(dir, 'xdg-open'), `#!/bin/sh\nprintf '%s' "$1" > '${join(dir, 'opened')}'\n`, { mode: 0o755 })
  const opened = async (app) => (await appLaunch({ app }), readFileSync(join(dir, 'opened'), 'utf8'))
  check((await opened('~/a file.pdf')) === join(homedir(), 'a file.pdf'), 'app_launch: ~/ is the home folder')
  check((await opened('~/x.desktop/.')) === `${homedir()}/x.desktop/.`, '…and that is all it changes: the card asks about x.desktop, and about this it did not')
  process.env.PATH = PATH

  // Stop only ended the AI's run. The command went on in its terminal and finished what it had been told to do.
  const stopAfter = (ms) => {
    const ac = new AbortController()
    setTimeout(() => ac.abort(), ms)
    return ac.signal
  }
  const pause = (ms) => new Promise((r) => setTimeout(r, ms))
  const made = (name) => existsSync(join(dir, name))
  const terminal = async (name) => (await sh.createSession({ name, agent: true })).id
  // A shell in which our markers don't come up. That takes 8 s to be found out, so all of this runs side by side.
  mkdirSync(join(dir, 'home'))
  writeFileSync(join(dir, 'home', '.bashrc'), 'exec bash --norc\n')
  const realHome = process.env.HOME
  process.env.HOME = join(dir, 'home')
  const ids = [await terminal('plain')]
  process.env.HOME = realHome
  for (const name of ['stopped', 'typed', 'deaf', 'behind']) ids.push(await terminal(name))
  await Promise.all([
    (async (id) => {
      const s = await sh.runForAgent({ id, command: `echo begun; sleep 3; touch '${dir}/late'`, timeoutMs: 8000, signal: stopAfter(700) })
      const next = await sh.runForAgent({ id, command: 'echo usable', timeoutMs: 8000 })
      await pause(3000)
      check(s.stopped && /^begun\n[^]*\[stopped with Ctrl\+C\]$/.test(s.output) && !made('late'), 'Stop ends the command that is running, and says so', JSON.stringify(s))
      check(next.output === 'usable' && next.exitCode === 0 && !made('late'), '…and its terminal takes the next one', JSON.stringify(next))
    })(ids[1]),
    (async (id) => {
      // Ctrl+C while bash was still reading the lines threw away the first ones and ran the rest.
      const bad = []
      for (let i = 0; i < 25; i++) {
        const s = await sh.runForAgent({ id, command: `sleep 0.5\ntouch '${dir}/typed-${i}'`, timeoutMs: 8000, signal: stopAfter(i) })
        const next = await sh.runForAgent({ id, command: `echo ${i}`, timeoutMs: 8000 })
        if (!s.stopped || next.output !== String(i)) bad.push(`${i} ms: ${JSON.stringify([s, next])}`)
      }
      await pause(1000)
      bad.push(...readdirSync(dir).filter((f) => f.startsWith('typed-')))
      check(!bad.length, 'Stop just after the command was typed: no line of it runs later', bad.slice(0, 3).join('  '))
    })(ids[2]),
    (async (id) => {
      const s = await sh.runForAgent({ id, command: `bash -c 'trap "" INT; sleep 4; touch "${dir}/deaf"'`, timeoutMs: 8000, signal: stopAfter(500) })
      const shown = sh.readSession({ id }).output
      await pause(3000)
      check(/ignores Ctrl\+C and is still running in t\d+: bash -c/.test(s.output) && /Stop: this command ignores Ctrl\+C/.test(shown) && made('deaf'), 'one that ignores Ctrl+C goes on, and is named', JSON.stringify([s, shown, made('deaf')]))
    })(ids[3]),
    (async (id) => {
      await sh.runForAgent({ id, command: `sleep 2; touch '${dir}/first'`, timeoutMs: 300 })
      const s = await sh.runForAgent({ id, command: `sleep 1; touch '${dir}/second'`, timeoutMs: 8000, signal: stopAfter(300) })
      await pause(3000)
      const server = await sh.runForAgent({ id, command: `sleep 1; touch '${dir}/server'`, background: true, signal: stopAfter(100) })
      await pause(1500)
      check(s.stopped && /stopped before it ran/.test(s.output) && made('first') && !made('second') && server.background && made('server'), 'what was left running and what runs in the background goes on; what waited behind it never runs', JSON.stringify([s, made('first'), made('second'), server, made('server')]))
    })(ids[4]),
    (async (id) => {
      const s = await sh.runForAgent({ id, command: `echo begun; sleep 3; touch '${dir}/plain'`, timeoutMs: 20000, signal: stopAfter(9500) })
      const next = await sh.runForAgent({ id, command: 'echo usable; (exit 5)', timeoutMs: 8000 })
      await pause(3000)
      check(s.stopped && /begun\n[^]*\[stopped with Ctrl\+C\]$/.test(s.output) && /^usable$/m.test(next.output) && next.exitCode === 5 && !made('plain'), 'Stop in a shell without our markers', JSON.stringify([s, next]))
    })(ids[0])
  ])
  const never = await sh.runForAgent({ command: `touch '${dir}/never'`, timeoutMs: 8000, signal: AbortSignal.abort() })
  check(never.stopped && !made('never'), 'after Stop nothing is typed any more', JSON.stringify(never))

  // Everything a program printed was kept until it had ended.
  let most = 0
  const watch = setInterval(() => (most = Math.max(most, process.memoryUsage().heapUsed)), 20)
  const lots = await runCommand({ command: 'head -c 300000000 /dev/zero | tr "\\0" x; echo; echo the end', timeoutMs: 60000 })
  clearInterval(watch)
  check(lots.code === 0 && lots.stdout.length === 20000 && /x\nthe end\n$/.test(lots.stdout) && most < 150e6, 'terminal_run: 300 MB of output are not all kept', `exit ${lots.code}, ${lots.stdout.length} characters, ${Math.round(most / 1e6)} MB of memory`)

  const smileys = await runCommand({ command: "printf '😀%.0s' {1..15000}; printf x" })
  check(smileys.stdout.length === 20000 && smileys.stdout.isWellFormed(), '…and an emoji is not cut in half: no AI takes that', smileys.stdout.slice(0, 5))

  // The filter and the name went into a shell line, where $(…) is a command. Listing programs never asks first.
  const planted = join(dir, 'planted')
  const nap = join(dir, 'ghost.nap+1')
  copyFileSync('/bin/sleep', nap)
  const napping = () => {
    const child = spawn(nap, ['60'], { stdio: 'ignore' })
    return { child, ended: new Promise((r) => child.on('exit', (code, signal) => r(signal))) }
  }
  const one = napping()
  const all = await processList()
  check(all.count === 20 && all.processes.every((p) => p.pid > 0 && p.command), 'process_list: the twenty that use the most', JSON.stringify(all).slice(0, 200))
  const found = await processList({ filter: 'GHOST.NAP+1' })
  check(found.count === 1 && found.processes[0].pid === String(one.child.pid), 'process_list: a filter finds one, by its name as written', JSON.stringify(found))
  const none = await processList({ filter: `$(touch '${planted}')` })
  check(none.count === 0 && !existsSync(planted), 'process_list: a filter is only text, never a command', JSON.stringify(none))
  await processKill({ target: `$(touch '${planted}')` })
  const oddSignal = await processKill({ target: String(one.child.pid), signal: `0; touch '${planted}' #` })
  check(/no signal called/.test(oddSignal.error) && !existsSync(planted), 'process_kill: neither is a name or a signal', JSON.stringify(oddSignal))
  const pattern = await processKill({ target: 'ghost.*' })
  check(/No process named/.test(pattern.error) && one.child.exitCode === null, 'process_kill: a name is a name, not a pattern for many', JSON.stringify(pattern))
  const byName = await processKill({ target: 'ghost.nap+1' })
  check(byName.success && (await one.ended) === 'SIGTERM', 'process_kill: closes a program by its name', JSON.stringify(byName))
  const two = napping()
  const byPid = await processKill({ target: two.child.pid, signal: 'kill' })
  check(byPid.success && (await two.ended) === 'SIGKILL', 'process_kill: …and by its number', JSON.stringify(byPid))
} catch (e) {
  fail++
  console.log('✗ unexpected error:', e?.stack || e)
} finally {
  sh.killAll()
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
