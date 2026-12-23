// "Are you sure?" before dangerous actions, in AUTO mode, for both brains.
//
// The design follows Mark-LV's core/confirm.py (FatihMakes, CC BY-NC 4.0; idea re-written here, no
// code copied): the confirmation must come from the INTERFACE, never from the model. A tool argument
// like confirmed=true is written by the model itself, so it guards nothing. Here a dangerous call
// stops inside the tool, the window shows a Confirm / Cancel card, and the call only runs when the
// user presses Confirm. Cancel, Stop, a closed window or 90 seconds of silence all mean "not done".
//
// Only things that are hard to take back are gated. Moving or writing files, volume, brightness and
// the like have undo (file-undo.js) or are harmless; an assistant that asks before everything is one
// nobody uses. A click at a point ({ x, y }) isn't judged: nothing here knows what is under it. The phone does (PHONE_LABEL).
//
// PLAN mode never reaches this (plan-gate.js blocks the call first); FULL AUTO skips it on purpose.
//
// Once a run has read text from outside (outside.js), AUTO asks about more: watched.js says what.
import { bareToolName, isReadOnlyCall } from './plan-gate.js'
import { answersCard, noteCommand, onWindows, runsDownload, watchedStep } from './watched.js'

export const CONFIRM_TIMEOUT_MS = 90_000

// Button and field words that mean money, messages or deletion. Matched on the label of the element
// the model is about to click (from the last page snapshot).
const RISKY_LABEL =
  /\b(send|pay|pay now|buy|buy now|purchase|place (?:your )?order|checkout|check out|confirm (?:payment|order|purchase)|donate|transfer|delete|remove account|post|publish|tweet|subscribe)\b/i

