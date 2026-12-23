// Ghost-Prime chat side panel. Two modes, picked in Settings:
//   - standalone (Gemini, Claude or Azure with the user's API key): agent.js runs the task right here
//     and acts in the tab this panel belongs to;
//   - the Ghost-Prime PC app: long-polls the app's local bridge for the mirrored transcript and
//     sends messages up via /task (same channel as right-click "Ask Ghost"). The app only mirrors
//     when you turn it on (its Settings → "Mirror chat to Chrome").
// The look is the Ghost-Prime UI kit's sidebar (ghost-prime.css); the toolbar popup (popup.js) reads
// this panel's status and can stop or pause its task through runtime messages.
import { PROVIDERS, runTask, listGeminiModels } from './agent.js'
import { azureAddress, azureCheck } from './azure.js'
import { icon, mark, h } from './icons.js'

let cfg = {} // where the PC app's bridge is, and its token
let seq = -1
let stopped = false
let localSent = false // user has sent from this panel while mirroring is off — keep their bubble

const base = () => `http://${cfg.host || '127.0.0.1'}:${cfg.port}`
const url = (path, params = '') => `${base()}${path}?token=${encodeURIComponent(cfg.token)}${params}`

const $ = (id) => document.getElementById(id)
const sbEl = $('sb')
const logEl = $('log')
const emptyEl = $('empty')
const emptyMsg = $('emptyMsg')
const hintEl = $('hint')
const boxEl = $('box')
const sendEl = $('send')
const composerEl = document.querySelector('.gp-composer')
const footEl = document.querySelector('.gp-sb-foot')

// The run bar and the composer float over the chat. Whoever is at its end stays there when they grow.
const dockEl = $('dock')
new ResizeObserver(() => {
  const atEnd = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 80
  sbEl.style.setProperty('--dock-h', `${dockEl.offsetHeight}px`)
  if (atEnd) logEl.scrollTop = logEl.scrollHeight
}).observe(dockEl)

// The service worker reads it (the app's own file first, see loadCfg in background.js), so that both always use the same.
async function loadCfg() {
  cfg = (await chrome.runtime.sendMessage({ type: 'ghost:cfg' }).catch(() => null)) || cfg
}

let connected = null // PC-app mode: null until the first poll answers or fails, then true, false or 'refused'
function setConnected(on) {
  if (connected === on) return
  connected = on
  refresh()
}

/** What is wrong when the PC app doesn't do what it was asked, and what helps. (r: its answer, null when there was none) */
function problemWith(r) {
  if (!r) return "The PC app doesn't answer. Start Ghost-Prime on this computer: this panel then connects by itself."
  if (r.status === 403) return "The PC app is running but refused this extension: it has another token. Restart the app, it writes the right one next to the extension. If that doesn't help, type the app's token into Bridge settings (in Settings)."
  return `The PC app answered with an error (${r.status}). Restart it and try again.`
}

