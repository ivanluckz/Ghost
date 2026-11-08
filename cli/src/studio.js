// Talking to Spectre Studio: a local socket, owner-only, with a token handshake. Studio writes the socket
// path and token where the CLI reads them; inside a Studio terminal the env carries both.
import { connect } from 'node:net'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { PROTOCOL, encode, framer, nextId } from './frames.js'

export function studioPaths(env = process.env) {
  const runtime = env.XDG_RUNTIME_DIR && existsSync(env.XDG_RUNTIME_DIR) ? env.XDG_RUNTIME_DIR : null
  // Electron names userData after productName ("Spectre Studio"); older builds used the package name. Take the
  // first that holds a cli.token, else the productName one.
  const cfg = env.XDG_CONFIG_HOME || join(homedir(), '.config')
  const userData = env.SPECTRE_STUDIO_USER_DATA || [join(cfg, 'Spectre Studio'), join(cfg, 'spectre-studio')].find((d) => existsSync(join(d, 'cli.token'))) || join(cfg, 'Spectre Studio')
  const sock = env.SPECTRE_SOCK || (process.platform === 'win32' ? `\\\\.\\pipe\\spectre-studio-${env.USERNAME || 'user'}` : join(runtime || userData, 'spectre-studio', 'ghost.sock'))
  const tokenFile = env.SPECTRE_TOKEN_FILE || join(userData, 'cli.token')
  return { sock, tokenFile, userData }
}

export function readToken(paths) {
  try { return readFileSync(paths.tokenFile, 'utf8').trim() } catch { return null }
}

/** Opens a connection and completes the hello. Resolves { send, on, close, ready } or rejects. */
export function connectStudio({ timeoutMs = 3000, env = process.env } = {}) {
  const paths = studioPaths(env)
  const token = readToken(paths)
  return new Promise((resolve, reject) => {
    if (!token) return reject(new Error('Studio is not running (no cli.token). Start Spectre Studio, or run `ghost studio start`.'))
    const sock = connect(paths.sock)
    const listeners = new Set()
    let ready = null
    const timer = setTimeout(() => { sock.destroy(); reject(new Error(`Studio did not answer on ${paths.sock}`)) }, timeoutMs)
    sock.on('error', (err) => { clearTimeout(timer); reject(new Error(err.code === 'ENOENT' || err.code === 'ECONNREFUSED' ? 'Studio is not running. Start Spectre Studio, or run `ghost studio start`.' : err.message)) })
    sock.on('data', framer((f) => {
      if (!ready && f.type === 'ready') { ready = f; clearTimeout(timer); resolve(api); return }
      if (!ready && f.type === 'error') { clearTimeout(timer); sock.destroy(); reject(new Error(f.message)); return }
      for (const l of listeners) l(f)
    }))
    sock.write(encode({ type: 'hello', token, protocol: PROTOCOL }))
    const api = {
      paths,
      get ready() { return ready },
      send: (frame) => { const id = frame.id ?? nextId(); sock.write(encode({ ...frame, id })); return id },
      on: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
      /** Sends a frame and resolves with its result (or rejects on error). */
      call: (frame) => new Promise((res, rej) => {
        const id = frame.id ?? nextId()
        const off = api.on((f) => { if (f.id !== id) return; if (f.type === 'result') { off(); res(f) } else if (f.type === 'error') { off(); rej(new Error(f.message)) } })
        sock.write(encode({ ...frame, id }))
      }),
      close: () => sock.end()
    }
  })
}

/** Starts Spectre Studio when it is not running: the installed launcher, else the repo's. */
export function startStudio(env = process.env) {
  const candidates = [join(homedir(), '.local', 'bin', 'spectre-studio'), join(homedir(), 'spectre-studio', 'studio', 'bin', 'spectre-studio')]
  const bin = candidates.find((p) => existsSync(p))
  if (!bin) throw new Error('No spectre-studio launcher found (expected ~/.local/bin/spectre-studio).')
  const child = spawn(bin, [], { detached: true, stdio: 'ignore', env })
  child.unref()
  return bin
}

/** Waits for Studio's socket to answer, polling. */
export async function waitForStudio({ timeoutMs = 30000, env = process.env } = {}) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    try { const s = await connectStudio({ timeoutMs: 1500, env }); return s } catch (err) { last = err }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw last ?? new Error('Studio did not start in time')
}
