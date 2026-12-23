// The tools that ask the system for something, on Windows (tools/windows.js): the list of programs, closing one, the
// network, opening an app, a file or a link, and what pdf_read says without pdftotext. On Linux it says it is Windows and
// puts stand-ins for tasklist, taskkill, route, ping, powershell and explorer in the PATH, which answer as the real ones
// do in German: the point is that no word of it is read. On a real Windows only the checks at the end run, with the real
// programs. Those have not been tried yet.
// Run: node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-windows-tools.mjs
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir, homedir } from 'node:os'

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 500)}` : ''}`)
}

const onWindows = process.platform === 'win32'
Object.defineProperty(process, 'platform', { value: 'win32' })
const { shell } = await import('electron')
const { executeTool } = await import('../src/main/tools/index.js')
const { launchApp } = await import('../src/main/tools/screen.js')
let link = ''
shell.openExternal = async (url) => void (link = url)

const dir = mkdtempSync(join(tmpdir(), 'ghost-windows-'))
const file = (name) => join(dir, name)
const calls = (name) => (existsSync(file(`${name}.log`)) ? readFileSync(file(`${name}.log`), 'utf8') : '')
const PATH = process.env.PATH
const ask = async (name, args = {}) => (await executeTool(name, args)).output
// What was opened, and what the tool said to it.
const open = async (app, args) => {
  link = ''
  rmSync(file('explorer.exe.log'), { force: true })
  const said = await ask('app_launch', { app, args })
  for (let i = 0; i < 100 && /^Opened/.test(said) && !link && !calls('explorer.exe'); i++) await new Promise((r) => setTimeout(r, 20)) // it is only started
  return `${link || calls('explorer.exe').trim()} (${said})`
}