// Render message text WITHOUT innerHTML (stays XSS-proof): plain text nodes, with http(s) URLs
// turned into real links. The trailing class excludes common sentence punctuation from the link.
const URL_RE = /https?:\/\/[^\s<>()]+[^\s<>().,!?:;'"]/g
function setBody(el, text) {
  el.textContent = ''
  const s = String(text)
  let last = 0
  for (const m of s.matchAll(URL_RE)) {
    if (m.index > last) el.appendChild(document.createTextNode(s.slice(last, m.index)))
    const a = document.createElement('a')
    a.href = m[0]
    a.textContent = m[0]
    a.target = '_blank'
    a.rel = 'noreferrer noopener'
    el.appendChild(a)
    last = m.index + m[0].length
  }
  if (last < s.length) el.appendChild(document.createTextNode(s.slice(last)))
}

// One chat bubble. `.msg` + data-role/content is what the mirror reconcile (renderMessages) keys on.
function buildMsg(role, content) {
  const cls = role === 'user' ? 'gp-msg-user' : role === 'system' ? 'gp-sys' : 'gp-msg-agent'
  const div = h('div', { class: `${cls} msg tx` })
  div.dataset.role = role
  div.dataset.content = content
  if (role === 'assistant') div.append(h('div', { class: 'gp-by' }, mark(), 'Ghost-Prime'))
  const body = h('div', { class: 'body' })
  setBody(body, content)
  div.appendChild(body)
  return div
}

// Reconcile the existing bubbles against the new transcript instead of rebuilding from scratch.
// Unchanged bubbles are left alone, a streaming bubble has only its body updated (no re-animation),
// and only genuinely new bubbles get created — so the panel no longer flickers/re-animates the
// whole conversation on every streamed token, and scroll position / text selection survive.
function renderMessages(messages) {
  const nodes = [...logEl.querySelectorAll('.msg')]
  let i = 0
  for (const m of messages) {
    if (!m || !m.content) continue
    const role = m.role === 'user' ? 'user' : m.role === 'system' ? 'system' : 'assistant'
    const content = m.content
    const node = nodes[i]
    if (node && node.dataset.role === role) {
      if (node.dataset.content !== content) {
        setBody(node.querySelector('.body'), content)
        node.dataset.content = content
      }
    } else {
      const fresh = buildMsg(role, content)
      node ? logEl.replaceChild(fresh, node) : logEl.appendChild(fresh)
    }
    i++
  }
  // Drop any leftover bubbles (history was reset / shrank).
  for (let j = nodes.length - 1; j >= i; j--) nodes[j].remove()
}

function showEmpty(on) {
  emptyEl.hidden = !on
}

function render(state) {
  const messages = (state && state.messages) || []
  // Stick to the bottom only if the user is already there (don't yank them up while they scroll back).
  const nearBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 80
  const prevCount = logEl.querySelectorAll('.msg').length

  if (!messages.length) {
    // Mirroring is off but the user just sent from here: don't wipe their optimistic bubble. The
    // reply is happening in the app (not mirrored back), so keep what's on screen and explain.
    if (state && state.mirroring === false && localSent) {
      showEmpty(false)
      hintEl.textContent =
        'Mirroring is off — your message went to the Ghost-Prime app and the reply shows there. Turn on “Mirror chat to Chrome” to see replies here.'
      return
    }
    showEmpty(true)
    emptyMsg.textContent = state && state.mirroring === false
      ? 'Mirroring is off. Turn on “Mirror chat to Chrome” in the Ghost-Prime app to see the conversation here.'
      : 'No messages yet — say hello below.'
    ;[...logEl.querySelectorAll('.msg')].forEach((n) => n.remove())
    hintEl.textContent = ''
    return
  }
  showEmpty(false)
  renderMessages(messages)
  hintEl.textContent = state && state.mirroring === false ? 'Live mirror is off in the app.' : ''
  if (nearBottom || logEl.querySelectorAll('.msg').length > prevCount) logEl.scrollTop = logEl.scrollHeight
}

async function poll() {
  while (!stopped && brain === 'app') {
    const r = await fetch(url('/chat', `&since=${seq}`)).catch(() => null)
    const state = r?.ok ? await r.json().catch(() => null) : null
    if (state) {
      setConnected(true)
      if (typeof state.seq === 'number') seq = state.seq
      render(state)
      continue
    }
    if (stopped || brain !== 'app') return
    setConnected(r?.status === 403 ? 'refused' : false)
    if (!emptyEl.hidden) emptyMsg.textContent = problemWith(r)
    else if (!hintEl.textContent.startsWith('Not sent.')) hintEl.textContent = problemWith(r)
    await new Promise((res) => setTimeout(res, 2000))
    await loadCfg() // a restarted app can have another token
    seq = -1 // and counts its chat from the start again
  }
}

async function send() {
  if (brain !== 'app') return sendLocal()
  const text = boxEl.value.trim()
  if (!text) return
  boxEl.value = ''
  hintEl.textContent = ''
  autoGrow()
  const sentBefore = localSent
  localSent = true
  // Optimistic echo so it feels instant even before the app mirrors it back. Built the same way as
  // server bubbles so the reconcile in render() adopts it (no duplicate) once the app mirrors it.
  const wasEmpty = !emptyEl.hidden
  showEmpty(false)
  const bubble = logEl.appendChild(buildMsg('user', text))
  logEl.scrollTop = logEl.scrollHeight
  const r = await fetch(url('/task'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: text })
  }).catch(() => null)
  if (r?.ok) return
  // It didn't get there: back into the box with it, in front of what was typed meanwhile.
  localSent = sentBefore
  bubble.remove()
  if (wasEmpty && !logEl.querySelector('.msg')) showEmpty(true)
  boxEl.value = [text, boxEl.value].filter(Boolean).join('\n')
  autoGrow()
  hintEl.textContent = `Not sent. ${problemWith(r)}`
}

function autoGrow() {
  boxEl.style.height = 'auto'
  boxEl.style.height = Math.min(boxEl.scrollHeight, 168) + 'px'
  sendEl.disabled = !running && !boxEl.value.trim()
}

sendEl.addEventListener('click', send)
boxEl.addEventListener('input', autoGrow)
boxEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    send()
  }
})
for (const chip of document.querySelectorAll('#chips .gp-chip')) {
  chip.addEventListener('click', () => {
    boxEl.value = chip.dataset.prompt
    autoGrow()
    send()
  })
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync') loadCfg()
  // What this panel saves itself is in `local` before it is written.
  else if (area === 'local' && Object.entries(changes).some(([k, c]) => k in LOCAL_DEFAULTS && (c.newValue ?? LOCAL_DEFAULTS[k]) !== local[k])) changedElsewhere()
})

// ---------- Settings ----------

// Local (not sync) storage: API keys must not travel to other signed-in devices.
const LOCAL_DEFAULTS = { brain: null, geminiKey: '', anthropicKey: '', geminiModel: PROVIDERS.gemini.defaultModel, anthropicModel: PROVIDERS.anthropic.defaultModel, azureBase: '', azureKey: '', azureModel: '', appControl: null, apiBase: '' }
let local = { ...LOCAL_DEFAULTS }
let brain = 'gemini'
const settingsEl = $('settings')

