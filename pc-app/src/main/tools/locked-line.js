import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'

// The line to the phone goes over a Wi-Fi that a whole school may share, and a laptop there can't have a certificate. So
// everything on it is locked with keys that both ends make from the token in the pairing QR code. The token itself never
// goes over it: whoever has that can have Ghost-Prime do things. The other end is phone-app's Line.kt; its test and
// scripts/smoke-locked-line.mjs open the same samples, so that the two can't drift apart.
//
//   POST /line   session (16 bytes), nonce (12), locked { method, path, body }
//   200          nonce (12), locked { status, body }
//   409          the session that counts, in the clear: ask again with this one
//   403          locked with another token
//
// AES-256-GCM: with another token, or with one byte changed, it doesn't open. The nonce of the request is part of the lock
// on its answer, so an answer can't be passed off as that to another question. And a request counts once: one that somebody
// recorded and sends again has a nonce that was here already, or the session of an earlier time.
const SESSION_MS = 10 * 60_000
const MOST_BYTES = 32 * 1024 * 1024 // of all requests that aren't unlocked yet. A picture of the screen has a few megabytes.

export const keyFor = (token, way) => Buffer.from(hkdfSync('sha256', token, 'Ghost-Prime line 1', way, 32))

export function lock(key, text, bound, nonce = randomBytes(12)) {
  const c = createCipheriv('aes-256-gcm', key, nonce).setAAD(bound)
  return Buffer.concat([nonce, c.update(text, 'utf8'), c.final(), c.getAuthTag()])
}

/** What was locked. Throws if it was made with another key or changed on the way. */
export function unlock(key, data, bound) {
  const d = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 }).setAAD(bound).setAuthTag(data.subarray(-16))
  return Buffer.concat([d.update(data.subarray(12, -16)), d.final()]).toString('utf8')
}

/**
 * The laptop's end, as a handler for POST /line. serve(req, res) gets what was in it, like any other request.
 * refused(why): something came that doesn't open.
 */
export function lockedLine(token, serve, refused = () => {}) {
  const fromPhone = keyFor(token, 'to the laptop')
  const toPhone = keyFor(token, 'to the phone')
  let session = null
  let since = 0
  let seen = new Set()
  let held = 0
  const current = () => {
    if (session && Date.now() - since < SESSION_MS) return session
    since = Date.now()
    seen = new Set()
    return (session = randomBytes(16))
  }
  const reply = (res, code, body) => res.writeHead(code, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body)

  return (req, res) => {
    const parts = []
    let size = 0
    req.on('data', (d) => {
      size += d.length
      held += d.length
      if (held > MOST_BYTES) req.destroy()
      else parts.push(d)
    })
    req.on('close', () => (held -= size))
    req.on('end', () => {
      const all = Buffer.concat(parts)
      const now = current()
      if (!all.subarray(0, 16).equals(now)) return reply(res, 409, now)
      const nonce = all.subarray(16, 28)
      let asked = null
      try {
        asked = JSON.parse(unlock(fromPhone, all.subarray(16), now))
      } catch {}
      const again = seen.has(nonce.toString('hex'))
      if (!asked || again) {
        refused(again ? 'the same locked request a second time' : 'a request locked with another token')
        return reply(res, 403, JSON.stringify({ line: 1, error: again ? 'this came before' : 'another token' }))
      }
      seen.add(nonce.toString('hex'))
      let status = 200
      serve(
        Object.assign(Readable.from(asked.body ? [JSON.stringify(asked.body)] : []), {
          method: asked.method,
          url: asked.path,
          headers: { 'content-type': 'application/json' },
          socket: req.socket
        }),
        {
          writeHead: (code) => (status = code),
          end: (body) => reply(res, 200, lock(toPhone, JSON.stringify({ status, body }), nonce)),
          on: (event, listener) => res.on(event, listener)
        }
      )
    })
  }
}
