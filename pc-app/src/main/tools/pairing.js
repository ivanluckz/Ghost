import QRCode from 'qrcode'
import { getBridgeInfo } from './browser-bridge.js'
import { phoneToken } from './bridge-token.js'

// Phone pairing: a QR code carrying everything the Android connector needs (bridge host, port, and the
// key of its locked line). The phone's camera opens the ghostprime:// link straight into the connector
// app, which saves it and connects — nothing to type. It says "key" and not "token", as it once did: a
// phone app from before the locked line doesn't take the code then, instead of sending the key in the clear.
//
// Host: the Chromebook's own Wi-Fi IP (Settings → Network → Wi-Fi → IP address). It can't be read
// from inside Crostini (the container only sees its internal 100.115.x address), so it comes from
// the caller (the Settings field / the agent) or GHOST_PHONE_HOST in .env.
export async function pairingInfo({ host } = {}) {
  const info = getBridgeInfo() || {}
  const port = Number(info.port || process.env.GHOST_BRIDGE_PORT || 8731)
  const h = String(host || process.env.GHOST_PHONE_HOST || '').trim()
  const problems = []
  if (!h) problems.push("Enter this computer's Wi-Fi IP (on a Chromebook: Settings → Network → Wi-Fi → IP address).")
  if (info.host && info.host !== '0.0.0.0')
    problems.push(`The bridge only listens on ${info.host}, so the phone can't reach it — set GHOST_BRIDGE_HOST=0.0.0.0${info.downgraded ? ' and a private GHOST_BRIDGE_TOKEN' : ''} in .env, then restart Ghost-Prime.`)
  if (info.oldPhone)
    problems.push('A phone with an older Ghost-Prime app was turned away: it sends everything over the Wi-Fi in the clear. Install the new app on it (version 2.0 or newer), then scan this code.')
  const uri = h
    ? `ghostprime://pair?host=${encodeURIComponent(h)}&port=${port}&key=${encodeURIComponent(phoneToken())}`
    : ''
  const dataUrl = uri ? await QRCode.toDataURL(uri, { margin: 1, width: 360, errorCorrectionLevel: 'M' }) : ''
  // What the phone's way in still needs, once per computer.
  const access =
    process.platform === 'linux'
      ? `On a Chromebook, port forwarding for ${port} must be on in the Linux settings.`
      : `The computer's firewall must let TCP ${port} in on private networks.`
  return { host: h, port, uri, dataUrl, problems, access }
}
