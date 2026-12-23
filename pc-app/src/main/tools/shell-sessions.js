import { homedir, tmpdir, userInfo } from 'node:os'
import { writeFileSync, mkdirSync, lstatSync, statSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { app, BrowserWindow } from 'electron'
import { childEnv } from '../env.js'

// node-pty is a native module, compiled at install time on Linux. Load it lazily + defensively: a
// missing or wrong binary (no compiler, or node_modules copied from another system) must never crash
// the whole app at import time — terminals just report "backend unavailable" until it is built
// (`npm run rebuild`).
let pty = null
let ptyTried = false
let ptyError = null
async function loadPty() {
  if (ptyTried) return pty
  ptyTried = true
  try {
    const m = await import('node-pty')
    pty = m?.default?.spawn ? m.default : m
  } catch (e) {
    ptyError = e
    pty = null
  }
  return pty
}

const MAX_SCROLLBACK = 200_000 // bytes of raw output kept per session, for UI re-attach / agent reads
const AGENT_TIMEOUT_DEFAULT = 120_000
// What the agent gets of a command that prints a lot: its start and its end. More is of no use to it, and keeping
// everything filled the memory.
const OUTPUT_START = 10_000
const OUTPUT_END = 40_000
const STOP_WAIT = 2000 // how long a command may take to end on Ctrl+C. After 3 s the run is over (provider.js).

const sessions = new Map() // id -> session
let counter = 0
let mainAgentId = null // the terminal shell_run uses when no { terminal } is given (so cd / env persist)

// Agent terminals never open a pager (git log / man / journalctl would sit in `less` and shell_run
// would wait out its whole timeout), and turn off ! history expansion (see the rc file).
const IS_WIN = process.platform === 'win32'

const AGENT_ENV = { PAGER: 'cat', GIT_PAGER: 'cat', MANPAGER: 'cat', SYSTEMD_PAGER: 'cat', LESS: '-FRX', GHOST_AGENT_TERMINAL: '1' }

// "~", "~/x" and relative paths mean the home folder, like everywhere else the agent names a path.
// A folder that doesn't exist is an error, not a terminal that dies on spawn.
function resolveCwd(cwd) {
  const raw = String(cwd ?? '').trim()
  if (!raw || raw === '~') return homedir()
  // Windows paths may say ~\Documents as well as ~/Documents.
  const p = raw.startsWith('~/') || (IS_WIN && raw.startsWith('~\\')) ? join(homedir(), raw.slice(2)) : resolve(homedir(), raw)
  let ok = false
  try {
    ok = statSync(p).isDirectory()
  } catch {}
  if (!ok) throw new Error(`No such folder: ${raw}`)
  return p
}

// bash -n parses without running: an unclosed quote or a syntax error would otherwise leave the
// live terminal waiting at a "> " continuation prompt and shell_run hanging until its timeout.
// On Windows PowerShell's own parser does the same job; the line goes in through the environment so
// no quoting can break the check itself.
function syntaxProblem(line) {
  if (IS_WIN) return psSyntaxProblem(line)
  try {
    const r = spawnSync('bash', ['-O', 'extglob', '-n', '-c', line], { encoding: 'utf8', timeout: 3000 })
    if (r.error || r.status === 0 || r.status == null) return ''
    return (r.stderr || 'syntax error').trim().split('\n').slice(-2).join(' ').replace(/^bash: (?:-c: )?(?:line \d+: )?/, '')
  } catch {
    return ''
  }
}

function psSyntaxProblem(line) {
  const check =
    '$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput($env:GHOST_SYNTAX_LINE, [ref]$null, [ref]$e); ' +
    'if ($e) { $e[0].Message }'
  try {
    const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', check], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      env: { ...process.env, GHOST_SYNTAX_LINE: line }
    })
    return r.error ? '' : (r.stdout || '').trim()
  } catch {
    return ''
  }
}

