// Linux: does the window run on X11 or on Wayland (Chromium calls that layer Ozone), and does the app
// have to start itself again to get there? No Electron import, so scripts/smoke-ozone.mjs can check
// every case.
//
// GHOST_OZONE decides (x11 | wayland | auto), and x11 is the default: under Crostini only X11 gets
// hardware graphics (see the GPU notes in index.js). Left alone, Electron follows the desktop session
// instead, which is Wayland there. It listens to nothing but its command line: the variable
// ELECTRON_OZONE_PLATFORM_HINT is gone since Electron 38, and a switch appended by our own code is too
// late (the window stays where it was while the graphics process is told something else). So the flag
// has to be there from the first moment. bin/ghost-prime and `npm run dev` pass it; a start without it
// (`npx electron .`, `npm start`) that landed on the wrong one is repeated once with it.
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const FLAG = '--ozone-platform='
const CHOICES = ['x11', 'wayland', 'auto']

// Electron does not fall back: pointed at a display server that is missing, it just exits.
function isThere(platform, env, exists) {
  if (platform === 'x11') return !!env.DISPLAY
  const socket = env.WAYLAND_DISPLAY || 'wayland-0' // the name Wayland programs use when none is given
  if (isAbsolute(socket)) return exists(socket)
  return !!env.XDG_RUNTIME_DIR && exists(join(env.XDG_RUNTIME_DIR, socket))
}

// `current` is what Electron picked for this run. The answer is a line for the log and, only when the
// app must start again, the arguments to do that with.
export function chooseOzone({ env, argv, current, dev = false, exists = existsSync }) {
  // Someone typed it, a launcher passed it, or this already is the second start: never argue with it,
  // which is also what makes a restart loop impossible.
  if (argv.some((a) => a.startsWith(FLAG))) return { note: `${current} (from the command line)`, relaunchArgs: null }

  const asked = (env.GHOST_OZONE || '').trim().toLowerCase()
  const valid = CHOICES.includes(asked)
  const why = !asked ? 'the default' : valid ? `GHOST_OZONE=${asked}` : `GHOST_OZONE='${asked}' is not ${CHOICES.join(' | ')}, using x11`
  const want = !valid ? 'x11' : asked === 'auto' ? current : asked
  const other = want === 'x11' ? 'wayland' : 'x11'
  const target = [want, other].find((p) => isThere(p, env, exists)) || current
  const missing = target === want ? '' : `, but there is no ${want} display here`

  if (target === current) return { note: `${current} (${why}${missing})`, relaunchArgs: null }
  // electron-vite's dev server stops together with the first instance, so a second one would load a
  // page that is no longer served.
  if (dev) return { note: `${current}, not ${target}: under electron-vite dev add -- ${FLAG}${target} (npm run dev does)`, relaunchArgs: null }
  if (env.GHOST_OZONE_RELAUNCHED === '1') return { note: `${current}, not ${target}: already restarted once for that`, relaunchArgs: null }
  return { note: `starting again on ${target} (${why}${missing}), Electron picked ${current}`, relaunchArgs: [...argv.slice(1), FLAG + target] }
}
