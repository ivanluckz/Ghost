// Talking to Ghost Studio: a local socket, owner-only, with a token handshake. Studio writes the socket
// path and token where the CLI reads them; inside a Studio terminal the env carries both.
import { connect } from 'node:net'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { PROTOCOL, encode, framer, nextId } from './frames.js'

// Studio's own builds still use its old name, so the CLI looks for both: the Ghost Studio names first,
// then the ones Studio uses today (LEGACY). Remove LEGACY once Studio is renamed too.
const BRANDS = [
  { product: 'Ghost Studio', pkg: 'ghost-studio', env: 'GHOST' },
  { product: 'Spectre Studio', pkg: 'spectre-studio', env: 'SPECTRE' }, // LEGACY: what Studio's builds use today
]
const envOf = (env, b, name) => env[`${b.env}_${name}`]

export function studioPaths(env = process.env) {
  const runtime = env.XDG_RUNTIME_DIR && existsSync(env.XDG_RUNTIME_DIR) ? env.XDG_RUNTIME_DIR : null
  const cfg = env.XDG_CONFIG_HOME || join(homedir(), '.config')
  // Inside a Studio terminal, Studio sets the socket and token file (under whichever name it has).
  for (const b of BRANDS) {
    const sock = envOf(env, b, 'SOCK'), tokenFile = envOf(env, b, 'TOKEN_FILE')
    if (sock || tokenFile) return { ...pathsFor(b, env, cfg, runtime), ...(sock ? { sock } : {}), ...(tokenFile ? { tokenFile } : {}) }
  }
  // Otherwise the first install that holds a cli.token (Electron names userData after productName;
  // older builds used the package name), else the Ghost Studio defaults.
  for (const b of BRANDS) {
    const p = pathsFor(b, env, cfg, runtime)
    if (existsSync(p.tokenFile)) return p
  }
  return pathsFor(BRANDS[0], env, cfg, runtime)
}

function pathsFor(b, env, cfg, runtime) {
  const userData = envOf(env, b, 'STUDIO_USER_DATA') || [join(cfg, b.product), join(cfg, b.pkg)].find((d) => existsSync(join(d, 'cli.token'))) || join(cfg, b.product)
  const sock = process.platform === 'win32' ? `\\\\.\\pipe\\${b.pkg}-${env.USERNAME || 'user'}` : join(runtime || userData, b.pkg, 'ghost.sock')
  return { sock, tokenFile: join(userData, 'cli.token'), userData }
}

export function readToken(paths) {
  try { return readFileSync(paths.tokenFile, 'utf8').trim() } catch { return null }
}

/** The Ghost-Prime Browser's CLI socket (its agent and tabs): found through
 *  <appData>/Ghost-Prime Link/browser-cli.json, which the browser writes while it runs. */
export function browserPaths(env = process.env) {
  const appData = process.platform === 'win32' ? (env.APPDATA || join(homedir(), 'AppData', 'Roaming')) : (env.XDG_CONFIG_HOME || join(homedir(), '.config'))
  const file = join(appData, 'Ghost-Prime Link', 'browser-cli.json')
  try { const j = JSON.parse(readFileSync(file, 'utf8')); return j?.sock && j?.tokenFile ? { sock: j.sock, tokenFile: j.tokenFile, file } : null } catch { return null }
}

/** Opens a connection and completes the hello. Resolves { send, on, call, close, ready, paths, target } or rejects. */
function connectTo(paths, { timeoutMs, label, notRunning }) {
  const token = readToken(paths)
  return new Promise((resolve, reject) => {
    if (!token) return reject(new Error(notRunning))
    const sock = connect(paths.sock)
    const listeners = new Set()
    let ready = null
    const timer = setTimeout(() => { sock.destroy(); reject(new Error(`${label} did not answer on ${paths.sock}`)) }, timeoutMs)
    sock.on('error', (err) => { clearTimeout(timer); reject(new Error(err.code === 'ENOENT' || err.code === 'ECONNREFUSED' ? notRunning : err.message)) })
    sock.on('data', framer((f) => {
      if (!ready && f.type === 'ready') { ready = f; clearTimeout(timer); resolve(api); return }
      if (!ready && f.type === 'error') { clearTimeout(timer); sock.destroy(); reject(new Error(f.message)); return }
      for (const l of listeners) l(f)
    }))
    sock.write(encode({ type: 'hello', token, protocol: PROTOCOL }))
    const api = {
      paths, label,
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

export function connectStudio({ timeoutMs = 3000, env = process.env } = {}) {
  return connectTo(studioPaths(env), { timeoutMs, label: 'Ghost Studio', notRunning: 'Ghost Studio is not running. Start it, or run `ghost studio start`.' })
    .then((s) => Object.assign(s, { target: 'studio' }))
}

export function connectBrowser({ timeoutMs = 10000, env = process.env } = {}) { // the browser can be busy (a big page loading): give it longer than Studio
  const paths = browserPaths(env)
  const off = 'The Ghost-Prime Browser is not running (or its "Let the ghost CLI use this browser" setting is off).'
  if (!paths) return Promise.reject(new Error(off))
  return connectTo(paths, { timeoutMs, label: 'Ghost-Prime Browser', notRunning: off }).then((s) => Object.assign(s, { target: 'browser' }))
}

/** The app ask, attach, browse and stop go to: --studio / --browser (or GHOST_TARGET), else Ghost Studio
 *  when it's running, else the Ghost-Prime Browser's agent. */
export async function connectAny({ target = process.env.GHOST_TARGET, env = process.env, timeoutMs = 3000 } = {}) {
  if (target === 'browser') return connectBrowser({ env })
  if (target === 'studio') return connectStudio({ env, timeoutMs })
  try { return await connectStudio({ env, timeoutMs }) } catch (studioErr) {
    try { return await connectBrowser({ env }) } catch { throw new Error('Neither Ghost Studio nor the Ghost-Prime Browser is running. Open the browser (with "Let the ghost CLI use this browser" on), or run `ghost studio start`.') }
  }
}

/** Ghost Studio only, for the commands that need the code editor (open, layout): the browser has none,
 *  so there is no fallback, and the error says what to do. */
export async function connectStudioFor(cmd, target = process.env.GHOST_TARGET, { env = process.env, timeoutMs = 3000 } = {}) {
  if (target === 'browser') throw new Error(`ghost ${cmd} works only with Ghost Studio, the code editor: the Ghost-Prime Browser has none.`)
  try { return await connectStudio({ env, timeoutMs }) } catch (err) {
    throw new Error(`ghost ${cmd} works only with Ghost Studio, the code editor. ${err.message}`)
  }
}

/** Starts Ghost Studio when it is not running: the installed launcher, else the repo's. */
export function startStudio(env = process.env) {
  const candidates = BRANDS.flatMap((b) => [join(homedir(), '.local', 'bin', b.pkg), join(homedir(), b.pkg, 'studio', 'bin', b.pkg)])
  const bin = candidates.find((p) => existsSync(p))
  if (!bin) throw new Error('No ghost-studio launcher found (expected ~/.local/bin/ghost-studio).')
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