async function loadLocal(sameBrain) {
  local = await chrome.storage.local.get(LOCAL_DEFAULTS)
  // The app writes bridge-config.json into a copy it deployed: that copy defaults to app mode.
  const deployed = await fetch(chrome.runtime.getURL('bridge-config.json')).then((r) => r.ok, () => false)
  if (!sameBrain) brain = local.brain || (deployed ? 'app' : 'gemini')
  if (local.appControl == null) local.appControl = deployed
}

// Every window has its own panel, and they share the settings. Without this an old copy here would bring back, with the
// next Save, a key that was removed there, or remove a new one.
async function changedElsewhere() {
  const was = brain
  const wasReady = !!local[`${brain}Key`]
  const talking = running || logEl.querySelector('.tx') // a conversation goes on with the AI it began with
  saves++ // what is being checked here started from the old ones
  await loadLocal(talking)
  if (!talking && (was !== brain || wasReady !== !!local[`${brain}Key`])) startMode()
  else updateModeLabel()
  if (settingsEl.hidden) return
  $('appControl').checked = !!local.appControl
  showSettingsFor(segGet($('brain')))
  setSaved('')
}

// Segmented pickers (role=radiogroup of buttons).
const segGet = (el) => el.querySelector('[aria-checked="true"]')?.dataset.value
function segSet(el, v) {
  for (const b of el.querySelectorAll('[role="radio"]')) {
    const on = b.dataset.value === v
    b.setAttribute('aria-checked', String(on))
    b.tabIndex = on ? 0 : -1
  }
}
function segWire(el, onPick) {
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[role="radio"]')
    if (!b) return
    segSet(el, b.dataset.value)
    onPick(b.dataset.value)
  })
  el.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.preventDefault()
    const all = [...el.querySelectorAll('[role="radio"]')]
    const i = all.findIndex((b) => b.getAttribute('aria-checked') === 'true')
    const next = all[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? all.length - 1 : 1)) % all.length]
    segSet(el, next.dataset.value)
    next.focus()
    onPick(next.dataset.value)
  })
}

const BRAIN_HINT = {
  gemini: 'Runs right here with your own Google API key.',
  anthropic: 'Runs right here with your own Anthropic API key.',
  azure: 'Runs right here with a model on your own Azure resource, billed by Azure.',
  app: 'Shows the chat of the Ghost-Prime PC app on this computer. Turn on “Mirror chat to Chrome” in the app.'
}

function fillModels(list, chosen) {
  const sel = $('model')
  sel.textContent = ''
  for (const m of [...new Set([chosen, ...list])].filter(Boolean)) sel.append(new Option(m, m, false, m === chosen))
}

async function showSettingsFor(b) {
  const p = PROVIDERS[b]
  const azure = b === 'azure'
  $('brainHint').textContent = BRAIN_HINT[b] || ''
  $('providerCard').hidden = !p
  $('modelHint').textContent = ''
  askTrust(false)
  if (!p) return
  // Azure's saved key stays out of the form: it must not go along when the address is changed.
  $('key').value = azure ? '' : local[`${b}Key`] || ''
  $('key').placeholder = azure && local.azureKey ? 'Saved. Leave blank to keep it' : 'Paste your key'
  $('key').type = 'password'
  $('keyHint').textContent = p.keyHint
  $('forget').hidden = !(azure && local.azureKey)
  $('addressRow').hidden = $('deploymentRow').hidden = !azure
  $('modelRow').hidden = azure
  if (azure) {
    $('address').value = local.azureBase
    $('deployment').value = local.azureModel
    return
  }
  fillModels(p.models, local[`${b}Model`] || p.defaultModel)
  // Gemini: offer every chat model this key can use.
  if (b === 'gemini' && local.geminiKey) {
    const list = await listGeminiModels(local.geminiKey).catch((e) => e.message)
    if (segGet($('brain')) !== b) return // the user picked another AI meanwhile
    if (Array.isArray(list)) fillModels(list, local.geminiModel)
    else $('modelHint').textContent = list
  }
}

// "Use this address anyway": shown once Save finds that the address isn't Microsoft's, and only for that address.
function askTrust(on) {
  $('trustRow').hidden = !on
  $('trust').checked = false
}

/** The Azure form, tried out on Azure. → { patch, note } (note: it was too busy to tell); throws what is wrong. */
async function tryAzure() {
  const { base: address, host, known } = azureAddress($('address').value)
  const same = !!local.azureBase && new URL(local.azureBase).host === host // accepted before, and the saved key is its key
  if (!known && !same && !$('trust').checked) {
    askTrust(true)
    throw new Error(`${host} isn't one of Microsoft's Azure addresses, so your key would go to whoever runs it. If it's your own gateway, turn on "Use this address anyway" and save again.`)
  }
  const key = $('key').value.trim() || (same ? local.azureKey : '')
  const model = $('deployment').value.trim()
  if (!key) throw new Error(local.azureKey ? 'The address changed, so paste its key too.' : "Paste the resource's key too.")
  if (!model) throw new Error("Type the deployment's name. Azure AI Foundry lists it under Deployments.")
  // As installed, the extension may use every site and this asks nothing. Only if the user limited that does Chrome ask.
  if (!(await chrome.permissions.request({ origins: [`https://${host}/*`] }))) throw new Error(`Ghost-Prime can't reach ${host} unless Chrome lets it. Save again and choose Allow.`)
  const note = await azureCheck({ base: address, key, model })
  return { patch: { azureBase: address, azureKey: key, azureModel: model }, note }
}

