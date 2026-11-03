// The Windows branches of the Linux-only code, checked on Linux by pretending process.platform is
// 'win32' before the modules load (they read it at import time). Covers: Chrome found in Program
// Files / LocalAppData and its real profile path, links opened without cmd.exe (a URL's & survives),
// PowerShell multi-line commands, ~\ folders and the fallback markers, voice saying plainly that
// the mic is not ready on Windows instead of "spawn arecord ENOENT", and both brains told they are
// on Windows in PowerShell. A child process with the real platform checks Linux keeps its wording.
// Nothing here runs PowerShell or Chrome: the real Windows run is scripts/smoke-terminal-win.mjs.
// Run: node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-win32-paths.mjs
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}

// Linux first, in a child with the real platform: the prompt must read exactly as before.
const root = join(fileURLToPath(import.meta.url), '..', '..')
const linux = spawnSync(
  process.execPath,
  [
    '--no-warnings',
    '--import',
    './scripts/lib/register-offline-stubs.mjs',
    '-e',
    "import('./src/main/agent/provider.js').then((m) => console.log(JSON.stringify(m.buildSystemPrompt('claude') + m.buildSystemPrompt('gemini'))))"
  ],
  { cwd: root, encoding: 'utf8', env: { ...process.env, DISCORD_BOT_TOKEN: '' } }
)
const linuxPrompt = (() => {
  try {
    return JSON.parse(linux.stdout.trim().split('\n').pop())
  } catch {
    return ''
  }
})()
check(/Chrome OS \/ Crostini Linux machine/.test(linuxPrompt) && !/PowerShell/.test(linuxPrompt), 'Linux: the prompt still says Crostini and never PowerShell', linux.stderr || linux.stdout)

// From here on this process is "Windows".
const fake = mkdtempSync(join(tmpdir(), 'ghost-win32-'))
const programFiles = join(fake, 'Program Files')
const localAppData = join(fake, 'AppData', 'Local')
const chromeAt = (base) => join(base, 'Google', 'Chrome', 'Application', 'chrome.exe')
mkdirSync(localAppData, { recursive: true })
Object.defineProperty(process, 'platform', { value: 'win32' })
process.env.PROGRAMFILES = programFiles
process.env['PROGRAMFILES(X86)'] = join(fake, 'Program Files (x86)')
process.env.LOCALAPPDATA = localAppData
delete process.env.GHOST_CHROME_BIN
process.env.GEMINI_API_KEY = 'test-key' // Gemini voice would be picked on Linux; Windows must still say no
process.env.GHOST_VOICE_PROVIDER = 'gemini'

