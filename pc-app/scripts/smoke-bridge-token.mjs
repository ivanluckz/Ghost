// The bridge token: .env wins, then a private random token saved on first run, then the public default.
// Uses a temporary folder as "appData", so nothing touches the real home. Run:
//   node scripts/smoke-bridge-token.mjs
import { mkdtempSync, readFileSync, statSync, rmSync, writeFileSync, mkdirSync, cpSync, symlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bridgeToken, phoneToken, PHONE, tokenFile, readPersistedToken, appDataDir, DEFAULT_TOKEN } from '../src/main/tools/bridge-token.js'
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

// `npm run ext:deploy` runs under plain Node, where the public default is used: the extension it copied could never
// connect. It is run in a copy of the project, because it writes a bridge-config.json into extension/ as well.
{
  const pc = join(dirname(fileURLToPath(import.meta.url)), '..')
  const copy = join(dir, 'project', 'pc-app')
  const home = join(dir, 'home')
  mkdirSync(join(copy, '..', 'extension'), { recursive: true })
  writeFileSync(join(copy, '..', 'extension', 'manifest.json'), '{}')
  for (const f of ['scripts/deploy-extension.mjs', 'src/main/tools/ext-config.js', 'src/main/tools/bridge-token.js', 'package.json']) cpSync(join(pc, f), join(copy, f))
  symlinkSync(join(pc, 'node_modules'), join(copy, 'node_modules'), 'junction')
  const env = { ...process.env, GHOST_BRIDGE_TOKEN: '', GHOST_EXT_DEPLOY: join(dir, 'deployed'), HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, 'cfg'), APPDATA: join(home, 'cfg') }
  const deploy = () => {
    execFileSync(process.execPath, ['scripts/deploy-extension.mjs'], { cwd: copy, env })
    return JSON.parse(readFileSync(join(dir, 'deployed', 'bridge-config.json'), 'utf8')).token
  }
  const token = deploy()
  const appToken = bridgeToken({}, { persist: true, dir: appDataDir(env) })
  check('npm run ext:deploy gives the extension the token this app will use', token === appToken && token !== DEFAULT_TOKEN, token === DEFAULT_TOKEN ? 'the public default' : '')
  check('…and the same one the next time', deploy() === appToken)
}

// The phone's own: phone apps before version 2.0 sent the other one over the Wi-Fi in the clear.
const p1 = phoneToken({ GHOST_BRIDGE_TOKEN: 'my-own-token-123' }, { persist: true, dir })
check('the phone gets a token of its own, whatever .env says', p1.length >= 30 && ![t1, 'my-own-token-123'].includes(p1), p1)
check('…and the same one next time', phoneToken({}, { persist: true, dir }) === p1 && readFileSync(tokenFile(dir, PHONE), 'utf8').trim() === p1 && bridgeToken({}, { persist: true, dir }) === t1)
if (process.platform !== 'win32') check('…from a file only this user can read', (statSync(tokenFile(dir, PHONE)).mode & 0o777) === 0o600)

// A damaged file (too short) is replaced rather than trusted.
writeFileSync(tokenFile(dir), 'abc\n')
const t3 = bridgeToken({}, { persist: true, dir })
check('a too-short saved token is replaced', t3 !== 'abc' && t3.length >= 30)

// A read-only / missing home must not stop the bridge.
const blocked = join(dir, 'file-not-dir'); writeFileSync(blocked, 'x')
check('if the folder cannot be written the default is used instead of crashing', bridgeToken({}, { persist: true, dir: join(blocked, 'sub') }) === DEFAULT_TOKEN)
const p2 = phoneToken({}, { persist: true, dir: join(blocked, 'sub') })
check('…but never for the phone: it gets a new one that lasts until the app closes', p2.length >= 30 && p2 !== p1 && phoneToken({}, { persist: true, dir: join(blocked, 'sub') }) === p2)

check('appData follows the platform (Linux: XDG_CONFIG_HOME)', appDataDir({ XDG_CONFIG_HOME: '/x/cfg' }, 'linux') === '/x/cfg')
check('appData follows the platform (Windows: APPDATA)', appDataDir({ APPDATA: 'C:\\A' }, 'win32') === 'C:\\A')

rmSync(dir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