function setSaved(text, warn) {
  $('saved').textContent = text
  $('saved').classList.toggle('warn', !!warn)
}

let saves = 0 // goes up with each Save, when the form is left and when the key is removed: an older check is then too late
function openSettings(open) {
  saves++
  settingsEl.hidden = !open
  logEl.hidden = !!open
  composerEl.hidden = footEl.hidden = !!open
  $('setBar').hidden = !open
  hintEl.hidden = !!open
  $('gear').setAttribute('aria-pressed', String(!!open))
  setSaved('')
  if (open) {
    settingsEl.scrollTop = 0
    segSet($('brain'), brain)
    segSet($('theme'), window.gpTheme?.get() || 'auto')
    segSet($('glass'), window.gpTheme?.glass() || 'auto')
    $('appControl').checked = !!local.appControl
    showSettingsFor(brain)
  }
  refresh()
}

$('gear').onclick = () => openSettings(settingsEl.hidden)
$('cancel').onclick = () => openSettings(false)
$('emptySettings').onclick = () => openSettings(true)
$('bridgeLink').onclick = () => chrome.runtime.openOptionsPage()
$('showKey').onclick = () => {
  const show = $('key').type === 'password'
  $('key').type = show ? 'text' : 'password'
  $('showKey').setAttribute('aria-label', show ? 'Hide key' : 'Show key')
}
segWire($('brain'), (b) => {
  saves++
  setSaved('')
  showSettingsFor(b)
})
segWire($('theme'), (v) => window.gpTheme?.set(v))
segWire($('glass'), (v) => window.gpTheme?.setGlass(v))
$('address').oninput = () => {
  askTrust(false)
  try {
    const { deployment } = azureAddress($('address').value)
    if (deployment) $('deployment').value = deployment // a Target URI names it
  } catch {} // not a whole address yet
}
$('forget').onclick = async () => {
  saves++
  local.azureKey = ''
  await chrome.storage.local.set({ azureKey: '' })
  showSettingsFor('azure')
  setSaved('Key removed')
  if (brain === 'azure') startMode()
}
$('save').onclick = async () => {
  const mine = ++saves
  const b = segGet($('brain')) || brain
  // The PC app's switch is saved on its own: a problem with Azure below must not hold it back.
  local.appControl = $('appControl').checked
  chrome.storage.local.set({ appControl: local.appControl })
  const patch = { brain: b }
  let note = null
  if (b === 'azure') {
    setSaved('Checking with Azure…')
    const tried = await tryAzure().catch((e) => ({ problem: e.message }))
    if (mine !== saves) return // the user went back or picked another AI: nothing is saved
    if (tried.problem) return setSaved(tried.problem, true)
    Object.assign(patch, tried.patch)
    note = tried.note
  } else if (PROVIDERS[b]) {
    patch[`${b}Key`] = $('key').value.trim()
    patch[`${b}Model`] = $('model').value
  }
  const was = brain
  const wasReady = !!local[`${brain}Key`]
  Object.assign(local, patch)
  await chrome.storage.local.set(patch)
  await loadLocal()
  if (b === 'azure' || patch.geminiKey) showSettingsFor(b) // show what was saved; refresh the model list for a new key
  setSaved(note ? `Saved. ${note}` : 'Saved', !!note)
  if (was !== brain || (!wasReady && local[`${brain}Key`])) startMode() // a first key also turns the welcome screen around
  else updateModeLabel()
  if (!note) setTimeout(() => openSettings(false), 600)
}

// ---------- Standalone chat ----------

let history = [] // provider-native conversation, kept until "New"
let historyFor = null // provider the history was built with (formats differ)
let running = null // AbortController of the task in flight
let task = null // its id: with it the service worker drops what this task still has on its way there
const drop = (waiting) => task && chrome.runtime.sendMessage({ type: 'ghost:drop', task, waiting }).catch(() => {})
addEventListener('pagehide', () => drop())
let paused = false // the user took over: the agent's next browser command waits
let waiting = null // 'approve' | 'ask' while a card waits for the user
let pendingDeny = null // denies the open approval card (Esc)
let stepNo = 0
let stepLabelNow = ''
let recentSteps = [] // last few steps, for the toolbar popup
let block = null // the live step list
let taskBlocks = []
let thinkingEl = null

const time = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

// Add a transcript element at the end (the "Thinking" row always stays last).
function append(el) {
  if (el !== block?.el) finishBlock()
  if (thinkingEl && thinkingEl.parentNode === logEl) logEl.insertBefore(el, thinkingEl)
  else logEl.appendChild(el)
  logEl.scrollTop = logEl.scrollHeight
}

