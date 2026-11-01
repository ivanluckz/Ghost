// npm install's postinstall: make the two native modules (better-sqlite3, node-pty) match Electron.
// Linux/macOS rebuild them from source with electron-rebuild, as before. On Windows that needs the
// Visual Studio C++ Build Tools, which the laptop does not have, so there:
//   - better-sqlite3 downloads its prebuilt binary for this Electron version (prebuild-install);
//   - node-pty ships N-API prebuilds for win32 inside the package, which work under Electron as is.
// If the download fails it falls back to electron-rebuild, which works once Build Tools exist.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', ...opts }).status
const rebuild = () => run('npx', ['electron-rebuild', '-f', '-o', 'better-sqlite3,node-pty'])

if (process.platform !== 'win32') process.exit(rebuild() ?? 1)

const electronVersion = JSON.parse(readFileSync(require.resolve('electron/package.json'), 'utf8')).version
const sqliteDir = dirname(require.resolve('better-sqlite3/package.json'))
const prebuild = join(dirname(require.resolve('prebuild-install/package.json')), 'bin.js')
const status = run(process.execPath, [prebuild, '--runtime=electron', `--target=${electronVersion}`, `--arch=${process.arch}`], { cwd: sqliteDir, shell: false })
if (status === 0) {
  console.log(`[postinstall] better-sqlite3: prebuilt binary for Electron ${electronVersion}; node-pty: bundled win32 prebuilds`)
  process.exit(0)
}
console.log('[postinstall] no prebuilt better-sqlite3 for this Electron; trying electron-rebuild (needs VS Build Tools)')
process.exit(rebuild() ?? 1)
