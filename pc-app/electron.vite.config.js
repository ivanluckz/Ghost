import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const root = process.cwd()

// Version + a fresh build stamp, injected into the renderer so the app can show exactly which build
// is running — makes it obvious when a reload actually picked up new code.
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const BUILD_STAMP = new Date().toLocaleString('en-GB', {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit'
})
const versionDefine = {
  __GHOST_VERSION__: JSON.stringify(pkg.version),
  __GHOST_BUILD__: JSON.stringify(BUILD_STAMP)
}

export default defineConfig({
  // Nothing to set: electron-vite keeps everything in node_modules out of these two bundles by itself.
  main: {},
  preload: {},
  renderer: {
    define: versionDefine,
    // The mic worklet must stay a file: inlined as a data: URL, the page's CSP (script-src 'self') blocks it.
    build: { assetsInlineLimit: (file) => (file.endsWith('live-mic-worklet.js') ? false : undefined) },
    plugins: [react()],
    resolve: {
      alias: {
        '@assets': resolve(root, 'assets')
      }
    },
    server: {
      fs: {
        // allow importing the generated intro.mp4 from the project-root assets/ dir
        allow: [root]
      }
    }
  }
})