function thinking(on) {
  if (on && running && !waiting) {
    if (!thinkingEl) {
      thinkingEl = h('div', { class: 'gp-thinking tx', role: 'status' }, mark('is-thinking'), h('span', { class: 'gp-shimmer', text: 'Thinking' }),
        h('span', { class: 'gp-think-dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')))
    }
    if (thinkingEl.parentNode !== logEl || logEl.lastElementChild !== thinkingEl) logEl.appendChild(thinkingEl)
    logEl.scrollTop = logEl.scrollHeight
  } else thinkingEl?.remove()
}

// Step labels come from agent.js (e.g. 'Clicking "Go"', 'Opening https://…'): quoted parts and
// sites are emphasised the way the design shows them.
function stepNodes(label) {
  const out = []
  const s = String(label)
  const re = /"([^"]*)"|(https?:\/\/[^\s]+)/g
  let last = 0
  for (const m of s.matchAll(re)) {
    if (m.index > last) out.push(s.slice(last, m.index))
    let shown = m[1]
    if (shown == null) {
      try {
        const u = new URL(m[2])
        shown = u.hostname.replace(/^www\./, '') + (u.pathname.length > 1 ? u.pathname.slice(0, 30) : '')
      } catch {
        shown = m[2]
      }
    }
    out.push(h('b', { text: shown || m[0] }))
    last = m.index + m[0].length
  }
  if (last < s.length) out.push(s.slice(last))
  return out
}

function newBlock() {
  const el = h('div', { class: 'gp-steps tx' })
  const head = h('div', { class: 'gp-steps-head' })
  const list = h('ol', { class: 'gp-steps-list' })
  el.append(head, list)
  const b = { el, head, list, items: [], open: true, live: true }
  b.render = () => renderBlock(b)
  taskBlocks.push(b)
  return b
}

function renderBlock(b) {
  const n = b.items.length
  const fails = b.items.filter((i) => i.state === 'fail').length
  const meta = `${n} step${n === 1 ? '' : 's'}${fails ? ` · ${fails} failed` : ''}`
  if (b.live) {
    b.head.replaceChildren(h('i', { class: 'gp-spin', style: 'width: 12px; height: 12px' }), 'Working', h('span', { class: 'gp-meta', text: meta }))
    return
  }
  const dots = h('span', { class: 'gp-sum-dots', 'aria-hidden': 'true' },
    b.items.slice(-14).map((i) => h('i', { class: i.state === 'fail' ? 'f' : i.state === 'run' ? 'r' : null })))
  const sum = h('button', { class: `gp-steps-sum${b.open ? ' is-open' : ''}`, type: 'button', 'aria-expanded': String(b.open) },
    dots, h('span', { text: `${n} step${n === 1 ? '' : 's'}` }),
    fails ? [h('span', { class: 'gp-sum-sep', text: '·' }), h('span', { text: `${fails} failed` })] : null,
    icon('chev', 'gp-sum-chev'))
  sum.onclick = () => {
    b.open = !b.open
    b.list.hidden = !b.open
    renderBlock(b)
  }
  b.head.replaceWith(sum)
  b.head = sum
  b.list.hidden = !b.open
}

// Collapse the current step list into its one-line summary (once something else follows it).
function finishBlock() {
  if (!block) return
  block.live = false
  block.open = false
  block.render()
  block = null
}

function addStep(label) {
  thinking(false)
  if (!block) {
    block = newBlock()
    append(block.el)
  }
  const b = block
  const st = h('span', { class: 'gp-st' }, h('i', { class: 'gp-spin' }))
  const txt = h('span', { class: 'gp-step-txt gp-shimmer' }, stepNodes(label))
  const li = h('li', { class: 'gp-step is-run' }, st, txt)
  const item = { label, state: 'run' }
  b.items.push(item)
  b.list.appendChild(li)
  b.render()
  stepNo++
  stepLabelNow = label
  recentSteps.push(item)
  recentSteps = recentSteps.slice(-3)
  logEl.scrollTop = logEl.scrollHeight
  refresh()
  return (ok, note) => {
    item.state = ok ? 'done' : 'fail'
    li.className = `gp-step ${ok ? 'is-done' : 'is-fail'}`
    txt.classList.remove('gp-shimmer')
    st.replaceChildren(icon(ok ? 'done' : 'close'))
    if (note) txt.appendChild(h('small', { text: note.slice(0, 160) }))
    b.render()
    thinking(true)
    refresh()
  }
}

function resolvedRow(kind, iconName, verb, what, strike) {
  return h('div', { class: `gp-resolved ${kind} tx`, role: 'status' },
    h('span', { class: 'gp-resolved-ic' }, icon(iconName)),
    h('span', { class: 'what' }, h('b', { text: verb }), ' · ', strike ? h('s', { text: what }) : what),
    h('time', { text: time() }))
}

const AMOUNT = /(?:[$€£¥]\s?\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s?(?:USD|EUR|GBP|CHF|CAD|AUD))/

