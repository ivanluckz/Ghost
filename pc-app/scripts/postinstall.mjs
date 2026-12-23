// npm install's postinstall: what npm itself may leave unfinished.
//   - Electron. Its package stopped downloading the program when it is installed (version 42), and
//     electron-vite and the launchers expect it to be there. Does nothing when it already is.
//   - node-pty (the live terminals). It ships ready files for Windows and macOS; on Linux it is
//     compiled, which needs python3, make and a C++ compiler. npm normally does that, but not under
//     --ignore-scripts, and npm 12 only for the packages listed in package.json's "allowScripts".
//   - better-sqlite3 (chats and memory). It ships a ready file for every platform, so there is normally
//     nothing to do. The Linux one needs glibc 2.34 (Debian 12, Ubuntu 22.04); on anything older it is
//     compiled here, which takes a few minutes.
// Both modules use Node-API, so one file works in Node and in every Electron: no rebuild after an
// Electron upgrade.
// After `npm ci --ignore-scripts` (that is how CI installs) run it by hand: node scripts/postinstall.mjs
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const node = (args, stdio = 'inherit') => spawnSync(process.execPath, args, { cwd: ROOT, stdio }).status === 0

if (!node([require.resolve('electron/install.js')])) {
  console.error('[postinstall] Electron could not be downloaded (see above). Check the connection, then run: node scripts/postinstall.mjs')
  process.exit(1)
}
console.log(`[postinstall] Electron ${require('electron/package.json').version} is in place`)

const MODULES = [
  {
    name: 'node-pty',
    use: 'require("node-pty")',
    build: 'npm rebuild node-pty',
    without: 'terminals will not open'
  },
  {
    name: 'better-sqlite3',
    use: 'new (require("better-sqlite3"))(":memory:")',
    build: 'npm run build-release --prefix node_modules/better-sqlite3',
    without: 'chats and memories will not be saved'
  }
]
for (const { name, use, build, without } of MODULES) {
  // Using it is the only honest test: a file can be there and still not fit this system.
  const works = () => node(['-e', use], 'ignore')
  if (!works()) {
    console.log(`[postinstall] building ${name}`)
    spawnSync(build, { cwd: ROOT, stdio: 'inherit', shell: true })
    if (!works()) {
      console.error(`[postinstall] ${name} could not be built, so ${without} (the rest of the app works).`)
      console.error('It needs a compiler. On Debian or Ubuntu: sudo apt install -y build-essential python3, then: node scripts/postinstall.mjs')
      process.exitCode = 1
      continue
    }
  }
  console.log(`[postinstall] ${name} loads`)
}
