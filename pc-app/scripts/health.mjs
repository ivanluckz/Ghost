#!/usr/bin/env node
// What is the bridge doing? Asks the running app's /health route and prints a short report.
//   node scripts/health.mjs            uses GHOST_BRIDGE_HOST/PORT/TOKEN from .env (defaults 127.0.0.1:8731 and the saved token)
// Exit code 0 when the bridge answers, 1 when it does not. Warnings do not change the exit code.
import dotenv from 'dotenv'
import { fileURLToPath } from 'node:url'
import { readPersistedToken } from '../src/main/tools/bridge-token.js'

dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)), quiet: true })
const host = process.env.GHOST_BRIDGE_HOST && process.env.GHOST_BRIDGE_HOST !== '0.0.0.0' ? process.env.GHOST_BRIDGE_HOST : '127.0.0.1'
const port = process.env.GHOST_BRIDGE_PORT || 8731
const token = process.env.GHOST_BRIDGE_TOKEN || readPersistedToken() || 'ghost-local' // like run-task.mjs
const url = `http://${host}:${port}/health?token=${encodeURIComponent(token)}`

let h
try {
  const r = await fetch(url, { signal: AbortSignal.timeout(3000) })
  if (r.status === 403) { console.error(`The bridge at ${host}:${port} refused the token. Set GHOST_BRIDGE_TOKEN to the one in the app's .env.`); process.exit(1) }
  h = await r.json()
} catch (e) {
  console.error(`No bridge answering at ${host}:${port} (${e.message}). Is the Ghost-Prime desktop app running?`)
  process.exit(1)
}
const ago = (ms) => (ms < 1500 ? 'now' : ms < 90000 ? `${Math.round(ms / 1000)}s ago` : `${Math.round(ms / 60000)}m ago`)
console.log(`Bridge  ${h.host}:${h.port}  up ${h.uptimeS}s  pending commands: ${h.pendingCommands}`)
if (!h.devices.length) console.log('Devices none seen in the last minute')
for (const d of h.devices) console.log(`  ${d.connected ? '●' : '○'} ${d.kind.padEnd(7)} ${d.name || d.id}${d.selected ? '  (selected)' : ''}  last poll ${ago(d.lastPollAgoMs)}${d.queued ? `  queued ${d.queued}` : ''}`)
for (const w of h.warnings) console.log(`! ${w}`)