// Several lines typed into an interactive shell run as separate commands, and only the first one's
// output was captured. A { … } group runs them as ONE command in the same shell (cd still sticks).
// PowerShell would take { … } as a script block literal and print it, so there the lines go in as
// one base64 line that is dot-sourced (current scope, so cd still sticks).
function asOneCommand(command) {
  const cmd = String(command ?? '').replace(/\s+$/, '')
  if (!cmd.includes('\n')) return cmd
  if (!IS_WIN) return `{ ${cmd}\n}`
  const b64 = Buffer.from(cmd, 'utf8').toString('base64')
  return `. ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))))`
}

// Shell integration: bash emits OSC-133 semantic markers itself (invisible in the terminal) so we can
// tell where a command's output begins (C) and ends (D;<exit>) WITHOUT typing any marker commands
// that would echo into the user's view. We point bash at this rc file, which also sources the user's
// normal profile/bashrc so their prompt and aliases are intact.
//
// The file is sourced by every terminal, so it lives in a per-user private dir (userData, or a
// uid-scoped tmpdir fallback) with 0600 perms. The fallback path is predictable, so ensureRc()
// verifies the dir is a plain directory we own (no symlink, not group/other writable) and creates
// the file with O_EXCL, so a pre-planted dir or symlink can never redirect what bash sources.
let rcPath = null
function rcDir() {
  try {
    const d = app?.getPath?.('userData')
    if (d) return { dir: d, fallback: false }
  } catch {}
  let uid = 'u'
  try {
    uid = String(userInfo().uid ?? process.getuid?.() ?? 'u')
  } catch {}
  return { dir: join(tmpdir(), `ghost-prime-${uid}`), fallback: true }
}

