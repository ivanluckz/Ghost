// Node loader hook: resolve `import ... from 'electron'` to scripts/lib/electron-stub.mjs.
import { register } from 'node:module'

// A suite that breaks the line on purpose must not wait for the internet, nor look whether there is any (agent/internet.js).
process.env.GHOST_OFFLINE_WAIT_MINUTES ??= '0'

const stub = new URL('./electron-stub.mjs', import.meta.url).href
register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(spec, ctx, next) {
      if (spec === 'electron') return { url: ${JSON.stringify(stub)}, shortCircuit: true }
      return next(spec, ctx)
    }`),
  import.meta.url
)
