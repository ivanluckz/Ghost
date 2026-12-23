// What extras.js asks Linux programs for (ps, pkill, ip, xdg-open …), asked of Windows. Its programs answer in the
// language of that Windows and in an old code page (ü is another byte), so only what is the same everywhere is read: the
// numbers, the quotes of a list, "TTL=". Nothing goes through cmd.exe: every argument is handed over by itself.
import { execFile, spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { networkInterfaces, totalmem } from 'node:os'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import { shell } from 'electron'
import { online } from '../agent/internet.js'
import { childEnv } from '../env.js'
import { resolvePath } from './file-undo.js'

const execFileAsync = promisify(execFile)
const ask = async (program, args, encoding = 'latin1') =>
  (await execFileAsync(program, args, { windowsHide: true, timeout: 20_000, maxBuffer: 20_000_000, encoding })).stdout
const bare = (name) => name.toLowerCase().replace(/\.exe$/, '')

// --- Programs that are running ---
// "chrome.exe","9876","Console","1","123.456 K": the memory with the dots, commas or blanks of the language.
async function tasks() {
  const list = await ask('tasklist', ['/fo', 'csv', '/nh'])
  return [...list.matchAll(/^"(.+?)","(\d+)","[^"]*","\d*","(.*?)"\r?$/gm)].map(([, name, pid, memory]) => ({
    name,
    pid,
    bytes: Number(memory.replace(/\D/g, '')) * 1024
  }))
}

// tasklist knows neither the user nor the use of the processor, so the ones with the most memory come first.
export async function windowsProcesses(wanted) {
  return (await tasks())
    .filter((t) => `${t.pid} ${t.name}`.toLowerCase().includes(wanted))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 20)
    .map((t) => ({ pid: t.pid, mem: ((t.bytes / totalmem()) * 100).toFixed(1), command: t.name }))
}

// Without these Windows stops or shows an empty screen; electron.exe is Ghost itself.
const PROTECTED = /^(system( idle process)?|registry|secure system|memory compression|smss|csrss|wininit|winlogon|services|lsass|lsaiso|svchost|dwm|fontdrvhost|sihost|explorer|electron|ghost(-prime)?)$/

// Without `force` a program is asked to close, as with its X, and can still save. taskkill's own words don't help (its
// language), nor does its exit code: of a browser's twenty processes only one has a window to close. So: who is still there?
export async function closeOnWindows(target, force) {
  const byNumber = /^\d+$/.test(target)
  const found = (await tasks()).filter((t) => (byNumber ? Number(t.pid) === Number(target) : bare(t.name) === bare(target)))
  const name = found[0]?.name ?? target
  if (PROTECTED.test(bare(name))) return { error: `Refusing to kill ${name} — Windows or Ghost-Prime itself needs it.` }
  if (!found.length) return { error: `No process ${byNumber ? 'with the number' : 'named'} "${target}" found.` }

  await ask('taskkill', [...(force ? ['/F'] : []), ...found.flatMap((t) => ['/PID', t.pid])]).catch(() => {})
  for (let tries = 0; tries < 15; tries++) {
    const now = await tasks()
    if (!found.some((t) => now.some((n) => n.pid === t.pid && n.name === t.name))) return { success: true, message: `Closed ${name}` }
    await new Promise((r) => setTimeout(r, 300))
  }
  return {
    error: force
      ? `Windows did not let Ghost close ${name}. It may be running as administrator.`
      : `${name} was asked to close and is still open. It may be asking whether to save, or it has no window. Signal KILL ends it at once; what is not saved is lost.`
  }
}