// The tmpdir fallback lives at a predictable path in a shared directory, so mkdirSync({recursive})
// succeeding is not enough: another local user could have pre-created it (or planted a symlink)
// before we got there. Refuse anything that isn't a plain directory we own with no group/other
// write bit. userData is under the user's own config dir, so it only needs to be a directory.
function assertSafeDir(dir, fallback) {
  const st = lstatSync(dir)
  if (!fallback) {
    if (!(st.isDirectory() || (st.isSymbolicLink() && statSync(dir).isDirectory()))) throw new Error(`rc dir is not a directory: ${dir}`)
    return
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`unsafe rc dir (not a plain directory): ${dir}`)
  const uid = process.getuid?.()
  if (uid !== undefined && st.uid !== undefined && st.uid !== uid) throw new Error(`unsafe rc dir (owned by uid ${st.uid}, not ${uid}): ${dir}`)
  if (uid !== undefined && (st.mode & 0o022) !== 0) throw new Error(`unsafe rc dir (group/other writable): ${dir}`)
}
export function ensureRc() {
  if (rcPath) return rcPath
  const body = [
    '# Ghost-Prime shell integration (OSC 133 semantic prompts)',
    'if [ -r /etc/profile ]; then . /etc/profile; fi',
    'if [ -r "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi',
    '# Agent terminals: no ! history expansion, so text like "echo Done!" runs as written.',
    'if [ -n "${GHOST_AGENT_TERMINAL:-}" ]; then set +H; fi',
    "__ghost_done() { local e=$?; printf '\\033]133;D;%s\\007' \"$e\"; }",
    'case "${PROMPT_COMMAND:-}" in',
    '  *__ghost_done*) ;;',
    '  *) PROMPT_COMMAND="__ghost_done${PROMPT_COMMAND:+; $PROMPT_COMMAND}" ;;',
    'esac',
    "PS0='\\e]133;C\\a'",
    // No marker of its own here: the first one has to be the first prompt's. A command typed before that prompt would
    // take the prompt's end marker for its own, and come back empty.
    ''
  ].join('\n')
  const { dir, fallback } = rcDir()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  assertSafeDir(dir, fallback)
  const p = join(dir, 'shell-init.bash')
  // Remove whatever is there (a stale copy, or a planted symlink — rmSync unlinks the link itself,
  // never its target) and create fresh with O_EXCL: 'wx' cannot follow a symlink, so the content
  // always lands in a brand-new 0600 file we own. writeFileSync's mode applies at creation, and
  // we always create, so no follow-up chmod (which would follow symlinks) is needed.
  rmSync(p, { force: true })
  writeFileSync(p, body, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  rcPath = p
  return rcPath
}

// The same integration for PowerShell on Windows: the prompt function emits D;<exit> then A, and the
// Enter key emits C once the line is accepted, the way Windows Terminal's own shell integration does
// it. ConPTY passes these OSC sequences through untouched. $? is false for a failed cmdlet and
// $LASTEXITCODE holds a native program's code, so the exit reported is 0, that code, or 1. Loaded
// after the user's profile, so their aliases stay and only the prompt is replaced.
let psRcPath = null
export function ensurePsRc() {
  if (psRcPath) return psRcPath
  const body = [
    '# Ghost-Prime shell integration (OSC 133 semantic prompts)',
    'function global:prompt {',
    '  $ok = $?',
    '  $c = if ($ok) { 0 } elseif ($global:LASTEXITCODE) { $global:LASTEXITCODE } else { 1 }',
    '  $global:LASTEXITCODE = 0',
    '  $e = [char]27; $b = [char]7',
    '  "$e]133;D;$c$b$e]133;A$b" + "PS $($executionContext.SessionState.Path.CurrentLocation)> "',
    '}',
    '# Agent terminals: no progress bars (Invoke-WebRequest redraws one per chunk into the capture).',
    "if ($env:GHOST_AGENT_TERMINAL) { $global:ProgressPreference = 'SilentlyContinue' }",
    'if (Get-Module PSReadLine) {',
    '  Set-PSReadLineKeyHandler -Chord Enter -ScriptBlock {',
    '    [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine()',
    '    [Console]::Write("$([char]27)]133;C$([char]7)")',
    '  }',
    '}',
    ''
  ].join('\r\n')
  const { dir, fallback } = rcDir()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  assertSafeDir(dir, fallback)
  const p = join(dir, 'shell-init.ps1')
  rmSync(p, { force: true })
  writeFileSync(p, body, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  psRcPath = p
  return psRcPath
}

// ---- ANSI / control-sequence stripping (only for the text handed to the AGENT; the UI keeps raw) --
function stripAnsi(s) {
  return String(s)
    // An escape character ends these two, whatever comes after it. Looking further for the proper end took minutes in a
    // binary file, which is full of starts that have none.
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '') // OSC (titles, the 133 markers themselves)
    .replace(/\x1b[P^_X][^\x1b]*\x1b\\/g, '') // DCS / PM / APC / SOS
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '') // CSI (colors, cursor moves, bracketed paste)
    .replace(/\x1b[=>NOc]/g, '') // single-char escapes
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '') // stray control chars (keep \t \n \r)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
}

// ---- broadcast to the renderer -------------------------------------------------------------------
function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, payload)
  }
}

function snapshot() {
  return [...sessions.values()].map((s) => ({
    id: s.id,
    name: s.name,
    cwd: s.cwd,
    alive: s.alive,
    agent: s.agent,
    busy: !!s.capture,
    lastExit: s.lastExit,
    createdAt: s.createdAt
  }))
}
const emitSessions = () => broadcast('shell:sessions', snapshot())

// Every live chunk carries the session's sequence number AFTER appending it to the scrollback, so
// `getScrollback().seq` names exactly the last chunk the text already contains; the renderer writes
// only chunks with a higher seq after replaying history (no duplicated output on attach mid-stream).
function emitData(session, data) {
  session.scrollback += data
  // Cut only when it has grown to twice its size: every cut copies all of it, and a busy program sends thousands of pieces.
  if (session.scrollback.length > 2 * MAX_SCROLLBACK) session.scrollback = session.scrollback.slice(-MAX_SCROLLBACK)
  session.seq += 1
  broadcast('shell:data', { id: session.id, data, seq: session.seq })
}

