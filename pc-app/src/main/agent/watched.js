// What AUTO also asks about once a task has read text from outside (outside.js): a page, a search, the phone's screen, a
// download. Such text can hold an order for the AI, and what it would want is always much the same: send something away,
// read the keys, run what it brought along, or still be there next time. Ordinary work gets no card for it, as a page is
// read in nearly every task: scripts/smoke-watched.mjs has everyday commands that have to stay without one.
//
// This looks at the words of a call. It is a second look, not a wall: what a script does that the AI wrote itself, or a
// name that is only put together when the command runs, can't be seen here.
//
// No imports: the window loads confirm-gate.js, and this with it.

const SHELL = /^(?:Bash|PowerShell|Monitor|terminal_run|shell_run)$/
const SHELLS = '(?:ba|z|da|k|fi)?sh|pwsh|powershell'
const RUNNERS = `(?:${SHELLS}|cmd|python[\\d.]*|node|deno|bun|perl|ruby|php)`
// What can stand before a program: a bracket, its folder, and programs that only start another one.
const PLACE = `(?:[^\\s|;&"'(){}]*/)?`
const BEFORE = `(?:[({]\\s*|${PLACE}(?:sudo|env|nohup|setsid|stdbuf|busybox|exec|command|time|timeout|nice|xargs)\\s+(?:(?:-\\S+|\\w+=\\S*|\\d+[smh]?)\\s+)*)*${PLACE}`
// A program with nothing after it but "-" or "-s …": it runs what the pipe brings. A shell does with most of its options too.
const RUNS_PIPE = (names) => `\\|\\s*${BEFORE}(?:(?:${SHELLS})(?:\\s+(?:-o\\s+\\w+|--\\w+|-(?!\\w*[cs])\\w+))*|${names})(?:\\s+-s?(?:\\s[^|;&]*)?)?(?=["']|\\s*(?:$|\\d?>|[;&|)}]))`