// --- The network ---
export async function windowsNetwork() {
  const interfaces = Object.entries(networkInterfaces())
    .filter(([, list]) => !list[0].internal) // only what is connected is in there
    .map(([name, list]) => ({ name, addresses: list.map((a) => a.cidr), state: 'UP' }))
  const [routes, ping] = await Promise.all([
    ask('route', ['print', '-4']).catch(() => ''),
    ask('ping', ['-n', '1', '-w', '2000', '8.8.8.8']).catch((err) => err.stdout || '')
  ])
  // Target, mask, gateway, own address, metric. Of several (a VPN) Windows takes the one with the lowest metric.
  const [way] = [...routes.matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+([\d.]+)\s+[\d.]+\s+(\d+)\s*$/gm)].sort((a, b) => a[2] - b[2])
  // "Destination host unreachable" is an answer too, for ping: only a real one has a TTL.
  const answer = /(?:[=<]\s?(\d+)\s?ms\s+)?TTL=/i.exec(ping)
  // Many schools let no ping out. Then the app looks the way it does before it waits for the internet.
  const connected = !!answer || (await online(null, AbortSignal.timeout(5000)))
  return { connected, interfaces, default_gateway: way?.[1] ?? null, latency_ms: answer?.[1] ? Number(answer[1]) : null }
}

// --- Opening things ---
// Windows' own programs have another name in every language (Rechner, Calculatrice), so these are opened by their file.
const system32 = (file) => win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', file)
const OWN = {
  __proto__: null,
  files: () => win32.join(system32('..'), 'explorer.exe'),
  terminal: () => system32('WindowsPowerShell\\v1.0\\powershell.exe'),
  calculator: () => system32('calc.exe'),
  notepad: () => system32('notepad.exe'),
  'task manager': () => system32('taskmgr.exe'),
  settings: () => 'ms-settings:'
}
const ALSO = {
  __proto__: null,
  'file manager': 'files', 'file explorer': 'files', explorer: 'files', powershell: 'terminal', calc: 'calculator',
  text: 'notepad', editor: 'notepad', gedit: 'notepad', code: 'visual studio code', vscode: 'visual studio code', 'vs code': 'visual studio code'
}
const known = (name) => ALSO[bare(name)] ?? bare(name)

// The file of a program for a call with arguments: only a real program takes those.
export const windowsProgram = (name) => OWN[known(name)]?.() ?? (/^~[\\/]/.test(name) ? resolvePath(name) : name)

// Everything in the Start menu, with the name Windows starts it by: desktop programs and those from the Store.
const START_MENU = '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-StartApps | ForEach-Object { $_.Name + [char]9 + $_.AppID }'

async function inStartMenu(name) {
  const list = await ask('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', START_MENU], 'utf8')
  const apps = list
    .split(/\r?\n/)
    .map((line) => line.split('\t'))
    .filter(([title, id]) => id && !/\b(un|de|dés)install/i.test(title))
    .sort(([a], [b]) => a.length - b.length) // "VLC media player" before "VLC media player skinned"
  const words = (s) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const wanted = words(name)
  const found =
    apps.find(([title]) => wanted.length && wanted.every((w) => words(title).includes(w))) ?? // chrome: Google Chrome
    apps.find(([title]) => wanted.length && words(title).join('').startsWith(wanted.join(''))) // power point: PowerPoint
  if (found) return [found[0], `shell:AppsFolder\\${found[1]}`]
  // The AI knows that "photos" is called Fotos here.
  throw new Error(`it is not in the Start menu. These are: ${apps.map(([title]) => title).sort((a, b) => a.localeCompare(b)).join(', ').slice(0, 4000) || '(none found)'}`)
}

// One app by its name, one file or folder by its path, or one link. Says what it opened.
export async function openOnWindows(name) {
  if (/^https?:\/\//i.test(name)) {
    await shell.openExternal(name)
    return `Opened ${name}`
  }
  const isPath = /^(~|([a-z]:|\.\.?)?[\\/])/i.test(name)
  const file = isPath ? resolvePath(name) : OWN[known(name)]?.()
  // Explorer would show Documents. (Not existsSync: a network drive that is gone would hold up the whole app.)
  if (isPath && !(await access(file).then(() => true, () => false))) throw new Error('there is no such file or folder')
  const [title, what] = file ? [file, file] : await inStartMenu(known(name))
  // Through Explorer, like a double click: what Electron's shell.openPath starts gets the app's environment, and with it
  // the keys from .env. In quotes, because Explorer takes a comma for the end of a name; none can have a " in it.
  await new Promise((resolve, reject) => {
    const child = spawn('explorer.exe', [`"${what}"`], { env: childEnv(), windowsVerbatimArguments: true, detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', resolve)
    child.unref()
  })
  return `Opened ${title}`
}
