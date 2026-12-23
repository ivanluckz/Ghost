import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs'
import { randomBytes } from 'node:crypto'

// The bridge token (what the extension and the Ghost-Prime Browser must send; the phone has one of its own, below).
// Order: GHOST_BRIDGE_TOKEN from .env, then a private random token saved on this computer, then the
// public default "ghost-local" (safe on 127.0.0.1 only; startBridge() refuses to bind further with it).
//
// The random token is only created and read inside the real Electron app (`persist`), so smoke tests
// that import the bridge under plain Node never touch the user's home folder and keep their own tokens.
// The file lives beside bridge.json in "<appData>/Ghost-Prime Link/", readable only by this user.
export const DEFAULT_TOKEN = 'ghost-local'

// Same folder Electron calls "appData" (~/.config on Linux, %APPDATA% on Windows), without Electron,
// so scripts such as run-task.mjs can find the file too.
export function appDataDir(env = process.env, platform = process.platform) {
  if (platform === 'win32') return env.APPDATA || join(homedir(), 'AppData', 'Roaming')
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support')
  return env.XDG_CONFIG_HOME || join(homedir(), '.config')
}

export const PHONE = 'phone-token'
export const tokenFile = (dir = appDataDir(), name = 'bridge-token') => join(dir, 'Ghost-Prime Link', name)

export function readPersistedToken(dir, name) {
  try {
    const t = readFileSync(tokenFile(dir, name), 'utf8').trim()
    return t.length >= 16 ? t : ''
  } catch {
    return ''
  }
}

const newToken = () => randomBytes(24).toString('base64url')

function createPersistedToken(dir, name) {
  const token = newToken()
  const file = tokenFile(dir, name)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, token + '\n', { mode: 0o600 })
  try {
    chmodSync(file, 0o600)
  } catch {}
  return token
}

export function bridgeToken(env = process.env, { persist = !!process.versions.electron, dir } = {}) {
  const fromEnv = String(env.GHOST_BRIDGE_TOKEN || '').trim()
  if (fromEnv) return fromEnv
  if (!persist) return DEFAULT_TOKEN
  try {
    return readPersistedToken(dir) || createPersistedToken(dir)
  } catch {
    return DEFAULT_TOKEN // a read-only home folder must not stop the bridge
  }
}

// The phone's token, which locks its line (locked-line.js) and never goes over it. Phone apps before version 2.0 sent the
// bridge token over the Wi-Fi in the clear, so others may know that one. To shut out a phone that is lost, delete the file.
let unsaved = ''
export function phoneToken(env = process.env, { persist = !!process.versions.electron, dir } = {}) {
  if (!persist) return String(env.GHOST_PHONE_TOKEN || '').trim() || bridgeToken(env, { persist }) // tests
  try {
    return readPersistedToken(dir, PHONE) || createPersistedToken(dir, PHONE)
  } catch {
    return (unsaved ||= newToken()) // can't be saved: the phone has to pair again when the app has been closed
  }
}
