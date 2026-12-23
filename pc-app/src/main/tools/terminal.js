import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { childEnv } from '../env.js'

// Run a shell command and capture its output. No native deps — reliable in the
// Crostini container. (node-pty upgrade later for interactive/streaming sessions.)
// Resolves { code, exitCode, timedOut, stdout, stderr }; `code` is null when the shell was
// killed by a signal (the timeout or an abort).
const MAX_STDOUT = 20000 // the end of the output is what comes back, so a chatty command can't blow up the model context
const MAX_STDERR = 8000
// Half an emoji, where it was cut, would make the whole request to the AI invalid.
const lastPart = (text, max) => text.slice(-max).toWellFormed()
export function runCommand({ command, cwd, timeoutMs = 30000, signal }) {
  return new Promise((resolve) => {
    // detached => own process group on POSIX, so the timeout kills the whole tree (pipelines, `cmd &`,
    // dev servers), not just bash — otherwise grandchildren keep the pipes open and 'close'
    // never fires.
    const isWin = process.platform === 'win32'
    const shellCmd = isWin ? 'powershell.exe' : 'bash'
    const shellArgs = isWin ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-lc', command]
    const child = spawn(shellCmd, shellArgs, { cwd: cwd || homedir(), env: childEnv(), detached: !isWin, windowsHide: true })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let exited = false
    let done = false
    let grace = null

    const killGroup = () => {
      try {
        // Windows has no process groups: taskkill /T walks the tree from the shell's PID instead.
        if (isWin) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
        else process.kill(-child.pid, 'SIGKILL')
      } catch {}
      try {
        child.kill('SIGKILL')
      } catch {}
    }
    const finish = (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(grace)
      signal?.removeEventListener('abort', onAbort)
      resolve({
        code,
        exitCode: code,
        timedOut,
        stdout: lastPart(stdout, MAX_STDOUT),
        stderr: lastPart(stderr, MAX_STDERR)
      })
      // If a backgrounded grandchild (`npm run dev &`) still holds the pipes, stop collecting its
      // output — otherwise the closure strings grow for as long as it lives. resume() keeps the
      // pipe drained so it isn't blocked on a full buffer (no destroy: an EPIPE would kill a
      // server the user wants), and unref() lets the main process exit without waiting on it.
      for (const s of [child.stdout, child.stderr]) {
        s?.removeAllListeners('data')
        s?.resume()
      }
      child.unref()
    }
    const onAbort = () => {
      killGroup()
      finish(null)
    }

    const timer = setTimeout(() => {
      if (exited) return
      timedOut = true
      killGroup()
    }, timeoutMs)
    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort, { once: true })

    // Cut while it comes in too: a program that prints without end would fill the memory until its time is up.
    const add = (text, d, max) => {
      const all = text + d.toString()
      return all.length > 2 * max ? all.slice(-max) : all
    }
    child.stdout.on('data', (d) => {
      stdout = add(stdout, d, MAX_STDOUT)
    })
    child.stderr.on('data', (d) => {
      stderr = add(stderr, d, MAX_STDERR)
    })
    // 'close' normally follows 'exit' almost immediately; if a backgrounded grandchild (or a
    // daemon that setsid()'d out of the group) is still holding the pipes, stop waiting after a
    // short grace period rather than hanging the agent turn.
    child.on('exit', (code) => {
      exited = true
      grace = setTimeout(() => finish(code), 250)
    })
    child.on('close', (code) => finish(code))
    child.on('error', (err) => {
      stderr += String(err?.message || err)
      finish(-1)
    })
  })
}