// The same for the buttons on the phone, in the languages its app speaks (English, French, Kinyarwanda, Swahili,
// German). They are WORDS in the phone app's Asking.kt, and a test there compares the two. The phone refuses a tap at
// a point, or by half a name, when one of these is on the button: then it comes back by the whole name, and asks here.
const PHONE_LABEL = new RegExp(
  `(?<!\\p{L})(?:${[
    'send|submit|post|publish|repost|retweet|tweet|share now|your story|(share|post) to (\\p{L}+ )?story|go live',
    'envoyer|soumettre|publier|poster|tweeter|partager maintenant|votre story|(partager|publier) (en|dans|à) (\\p{L}+ )?story',
    'k?ohereza|(gu)?tangaza',
    'tuma|wasilisha|chapisha',
    '(ab|ver)?senden|(ab|ver)?schicken|posten|twittern|veröffentlichen|einreichen|jetzt teilen|deine story|in (\\p{L}+ )?story teilen',
    'buy|pay|pay ?bill|purchase|check ?out(?! (time|date|our|my|this|these|the|what|how|more) ?)|order now|(?<!\\p{L} )order$|place (\\p{L}+ )?(order|bid)|complete (\\p{L}+ )?(order|purchase|payment|booking)|(make|proceed to|continue to) (\\p{L}+ )?payment|book now|reserve|donate|transfer|withdraw|cash ?out|top ?up|recharge(?! \\p{L})|(un)?subscribe|start ([\\p{L}\\d-]+ )*trial|(order|request) (an? )?(ride|taxi|cab|money|uber\\p{L}*|bolt)',
    "acheter|(?<!à )payer|commander|(passer|valider|finaliser) (la |ma |une )?commande|passer à la caisse|(procéder|passer) au paiement|réserver|demander une course|faire un don|transférer (de l'|des )?(argent|fonds)|(faire|effectuer) (un|le) (paiement|virement|transfert)|recharger (\\p{L}+ )?(compte|crédit|forfait)|(s'|se dés)abonner|abonnez-vous|se désinscrire",
    'k?ugura|gura|(kw)?ishyura|(ku)?bikuza',
    'nunua|lipa|lipia|agiza|hamisha|toa pesa|changia',
    'kaufen|(?<!zu )(be)?zahlen|zur kasse|(kauf|bestellung|abo) abschließen|bestellung (aufgeben|abschicken)|bestellen|buchen|reservieren|fahrt anfordern|spenden|überweisen|überweisung ausführen|auszahlen|abheben|aufladen|abonnieren|abbestellen',
    'delete|remove|uninstall|erase|discard|wipe|clear (\\p{L}+ )?(chats?|messages|conversations?|history|data|storage)|empty (the )?(recycle )?(trash|bin|spam)|format (\\p{L}+ )*(card|storage|drive)|(move|send) to (the )?(trash|bin)|factory (data )?reset|reset (phone|all settings|network settings)|cancel (\\p{L}+ )?(order|booking|reservation|subscription|membership|ride|trip)|(close|deactivate) (\\p{L}+ )?account|unfriend|(exit|leave) (the )?(group|channel|community)',
    "supprimer|effacer(?= \\p{L})|formater|désinstaller|retirer|vider (la |le |les )?(corbeille|discussions?|messages|historique)|(mettre|déplacer) (à|dans|vers) la corbeille|réinitialiser|résilier|annuler (la |ma |l')?(commande|réservation|abonnement|course)|quitter (le groupe|la communauté|la chaîne)",
    '(gu)?siba|(gu)?kuraho',
    'futa|ondoa|sanidua|(toka|ondoka) kwenye kikundi',
    'löschen|entfernen|deinstallieren|(papierkorb|verlauf|chats?) leeren|in den papierkorb|zurücksetzen|formatieren|verwerfen|kündigen|stornieren|(gruppe|community|kanal) verlassen',
    'call|dial|redial|answer',
    "(?<!me )(r)?appeler|appel (vocal|vidéo|audio)|décrocher|répondre à l'appel",
    '(gu)?hamagara|(kw)?itaba',
    'piga(?! \\p{L})|piga simu|pokea simu|simu ya (video|sauti)',
    'anrufen|(sprach|video)anruf',
    'install|allow|grant|authori[sz]e|while using the app|only this time|activate this device admin\\p{L}*',
    "installer|autoriser|lorsque vous utilisez l'appli(cation)?|uniquement cette fois(-ci)?",
    '(kw)?emerera',
    'sakinisha|ruhusu',
    'installieren|zulassen|erlauben|(während der|bei) nutzung der app|nur dieses mal',
    'confirm|approve|accept',
    "confirmer|valider|approuver|j'accepte|accepter",
    '(kw)?emeza|(kw)?emera',
    'thibitisha|idhinisha|kubali',
    'bestätigen|genehmigen|akzeptieren|annehmen'
  ].join('|')})(?!\\p{L})`,
  'iu'
)
// A button says little. A row of a list has other people's words in it: "Mom · Please call me when you get home · 10:42".
const isRiskyOnPhone = (text) => {
  const said = String(text ?? '').normalize().replace(/’/g, "'")
  const pieces = said.split(/\s[·•|]\s|\n/)
  const [parts, most] = pieces.length > 2 ? [pieces, 4] : [[said], 10]
  return parts.some((p) => (p.match(/\p{L}+/gu) || []).length <= most && PHONE_LABEL.test(p))
}

// Message boxes: filling one and pressing Enter sends the message.
const MESSAGE_FIELD = /\b(message|reply|comment|chat|tweet|post|write something)\b/i

