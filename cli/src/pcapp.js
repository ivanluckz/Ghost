// Talking to the Ghost PC app: its bridge is a small HTTP server on 127.0.0.1:8731, token-gated. The app
// writes { host, port, token } to <appData>/Ghost-Prime Link/bridge.json (mode 0600) on start; the CLI reads
// that file and never prints the token.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function bridgeFile(env = process.env) {
  const appData = process.platform === 'win32' ? (env.APPDATA || join(homedir(), 'AppData', 'Roaming')) : (env.XDG_CONFIG_HOME || join(homedir(), '.config'))
  return join(appData, 'Ghost-Prime Link', 'bridge.json')
}

export function readBridge(env = process.env) {
  const file = bridgeFile(env)
  if (!existsSync(file)) return null
  try { const j = JSON.parse(readFileSync(file, 'utf8')); return j?.token ? { host: j.host || '127.0.0.1', port: Number(j.port) || 8731, token: String(j.token) } : null } catch { return null }
}

async function req(b, path, body) {
  const url = `http://${b.host}:${b.port}${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(b.token)}`
  const res = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  if (!res.ok) throw new Error(json?.error || `${res.status} ${res.statusText}`)
  return json
}

/** Is the PC app up? Returns its /ping answer (devices, connected browser/phone) or null. */
export async function pingPcApp(env = process.env) {
  const b = readBridge(env)
  if (!b) return null
  try { return await req(b, '/ping') } catch { return null }
}

/** Queue a task for the PC app's agent (fire-and-forget; the app shows it in its own window). */
export async function taskPcApp(prompt, env = process.env) {
  const b = readBridge(env)
  if (!b) throw new Error('The Ghost PC app is not running (no bridge.json).')
  return req(b, '/task', { prompt })
}

/** Pending "Are you sure?" cards in the PC app, and answering one. */
export async function listConfirms(env = process.env) {
  const b = readBridge(env)
  if (!b) throw new Error('The Ghost PC app is not running (no bridge.json).')
  return req(b, '/confirm')
}
export async function answerConfirm(id, accepted, env = process.env) {
  const b = readBridge(env)
  if (!b) throw new Error('The Ghost PC app is not running (no bridge.json).')
  return req(b, '/confirm', { id, accepted })
}