// A line of our own in the terminal, dim, so that nobody takes it for output.
const say = (session, text) => emitData(session, `\r\n\x1b[2m[${text}]\x1b[0m\r\n`)

// ---- lifecycle -----------------------------------------------------------------------------------
export async function createSession({ name, cwd, cols = 80, rows = 24, agent = false } = {}) {
  const p = await loadPty()
  if (!p) throw new Error(`Terminal backend unavailable: ${ptyError?.message || 'node-pty failed to load'}`)

  const startCwd = resolveCwd(cwd)
  const n = ++counter
  // Bypass applies to this one process only: the default Restricted policy would refuse the init file.
  // GHOST_WIN_SHELL=pwsh picks PowerShell 7 when it is installed; Windows PowerShell 5.1 ships with
  // every Windows, so it is the default.
  const shellBin = IS_WIN ? process.env.GHOST_WIN_SHELL || 'powershell.exe' : 'bash'
  const shellArgs = IS_WIN
    ? ['-NoLogo', '-ExecutionPolicy', 'Bypass', '-NoExit', '-Command', `. '${ensurePsRc().replace(/'/g, "''")}'`]
    : ['--init-file', ensureRc()]
  const shell = p.spawn(shellBin, shellArgs, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: startCwd,
    env: { ...childEnv(), TERM: 'xterm-256color', GHOST_TERMINAL: '1', ...(agent ? AGENT_ENV : {}) }
  })

  const session = {
    id: `t${n}`,
    name: name || `Terminal ${n}`,
    cwd: startCwd,
    pty: shell,
    alive: true,
    agent: !!agent,
    createdAt: Date.now(),
    scrollback: '',
    seq: 0, // increments per shell:data chunk so a re-attaching UI can drop chunks its scrollback already holds
    capture: null,
    fg: false, // a command is running in the foreground (OSC-133 C seen, no D yet) — e.g. a background server
    oscTail: '', // end of the previous chunk, so a marker split across two chunks is still seen
    osc: null, // null = unknown, true = OSC-133 integration live, false = fell back to printf markers
    lastExit: null // exit code once the shell process dies (so shell_list surfaces deaths)
  }

  shell.onData((data) => {
    // Integration is live the moment we see any OSC-133 marker (emitted on the first prompt). Look at
    // this chunk (plus the tail of the last one), not the scrollback's last 64 bytes: a long coloured
    // prompt printed after the marker used to push it out of view, costing an 8 s wait.
    const seen = session.oscTail + data
    session.oscTail = data.slice(-16)
    if (seen.includes('\x1b]133;')) {
      if (session.osc === null) session.osc = true
      const marks = [...seen.matchAll(/\x1b\]133;([ACD])/g)]
      if (marks.length) session.fg = marks[marks.length - 1][1] === 'C' // C = running, A/D = at the prompt
    }
    emitData(session, data)
    if (session.capture) session.capture.feed(data)
  })
  shell.onExit(({ exitCode }) => {
    session.alive = false
    session.lastExit = exitCode
    say(session, `process exited: ${exitCode}`)
    if (session.capture) session.capture.onExit(exitCode)
    emitSessions()
  })

  sessions.set(session.id, session)
  emitSessions()
  return { id: session.id, name: session.name, cwd: session.cwd }
}

export function writeToSession(id, data) {
  const s = sessions.get(id)
  if (s?.alive) s.pty.write(data)
}

export function resizeSession(id, cols, rows) {
  const s = sessions.get(id)
  if (s?.alive && cols > 0 && rows > 0) {
    try {
      s.pty.resize(cols, rows)
    } catch {}
  }
}

