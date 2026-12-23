import { exec, execFile, spawn } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { constants, homedir } from 'node:os'
import { promisify } from 'node:util'
import { app } from 'electron'
import { join, resolve } from 'node:path'
import { withModelLadder, TEXT_MODELS } from '../gemini-ladder.js'
import { childEnv } from '../env.js'
import Database from 'better-sqlite3'
import { closeOnWindows, openOnWindows, windowsNetwork, windowsProcesses, windowsProgram } from './windows.js'

const execAsync = promisify(exec)
const execFileAsync = promisify(execFile)

// ---------------------------------------------------------------------------
// 1. pdf_read — extract text from a PDF using pdftotext (poppler-utils)
// ---------------------------------------------------------------------------
export async function pdfRead({ path, pages } = {}) {
  if (!path) return { error: 'path is required' }
  if (!existsSync(path)) return { error: `File not found: ${path}` }

  const MAX_CHARS = 20_000

  try {
    // Build args: optionally restrict pages (-f first -l last from "N-M"). A name that starts with "-"
    // would read as an option, so it goes in as an absolute path.
    const file = path.startsWith('-') ? resolve(path) : path
    const args = [file, '-']
    let firstPage = null
    let lastPage = null
    if (pages && typeof pages === 'string') {
      const m = pages.match(/^(\d+)(?:-(\d+))?$/)
      if (m) {
        firstPage = parseInt(m[1], 10)
        lastPage = m[2] ? parseInt(m[2], 10) : firstPage
        args.splice(1, 0, '-f', String(firstPage), '-l', String(lastPage))
      }
    }

    let text
    try {
      // execFile, not exec: the path goes to pdftotext as one argument and no shell ever sees it.
      const { stdout } = await execFileAsync('pdftotext', args, { maxBuffer: 50 * 1024 * 1024, timeout: 60_000, windowsHide: true })
      text = stdout
    } catch (pdftotextErr) {
      // Fallback: python pdfminer
      const pyScript = `
import sys
try:
    from pdfminer.high_level import extract_text
    print(extract_text(sys.argv[1]))
except ImportError:
    print("__PDFMINER_MISSING__")
`
      const { stdout: pyOut } = await execFileAsync('python3', ['-c', pyScript, file], { maxBuffer: 50 * 1024 * 1024, timeout: 60_000, windowsHide: true })
        .catch(() => ({ stdout: '' }))
      if (!pyOut || pyOut.includes('__PDFMINER_MISSING__')) {
        if (pdftotextErr.code !== 'ENOENT') return { error: `pdftotext could not read this PDF: ${(pdftotextErr.stderr || pdftotextErr.message).trim().split('\n').pop()}` }
        return {
          error:
            'Reading a PDF needs the program pdftotext, and it is not on this computer. ' +
            (process.platform === 'win32'
              ? 'Install it in PowerShell with: winget install oschwartz10612.Poppler. Then close Ghost-Prime and start it again.'
              : 'Install it in a terminal with: sudo apt-get install poppler-utils')
        }
      }
      text = pyOut
    }

    if (!text.trim()) return { text: '', note: 'PDF appears to have no extractable text (may be image-only/scanned).' }

    const truncated = text.length > MAX_CHARS
    return {
      text: truncated ? text.slice(0, MAX_CHARS) : text,
      ...(truncated ? { note: `Truncated at ${MAX_CHARS} characters. The PDF has more content.` } : {}),
      ...(firstPage != null ? { pages: `${firstPage}-${lastPage}` } : {})
    }
  } catch (err) {
    return { error: `pdf_read failed: ${err.message}` }
  }
}