try {
  if (!onWindows) {
    // Each stand-in writes down what it was given, one argument a line. Their lists are in the old letters of cmd: ü is one byte.
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    const standIn = (name, script) => writeFileSync(join(bin, name), `#!/bin/sh\nPATH=/usr/bin:/bin\nprintf '%s\\n' "$@" >> '${file(name)}.log'\n${script}\n`, { mode: 0o755 })
    process.env.PATH = bin

    // --- Programs. A Linux has no numbers as high as these: should the real system ever be asked, nothing is hit.
    const programs = ['"System Idle Process","0","Services","0","8 K"', '"System","4","Services","0","3.228 K"', '"csrss.exe","5000700","Services","0","5.012 K"', '"explorer.exe","5006120","Console","1","189.456 K"', '"WINWORD.EXE","5008840","Console","1","251.004 K"', '"vlc.exe","5009001","Console","1","98.220 K"', '"M\x81ller.exe","5009100","Console","1","9.876 K"', '"chrome.exe","5007001","Console","1","1.310.112 K"', '"chrome.exe","5007002","Console","1","95\xff000 Ko"', '"Nicht zutreffend.exe","5007100","Console","1","Nicht zutreffend"']
    writeFileSync(file('tasks'), programs.join('\r\n') + '\r\n', 'latin1')
    standIn('tasklist', `cat '${file('tasks')}'`)
    // Word asks whether to save, so it only ends by force.
    standIn('taskkill', `
      for id in "$@"; do
        case "$id" in /F) force=1 ;; /PID) ;; *) [ "$id" = 5008840 ] && [ -z "$force" ] || { grep -av "\\",\\"$id\\"\\|\\"$id\\"," '${file('tasks')}' > '${file('left')}'; mv '${file('left')}' '${file('tasks')}'; } ;; esac
      done
      printf 'FEHLER: Der Prozess konnte nicht beendet werden.\\r\\n' >&2; exit 1`)
    const list = (await ask('process_list')).split('\n')
    check(list.length === 10 && /^\[5007001\] mem:[\d.]+% chrome\.exe$/.test(list[0]) && /WINWORD/.test(list[1]) && /explorer/.test(list[2]) && /vlc/.test(list[3]) && /\[5007002\]/.test(list[4]), 'process_list: the ones with the most memory first, however the numbers are written', list.join('\n'))
    check((await ask('process_list', { filter: 'CHROME' })).split('\n').length === 2 && (await ask('process_list', { filter: 'nothing' })) === 'No processes found.', '…only those with the name', await ask('process_list', { filter: 'CHROME' }))
    const closed = await ask('process_kill', { target: 'VLC' })
    check(closed === 'Closed vlc.exe' && calls('taskkill') === '/PID\n5009001\n', 'process_kill: asks a program to close, by its name, and looks whether it did', `${closed} ${calls('taskkill')}`)
    const word = await ask('process_kill', { target: '5008840' })
    check(/^WINWORD\.EXE was asked to close and is still open\..*KILL/.test(word), '…by its number; one that asks whether to save is not closed, and it says so', word)
    const forced = await ask('process_kill', { target: 'winword.exe', signal: 'KILL' })
    check(forced === 'Closed WINWORD.EXE' && /\/F\n\/PID\n5008840\n$/.test(calls('taskkill')), '…with KILL it is', forced)
    const before = calls('taskkill')
    const refused = [await ask('process_kill', { target: '*' }), await ask('process_kill', { target: 'csrss' }), await ask('process_kill', { target: '5006120' }), await ask('process_kill', { target: 'electron.exe' }), await ask('process_kill', { target: 'System' }), await ask('process_kill', { target: '5012345' })]
    check(/^No process named "\*"/.test(refused[0]) && refused.slice(1, 5).every((r) => /^Refusing/.test(r)) && /^No process with the number/.test(refused[5]) && calls('taskkill') === before, '…"*" is only a name, and what Windows needs stays', refused.join('\n'))

    // --- The network
    writeFileSync(file('route'), 'Schnittstellenliste\r\n 14...a4 c3 f0 12 34 56 ......Intel(R) Wi-Fi 6 AX201\r\n\r\nAktive Routen:\r\n     Netzwerkziel    Netzwerkmaske          Gateway    Schnittstelle Metrik\r\n          0.0.0.0          0.0.0.0   Auf Verbindung          10.8.0.2      5\r\n          0.0.0.0          0.0.0.0      10.0.0.138       10.0.0.23     55\r\n          0.0.0.0          0.0.0.0    192.168.178.1   192.168.178.23     35\r\n        127.0.0.0        255.0.0.0   Auf Verbindung         127.0.0.1    331\r\nSt\x84ndige Routen:\r\n  Keine\r\n', 'latin1')
    standIn('route', `cat '${file('route')}'`)
    standIn('ping', "printf '\\r\\nPing wird ausgef\\201hrt f\\201r 8.8.8.8 mit 32 Bytes Daten:\\r\\nAntwort von 8.8.8.8: Bytes=32 Zeit=23ms TTL=117\\r\\n\\r\\nPing-Statistik f\\201r 8.8.8.8:\\r\\n    Pakete: Gesendet = 1, Empfangen = 1, Verloren = 0\\r\\n'")
    const net = JSON.parse(await ask('network_status'))
    check(net.connected && net.latency_ms === 23 && net.default_gateway === '192.168.178.1' && Array.isArray(net.interfaces), 'network_status: the way out, the time and the connections', JSON.stringify(net))
    standIn('ping', "printf 'Antwort von 192.168.178.23: Zielhost nicht erreichbar.\\r\\n'")
    process.env.GHOST_ONLINE_CHECK_URL = 'http://127.0.0.1:9/' // nobody is there
    const cut = JSON.parse(await ask('network_status'))
    check(!cut.connected && cut.latency_ms === null, '…"not reachable" is no connection, though ping calls it an answer', JSON.stringify(cut))
    const server = createServer((_req, res) => res.end()).listen(0, '127.0.0.1')
    await new Promise((r) => server.once('listening', r))
    process.env.GHOST_ONLINE_CHECK_URL = `http://127.0.0.1:${server.address().port}/`
    const school = JSON.parse(await ask('network_status'))
    server.close()
    check(school.connected && school.latency_ms === null, '…a network that lets no ping out is one, when a page answers', JSON.stringify(school))

    // --- Opening things
    standIn('explorer.exe', 'exit 1')
    const report = file('a report, 50% & more.pdf')
    writeFileSync(report, '')
    check((await open(report)) === `"${report}" (Opened ${report})`, 'app_launch: a file by its path', await open(report))
    check((await open('~\\')) === `"${homedir()}" (Opened ${homedir()})`, '…~\\ is the home folder', await open('~\\'))
    const url = 'https://a.example/?q=1&b="2"'
    check((await open(url)) === `${url} (Opened ${url})`, '…a link as it is, with its & and "', await open(url))
    check(/^ \(Could not open .*no such file/.test(await open(file('setup'))), '…a file that is not there is not opened (Explorer would show Documents)', await open(file('setup')))
    process.env.SystemRoot = 'C:\\Windows'
    const own = [await open('calculator'), await open('Notepad.exe'), await open('Files'), await open('settings')].map((o) => o.split(' (')[0]).join(' ')
    check(own === '"C:\\Windows\\System32\\calc.exe" "C:\\Windows\\System32\\notepad.exe" "C:\\Windows\\explorer.exe" "ms-settings:"', "…Windows' own programs, whatever they are called there", own)
    const menu = [['Chrome Remote Desktop', 'Chrome._crx_x'], ['Editor', 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App'], ['Fotos', 'Microsoft.Windows.Photos_8wekyb3d8bbwe!App'], ['Google Chrome', 'Chrome'], ['Musik über alles', 'x.y'], ['PowerPoint', 'Microsoft.Office.POWERPNT.EXE.15'], ['VLC media player skinned', '{6D80}\\VideoLAN\\VLC\\vlc.exe -Iskins'], ['VLC media player', '{6D80}\\VideoLAN\\VLC\\vlc.exe'], ['Uninstall Paint 3', 'z'], ['Visual Studio Code', 'Microsoft.VisualStudioCode'], ['WhatsApp', '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App']]
    writeFileSync(file('menu'), menu.map((m) => m.join('\t')).join('\r\n') + '\r\n')
    standIn('powershell.exe', `cat '${file('menu')}'`)
    const wrong = []
    for (const [app, title] of Object.entries({ vlc: 'VLC media player', 'chrome.exe': 'Google Chrome', 'power point': 'PowerPoint', 'vs code': 'Visual Studio Code', whatsapp: 'WhatsApp', 'ÜBER musik': 'Musik über alles' })) {
      const said = await open(app)
      if (said !== `"shell:AppsFolder\\${menu.find((m) => m[0] === title)[1]}" (Opened ${title})`) wrong.push(said)
    }
    check(!wrong.length, 'app_launch: an app by its name in the Start menu, also one from the Store', wrong.join('  '))
    const photos = await open('photos')
    check(/not in the Start menu\. These are: Chrome Remote Desktop, Editor, Fotos,/.test(photos) && !/Uninstall/.test(photos), '…one that is not there: the names that are, for another language', photos)
    const nasty = 'x"; Remove-Item C:\\ -Recurse; "$(calc)&calc'
    const said = await open(nasty)
    check(/not in the Start menu/.test(said) && !calls('powershell.exe').includes('Remove-Item'), '…and a name is never part of a command', said)
    process.env.HOME = dir
    writeFileSync(file('.x.bat'), '')
    check(/not in the Start menu/.test(await open('.x.bat')), '…nor a file at home: the card asks only about paths', await open('.x.bat'))
    standIn('viewer.exe', '')
    const withArgs = await open(join(bin, 'viewer.exe'), ['a b.txt', '&calc', '"'])
    check(/Launched .*viewer\.exe/.test(withArgs) && calls('viewer.exe') === 'a b.txt\n&calc\n"\n', 'app_launch with arguments: a program gets each as it is', `${withArgs} ${calls('viewer.exe')}`)
    check(/full path/.test(await open('chrome', ['https://a.example/'])), '…and only a program can have them', await open('chrome', ['https://a.example/']))
    const launched = await launchApp({ command: 'gtk-launch whatsapp' }).then((r) => r.launched, (e) => e.message)
    check(launched === 'gtk-launch whatsapp' && /not in the Start menu/.test(await launchApp({ command: 'nothing' }).catch((e) => e.message)), 'launch_app: the same way', launched)

    // --- pdf_read
    const pdf = await ask('pdf_read', { path: report })
    check(/needs the program pdftotext/.test(pdf) && /winget install/.test(pdf) && !/apt-get/.test(pdf), 'pdf_read without pdftotext: what to install on Windows', pdf)
    standIn('pdftotext', "printf 'Syntax Warning: May not be a PDF file\\nSyntax Error: no trailer\\n' >&2; exit 1")
    const damaged = await ask('pdf_read', { path: report })
    check(damaged === 'pdftotext could not read this PDF: Syntax Error: no trailer', '…with it, a damaged PDF is not taken for a missing program', damaged)
  } else {
    // --- A real Windows
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    const list = await ask('process_list', { filter: String(child.pid) })
    check(list.includes(`[${child.pid}]`) && /node\.exe/.test(list), 'process_list finds a program that runs', list)
    const closed = await ask('process_kill', { target: String(child.pid), signal: 'KILL' })
    check(/^Closed node\.exe/.test(closed), 'process_kill ends it', closed)
    const net = JSON.parse(await ask('network_status'))
    check(typeof net.connected === 'boolean' && net.interfaces.every((i) => i.name && i.addresses.length), 'network_status answers', JSON.stringify(net))
    const menu = await open('there is no app called this')
    check(/not in the Start menu\. These are: .*,/.test(menu), 'app_launch reads the Start menu', menu)
  }
} catch (e) {
  check(false, 'the tools do not crash', e.stack || e.message)
} finally {
  process.env.PATH = PATH
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