try {
  // --- browser.js -------------------------------------------------------------------------------
  const browser = await import('../src/main/tools/browser.js')
  check(browser.findChromeBinary() === null, 'no chrome.exe anywhere (and no `where` here) → null, not a crash')
  const userChrome = chromeAt(localAppData)
  mkdirSync(join(userChrome, '..'), { recursive: true })
  writeFileSync(userChrome, '')
  check(browser.findChromeBinary() === userChrome, 'a per-user install in LocalAppData is found', browser.findChromeBinary())
  const machineChrome = chromeAt(programFiles)
  mkdirSync(join(machineChrome, '..'), { recursive: true })
  writeFileSync(machineChrome, '')
  check(browser.findChromeBinary() === machineChrome, 'Program Files wins over LocalAppData', browser.findChromeBinary())
  process.env.GHOST_CHROME_BIN = userChrome
  check(browser.findChromeBinary() === userChrome, 'GHOST_CHROME_BIN wins over both', browser.findChromeBinary())
  delete process.env.GHOST_CHROME_BIN
  check(
    browser.DEFAULT_CHROME_PROFILE === join(localAppData, 'Google', 'Chrome', 'User Data'),
    'the default profile is %LOCALAPPDATA%\\Google\\Chrome\\User Data',
    browser.DEFAULT_CHROME_PROFILE
  )
  const url = 'https://www.youtube.com/results?search_query=a&sp=b'
  const [cmd, args] = browser.systemOpener(url, 'win32')
  check(cmd === 'rundll32' && args[0] === 'url.dll,FileProtocolHandler' && args[1] === url, 'Windows opens a link with the URL handler, & intact, no cmd.exe', JSON.stringify([cmd, args]))
  check(browser.systemOpener(url, 'linux')[0] === 'xdg-open', 'Linux still opens links with xdg-open')

  // --- jarvis.js (youtube_play fallback when Electron's shell is missing) -----------------------
  const jarvisSrc = readFileSync(join(root, 'src', 'main', 'tools', 'jarvis.js'), 'utf8')
  check(/'rundll32'/.test(jarvisSrc) && !/'cmd\.exe'/.test(jarvisSrc), 'youtube_play opens links on Windows without cmd.exe')

  // --- shell-sessions.js ------------------------------------------------------------------------
  const sh = await import('../src/main/tools/shell-sessions.js')
  const multi = '$x = 2\nWrite-Output "sum=$($x + 3)"'
  const one = sh.__test.asOneCommand(multi)
  const b64 = (/FromBase64String\('([^']+)'\)/.exec(one) || [])[1]
  check(!one.includes('\n') && one.startsWith('. ([scriptblock]::Create(') && Buffer.from(b64 || '', 'base64').toString('utf8') === multi, 'a multi-line command becomes one dot-sourced line', one)
  check(sh.__test.asOneCommand('Get-Date') === 'Get-Date', 'a one-line command is typed as is')
  check(sh.__test.resolveCwd('~\\') === homedir(), '~\\ means the home folder')
  const token = 'GTEST123'
  const [beg, end] = sh.fallbackMarkers(token, true)
  const begRe = new RegExp(`__BEG_${token}__`)
  const endRe = new RegExp(`__END_${token}_(-?\\d+)__`)
  check(!/printf/.test(beg + end) && /Write-Host/.test(beg) && /\$LASTEXITCODE/.test(end), 'the fallback markers are PowerShell, not printf', beg + ' | ' + end)
  check(!begRe.test(beg) && !endRe.test(end), 'the typed marker lines do not contain the markers themselves')
  // What PowerShell would print for them: string concatenation joins the pieces.
  const printedEnd = `__END_${token}_` + 3 + '__'
  check(begRe.test(`__BEG_${token}__`) && endRe.exec(printedEnd)?.[1] === '3', 'the printed end marker carries the exit code')
  const [lb, le] = sh.fallbackMarkers(token, false)
  check(lb === `printf '__BEG_%s__\\n' ${token}` && le === `printf '__END_%s_%d__\\n' ${token} "$?"`, 'bash keeps the same printf markers as before', lb + ' | ' + le)
  const rc = readFileSync(sh.ensurePsRc(), 'utf8')
  check(/function global:prompt/.test(rc) && /133;D;\$c/.test(rc) && /ProgressPreference/.test(rc) && rc.includes('\r\n'), 'the PowerShell init file has the OSC-133 prompt, no progress bars, CRLF lines')

  // --- voice/index.js ---------------------------------------------------------------------------
  const voice = await import('../src/main/voice/index.js')
  voice.startRecording()
  let micErr = ''
  try {
    await voice.stopRecordingAndTranscribe()
  } catch (e) {
    micErr = e.message
  }
  check(micErr === voice.WINDOWS_MIC_MESSAGE, 'the mic answers with the plain Windows message', micErr)
  check(!/arecord|enoent|mic|audio|device/i.test(micErr), 'the message has no words ChatInput maps to ChromeOS advice', micErr)
  // Windows' own voice (SAPI) goes through powershell.exe: there on a real Windows laptop, not on
  // Linux pretending. Without a Gemini key it is the only voice (Gemini plays in the app window).
  const hasPs = spawnSync('where', ['powershell.exe'], { stdio: 'ignore', windowsHide: true }).status === 0
  check(
    voice.ttsAvailable() === hasPs,
    hasPs ? "speech output is available through Windows' own voice" : 'speech output is reported unavailable (no PowerShell here, Gemini not bound)'
  )
  let spoke = 'ok'
  try {
    voice.speak('Hello there.')
    voice.stopSpeaking()
  } catch (e) {
    spoke = e.message
  }
  check(spoke === 'ok', 'speak() then Stop on Windows does not crash', spoke)

  // --- provider.js + tools/index.js: the brains know the shell ---------------------------------
  const { buildSystemPrompt } = await import('../src/main/agent/provider.js')
  const claude = buildSystemPrompt('claude')
  const gemini = buildSystemPrompt('gemini')
  check(/user's Windows laptop/.test(claude) && /Windows PowerShell, not bash/.test(claude), 'Claude is told it is on Windows, in PowerShell')
  check(/user's Windows laptop/.test(gemini) && /Windows PowerShell, not bash/.test(gemini), 'Gemini is told it is on Windows, in PowerShell')
  const { toolSpecs } = await import('../src/main/tools/index.js')
  const run = toolSpecs.find((t) => t.function.name === 'terminal_run')
  check(/PowerShell/.test(run?.function?.description) && !/Crostini/.test(run?.function?.description), "Gemini's terminal_run says PowerShell", run?.function?.description)
} catch (e) {
  fail++
  console.log('✗ crashed:', e.stack || e.message)
} finally {
  rmSync(fake, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
