import { writeFileSync, mkdirSync, chmodSync } from 'node:fs'
import { join } from 'node:path'

// Drop a bridge-config.json next to the DEPLOYED extension copy so it connects with zero typing:
// the extension reads it as its defaults (host / port / token) until the user overrides them in
// its options page. Never written into extension/ itself (the token would end up in git).
// Host: the Chrome OS host browser reaches Crostini as penguin.linux.test, but only when the
// bridge listens beyond loopback (GHOST_BRIDGE_HOST=0.0.0.0); otherwise 127.0.0.1.
export function bridgeConfigForExtension(env = process.env) {
  const bindHost = (env.GHOST_BRIDGE_HOST || '127.0.0.1').trim()
  const token = (env.GHOST_BRIDGE_TOKEN || 'ghost-local').trim()
  const offLoopback = bindHost === '0.0.0.0' && token !== 'ghost-local'
  // GHOST_BRIDGE_EXT_HOST pins what the extension dials (e.g. 127.0.0.1 when Chrome OS port
  // forwarding maps the host's localhost:8731 into the container).
  const pinned = (env.GHOST_BRIDGE_EXT_HOST || '').trim()
  const host = pinned || (offLoopback ? 'penguin.linux.test' : '127.0.0.1')
  // `hosts` lets the extension probe candidates and keep the one that answers — the same folder
  // may be loaded in the Linux Chrome (127.0.0.1) or the Chrome OS host browser (penguin.linux.test).
  const hosts = [...new Set([host, '127.0.0.1', ...(offLoopback ? ['penguin.linux.test'] : [])])]
  return { host, hosts, port: Number(env.GHOST_BRIDGE_PORT) || 8731, token }
}

export function writeBridgeConfig(deployDir, env = process.env) {
  const file = join(deployDir, 'bridge-config.json')
  writeFileSync(file, JSON.stringify(bridgeConfigForExtension(env), null, 2))
  return file
}

// The SOURCE folder can be "Load unpacked" too (that is where this user's Chrome loads it from), so
// it needs the same file — it is gitignored there, which is what keeps the token out of the repo.
export function writeBridgeConfigs(sourceDir, deployDir, env = process.env) {
  const out = [writeBridgeConfig(sourceDir, env)]
  if (deployDir) out.push(writeBridgeConfig(deployDir, env))
  return out
}

// The Ghost-Prime Browser (the sibling ../browser project) joins this bridge as a browser device.
// It runs on the same machine, so it gets loopback, the port and the token in a shared file under
// the OS app-data folder (~/.config on Linux, %APPDATA% on Windows), readable only by this user.
// The browser reads it from the same path (browser/electron/ghost-link.js linkFile()).
export function browserLinkFile(appDataDir) {
  return join(appDataDir, 'Ghost-Prime Link', 'bridge.json')
}

export function writeBrowserLink(appDataDir, bound, env = process.env) {
  const file = browserLinkFile(appDataDir)
  // The bridge may be bound to one LAN address only; 0.0.0.0 and loopback both answer on 127.0.0.1.
  const h = String(bound?.host || '127.0.0.1')
  const host = h === '0.0.0.0' || h === '::' ? '127.0.0.1' : h
  const port = Number(bound?.port) || Number(env.GHOST_BRIDGE_PORT) || 8731
  const token = (env.GHOST_BRIDGE_TOKEN || 'ghost-local').trim()
  mkdirSync(join(appDataDir, 'Ghost-Prime Link'), { recursive: true })
  writeFileSync(file, JSON.stringify({ host, port, token }, null, 2), { mode: 0o600 })
  try {
    chmodSync(file, 0o600) // writeFileSync's mode only applies when it creates the file
  } catch {}
  return file
}
