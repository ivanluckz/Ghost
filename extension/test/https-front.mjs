// An https front for a plain http server on this computer: the extension only speaks https to Azure, so this is
// how agent-check.mjs lets it reach the stand-in through Chromium's own network code. The certificate is made on
// the spot, and Chromium is told to accept it and to look for the address here (--host-resolver-rules).
import crypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import { once } from 'node:events'

/**
 * → { port, seen, instead, close }. seen: "POST host/path" of every request.
 * instead(q, r, body): set it to deal with requests here; return true to keep one from the server behind.
 */
export async function httpsFront(target) {
  const front = { seen: [], instead: null }
  const server = https.createServer(certificate(), async (q, r) => {
    front.seen.push(`${q.method} ${q.headers.host}${q.url}`)
    const body = Buffer.concat(await q.toArray())
    if (front.instead?.(q, r, String(body))) return
    http.request(target + q.url, { method: q.method, headers: q.headers }, (a) => {
      // Azure is not known to send CORS headers: the extension has to manage with its own permissions.
      r.writeHead(a.statusCode, Object.fromEntries(Object.entries(a.headers).filter(([k]) => !k.startsWith('access-control-'))))
      a.pipe(r)
    }).end(body)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  front.port = server.address().port
  front.close = () => {
    server.close()
    server.closeAllConnections()
  }
  return front
}

// Node can sign, but not write a certificate, and not every computer has openssl: this is the smallest valid one.
function certificate() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const der = (tag, ...parts) => {
    const b = Buffer.concat(parts)
    const n = b.length
    return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), b])
  }
  const sha256 = der(0x30, Buffer.from('06082a8648ce3d040302', 'hex')) // ecdsa-with-SHA256
  const name = der(0x30, der(0x31, der(0x30, Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from('test'))))) // CN=test
  const dates = der(0x30, der(0x17, Buffer.from('250101000000Z')), der(0x17, Buffer.from('490101000000Z')))
  const body = der(0x30, der(0x02, Buffer.from([1])), sha256, name, dates, name, publicKey.export({ type: 'spki', format: 'der' }))
  const cert = der(0x30, body, sha256, der(0x03, Buffer.from([0]), crypto.sign('sha256', body, privateKey)))
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').replace(/.{64}/g, '$&\n')}\n-----END CERTIFICATE-----\n`
  }
}