export function killSession(id) {
  const s = sessions.get(id)
  if (!s) return false
  try {
    s.pty.kill()
  } catch {}
  s.alive = false
  sessions.delete(id)
  emitSessions()
  return true
}

export function listSessions() {
  return snapshot()
}

export function getScrollback(id) {
  const s = sessions.get(id)
  return { text: s?.scrollback.slice(-MAX_SCROLLBACK) || '', seq: s?.seq || 0 }
}

export function killAll() {
  for (const s of sessions.values()) {
    try {
      s.pty.kill()
    } catch {}
  }
  sessions.clear()
}

// Wait until the shell is live — detected by its first OSC-133 marker (set on session.osc by the
// onData handler). Nothing is typed, so nothing shows. Falls through on timeout (osc stays false → we
// use the printf-marker fallback for that session).
function waitReady(session, signal, timeoutMs = 8000) {
  return new Promise((resolve) => {
    if (session.osc) return resolve(true)
    const t0 = Date.now()
    const iv = setInterval(() => {
      if (session.osc || signal?.aborted) {
        clearInterval(iv)
        resolve(!!session.osc)
      } else if (!session.alive || Date.now() - t0 > timeoutMs) {
        clearInterval(iv)
        if (session.osc === null) session.osc = false
        resolve(!!session.osc)
      }
    }, 40)
  })
}

// ---- agent-facing run/read -----------------------------------------------------------------------
// `signal` is Stop: it ends the command, but not one that was started with `background`.
export async function runForAgent({ id, command, name, cwd, background = false, timeoutMs = AGENT_TIMEOUT_DEFAULT, signal }) {
  const line = asOneCommand(command)
  if (!line.trim()) throw new Error('shell_run needs a command.')
  const bad = syntaxProblem(line)
  if (bad) throw new Error(`Not run: ${IS_WIN ? 'PowerShell' : 'bash'} would reject this command line (${bad}). Fix the quoting or syntax and try again.`)

  let session = id ? sessions.get(id) : null
  let note = ''
  if (id && (!session || !session.alive)) note = `(terminal ${id} is closed, so this ran in a new one)\n`
  // No { terminal }: keep using the agent's main terminal, so cd / exported variables persist — unless
  // it is gone, capturing, or has a command running in the foreground (a server started earlier).
  if (!id) {
    const main = mainAgentId ? sessions.get(mainAgentId) : null
    if (main && main.alive && !main.capture && !main.fg) session = main
  }
  if (!session || !session.alive) {
    const created = await createSession({ name, cwd, agent: true })
    session = sessions.get(created.id)
    if (!id) mainAgentId = created.id
  }
  if (!session) throw new Error('Could not open a terminal session.')
  if (session.osc === null) await waitReady(session, signal) // learn the capture method before running
  if (signal?.aborted) return { sessionId: session.id, name: session.name, exitCode: null, stopped: true, output: '[stopped before it ran]' }

  if (background) {
    session.fg = true // it now owns the foreground until its OSC D marker arrives
    session.pty.write(line + '\r')
    emitSessions()
    return {
      sessionId: session.id,
      name: session.name,
      background: true,
      output:
        `Started in ${session.name} (${session.id}); it keeps running in the background. ` +
        `Use shell_read on ${session.id} to see its latest output, shell_list to see all terminals, ` +
        `or shell_kill to stop it.`
    }
  }

  if (session.capture) throw new Error(`${session.name} (${session.id}) is busy running another command.`)

  const r = await capture(session, line, { called: String(command).trim(), timeoutMs, signal })
  return note ? { ...r, output: note + r.output } : r
}