// ---------------------------------------------------------------------------
// 2. image_analyze — describe/analyze an image file via Gemini vision API
// ---------------------------------------------------------------------------
export async function imageAnalyze({ path, prompt = 'Describe this image in detail.' } = {}) {
  if (!path) return { error: 'path is required' }
  if (!existsSync(path)) return { error: `File not found: ${path}` }

  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) return { error: 'GEMINI_API_KEY is not set. Add it to .env.' }

  try {
    const imageData = readFileSync(path)
    const base64 = imageData.toString('base64')

    // Infer MIME type from extension
    const ext = path.split('.').pop().toLowerCase()
    const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' }
    const mimeType = mimeMap[ext] || 'image/png'

    const firstModel = process.env.GEMINI_VISION_MODEL || process.env.GEMINI_MODEL || 'gemini-2.5-flash'

    const body = {
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data: base64 } }
          ]
        }
      ]
    }

    // Out of quota / down → the next model (gemini-ladder.js). The key goes in a header, not the URL.
    const { result: data } = await withModelLadder(firstModel, TEXT_MODELS, async (model) => {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000)
      })
      if (!res.ok) {
        const errText = await res.text().catch(() => '')
        throw Object.assign(new Error(`Gemini vision API error (${res.status}): ${errText.slice(0, 300)}`), { status: res.status })
      }
      return res.json()
    })
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text
    if (!text) return { error: 'Gemini returned no description.' }
    return { description: text }
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return { error: 'Gemini vision request timed out after 30 s.' }
    if (err?.status) return { error: err.message }
    return { error: `image_analyze failed: ${err.message}` }
  }
}

// ---------------------------------------------------------------------------
// 3. app_launch — launch a desktop application (non-blocking)
// ---------------------------------------------------------------------------
const APP_NAME_MAP = {
  files: 'nautilus',
  'file manager': 'nautilus',
  terminal: 'xterm',
  calculator: 'gnome-calculator',
  calc: 'gnome-calculator',
  text: 'gedit',
  editor: 'gedit',
  gedit: 'gedit',
  kate: 'kate',
  mousepad: 'mousepad',
  vlc: 'vlc',
  gimp: 'gimp',
  inkscape: 'inkscape',
  firefox: 'firefox',
  chromium: 'chromium',
  discord: 'discord',
  code: 'code',
  vscode: 'code',
  'vs code': 'code',
  'visual studio code': 'code'
}

export async function appLaunch({ app: appName, args = [] } = {}) {
  if (!appName) return { error: 'app is required' }

  const name = String(appName).trim()
  const extraArgs = Array.isArray(args) ? args : []
  const win = process.platform === 'win32'
  if (win && !extraArgs.length) {
    try {
      return { success: true, message: await openOnWindows(name) }
    } catch (err) {
      return { error: `Could not open "${name}": ${err.message}` }
    }
  }

  // If it looks like a file path or URL, use xdg-open
  const isPath = !win && (name.startsWith('/') || name.startsWith('~') || name.startsWith('.') || name.startsWith('http'))
  const command = win ? windowsProgram(name) : isPath ? 'xdg-open' : (APP_NAME_MAP[name.toLowerCase()] || name)
  // Only a shell knows "~". The rest stays as it is: the card judged this path, and not what "x.desktop/." comes down to.
  const cmdArgs = isPath ? [name.replace(/^~(?=\/|$)/, () => homedir()), ...extraArgs] : extraArgs

  try {
    await new Promise((resolve, reject) => {
      const child = spawn(command, cmdArgs, { env: childEnv(), detached: true, stdio: 'ignore' })
      child.unref()
      const t = setTimeout(resolve, 800)
      child.once('error', (e) => { clearTimeout(t); reject(e) })
      child.once('exit', (code) => {
        clearTimeout(t)
        // xdg-open exits 0 immediately after handing off to the app; treat any early exit as ok.
        // Windows' explorer.exe says 1 when all went well.
        code === 0 || code == null || (win && /explorer\.exe$/i.test(command)) ? resolve() : reject(new Error(`exited with code ${code}`))
      })
    })
    return { success: true, message: `Launched ${command}${cmdArgs.length ? ' ' + cmdArgs.join(' ') : ''}` }
  } catch (err) {
    const hint = win && err.code === 'ENOENT' ? '. With arguments, Windows only starts a program by its full path (or one on the PATH). To open a file or a link, give that as the app' : ''
    return { error: `Failed to launch "${command}": ${err.message}${hint}` }
  }
}

