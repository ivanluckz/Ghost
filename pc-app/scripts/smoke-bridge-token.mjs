// The bridge token: .env wins, then a private random token saved on first run, then the public default.
// Uses a temporary folder as "appData", so nothing touches the real home. Run:
//   node scripts/smoke-bridge-token.mjs
import { mkdtempSync, readFileSync, statSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bridgeToken, tokenFile, readPersistedToken, appDataDir, DEFAULT_TOKEN } from '../src/main/tools/bridge-token.js'
import { bridgeConfigForExtension } from '../src/main/tools/ext-config.js'

let pass = 0, fail = 0
const check = (n, ok, extra = '') => { console.log((ok ? '✅ ' : '❌ ') + n + (!ok && extra ? `  → ${extra}` : '')); ok ? pass++ : fail++ }
const dir = mkdtempSync(join(tmpdir(), 'ghost-token-'))

check('under plain Node (no persist) the default is used and no file is written',
  bridgeToken({}, { dir }) === DEFAULT_TOKEN && readPersistedToken(dir) === '')
check('GHOST_BRIDGE_TOKEN in .env always wins', bridgeToken({ GHOST_BRIDGE_TOKEN: '  my-own-token-123  ' }, { persist: true, dir }) === 'my-own-token-123')
check('…and does not create a file', readPersistedToken(dir) === '')

const t1 = bridgeToken({}, { persist: true, dir })
check('first run creates a private random token', t1 !== DEFAULT_TOKEN && t1.length >= 30, t1)
const t2 = bridgeToken({}, { persist: true, dir })
check('the same token is returned next time', t2 === t1)
check('it is saved in "Ghost-Prime Link/bridge-token"', readFileSync(tokenFile(dir), 'utf8').trim() === t1)
if (process.platform !== 'win32') check('the file is readable only by this user (0600)', (statSync(tokenFile(dir)).mode & 0o777) === 0o600, (statSync(tokenFile(dir)).mode & 0o777).toString(8))
check('the extension config and the bridge agree on it', bridgeConfigForExtension({ GHOST_BRIDGE_TOKEN: t1 }).token === t1)

// A damaged file (too short) is replaced rather than trusted.
writeFileSync(tokenFile(dir), 'abc\n')
const t3 = bridgeToken({}, { persist: true, dir })
check('a too-short saved token is replaced', t3 !== 'abc' && t3.length >= 30)

// A read-only / missing home must not stop the bridge.
const blocked = join(dir, 'file-not-dir'); writeFileSync(blocked, 'x')
check('if the folder cannot be written the default is used instead of crashing', bridgeToken({}, { persist: true, dir: join(blocked, 'sub') }) === DEFAULT_TOKEN)

check('appData follows the platform (Linux: XDG_CONFIG_HOME)', appDataDir({ XDG_CONFIG_HOME: '/x/cfg' }, 'linux') === '/x/cfg')
check('appData follows the platform (Windows: APPDATA)', appDataDir({ APPDATA: 'C:\\A' }, 'win32') === 'C:\\A')

rmSync(dir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
