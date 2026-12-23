// Minimal stand-in for the `electron` module so main-process code (provider.js, tools/index.js)
// can be smoke-tested under plain Node — the real APIs are only there inside Electron.
// Use via:  node --import ./scripts/lib/register-electron-stub.mjs scripts/<smoke>.mjs
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dataDir = process.env.GHOST_STUB_DATA_DIR || join(tmpdir(), 'ghost-prime-stub') // a test can use its own
mkdirSync(dataDir, { recursive: true })

export const app = { getPath: () => dataDir, getAppPath: () => process.cwd(), isPackaged: false, on() {} }
// Not real encryption, but enough to see that what lands on disk isn't the key itself. With globalThis.__noKeyring = true
// the system can't encrypt, nor read what it encrypted before (a profile moved to another computer).
export const safeStorage = {
  isAsyncEncryptionAvailable: async () => globalThis.__noKeyring !== true,
  encryptStringAsync: async (text) => Buffer.from(`v11${text}`).map((b, i) => (i < 3 ? b : b ^ 0x5a)),
  decryptStringAsync: async (data) => {
    if (globalThis.__noKeyring || data.subarray(0, 3).toString() !== 'v11') throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptStringAsync.')
    return { shouldReEncrypt: false, result: Buffer.from(data.subarray(3).map((b) => b ^ 0x5a)).toString() }
  }
}
export class BrowserWindow {
  static getAllWindows() {
    return []
  }
}
export class Notification {
  show() {}
  static isSupported() {
    return false
  }
}
// Answers with promises and takes only strings, like the real one, so a missing `await` or a number
// shows up in a test and not first in the app.
let copied = ''
export const clipboard = {
  readText: async () => copied,
  writeText: async (text) => {
    if (typeof text !== 'string') throw new TypeError('Error processing argument at index 0')
    copied = text
  }
}
export default { app, BrowserWindow, Notification, clipboard }