// ---------------------------------------------------------------------------
// 4. process_list — list running processes (top by CPU)
// ---------------------------------------------------------------------------
export async function processList({ filter } = {}) {
  try {
    const wanted = String(filter || '').toLowerCase()
    if (process.platform === 'win32') {
      const processes = await windowsProcesses(wanted)
      return { processes, count: processes.length }
    }
    // Without a shell: a filter like $(…) would run as a command there, and this tool never asks first.
    const { stdout } = await execFileAsync('ps', ['aux', '--sort=-%cpu'], { timeout: 10_000, maxBuffer: 20_000_000 })
    const lines = stdout.trim().split('\n').slice(1) // the first one is the header
    const processes = lines.filter((l) => l.toLowerCase().includes(wanted)).slice(0, 20).map((line) => {
      const parts = line.trim().split(/\s+/)
      return {
        user: parts[0] || '',
        pid: parts[1] || '',
        cpu: parts[2] || '0',
        mem: parts[3] || '0',
        command: parts.slice(10).join(' ') || parts.slice(4).join(' ')
      }
    })
    return { processes, count: processes.length }
  } catch (err) {
    return { error: `process_list failed: ${err.message}` }
  }
}

// ---------------------------------------------------------------------------
// 5. process_kill — kill a process by PID or name
// ---------------------------------------------------------------------------
const PROTECTED = new Set(['init', 'systemd', 'systemd-journal', 'kthreadd', 'xorg', 'electron', 'chromium'])