// An approve/deny or question card; resolves with the user's answer.
function card(kind, title, details) {
  thinking(false)
  return new Promise((resolve) => {
    let done = false
    let el
    const finish = (v, row) => {
      if (done) return
      done = true
      waiting = null
      pendingDeny = null
      el.replaceWith(row)
      refresh()
      resolve(v)
      thinking(true)
    }
    if (kind === 'ask') {
      const secret = /password|passcode|\b(pin|code|otp|2fa|cvv|cvc)\b/i.test(title)
      const input = h('input', { class: `gp-field${/\b(pin|code|otp|2fa)\b/i.test(title) ? ' code' : ''}`, type: secret ? 'password' : 'text', 'aria-label': 'Your answer', autocomplete: 'off', spellcheck: 'false' })
      const go = () => {
        const v = input.value.trim()
        if (!v) return
        finish(v, secret ? resolvedRow('key', 'secure', 'Answered', h('span', { class: 'gp-mask', text: '••••••' })) : resolvedRow('ok', 'done', 'You answered', v))
      }
      const ok = h('button', { class: 'gp-btn gp-btn-primary', type: 'button', style: 'height: 38px', text: 'Send', onclick: go })
      input.onkeydown = (e) => e.key === 'Enter' && go()
      el = h('section', { class: 'gp-ask tx', role: 'group', 'aria-label': 'Ghost-Prime needs your input' },
        h('div', { class: 'gp-ask-head' }, icon('input'), h('p', { class: 'gp-kicker', text: 'Ghost-Prime needs your input' })),
        h('p', { class: 'gp-ask-q', text: title }),
        h('div', { class: 'gp-ask-row' }, input, ok),
        h('p', { class: 'gp-ask-help' }, icon('secure'), `Sent to ${PROVIDERS[brain]?.label.split(' ')[0] || 'the AI'} so the task can go on. Not stored by Ghost-Prime.`))
      waiting = 'ask'
      append(el)
      setTimeout(() => input.focus(), 50)
      running?.signal.addEventListener('abort', () => finish('The user stopped the task.', resolvedRow('no', 'close', 'Stopped', title, true)))
    } else {
      const amt = (title + ' ' + (details || '')).match(AMOUNT)?.[0]
      const host = hostOf(tabInfo.url)
      const approve = () => finish(true, resolvedRow('ok', 'done', 'Approved', title))
      const deny = () => finish(false, resolvedRow('no', 'close', 'Denied', title, true))
      el = h('section', { class: 'gp-approve tx', tabindex: '-1', 'aria-label': 'Needs your approval' },
        h('span', { class: 'gp-approve-ring', 'aria-hidden': 'true' }),
        h('div', { class: 'gp-approve-head' },
          h('span', { class: 'gp-approve-icon' }, icon('approval')),
          h('div', {}, h('p', { class: 'gp-kicker', text: 'Needs your approval' }), h('h3', { class: 'gp-approve-title', text: 'Approve this action?' }))),
        h('div', { class: `gp-approve-what${amt ? '' : ' no-amt'}` },
          h('span', { class: 'gp-approve-verb', text: 'Ghost-Prime wants to' }),
          h('span', { class: 'gp-approve-item', text: title }),
          amt ? h('span', { class: 'gp-approve-amt', text: amt }) : null),
        details ? h('p', { class: 'gp-approve-desc', text: details }) : null,
        h('dl', { class: 'gp-approve-dl' }, host ? h('div', {}, h('dt', { text: 'Site' }), h('dd', { text: host })) : null),
        h('div', { class: 'gp-approve-actions' },
          h('button', { class: 'gp-btn gp-btn-glass', type: 'button', onclick: deny }, icon('close'), 'Deny', h('kbd', { class: 'gp-kbd', text: 'Esc' })),
          h('button', { class: 'gp-btn gp-btn-primary', type: 'button', onclick: approve }, icon('done'), 'Approve', h('kbd', { class: 'gp-kbd on-accent' }, icon('enter')))),
        h('p', { class: 'gp-approve-note', text: 'Nothing happens until you choose.' }))
      // Enter approves only while focus is on the card itself (never from the composer).
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target === el) approve()
      })
      waiting = 'approve'
      pendingDeny = deny
      append(el)
      setTimeout(() => el.focus({ preventScroll: true }), 50)
      running?.signal.addEventListener('abort', () => finish(false, resolvedRow('no', 'close', 'Stopped', title, true)))
    }
    refresh()
  })
}

// The tab to work in: the active tab of the window this panel belongs to.
async function panelTab() {
  const pinned = Number(new URLSearchParams(location.search).get('tab')) // tests open the panel as a page
  if (pinned) return pinned
  const win = await chrome.windows.getCurrent()
  const [t] = await chrome.tabs.query({ active: true, windowId: win.id })
  return t?.id
}