// Shell commands that delete, power off or change system settings (for `curl … | sh`: runsDownload). Matched as
// whole words in the command line, so "address" does not count as "dd". /bin/rm, \rm and rm.exe are "rm" too.
const FOLDER = `(?:\\\\|[^\\s;&|(\`'"]*[\\\\/](?:s?bin|system32)[\\\\/])?`
const RISKY_COMMAND = new RegExp(
  [
    'rm', 'rmdir', 'del', 'erase', 'rd', 'remove-item', 'ri', 'shred', '(?<!\\b(?:run|yarn|pnpm|bun|ruff|dart|mix)\\s+)format', 'mkfs(?:\\.\\w+)?', 'dd', 'diskpart',
    '--?delete', '(?:-x\\s*|--?method\\s+|--request\\s+)delete', 'unlink', 'truncate', 'clear-(?:content|disk|recyclebin)', 'clc', 'format-volume', 'remove-partition',
    'shutdown', 'reboot', 'poweroff', 'halt', 'restart-computer', 'stop-computer',
    'reg\\s+(?:add|delete|import)', 'set-itemproperty', 'bcdedit', 'netsh', 'sc(?:\\.exe)?\\s+(?:stop|delete|config)',
    'stop-service', 'set-service', 'taskkill', 'stop-process', 'kill', 'pkill', 'killall',
    'invoke-expression', 'iex',
    'git(?:\\s+-c\\s+\\S+)*\\s+(?:push|reset\\s+--hard|clean|restore(?!\\s+--staged)|checkout\\s+(?:\\S+\\s+)?(?:--|-f|\\.))',
    'npm\\s+publish', 'chmod\\s+-r', 'chown\\s+-r', 'sudo', 'runas', 'start-process\\b.*-verb\\s+runas'
  ]
    .map((w) => `(?:^|[\\s;&|(\`'"])${FOLDER}${w}(?:\\.exe|\\.com)?(?=$|[\\s;&|)'"])`)
    .join('|'),
  'i'
)
// A file emptied by writing nothing to it (`: > notes.txt`), and the calls that delete from a line of Python, Node or .NET.
const EMPTIES_FILE = /(?:^|[;(|]|&&)\s*(?:(?::|\$null|cat\s+\/dev\/null)\s*)?>(?![>&|])/i
const CODE_DELETES = /\b(?:rmtree|os\.remove|rm|rmdir|unlink)(?:Sync)?\(|::Delete\(/
const isRisky = (cmd) => [RISKY_COMMAND, EMPTIES_FILE, CODE_DELETES].some((re) => re.test(cmd))
// Programs that run whatever they are given: shells and interpreters, terminal emulators (-e runs a
// command), and wrappers that start another program. Also the app_launch names that map to a terminal.
const INTERPRETER = /^(?:.*[\\/])?(?:(?:ba|z|da|k|fi|c|tc)?sh|cmd|powershell|pwsh|python[0-9.]*|node|deno|bun|perl|ruby|php|lua|tclsh|awk|gawk|mawk|busybox|osascript|wscript|cscript|mshta|rundll32|regsvr32|env|xargs|nohup|setsid|sudo|doas|pkexec|su|terminal|xterm|uxterm|gnome-terminal|konsole|x-terminal-emulator|xfce4-terminal|lxterminal|mate-terminal|terminator|tilix|alacritty|kitty|wezterm|foot|wt|conhost)(?:\.exe)?$/i
// What Windows only shows when app_launch opens it. Of anything else it may run what is in it, and it has too many kinds
// of programs (.scr, .hta, .lnk, .reg …) to list them. "\\server\file" asks as well: Windows signs in there.
const WINDOWS_SHOWS =
  /^(?:https?:\/\/.*|(?:[a-z]:|~|\.\.?)(?:[\\/](?:.*[\\/])?(?:[^\\/:.]*|[^\\/:]+\.(?:pdf|txt|md|csv|rtf|html?|docx?|xlsx?|pptx?|od[tsp]|zip|png|jpe?g|gif|webp|bmp|heic|svg|mp3|m4a|wav|flac|ogg|mp4|m4v|mkv|mov|avi|webm)))?)$/i
// A bare program name (discord, gtk-launch discord), with nothing else on the line.
const PLAIN_APP = /^(?:gtk-launch\s+)?[\w.+-]+$/i


const short = (s, n = 160) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

// The element a browser call names: its label, or else the words of its selector (#pay_now, #sendButton).
const labelOf = (a, lookupRef) =>
  [a.text, a.label, lookupRef(a.ref), String(a.selector || '').replace(/_|(?<=[a-z])(?=[A-Z])/g, ' ')].filter(Boolean).join(' ')

// What the user sees for a call that needs confirming, or null when it can just run.
// `lookupRef(ref)` returns the label of a browser element from the last snapshot (or '').
// `field` is the label of what was last clicked or filled: that is where Enter goes.
export function confirmationFor(name, args = {}, { lookupRef = () => '', field = '' } = {}) {
  const bare = bareToolName(name)
  const a = args && typeof args === 'object' ? args : {}
  switch (bare) {
    case 'file_delete':
      return { title: 'Delete a file', detail: short(a.path, 240) }
    case 'process_kill':
      return { title: 'Close a running program', detail: short(a.target || a.name || a.pid || JSON.stringify(a)) }
    case 'Bash': // Claude's own shell tools (claude-guard.js BUILTIN_SHELL_HOOK)
    case 'PowerShell':
    case 'Monitor':
    case 'terminal_run':
    case 'shell_run': {
      const cmd = String(a.command || '')
      const title = runsDownload(cmd, bare) ? 'Run something from the web' : isRisky(cmd) ? 'Run a risky command' : ''
      return title ? { title, detail: short(cmd, 300) } : null
    }
    // launch_app runs its text through `sh -c`; app_launch spawns a program with arguments. Opening an app
    // by name needs no card; anything more (arguments, a shell or terminal, chaining) is a command and asks.
    case 'launch_app': {
      const cmd = String(a.command || '').trim()
      const app = cmd.replace(/^gtk-launch\s+/i, '')
      return PLAIN_APP.test(cmd) && !INTERPRETER.test(app) && !isRisky(app) ? null : { title: 'Run a command', detail: short(cmd, 300) }
    }
    case 'app_launch': {
      const app = String(a.app || '').trim()
      const args = Array.isArray(a.args) ? a.args.map(String) : []
      // One file, folder or link, opened with its default app (xdg-open); not a script or a launcher file. (On Windows
      // "x.bat\" opens x.bat: a slash at the end doesn't make a folder of it.)
      const opensOne = !args.length && (onWindows() ? WINDOWS_SHOWS.test(app.replace(/(?<![\\/])[\\/]+$/, '')) : /^([/~.]|https?:)/i.test(app) && !INTERPRETER.test(app)
        && !/\.(desktop|sh|bash|zsh|py|pl|rb|php|js|mjs|jar|exe|com|bat|cmd|ps1|vbs|msi|appimage|run|bin|command)$/i.test(app))
      const plain = !args.length && /^[\w+-][\w.+ -]*$/.test(app) && !INTERPRETER.test(app) && !isRisky(app)
      return opensOne || plain ? null : { title: 'Run a program', detail: short([app, ...args].join(' '), 300) }
    }
    case 'browser_click': {
      const label = labelOf(a, lookupRef)
      return RISKY_LABEL.test(label) ? { title: `Click "${short(label, 60)}"`, detail: 'This may send, pay or delete something.' } : null
    }
    case 'phone_tap':
      return isRiskyOnPhone(a.text) ? { title: `Tap "${short(a.text, 60)}" on the phone`, detail: 'This may send, pay or delete something.' } : null
    case 'browser_fill': {
      if (!a.pressEnter) return null
      return MESSAGE_FIELD.test(labelOf(a, lookupRef)) ? { title: 'Send a message', detail: short(a.value, 240) } : null
    }
    case 'browser_press_key': {
      const enter = /\n/.test(a.text) || [a.keys, a.sequence].flat().some((k) => /(^|\+)\s*(enter|return)\s*$/i.test(k))
      return enter && MESSAGE_FIELD.test(field) ? { title: 'Send a message', detail: short(a.text || `Enter in "${field}"`, 240) } : null
    }
    default:
      return null
  }
}

// --- the on-screen part -------------------------------------------------------------------------
// index.js binds `send(channel, payload) -> boolean` (false when the window is gone) and `attention()`
// (bring the window forward). Tests bind a fake.
let ui = null
export function bindConfirmUi(binding) {
  ui = binding
}

const pending = new Map() // id -> { resolve, timer, cleanup }
let nextId = 1

// Called by index.js when the user presses Confirm or Cancel.
export function resolveConfirmation(id, accepted) {
  const p = pending.get(id)
  if (p) p.finish(accepted ? 'confirmed' : 'cancelled')
}

export function pendingConfirmations() {
  return [...pending.keys()]
}

// The open cards with their words, for the paired phone (browser-bridge.js GET /confirm). The phone
// is the user's own interface (token-gated, same as /task), not the model, so the rule above holds.
export function listConfirmations() {
  return [...pending.entries()].map(([id, p]) => ({ id, title: p.title, detail: p.detail, expiresAt: p.expiresAt }))
}

// Answer from the phone. Also closes the card in the window, which would otherwise stay up after
// the call already went ahead or was refused. Returns false when the id is not (or no longer) open.
export function resolveConfirmationRemote(id, accepted) {
  const p = pending.get(id)
  if (!p) return false
  ui?.send?.('confirm:close', { id })
  p.finish(accepted ? 'confirmed' : 'cancelled')
  return true
}

// Somewhere else to ask, besides the window: the Discord bot, for a run that came from Discord
// (discord/index.js). It gets { id, title, detail, timeoutMs } and returns true when it showed the question;
// the answer comes back through resolveConfirmationRemote. Whichever answer comes first counts.
let remote = null
export function setRemoteConfirm(fn) {
  remote = typeof fn === 'function' ? fn : null
}

// Ask the user. Resolves to 'confirmed' | 'cancelled' | 'timeout' | 'stopped' | 'no-window'.
export function askUser({ title, detail }, { signal, timeoutMs = CONFIRM_TIMEOUT_MS } = {}) {
  if (signal?.aborted) return Promise.resolve('stopped')
  const id = nextId++
  return new Promise((resolve) => {
    let done = false
    const finish = (outcome) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      pending.delete(id)
      if (outcome !== 'confirmed' && outcome !== 'cancelled') ui?.send?.('confirm:close', { id })
      resolve(outcome)
    }
    const onAbort = () => finish('stopped')
    const timer = setTimeout(() => finish('timeout'), timeoutMs)
    pending.set(id, { finish, title, detail, expiresAt: Date.now() + timeoutMs })
    signal?.addEventListener?.('abort', onAbort, { once: true })
    const shown = ui?.send?.('confirm:request', { id, title, detail, timeoutMs }) === true
    let sentRemote = false
    try {
      sentRemote = remote?.({ id, title, detail, timeoutMs }) === true
    } catch {}
    if (!shown && !sentRemote) return finish('no-window')
    try {
      ui.attention?.()
    } catch {}
  })
}

const REFUSED = {
  cancelled: 'The user pressed Cancel, so this was NOT done. Do not try it another way; ask what they want instead.',
  timeout: 'Nobody confirmed within 90 seconds, so this was NOT done. Tell the user it needs their OK (in the Ghost-Prime window, or with the buttons on Discord).',
  stopped: 'Not run: the user pressed Stop.',
  'no-window': 'This needs the user to confirm in the Ghost-Prime window, which is not open, so it was NOT done.'
}

const ONLY_USER =
  '[NOT DONE — Answer a card] Only the user answers "Are you sure?" cards: in the Ghost-Prime window, on the phone, or in a terminal they opened themselves. A command that does it, or that reads the key for it, never runs. Do not try it another way; if a card is waiting, tell the user.'

let lastField = '' // see confirmationFor

// The one check both brains call before a tool runs. Returns null to go ahead, or the text to hand
// back to the model as the (error) result of the call. `run` is the run's own object (setRunContext).
export async function confirmGate(name, args, { mode = 'auto', signal, lookupRef, run } = {}) {
  const bare = bareToolName(name)
  if (answersCard(bare, args)) return ONLY_USER
  // FULL AUTO skips the card on purpose; PLAN never gets here (plan-gate.js). Any other value, a typo
  // in DISCORD_MODE included, is treated as AUTO: fail closed, never open.
  if (mode === 'full' || mode === 'plan') return null
  const watched = run?.outside ? watchedStep(bare, args, run) : null
  const need = confirmationFor(name, args, { lookupRef, field: lastField }) || watched
  if (/^browser_(click|fill|navigate|use_tab)/.test(bare)) lastField = labelOf(args || {}, lookupRef || (() => ''))
  if (watched) need.detail = `${short(need.detail, 300)}\nThis task has read text from outside (${short(run.outside, 60)}), so Ghost-Prime asks first.`
  const outcome = need ? await askUser(need, { signal }) : 'confirmed'
  if (outcome === 'confirmed') {
    noteCommand(run, bare, args) // here, as a command that fails has brought its text in all the same
    return null
  }
  return `[NOT DONE — ${need.title}] ${REFUSED[outcome] || REFUSED.cancelled}`
}