export async function processKill({ target, signal: sig = 'TERM' } = {}) {
  if (target == null) return { error: 'target (PID or process name) is required' }

  const sigName = String(sig || 'TERM').replace(/^SIG/i, '').toUpperCase()
  if (!(`SIG${sigName}` in constants.signals)) return { error: `There is no signal called "${sig}". Use TERM or KILL.` }
  const targetStr = String(target).trim()
  if (process.platform === 'win32') return closeOnWindows(targetStr, sigName === 'KILL').catch((err) => ({ error: `Failed to kill "${targetStr}": ${err.message}` }))

  // Refuse PID 1
  if (targetStr === '1') return { error: 'Refusing to kill PID 1 (init/systemd).' }

  // Numeric: kill by PID
  if (/^\d+$/.test(targetStr)) {
    const pid = parseInt(targetStr, 10)
    if (pid <= 1) return { error: 'Refusing to kill PID 1 or 0.' }
    try {
      const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'comm=']).catch(() => ({ stdout: '' }))
      const commName = stdout.trim().toLowerCase()
      if (PROTECTED.has(commName)) return { error: `Refusing to kill ${commName} (PID ${pid}) — system-critical process.` }
      process.kill(pid, `SIG${sigName}`)
      return { success: true, message: `Sent ${sigName} to PID ${pid}${commName ? ` (${commName})` : ''}` }
    } catch (err) {
      return { error: `Failed to kill PID ${pid}: ${err.message}` }
    }
  }

  // Named: use pkill
  const name = targetStr.toLowerCase()
  if (PROTECTED.has(name) || name === 'init' || name === 'pid1') {
    return { error: `Refusing to kill "${name}" — system-critical process.` }
  }
  if (name === 'electron' || name === 'ghost-prime' || name === 'ghost') {
    return { error: `Refusing to kill "${name}" — that would close Ghost-Prime itself.` }
  }
  try {
    // pkill reads the name as a pattern: left as it is, "." or ".*" would close everything.
    await execFileAsync('pkill', [`-${sigName}`, '-x', '--', targetStr.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')])
    return { success: true, message: `Sent ${sigName} to process "${targetStr}"` }
  } catch (err) {
    return { error: err.code === 1 ? `No process named "${targetStr}" found.` : `Failed to kill "${targetStr}": ${err.message}` }
  }
}

// ---------------------------------------------------------------------------
// 6. network_status — network connectivity information
// ---------------------------------------------------------------------------
export async function networkStatus() {
  try {
    if (process.platform === 'win32') return await windowsNetwork()
    // 1. IP addresses
    let interfaces = []
    try {
      const { stdout: addrOut } = await execAsync('ip addr show', { timeout: 5_000 })
      // Parse each interface block
      const blocks = addrOut.split(/^\d+: /m).filter(Boolean)
      for (const block of blocks) {
        const nameMatch = block.match(/^(\S+):/)
        if (!nameMatch) continue
        const ifName = nameMatch[1]
        const ips = []
        for (const m of block.matchAll(/inet6?\s+([\d./a-fA-F:]+)/g)) ips.push(m[1])
        const state = /state UP/i.test(block) ? 'UP' : /state DOWN/i.test(block) ? 'DOWN' : 'UNKNOWN'
        if (ifName !== 'lo') interfaces.push({ name: ifName, addresses: ips, state })
      }
    } catch {}

    // 2. Default gateway
    let default_gateway = null
    try {
      const { stdout: routeOut } = await execAsync('ip route show default', { timeout: 5_000 })
      const gm = routeOut.match(/default via ([\d.a-fA-F:]+)/)
      if (gm) default_gateway = gm[1]
    } catch {}

    // 3. Connectivity test (ping 8.8.8.8)
    let connected = false
    let latency_ms = null
    try {
      const { stdout: pingOut } = await execAsync('ping -c1 -W2 8.8.8.8', { timeout: 8_000 })
      const latMatch = pingOut.match(/time=([\d.]+)\s*ms/)
      if (latMatch) {
        connected = true
        latency_ms = parseFloat(latMatch[1])
      } else if (/1 received/i.test(pingOut)) {
        connected = true
      }
    } catch {}

    return { connected, interfaces, default_gateway, latency_ms }
  } catch (err) {
    return { error: `network_status failed: ${err.message}` }
  }
}

// ---------------------------------------------------------------------------
// 7. memory_list — list all saved memories from the SQLite DB
// ---------------------------------------------------------------------------
// We open the DB directly (read-only style query) rather than going through db.js
// to avoid circular dependencies; db.js may not have exported a list-all function.
export function memoryList({ tag, limit = 50 } = {}) {
  try {
    const userData = app?.getPath?.('userData')
    if (!userData) return { error: 'App user-data path unavailable (not running in Electron).' }
    const dbPath = join(userData, 'ghost.db')
    if (!existsSync(dbPath)) return { memories: [], count: 0 }

    const db = new Database(dbPath, { readonly: true })
    const now = Date.now()
    const NOT_EXPIRED = '(expires_at IS NULL OR expires_at > ?)'
    const params = [now]

    let where = NOT_EXPIRED
    if (tag && String(tag).trim()) {
      where += ' AND tags LIKE ?'
      params.push(`%,${String(tag).trim().toLowerCase()},%`)
    }

    const capLimit = Math.max(1, Math.min(200, Number(limit) || 50))
    const rows = db
      .prepare(
        `SELECT id, type, content, importance, created_at, tags, expires_at
           FROM memories
          WHERE ${where}
          ORDER BY importance DESC, created_at DESC
          LIMIT ?`
      )
      .all(...params, capLimit)

    db.close()

    const memories = rows.map((r) => ({
      id: r.id,
      content: r.content,
      type: r.type,
      importance: r.importance,
      tags: r.tags ? r.tags.split(',').filter(Boolean) : [],
      created_at: new Date(r.created_at).toISOString(),
      expires_at: r.expires_at ? new Date(r.expires_at).toISOString() : null
    }))

    return { memories, count: memories.length }
  } catch (err) {
    return { error: `memory_list failed: ${err.message}` }
  }
}