// Keeps the start and the end of what comes in, and counts what it leaves out between them.
function outputKeeper() {
  let start = ''
  let end = ''
  let left = 0
  const cut = () => {
    left += end.length - OUTPUT_END
    end = end.slice(-OUTPUT_END)
  }
  return {
    add(text) {
      const room = OUTPUT_START - start.length
      if (room > 0) start += text.slice(0, room)
      end += room > 0 ? text.slice(room) : text
      if (end.length > 2 * OUTPUT_END) cut()
    },
    clear() {
      start = end = ''
      left = 0
    },
    dropLine() {
      start = start.slice(start.indexOf('\n') + 1)
    },
    text(clean) {
      if (end.length > OUTPUT_END) cut()
      if (!left) return clean(start + end)
      return `${clean(start)}\n[… ${left.toLocaleString('en-US')} characters left out. To read them, send the output to a file …]\n${clean(end)}`
    }
  }
}

// Types a command and collects what it prints, up to the marker that says it is over.
//
// Bash's OSC-133 markers bracket the output: C = output starts (right after the echoed command line), D;<exit> = command
// finished. Both are invisible in the terminal, so the user sees only their command and its output, and we get a clean
// capture with the real exit code. Without the shell integration, printed markers with a token of ours are typed around it.
//
// Only the new piece is searched for markers, together with the last characters of the one before (a marker can be cut in
// two there). Searching everything again for every piece froze the whole app while a program printed a lot.
function capture(session, command, { called, timeoutMs, signal }) {
  const own = session.osc ? null : printedMarkers()
  const markers = own?.find || /\x1b\]133;(?:C|(D)(?:;(-?\d+))?)\x07/g // group 1: the end, group 2: its exit code
  return new Promise((resolve) => {
    const out = outputKeeper()
    let rest = '' // the last characters of the piece before
    // 'behind': an earlier command is still running here (it timed out, or was started in the background). ITS markers
    // come first and must not be taken for ours. Then ours is 'typed', and from its start marker on it is 'running'.
    let state = own || session.fg ? 'behind' : 'typed'
    let begun = 0
    let stopped = false
    let settled = false
    let timer = setTimeout(() => done(null, { timedOut: true }), timeoutMs)

    const answer = (code, { timedOut = false, exited = false, ignored = false } = {}) => {
      const text = out.text((t) => stripAnsi(own ? own.withoutTyped(t) : t)).replace(/^\s*\n/, '').trimEnd()
      let note = ''
      if (timedOut) note = `still running after ${Math.round(timeoutMs / 1000)}s — left running in ${session.id}; check it with shell_read`
      else if (ignored) note = `stopped, but it ignores Ctrl+C and is still running in ${session.id}: ${called.slice(0, 200)}`
      else if (stopped) note = state === 'running' ? 'stopped with Ctrl+C' : 'stopped before it ran'
      return {
        sessionId: session.id,
        name: session.name,
        exitCode: code,
        timedOut,
        exited,
        stopped,
        // Where the output was cut there can be half an emoji, which would make the whole request to the AI invalid.
        output: [text, note && `[${note}]`].filter(Boolean).join('\n\n').toWellFormed()
      }
    }

    function done(code, how = {}) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onStop)
      out.add(rest)
      session.capture = null
      emitSessions()
      resolve(answer(code, how))
    }

    const typeLater = (text, ms) => setTimeout(() => settled || session.pty.write(text), ms)
    // Only for a command that is running. While bash is still reading what was typed, Ctrl+C throws away the part it has
    // read, and the rest of the lines run as commands of their own.
    function interrupt() {
      if (own) {
        // Here nothing says when the command was read. And its end is typed again, because Ctrl+C throws that away too.
        typeLater('\x03', 300)
        typeLater(own.end + '\r', 450)
      } else {
        session.pty.write('\x03')
        if (Date.now() - begun < 100) typeLater('\x03', 100) // bash loses the first one while it is starting the program
      }
      clearTimeout(timer)
      timer = setTimeout(() => {
        session.fg = true // so that the next command goes to another terminal
        say(session, 'Stop: this command ignores Ctrl+C and goes on. Close this terminal to end it')
        done(null, { ignored: true })
      }, STOP_WAIT)
    }

    function onStop() {
      stopped = true
      if (state === 'running') return interrupt()
      // It is typed already, so it still starts, and is interrupted then (see feed). The answer doesn't wait for that:
      // behind an earlier command it can take long.
      clearTimeout(timer)
      timer = setTimeout(() => resolve(answer(null)), state === 'behind' ? 0 : STOP_WAIT)
    }

    session.capture = {
      feed(data) {
        const text = rest + data
        rest = ''
        let from = 0
        for (const m of text.matchAll(markers)) {
          out.add(text.slice(from, m.index))
          from = m.index + m[0].length
          const behind = state === 'behind' && !own
          if (!m[1]) {
            if (state === 'running' || behind) continue
            state = 'running'
            begun = Date.now()
            out.clear() // the echoed command line
            if (stopped) interrupt()
          } else if (behind) {
            state = 'typed'
            out.clear()
            if (stopped) timer = setTimeout(() => done(null), STOP_WAIT) // it may never start: the earlier one can have taken it as its input
          } else {
            // Back at the prompt without running anything (a comment-only line, input bash refused before running it):
            // finish with whatever bash printed after the echoed line, instead of waiting it out.
            if (state === 'typed') out.dropLine()
            return done(m[2] != null ? parseInt(m[2], 10) : null)
          }
        }
        const keep = Math.max(from, text.length - 40) // no marker is longer
        out.add(text.slice(from, keep))
        rest = text.slice(keep)
      },
      onExit(code) {
        done(typeof code === 'number' ? code : null, { exited: true })
      }
    }

    signal?.addEventListener('abort', onStop, { once: true })
    if (own) session.pty.write(own.begin + '\r')
    session.pty.write(command + '\r')
    if (own) session.pty.write(own.end + '\r')
    emitSessions()
  })
}

