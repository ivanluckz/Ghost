// The phone's end of the locked line (src/main/tools/locked-line.js), for fake-phone.mjs and the suites. In the app it is
// phone-app's Line.kt.
import { randomBytes } from 'node:crypto'
import { keyFor, lock, unlock } from '../../src/main/tools/locked-line.js'

/** ask(method, path, body) → { status, json }. Throws when the laptop has another token or its answer doesn't open. */
export function phoneLine(base, token, { signal } = {}) {
  const toLaptop = keyFor(token, 'to the laptop')
  const toPhone = keyFor(token, 'to the phone')
  let session = Buffer.alloc(16) // the laptop says which one counts
  return async (method, path, body) => {
    for (let n = 0; n < 2; n++) {
      const nonce = randomBytes(12)
      const locked = lock(toLaptop, JSON.stringify({ method, path, body }), session, nonce)
      const r = await fetch(`${base}/line`, { method: 'POST', body: Buffer.concat([session, locked]), signal })
      const got = Buffer.from(await r.arrayBuffer())
      if (r.status === 200) {
        const { status, body: text } = JSON.parse(unlock(toPhone, got, nonce))
        return { status, json: JSON.parse(text) }
      }
      if (r.status !== 409) throw new Error(`the laptop answered ${r.status}: ${got}`)
      session = got
    }
    throw new Error('the laptop keeps asking for another session')
  }
}