// The "This tab" chip in the composer: favicon + site of the tab Ghost-Prime acts in. While a task runs that is the
// task's own tab, whichever one the user looks at meanwhile; the approval card names its site too.
let tabInfo = { id: null, url: '', title: '' }
let taskTab = null
async function updateCtx() {
  try {
    const id = taskTab ?? (await panelTab())
    const t = id != null ? await chrome.tabs.get(id) : null
    tabInfo = { id, url: t?.url || '', title: t?.title || '' }
    const host = hostOf(tabInfo.url)
    $('ctxLabel').textContent = host || 'This tab'
    const ctx = $('ctx')
    ctx.title = `Ghost-Prime works in this tab${t?.title ? `: ${t.title}` : ''}`
    const fav = /^(https?|data):/.test(t?.favIconUrl || '') ? h('img', { src: t.favIconUrl, alt: '' }) : icon('globe')
    ctx.firstElementChild.replaceWith(fav)
    fav.addEventListener?.('error', () => fav.replaceWith(icon('globe')))
  } catch {}
  broadcast()
}
chrome.tabs.onActivated.addListener(updateCtx)
chrome.tabs.onUpdated.addListener((id, info) => {
  if (id === tabInfo.id && (info.url || info.title || info.favIconUrl)) updateCtx()
})

// The user takes over: the agent's next browser action waits (agent.js asks ready() before each one) until Resume.
let held = [] // the actions that wait
function setPaused(on, cancel) {
  if (!running && on) return
  paused = !!on
  if (paused) drop(true) // what still waits for its turn in the tab must not begin now; it goes out again after Resume
  else for (const go of held.splice(0)) go()
  document.documentElement.classList.toggle('is-paused', paused)
  if (running && !cancel) append(h('div', { class: 'gp-note-line tx' }, paused ? icon('takeOver') : icon('resume'), paused ? `You took over at ${time()}` : `Ghost-Prime resumed at ${time()}`))
  refresh()
}
$('takeover').onclick = () => setPaused(!paused)

function stopTask() {
  if (!running) return
  running.abort()
  drop()
  if (paused) setPaused(false, true)
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  if (!settingsEl.hidden) return openSettings(false)
  if (pendingDeny) return pendingDeny()
  if (running) stopTask()
})

// Header, run bar, composer and footer follow one status.
function refresh() {
  let state = 'idle'
  let text = 'Ready'
  if (brain === 'app') {
    state = connected === true ? 'idle' : 'paused'
    text = connected == null ? 'Connecting…' : connected === 'refused' ? 'The PC app refused this extension' : connected ? 'Connected to the PC app' : 'Waiting for the PC app…'
  } else if (!local[`${brain}Key`]) {
    text = 'Add your API key in Settings'
  }
  if (running) {
    if (paused) [state, text] = ['paused', 'Paused · you have control']
    else if (waiting === 'approve') [state, text] = ['waiting', 'Waiting for your approval']
    else if (waiting === 'ask') [state, text] = ['waiting', 'Waiting for your answer']
    else if (thinkingEl?.isConnected || !stepNo) [state, text] = ['working', 'Thinking…']
    else [state, text] = ['working', `Working · step ${stepNo}`]
  }
  sbEl.className = `gp-sb gp-panel-sb is-${state}`
  $('sbMark').setAttribute('class', `gp-mark is-${state === 'working' && (thinkingEl?.isConnected || !stepNo) ? 'thinking' : state}`)
  $('status').textContent = text

  const bar = $('runbar')
  bar.hidden = !running || !settingsEl.hidden
  if (running) {
    $('runLive').hidden = paused
    $('runLive').className = waiting ? 'gp-live wait' : 'gp-live'
    $('runHand').hidden = !paused
    $('runTitle').textContent = paused ? 'You have control.' : waiting ? 'Waiting for you' : 'Working…'
    $('runSub').textContent = paused ? 'Ghost-Prime is paused.' : waiting === 'approve' ? 'Approve or deny to go on' : waiting === 'ask' ? 'Answer to go on' : stepLabelNow || 'Thinking about the next step'
    const t = $('takeover')
    t.className = `gp-btn ${paused ? 'gp-btn-primary' : 'gp-btn-glass'} sm`
    t.replaceChildren(icon(paused ? 'resume' : 'takeOver'), paused ? 'Resume' : 'Take over')
    t.disabled = !!waiting && !paused
  }
  window.GpGlass?.flow(!!running && !paused) // the silk moves while the agent does
  sendEl.classList.toggle('is-stop', !!running)
  sendEl.setAttribute('aria-label', running ? 'Stop Ghost-Prime (Esc)' : 'Send')
  sendEl.disabled = !running && !boxEl.value.trim()
  boxEl.placeholder = running ? (paused ? 'Paused. Resume or stop first…' : 'Ghost-Prime is working…') : 'Ask Ghost-Prime to do anything…'
  $('footR').textContent = running ? (paused ? 'Paused' : 'Esc to stop') : 'Shift+Enter for a new line'
  broadcast()
}