// The marker lines typed around a command when the shell integration did not come up. Neither line
// contains its marker as typed (bash builds it with %s, PowerShell by joining strings), so only the
// printed output matches the start/end patterns. PowerShell has no printf: it computes the same exit
// code as its prompt does ($? false → the native program's code, or 1).
export function fallbackMarkers(token, win = IS_WIN) {
  if (!win) return [`printf '__BEG_%s__\\n' ${token}`, `printf '__END_%s_%d__\\n' ${token} "$?"`]
  return [
    `Write-Host ('__BEG_' + '${token}__')`,
    `$__g = if ($?) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }; Write-Host ('__END_' + '${token}_' + $__g + '__')`
  ]
}
const WRAPPER_ECHO = /printf '__(?:BEG|END)_%s|'__(?:BEG|END)_' \+/

// Fallback (no shell integration): bracket the command with printf markers. The `%s` format keeps the
// echoed wrapper lines from containing the literal token, so only the printf OUTPUT matches — we slice
// the command's output out of the stream and filter the wrapper echoes.
function printedMarkers() {
  const token = 'G' + Math.random().toString(36).slice(2, 10).toUpperCase()
  const [begin, end] = fallbackMarkers(token)
  return {
    begin,
    end,
    find: new RegExp(`__BEG_${token}__|__(END)_${token}_(-?\\d+)__`, 'g'),
    withoutTyped: (text) =>
      text
        .split('\n')
        .filter((line) => !WRAPPER_ECHO.test(line))
        .join('\n')
  }
}

export function readSession({ id, maxBytes = 8000 }) {
  const s = sessions.get(id)
  if (!s) return { error: `No terminal "${id}". Use shell_list to see open terminals.` }
  return {
    sessionId: id,
    name: s.name,
    alive: s.alive,
    busy: !!s.capture,
    lastExit: s.lastExit,
    output: stripAnsi(s.scrollback.slice(-MAX_SCROLLBACK)).trimEnd().slice(-maxBytes).toWellFormed()
  }
}

// For scripts/smoke-win32-paths.mjs: the pure helpers whose Windows branch can be checked on Linux.
export const __test = { resolveCwd, asOneCommand }
