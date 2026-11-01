// Node loader hook for LIVE checks of main-process code under plain Node: electron, better-sqlite3
// (→ node:sqlite) and discord.js are replaced by the stubs in this folder, but the Claude Agent SDK
// is the real one, so the model really answers (your Claude login, no API bill).
//   node --import ./scripts/lib/register-live-stubs.mjs scripts/live-<check>.mjs
import { register } from 'node:module'

const here = (f) => new URL(f, import.meta.url).href
const map = {
  electron: here('./electron-stub.mjs'),
  'better-sqlite3': here('./sqlite-shim.mjs'),
  'discord.js': here('./discord-stub.mjs')
}
register(
  'data:text/javascript,' +
    encodeURIComponent(`const map = ${JSON.stringify(map)}
    export async function resolve(spec, ctx, next) {
      if (map[spec]) return { url: map[spec], shortCircuit: true }
      return next(spec, ctx)
    }`),
  import.meta.url
)