// Tell an open toolbar popup what this panel is doing.
let myWindow = null
chrome.windows.getCurrent().then((w) => { myWindow = w.id; broadcast() }, () => {})
function panelStatus() {
  return {
    brain,
    running: !!running,
    paused,
    waiting,
    stepNo,
    status: $('status').textContent,
    steps: recentSteps.map((s) => ({ label: s.label, state: s.state })),
    tab: { id: tabInfo.id, url: tabInfo.url, title: tabInfo.title }
  }
}
function broadcast() {
  if (myWindow == null) return
  chrome.runtime.sendMessage({ type: 'ghost:panel-status', windowId: myWindow, status: panelStatus() }).catch(() => {})
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== 'ghost:panel' || sender.id !== chrome.runtime.id || msg.windowId !== myWindow) return
  if (msg.action === 'stop') stopTask()
  else if (msg.action === 'takeover') setPaused(true)
  else if (msg.action === 'resume') setPaused(false)
  sendResponse(panelStatus())
})

function setRunning(on) {
  boxEl.disabled = on
  refresh()
}

async function sendLocal() {
  if (running) {
    stopTask()
    return
  }
  const text = boxEl.value.trim()
  if (!text) return
  const p = PROVIDERS[brain]
  const key = local[`${brain}Key`]
  if (!key) {
    openSettings(true)
    setSaved(`Add your ${p.needs} first.`, true)
    return
  }
  if (historyFor !== brain) {
    history = []
    historyFor = brain
  }
  boxEl.value = ''
  autoGrow()
  showEmpty(false)
  hintEl.textContent = ''
  append(buildMsg('user', text))
  running = new AbortController()
  task = crypto.randomUUID()
  stepNo = 0
  stepLabelNow = ''
  recentSteps = []
  taskBlocks = []
  setRunning(true)
  thinking(true)
  refresh()
  try {
    taskTab = await panelTab()
    const answer = await runTask({
      provider: brain, key, model: local[`${brain}Model`] || p.defaultModel, base: brain === 'azure' ? local.azureBase : local.apiBase || undefined,
      history, prompt: text, tabId: taskTab, signal: running.signal, task,
      ui: {
        step: addStep,
        approve: (action, details) => card('approve', action, details),
        ask: (question) => card('ask', question),
        // Azure's limit per minute, or no connection. The time comes first: a narrow panel cuts the rest off.
        wait: (ms, why) => {
          const line = stepLabelNow = `Waiting ${Math.ceil(ms / 1000)} s. ${why}`
          refresh()
          setTimeout(() => { if (stepLabelNow === line) { stepLabelNow = ''; refresh() } }, ms)
        },
        tab: (id) => { taskTab = id; updateCtx() },
        ready: () => (paused ? new Promise((go) => held.push(go)) : null)
      }
    })
    thinking(false)
    append(buildMsg('assistant', answer))
  } catch (e) {
    thinking(false)
    append(e.name === 'AbortError'
      ? h('div', { class: 'gp-note-line tx' }, h('i', { class: 'sq' }), `Stopped by you · ${stepNo} step${stepNo === 1 ? '' : 's'}`)
      : h('div', { class: 'gp-note-err tx', role: 'alert' }, icon('error'), h('p', { text: e.message })))
  } finally {
    if (paused) setPaused(false, true)
    running = null
    task = null
    taskTab = null
    updateCtx()
    waiting = null
    pendingDeny = null
    finishBlock()
    for (const b of taskBlocks) {
      b.live = false
      b.render()
    }
    setRunning(false)
    logEl.scrollTop = logEl.scrollHeight
    boxEl.focus()
  }
}

function clearLog() {
  thinking(false)
  block = null
  for (const n of [...logEl.querySelectorAll('.tx')]) n.remove()
  showEmpty(true)
}

$('newchat').onclick = () => {
  if (running) stopTask()
  history = []
  clearLog()
  hintEl.textContent = ''
  stepNo = 0
  recentSteps = []
  refresh()
}

// ---------- Mode ----------

function updateModeLabel() {
  const p = PROVIDERS[brain]
  $('mode').textContent = p ? [p.label.split(' ')[0], local[`${brain}Model`] || p.defaultModel].filter(Boolean).join(' · ') : 'PC app · mirror'
  refresh()
}

function startMode() {
  // The screen starts afresh, so the task and the conversation behind it do too.
  stopTask()
  history = []
  stopped = brain !== 'app'
  clearLog()
  hintEl.textContent = ''
  $('newchat').hidden = brain === 'app'
  connected = null
  const hasKey = !!local[`${brain}Key`]
  $('chips').hidden = brain === 'app' || !hasKey
  $('emptySettings').hidden = brain === 'app' || hasKey
  updateModeLabel()
  updateCtx()
  if (brain === 'app') {
    emptyMsg.textContent = 'Connecting to Ghost-Prime…'
    seq = -1
    loadCfg().then(poll)
  } else if (hasKey) {
    emptyMsg.replaceChildren('I browse, click, type and fill in forms for you, and ', h('b', { text: 'I always ask before I buy, send, post or delete' }), ' anything.')
  } else {
    emptyMsg.textContent = `Open Settings and paste your ${PROVIDERS[brain].needs} to start.`
  }
}

loadLocal().then(startMode)