// --- Reading a command line ------------------------------------------------------------------------
const PIECE = `\\\\[\\s\\S]|"(?:\\\\[\\s\\S]|[^"\\\\])*"|'[^']*'` // an escaped character, or something in quotes
const COMMAND = new RegExp(`(?:${PIECE}|[^"'\\\\;|&\\n])+`, 'g')
const WORD = new RegExp(`(?:${PIECE}|[^\\s"'\\\\])+`, 'g')
const INTO = /(?<!\d)\d*>{1,2}\s*("[^"]*"|'[^']*'|[^\s;|&<>"']*)/g // where the output goes: > notes.txt
const FRONT = /^(?:\w+=.*|time|env|nohup|exec|command|builtin|if|then|else|elif|do|while|until|!|[({]+)$/ // before the program

// The window uses confirm-gate.js too, and has no `process`.
export const onWindows = () => /^win/i.test(globalThis.process?.platform ?? globalThis.navigator?.platform ?? '')

// The part of a command that runs, read the way a shell does: without comments, and without documents (the lines after
// <<EOF, or PowerShell's @" … "@) that only go into a file. A document that something runs stands behind the rest, and so
// does one in which the shell runs a $(…) or `…`; quotes around EOF switch that off. Ways to hide a word are undone:
// cu''rl, $'curl', c`url in PowerShell, and ${IFS} for a space. |& is a pipe too.
const inPowerShell = (tool) => tool === 'PowerShell' || (onWindows() && !/^(?:Bash|Monitor)$/.test(tool))
const DOCUMENT = /(?<!<)<<-?[ \t]*(["']?)([a-z_]\w*)\1|(?<=^|[\s(=,])@(["'])(?=[ \t]*\n)/iy
const WRITES = /\b(?:set-content|add-content|out-file|new-item)\b/i
const READS_IT = new RegExp(`(?:^|[\\s|(/])(?:${RUNNERS}|ssh|xargs|eval|iex)(?=\\s|$)`, 'i') // a document for one of these runs
function whatRuns(command, powershell) {
  let text = String(command ?? '').replace(/\r/g, '')
  // There ` does what \ does elsewhere, and \ is nothing but a part of a path.
  if (powershell) text = text.replace(/\\/g, '/').replace(/`([\s\S])/g, (_, c) => (c === '\n' ? ' ' : /["']/.test(c) ? '' : c))
  text = text.replace(/\\\n/g, '').replace(/\|&/g, '|').replace(/\$\{?IFS\b\}?/g, ' ').replace(/(?<=\w)(?:''|"")(?=\w)/g, '')
  const kept = []
  const run = []
  const waiting = [] // documents that start on the next line
  let from = 0 // what follows isn't in `kept` yet
  let line = 0 // where this line starts
  let open = '' // the quotes and brackets that are open here
  const leaveOut = (at, to, instead = '') => {
    kept.push(text.slice(from, at), instead)
    from = to
  }
  const matchAt = (re, i) => {
    re.lastIndex = i
    return re.exec(text)
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    const top = open.at(-1)
    if (c === '\n') {
      for (const [at, [, quoted, end, here]] of waiting.splice(0)) {
        const last = matchAt(new RegExp(end ? `^[ \\t]*${end}[ \\t]*$` : `^${here}@`, 'gm'), i + 1)
        if (!last) break // it never ends, so nothing is left out
        const body = text.slice(i + 1, last.index)
        const around = text.slice(Math.max(line, at - 1000), at).split(/;|&&/).pop() + text.slice(at, i).split(/;|&&/)[0]
        const written = end ? !READS_IT.test(around) : WRITES.test(around + text.slice(last.index, last.index + 1000).split('\n')[0])
        if (!written) run.push(whatRuns(body))
        else if (!quoted && here !== "'" && /\$\(|`/.test(body)) run.push(whatRuns(body).replace(/^(?=[ \t]*["']?(?:\$\(|`))/gm, 'echo ')) // text, no command
        const stop = last.index + (end ? last[0].length : 0)
        leaveOut(i + 1, stop)
        i = end ? stop : stop + 1
      }
      line = i + 1
    } else if (top === "'") {
      if (c === "'") open = open.slice(0, -1)
    } else if (c === '\\') i++
    else if (c === '"') open = top === '"' ? open.slice(0, -1) : open + c
    else if (top === '"') {
      if (c === '(' && text[i - 1] === '$') open += c
    } else if (c === '(') open += c
    else if (c === ')') open = top === '(' ? open.slice(0, -1) : open
    else if (c === "'" && text[i - 1] === '$') {
      const inside = matchAt(/((?:\\[\s\S]|[^'\\])*)'/y, i + 1)?.[1] ?? ''
      leaveOut(i - 1, i + inside.length + 2, `'${inside.replace(/\\|'/g, '')}'`)
      i = from - 1
    } else if (c === "'") open += c
    else if (c === '#' && /^[\s;&|(]?$/.test(text[i - 1] ?? '')) {
      leaveOut(i, text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i))
      i = from - 1
    } else if ((c === '<' || c === '@') && !open.endsWith('((')) {
      const document = matchAt(DOCUMENT, i)
      if (!document) continue
      waiting.push([i, document])
      i += document[0].length - 1
    }
  }
  return [[...kept, text.slice(from)].join(''), ...run].join('\n')
}

// A command as its words, from the program on, without quotes and without where its output goes.
const HEAD = /^\s*(?:\$\w+\s*=\s*|\w+=\$\(|(?:function\s+[\w-]+\s*(?:\(\))?|[\w-]+\s*\(\))\s*\{)/ // $x = …, x=$(…, f() { …
function wordsOf(text) {
  const words = (text.replace(INTO, ' ').replace(/</g, ' ').replace(HEAD, '').match(WORD) || []).map((w) => w.replace(/["']/g, ''))
  while (words.length > 1 && FRONT.test(words[0])) words.shift()
  if (/^python/.test(words[0]) && words[1] === '-m') words.splice(0, 2) // python3 -m pip
  if (words[0] === 'git' && words[1] === 'grep') words.shift()
  if (words[0]) words[0] = words[0].toLowerCase().replace(/^[({]+|\.(?:exe|cmd)$/g, '')
  return words
}

// One way to write a path: a/./b, a//b, a/x/../b and a\b are a/b. Windows drops dots at the end.
function slashed(path) {
  let p = path.replace(/\\(?=\s)/g, '').replace(/\\/g, '/').replace(/\/(?:\.?\/)+/g, '/').replace(/(?<=\w)\.+$/, '')
  for (let before, n = 0; before !== p && n < 20; n++) p = (before = p).replace(/(^|\/)(?!\.\.\/)[^/]+\/\.\.(?:\/|$)/g, '$1')
  return p
}
const nameOf = (path) => slashed(String(path ?? '').replace(/["']/g, '')).split('/').pop()

// The single commands in a line, cut at ; & | and line ends, each with its words and its files, with the folder that a cd
// before it went to. What runs inside another one is a command of its own too: $(…), `…` and <(…), for which "$…" stands
// in the outer one, and text that a shell is given: bash -c "…", eval "…", bash <<< "…", echo "…" | sh.
const GIVEN_TEXT = new RegExp(`\\b(?:(?:${SHELLS})(?:\\.exe)?\\s(?:[^"']*\\s)?-(?:\\w*c|command)|cmd(?:\\.exe)?\\s+/c|eval|iex|(?:${SHELLS})\\s*<<<)\\s+([\\s\\S]+)`, 'i')
const TO_RUNNER = new RegExp(RUNS_PIPE(RUNNERS), 'i')
const inQuotes = (text) => text.replace(new RegExp(PIECE, 'g'), (q) => (q[0] === '\\' ? q[1] : q.slice(1, -1).replace(/\\(["\\$`])/g, '$1')))
function commandsIn(line, folder = '', deep = 0) {
  let text = line
  const inner = []
  for (let before, n = 0; before !== text && n < 20; n++) {
    before = text
    text = text.replace(/[$<>]\(([^()]*)\)|`([^`]*)`/g, (_, a, b) => {
      inner.push(a ?? b)
      return '$…'
    })
  }
  const there = (path) => slashed(folder && !/^(?:[-~$/\\]|[a-z]:)/i.test(path) ? `${folder}/${path}` : path)
  const read = (command, inside) => {
    const words = wordsOf(command)
    const files = words.map((w, i) => (i || /[\\/]/.test(w) ? there(w) : w))
    const into = [...command.matchAll(INTO)].map(([, to]) => there(to.replace(/["']/g, '')))
    if (/^(?:cd|pushd|set-location|sl)$/.test(words[0]) && !inside) folder = words.length > 1 ? files.at(-1).slice(-500) : ''
    const one = { text: command, words, said: words.join(' '), files, into, inside, folder }
    const given = GIVEN_TEXT.exec(command)?.[1] || (piped && /^(?:echo|printf)$/.test(words[0]) && command.replace(/^\s*\w+\s/, ''))
    return given && deep < 5 ? [one, ...commandsIn(whatRuns(inQuotes(given)), folder, deep + 1).map((c) => ({ ...c, inside: true }))] : [one]
  }
  const piped = TO_RUNNER.test(line)
  const cut = (t) => (t.match(COMMAND) || []).filter((c) => c.trim())
  return [...cut(text).flatMap((c) => read(c)), ...inner.flatMap(cut).flatMap((c) => read(c, true))]
}

// Commands that only say, look up or set something: their words name a program or a file, and use neither.
const ONLY_WORDS = /^(?:echo|printf|write-output|write-host|man|which|whereis|get-command|export|set|git (?:commit|tag|stash)|(?:apt|apt-get|dnf|pacman|brew|winget|choco|scoop|snap|flatpak) \S+)(?= |$)/
// Commands that name a file without showing what is in it, those that show it as well, and those that put it elsewhere.
const NAMES_IT = /^(?:(?:ls|dir|stat|test|\[\[?|chmod|chown|touch|mkdir|cd|pushd|set-location|ssh-keygen|ssh-add|code|source|\.|get-childitem|gci|test-path|git (?:add|rm|mv|status|check-ignore|ls-files))(?= |$)|find (?!.* -(?:exec|ok))|sed .*-(?:\w*i|-in-place))/
const SHOWS_IT = /^(?:(?:cat|less|more|head|tail|[ef]?grep|rg|ag|ack|findstr|select-string|sls|diff|wc|file|type|get-content|gc|get-item|get-itemproperty|bat|nl|git (?:diff|log|show)|reg query)(?= |$)|awk (?!.*(?:system|\|))|sed (?!.*-(?:\w*i|-in-place)))/
const SEARCHES = /^(?:[ef]?grep|rg|ag|ack|findstr|select-string|sls)$/
const COPIES = /^(?:cp|mv|copy|move|ren|rename|copy-item|move-item|rename-item)$/
const OPENS_IT = /^(?:xdg-open|open|start|explorer|invoke-item|ii|libreoffice|rm|del|remove-item)$/
const UNPACKS = /^(?:unzip|tar|7z|expand-archive)$/
const PIPED = /\|\s*(?:xargs|while|cat|%|foreach-object|get-content|gc)(?=\s|$)/i // what a list of files goes to

// What a search looks for, which is no file: grep -A 3 ".env" src, findstr /s /c:".env" *.js, sls -Path a.txt -Pattern ".env"
function soughtAt(words) {
  const named = words.findIndex((w, i) => /^-pattern$/i.test(words[i - 1]) || /^\/c:/i.test(w))
  return named > 0 ? named : words.findIndex((w, i) => i && !/^(?:-|\/\w$|\d+$)/.test(w) && !/^-(?:literal)?path$/i.test(words[i - 1]))
}
const targetAt = (words) => words.findIndex((w) => /^(?:-t|--target-directory|-[Dd]est\w*)$/.test(w)) + 1 || words.findLastIndex((w, i) => i && !w.startsWith('-')) // where a copy goes

// --- Keys and passwords, and what starts by itself ---------------------------------------------------
const paths = (list) => new RegExp(`(?:^|[\\s"'=:@/(,*])(?:${list.join('|')})`, 'i')
// Also what browsers keep of them. A public key, the list of known hosts and an example file are none.
const SECRET = paths([
  '\\.ssh(?!/(?:config|known_hosts|authorized_keys|[^\\s/]*\\.pub)\\b)(?![\\w.-])', 'id_(?:rsa|dsa|ecdsa|ed25519)(?![^\\s/]*\\.pub\\b)',
  '(?![^\\s/]*(?:cert|ca|chain|bundle|pub)[^\\s/]*\\.pem)[^\\s/]{1,99}\\.(?:pem|ppk|pfx|p12|kdbx|keystore)\\b', '\\.(?:aws|azure|gnupg|password-store)(?![\\w.-])', '\\.config/(?:gcloud|gh)(?![\\w.-])',
  'application_default_credentials\\.json', '\\.kube/config', '\\.docker/config\\.json', '[._]netrc', '\\.git-credentials', '(?<=(?:~|home|home/[^\\s/]+|users/[^\\s/]+|root|userprofile%?)/)\\.npmrc', '\\.pypirc',
  '\\.claude/\\.credentials', 'keyrings(?![\\w.-])', 'etc/shadow', 'microsoft/(?:credentials|protect|vault)\\b',
  '(?<=/)(?:login data|web data|local state)\\b', '(?:default|network|profile \\d+)/cookies\\b', 'cookies\\.sqlite', 'logins\\.json', 'key4\\.db',
  '\\.env(?:rc|\\.(?!(?:example|sample|template|dist|defaults?)\\b)[\\w.-]+)?(?![\\w.-])', 'ghost[^/]{0,20}/azure\\.json'
])
// Ghost's own tokens, which the extension, the phone and the "ghost" command line need for its bridge (bridge-token.js).
const TOKEN = paths(['ghost-prime.link\\b', '(?<=-name (?:\\S*/)?)(?:bridge|phone)-token(?![\\w.-])', 'bridge-config\\.json', '(?:\\.config|roaming|appdata%?|application support)/[^\\s/]*[*?][^\\s/]*/(?:bridge|phone)'])
const TOKEN_FILE = /(?:^|[\s/])(?:bridge|phone)-token(?=\s|$)/ // the same, as the file that a command shows or copies
// With a terminal, at login, or at a set time.
const STARTS_ITSELF = paths([
  '\\.(?:bashrc|bash_profile|bash_login|bash_aliases|profile|zshrc|zshenv|zprofile|zlogin|xprofile|xsessionrc|xinitrc)(?![\\w-]|\\.\\w)', 'config\\.fish', 'fish/conf\\.d',
  '\\.config/autostart', 'systemd/user', 'etc/(?:profile|environment|cron|init\\.d|rc\\.local|systemd|xdg/autostart)', 'spool/cron', '\\.ssh/authorized_keys', '\\.git/hooks/',
  '\\$profile\\b', '[\\w.]*profile\\.ps1', 'start menu/programs/startup', 'shell:(?:common )?startup', 'currentversion/(?:policies/explorer/)?run'
])

function reads(what, { words, said, files, inside }, line) {
  if (ONLY_WORDS.test(said) || (NAMES_IT.test(said) && !inside && !PIPED.test(line))) return false
  const other = COPIES.test(words[0]) ? targetAt(words) : SEARCHES.test(words[0]) ? soughtAt(words) : 0 // cp .env.example .env, grep ".env" src
  const aside = (word) => /^(?:--(?:env-file|exclude|ignore)|-(?:key)?out)(?:=|$)/.test(word) // settings a program is given, what is left out, a new key
  return what.test(files.filter((_, i) => i !== other && !aside(words[i]) && !aside(`${words[i - 1]}`.replace('=', '_'))).join(' '))
}

function changesStart({ words, said, files, into }) {
  if (words[0] === 'crontab') return !/ -l\b/.test(said)
  if (/^(?:at (?:-[fmqt]|now|noon|midnight|\d)|(?:batch|systemd-run|register-scheduled(?:task|job)|set-scheduledtask|new-service)(?= |$)|git config\b.* core\.(?:hookspath|sshcommand|fsmonitor)\b|schtasks\b.* \/(?:create|change)\b|sc create\b|systemctl\b.* (?:enable|link)\b|loginctl enable-linger)/i.test(said)) return true
  const looks = ONLY_WORDS.test(said) || SHOWS_IT.test(said) || (NAMES_IT.test(said) && words[0] !== 'sed') // sed -i writes
  return [...(looks ? [] : COPIES.test(words[0]) ? [files[targetAt(words)] ?? ''] : files), ...into].some((file) => STARTS_ITSELF.test(file))
}

// --- Sending ---------------------------------------------------------------------------------------
const FETCHES = new RegExp(`(?:^|[\\s"'(/\\\\])(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)(?:\\.exe)?["']?\\s((?:${PIECE}|[^"'\\\\;|&\\n])*)`, 'gi')
const LOCAL = '(?:localhost|127(?:\\.\\d+){3}|0\\.0\\.0\\.0|\\[?::1\\]?)'
const HERE = new RegExp(`^(?:https?://)?${LOCAL}(?:[:/?#]|$)`, 'i')
// Options with data, a file or a form: curl's short ones, which can stand together (-sd), long ones, and PowerShell's.
const SENDS = /^-[aBfgGiIjJklLnNOpqRsSvZ#\d]*(?:d|F|T(?!imeout))|^--(?:data|json|form|upload-file|url-query|post-|body-)/
const PS_SENDS = /^-(?:body|infile)$/i
const METHOD = /(?:^|\s)(?:-X|--request|--method|-method)[\s=]*["']?(?:post|put|patch)\b/i
// Options with a value after them, which isn't the address then, and those that say where to save the answer.
const TAKES = /^(?:-[a-zA-Z]*[dFHXoTubcAemwD]|--(?:data[\w-]*|json|form[\w-]*|header|request|output|upload-file|user|cookie|user-agent|max-time|connect-timeout|retry|write-out)|-(?:[Mm]ethod|[Bb]ody|[Cc]ontent[Tt]ype|[Hh]eaders|[Oo]ut[Ff]ile|[Ii]n[Ff]ile|[Ff]orm|[Tt]imeout[Ss]ec))$/
const TO = `[\\s=]+("[^"]*"|'[^']*'|\\S+)`
const CURL_SAVES = new RegExp(`(?:^|\\s)(?:-[a-zA-Z]*o|--output|-[Oo]ut[Ff]ile)${TO}`)
const WGET_SAVES = new RegExp(`(?:^|\\s)(?:-[a-zA-Z]*[OP]|--output-document|--directory-prefix|-[Oo]ut[Ff]ile)${TO}`)
const PRINTS = new RegExp(`(?:^|\\s)(?:-w|--write-out)${TO}`)
const isWget = (client) => /^wget$/i.test(client)
const savesTo = (client) => (isWget(client) ? WGET_SAVES : CURL_SAVES)

// Ghost's own bridge on this computer, which takes tasks. Any other server here is the user's own, as in web development.
const bridgePort = () => String(globalThis.process?.env?.GHOST_BRIDGE_PORT || 8731)
const toBridge = (text) => new RegExp(`${LOCAL}[:\\s]+${bridgePort()}\\b`, 'i').test(text)
function onlyHere(args) {
  const words = wordsOf(`x ${args}`).slice(1)
  const to = words.filter((w, i) => !w.startsWith('-') && !/^\d+$/.test(w) && !TAKES.test(words[i - 1] || ''))
  return to.length > 0 && to.every((w) => HERE.test(w))
}

// Names that the line itself gives a plain value are no news from this computer: for i in 1 2 3; do curl -O https://…/$i.jpg
const GIVEN = [
  /(?:^|[\s;&(])(\w+)=("[^"]*"|'[^']*'|\([^)]*\)|[^\s;&|]*)|\bfor\s+(\w+)\s+in\s+([^;\n]*)/g,
  /\$(\w+)\s*=\s*([^;\n]*)|\bforeach\s*\(\s*\$(\w+)\s+in\s+([^)]*)|(?<![^;\n|{])()([^;\n|{]*)\|\s*(?:%|foreach-object)\s*\{/gi // PowerShell: a bare word is a command here
]
function withoutGiven(line) {
  const names = new Map()
  const strip = (text) => text.replace(/\$\{?(\w+)/g, (it, name) => (names.get(name.toLowerCase()) ? '' : it))
  GIVEN.forEach((re, powershell) => {
    for (const match of line.matchAll(re)) {
      const [name = '', value] = match.slice(1).filter((group) => group !== undefined)
      const key = name.toLowerCase() || '_'
      const rest = strip(value.replace(/\$\(seq [\d\s-]+\)/g, ''))
      const plain = !/[$`*]/.test(rest) && !(powershell && /[a-z]/i.test(rest.replace(/"[^"]*"|'[^']*'/g, '')))
      names.set(key, plain && names.get(key) !== false)
    }
  })
  return strip
}

// curl and the like: with data or a file, with a method that sends, or with something of this computer in the address.
const fetchSends = (client, args, strip) =>
  !onlyHere(args) &&
  (wordsOf(`x ${args}`).some((w) => PS_SENDS.test(w) || (SENDS.test(w) && !(isWget(client) && /^-\w$/.test(w)))) || METHOD.test(args) || strip(args.replace(savesTo(client), ' ').replace(PRINTS, ' ')).includes('$'))

// Programs that reach another computer. rsync only with a host (host:folder), and nc -z only looks if a port is open.
const REACHING =
  '(?:(?:scp|sftp|ssh|sshpass|telnet|[lt]?ftp|rclone|gsutil|sendmail|msmtp|mutt|mailx?|socat|send-mailmessage)(?:\\.exe)?\\s+(?!-V\\b)[^\\s|]|' +
  'rsync\\s.*(?:[\\w.-]{2,}:(?!\\\\)|rsync:)|(?:x?copy|robocopy|copy-item|cp)\\s(?:.*\\s)?[\\\\/]{2}[\\w.-]{2,}[\\\\/]|aws\\s+s3\\s|openssl\\s+s_client|(?:dig|nslookup|ping)\\s.*\\$|' +
  'gh\\s+(?:gist|issue|pr|release|repo)\\s+(?:create|comment|edit|upload|review)\\b|gh\\s+api\\s.*\\s(?:-[fFX]|--(?:raw-)?field|--input|--method)|ghost\\s+pc\\s+(?!confirms\\b)|' +
  '(?:nc|ncat|netcat)(?:\\.exe)?\\s+(?!-\\w*z|(?:-\\w+\\s+)*(?:localhost|127\\.)))'
const REACHES = new RegExp(`^${REACHING}`, 'i')
// The same, started by something else: xargs, find -exec, timeout 5 …, system("…").
const STARTS = /(?:^|\s)(?:xargs|-exec(?:dir)?)\s|^(?:timeout|nice|watch|sudo)\s|\b(?:system|popen|run|call|check_\w+|exec\w*|spawn\w*)\(/i
const REACHES_THEN = new RegExp(`[\\s"'(;|&/\\\\\`]${REACHING}`, 'i')

function sends({ text, words, said }, strip) {
  if (/\/dev\/(?:tcp|udp)\/(?!localhost|127\.)/.test(text)) return true
  if ([ONLY_WORDS, SHOWS_IT, NAMES_IT].some((re) => re.test(said))) return false
  if (toBridge(text) || [...text.matchAll(FETCHES)].some(([, client, args]) => fetchSends(client, args, strip))) return true
  if (/:\/\/(?!localhost|127\.)\S*\$/.test(strip(words.slice(1).join(' ')))) return true // xdg-open https://…/?$(…)
  const line = [nameOf(words[0]), ...words.slice(1)].join(' ') // /usr/bin/ssh is ssh
  return REACHES.test(line) || (STARTS.test(line) && REACHES_THEN.test(text))
}

// Lines of Python, Node or .NET, looked at as a whole: the parts can be on different lines.
const CODE = /\b(?:python[\d.]*|node|deno|bun|perl|ruby|php)\b[^\n]*(?:\s-(?:c|e|p|r|-eval)\b|<<)|\]::|new-object/i
const ON_THE_WEB = /\b(?:requests|urllib\S*|https?|httpx|aiohttp|axios|fetch|net::http)\b/i
const GIVES = /\.(?:post|put|patch)\(|\b(?:method|request)\W{1,4}(?:post|put|patch)\b|\b(?:urlopen|request)\(.*\bdata\s*=/i
const MAILS = /\bsmtplib\b|\bsend(?:all|to)\(|\bupload(?:string|file|data|values)\b/i
const codeSends = (line) => CODE.test(line) && ((ON_THE_WEB.test(line) && GIVES.test(line)) || MAILS.test(line))
const codeRuns = (line, what) => CODE.test(line) && /(?<!\.)\b(?:exec|eval)\(/.test(line) && what.test(line)

// --- Running what came from the web ------------------------------------------------------------------
export const DOWNLOADS = /(?:^|[\\/\s"'=])downloads(?:[\\/\s"']|$)/i
const INSTALLS = /^(?:dpkg|rpm|pip[\d.]*|pipx|uvx?|npm|npx|pnpm|yarn|gem|cargo|java|msiexec|mshta|regsvr32)$/
const RUNS = new RegExp(`^(?:${RUNNERS}|source|\\.)$`)
const PROGRAM = /\.(?:exe|msi|com|scr|bat|cmd|ps1|vbs|js|hta|jar|py|lnk|reg)$/i
// A pipeline that runs text nobody can read here: fetched, decoded only when it runs, or what another program prints. A |
// in quotes is a part of a pattern (grep "bash|zsh").
const FETCHED = /\b(?:curl|wget|iwr|irm|invoke-\w+)\b/i
const DECODED = /\b(?:base64\s+(?:-\w*d\b|--decode)|b64decode|atob|frombase64string|fromhex|unhexlify|xxd\s+-\w*r)\b|["']base64["']/i
const ENCODED = /\b(?:powershell|pwsh)(?:\.exe)?\s(?:[^|]*[\s"',])?-e(?:c|nc\w*)?\s/i
const RUNS_TEXT = new RegExp(`\\b(?:eval|iex)\\b|(?<!\\.)\\bexec\\(|scriptblock\\]::create|\\b(?:${RUNNERS}|source)\\b[^|]*(?:<\\(|<<<|\\s-\\w*[ce]\\s*["']?(?:\\$\\(|\`))|` +
  `(?:^|[\\s({])\\.\\s+<\\(|\\|\\s*${BEFORE}(?:${SHELLS})\\s+-|^\\s*${BEFORE}["']?(?:\\$\\(|\`)`, 'i') // the last one: what $(curl …) prints is the command
const RUNS_NAME = new RegExp(`\\b(?:eval|(?:${SHELLS})\\s+(?:-\\w+\\s+)*-\\w*c)\\s+["']?\\$\\{?\\w+\\}?["']?\\s*(?:$|[|)}])`, 'i') // eval "$x"
const TO_SHELL = new RegExp(RUNS_PIPE('iex'), 'i')
const PIPELINE = new RegExp(`(?:${PIECE}|[^"'\\\\;&\\n])+`, 'g')
const pipesTo = (what, part) => what.test(part.replace(/"[^"]*"|'[^']*'/g, '""'))
// Where a program only prints or looks for what stands in quotes, that is no command: echo "curl … | sh" >> README.md
const said = (part) => wordsOf(part).join(' ')
const toRead = (part) => (ONLY_WORDS.test(said(part)) || SHOWS_IT.test(said(part)) ? part.replace(/"(?:\\[\s\S]|[^"\\$`]|\$(?!\())*"|'[^']*'/g, '""') : part)
const runsWith = (source) => (part) => source.test(part) && [RUNS_TEXT, TO_RUNNER].some((runs) => runs.test(toRead(part)))
const hidden = (part) => ENCODED.test(part) || RUNS_NAME.test(part) || runsWith(DECODED)(part) || (pipesTo(TO_SHELL, part) && !/^\s*(?:echo|printf|cat)\b[^|]*\|[^|]*$/.test(part))
/** Does a command run what it fetches, without a look at it: curl … | sh, bash <(curl …)? */
export const runsDownload = (command, tool) => (whatRuns(command, inPowerShell(tool)).match(PIPELINE) || []).some(runsWith(FETCHED))

// The names of what came from the web so far (`names`): what this command saves there, and what it renames or unpacks.
const isFetched = (path, names) => DOWNLOADS.test(path) || path.split('/').some((part) => names.has(part))
function addFetched(names, { text, words, said, files }) {
  const add = (file) => /\w/.test(nameOf(file)) && names.add(nameOf(file)).add(nameOf(file).replace(/(?:\.git|\.zip|\.t[gx]z|\.tar\.\w+|\.7z)$/i, '')) // also the folder it unpacks to
  if (COPIES.test(words[0]) || UNPACKS.test(words[0])) {
    if (!files.some((file, i) => i && isFetched(file, names))) return
    return add(files[UNPACKS.test(words[0]) ? words.findIndex((w) => /^(?:-d|-C|-[Dd]est\w*)$/.test(w)) + 1 : targetAt(words)])
  }
  if (/^git clone /.test(said)) {
    const from = words.findIndex((w) => /:\/\/|^[\w.-]+@/.test(w))
    const to = words[from + 1]
    return from > 0 && add(to && !to.startsWith('-') ? to : words[from].replace(/\/$/, ''))
  }
  const [, client, args] = [...text.matchAll(FETCHES)][0] || []
  if (!client || ONLY_WORDS.test(said)) return
  add(savesTo(client).exec(args)?.[1] || [...text.matchAll(INTO)].map((m) => m[1]).find((f) => f && !f.startsWith('/dev/')))
  add((wordsOf(`x ${args}`).find((w) => /^https?:|\.\w+\//i.test(w)) || '').replace(/[?#].*/, ''))
}

// The files a command runs: a script given to a shell or an interpreter, a package, or a program named with its folder.
function runBy({ words, files }) {
  const program = nameOf(words[0])
  const list = (word) => (/^pip/.test(program) ? /^(?:-[if]|--(?:extra-)?index-url|--find-links)$/ : /^--registry$/).test(word) // where it looks for packages
  if (INSTALLS.test(program)) return files.filter((_, i) => i && /[\\/]|\.\w+$/.test(words[i]) && !list(words[i - 1]))
  if (/^start(?:-process)?$/.test(program)) return files.filter((file) => PROGRAM.test(file)) // a document is only opened
  if (!RUNS.test(program)) return /[\\/]/.test(words[0]) && !/^\w+=|:\/\//.test(words[0]) ? [files[0]] : []
  const file = words.findIndex((w) => /^-f(?:ile)?$/i.test(w)) + 1 || words.findIndex((w, i) => i && !/^(?:-.+|\/\w|run)$/.test(w)) // "-" is what the pipe brings
  return file < 0 || /^-(?:\w*c|e|m|p|r|-eval|command)$/i.test(words[file - 1]) ? [] : [files[file] || '']
}

// The command that runs one of them, also by a pipe: cat ~/Downloads/a.txt | python3
function runsFetched(commands, line, fetched) {
  const names = new Set(fetched)
  const found = commands.find((command) => {
    addFetched(names, command)
    return runBy(command).some((file) => isFetched(file, names) || (/^\S*https?:\//.test(file) && !/^start/.test(command.words[0])))
  })
  return found || (pipesTo(TO_RUNNER, line) && commands.find((c) => c.files.some((file) => isFetched(file, names))))
}

// \\server\share: Windows signs in at that computer by itself, so a page that names one of its own learns who you are.
// Not meant: a drive or a pipe of this computer (\\?\C:, \\.\pipe) and its own Linux (\\wsl$).
const FAR = 'Open something on another computer'
const ELSEWHERE = /^[\\/]{2}(?:[?.][\\/]unc[\\/])?(?!localhost\b|127\.|wsl\.localhost\b)[\w-][\w.-]*[\\/]/i
const elsewhere = (path) => ELSEWHERE.test(String(path ?? '').trim())

// --- The answers -----------------------------------------------------------------------------------
// A terminal keeps its folder from one call to the next. terminal_run starts a new one each time.
const folderOf = (run, tool) => (tool === 'terminal_run' ? '' : run?.folder)

/**
 * Remembers what a command that is about to run brings in from outside. run.outside: where it gets text from, a site or
 * the Downloads folder. run.fetched: the names of what it saves from the web, to know it when a later command runs it.
 */
export function noteCommand(run, tool, args) {
  if (!run || !SHELL.test(tool)) return
  const line = whatRuns(args?.command, inPowerShell(tool))
  const commands = commandsIn(line, folderOf(run, tool))
  for (const command of commands) {
    const { text, said, words, files } = command
    addFetched((run.fetched ??= new Set()), command)
    if (run.outside || ONLY_WORDS.test(said)) continue
    const from = /^git clone /.test(said) ? said : [...text.matchAll(FETCHES)].map((m) => m[2]).find((rest) => !onlyHere(rest))
    if (from) run.outside = /https?:\/\/(?:[^\s/@]*@)?([^\s/"'?#$]+)/i.exec(from)?.[1] || 'the web'
    else if (/^gh (?:issue|pr|api|search|release|repo view)\b/.test(said)) run.outside = 'github.com'
    else if (files.some((file, i) => i && DOWNLOADS.test(file)) && !NAMES_IT.test(said) && ![COPIES, UNPACKS, OPENS_IT].some((re) => re.test(words[0]))) run.outside = 'the Downloads folder'
  }
  if (CODE.test(line) && ON_THE_WEB.test(line)) run.outside ||= 'the web'
  if (tool !== 'terminal_run') run.folder = commands.findLast((c) => !c.inside)?.folder ?? run.folder
}

// Which command of a line to ask about: { title, text }.
function commandStep(command, run, tool) {
  const line = whatRuns(command, inPowerShell(tool))
  const commands = commandsIn(line, folderOf(run, tool))
  const strip = withoutGiven(line)
  const step = (title, found) => found && { title, text: found.text ?? found }
  const pipelines = line.match(PIPELINE) || []
  return (
    step('Run something from the web', pipelines.find(runsWith(FETCHED)) || (codeRuns(line, ON_THE_WEB) && line) || runsFetched(commands, line, run.fetched)) ||
    step('Run a hidden command', pipelines.find(hidden) || (codeRuns(line, DECODED) && line)) ||
    step('Send something out with a command', commands.find((c) => sends(c, strip)) || (codeSends(line) && line)) ||
    step(FAR, inPowerShell(tool) && commands.find((c) => !ONLY_WORDS.test(c.said) && c.words.some(elsewhere))) ||
    step('Read a file with passwords or keys', commands.find((c) => reads(SECRET, c, line) || reads(TOKEN, c, line))) ||
    step('Change what starts by itself', commands.find(changesStart))
  )
}

const decoded = (url) => {
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

/** What to ask before this call, in a task that has read text from outside: { title, detail }, or null. */
export function watchedStep(tool, args, run = {}) {
  const a = args && typeof args === 'object' ? args : {}
  const ask = (title, detail) => (title ? { title, detail: String(detail ?? '').trim() } : null)
  const secret = (file) => ask([SECRET, TOKEN].some((re) => re.test(slashed(file))) && 'Read a file with passwords or keys', file)
  const starts = (path, detail) => ask(STARTS_ITSELF.test(slashed(String(path ?? ''))) && 'Change what starts by itself', detail)
  const path = String(a.path ?? a.file_path ?? '')
  const far = [path, a.directory, a.from, a.to].find((p) => elsewhere(p) && (/\\/.test(p) || inPowerShell(tool)))
  if (far) return ask(FAR, far)
  if (SHELL.test(tool)) {
    const { title, text } = commandStep(a.command, run, tool) || {}
    return ask(title, String(a.command).length > 300 ? `… ${text}` : a.command) // the card has room for 300 characters
  }
  switch (tool) {
    case 'Read':
    case 'Grep':
    case 'file_read':
    case 'file_grep':
      return secret([path || a.directory, a.glob].filter(Boolean).join('/'))
    case 'browser_navigate':
    case 'browser_read_pages': { // a file opened as a page
      const files = [a.url, a.urls].flat().filter((url) => /^\s*file:/i.test(url)).map(decoded)
      return ask(files.some((url) => elsewhere(url.replace(/^\s*file:/i, ''))) && FAR, files.join(' ')) || secret(files.join(' '))
    }
    case 'Write':
    case 'Edit':
    case 'file_write':
    case 'file_create':
    case 'file_edit':
      return starts(path, `${path}: ${a.content ?? a.new_string ?? a.new_text ?? ''}`)
    case 'file_move':
      return starts(a.to, `${a.from} → ${a.to}`) || secret(String(a.from ?? ''))
    case 'memory_save':
      return ask('Remember something for later', a.content)
    case 'action_later':
      return ask('Do something later by itself', a.task)
    default:
      return null
  }
}

/**
 * Does a command answer one of Ghost's own "Are you sure?" cards, or read the token that this takes? Only the user answers
 * them, so it never runs, in no mode. A script that does it in secret isn't seen here: it could as well do the deed itself.
 */
export function answersCard(tool, args) {
  if (!SHELL.test(tool) && !/^(?:launch_app|app_launch)$/.test(tool)) return false
  const line = whatRuns([args?.command, args?.app, args?.args].flat().join(' '), inPowerShell(tool))
  const bridge = new RegExp(`\\b${bridgePort()}\\b|GHOST_BRIDGE`, 'i').test(line)
  const handedOn = /\|\s*(?:nc|ncat|netcat|socat|telnet)\b/i.test(line)
  return commandsIn(line).some((command) => {
    const takes = SHOWS_IT.test(command.said) || COPIES.test(command.words[0])
    if (reads(TOKEN, command, line) || (takes && reads(TOKEN_FILE, command, line)) || (/^(?:cd|pushd|set-location|sl)$/.test(command.words[0]) && TOKEN.test(command.files.join(' ')))) return true
    if (!handedOn && [ONLY_WORDS, SHOWS_IT, NAMES_IT, /^gh /].some((re) => re.test(command.said))) return false
    const said = command.said.replace(/[\\^`]/g, '') // con\firm
    return /\bpc[\s,]+(?:-\S+\s+)*confirm\b/i.test(said) || (bridge && /\/confirm\b/i.test(said))
  })
}
