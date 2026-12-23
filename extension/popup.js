// Ghost-Prime toolbar popup (the ExtensionPopup board): what the side panel's agent is doing in
// this window, Take over / Stop for its task, "Open side panel", and the per-site switch.
// The task itself runs in the side panel page; this popup talks to it with runtime messages
// ('ghost:panel' → the panel answers with its status; the panel sends 'ghost:panel-status' on
// every change). With the panel closed there is no task, so the popup only shows the basics.
import { PROVIDERS } from './agent.js'
import { icon, h } from './icons.js'

const $ = (id) => document.getElementById(id)
let windowId = null
let tab = null
let panel = null // the panel's last status, or null when no panel is open in this window
let brain = null
let hasKey = false

const hostOf = (u) => {
  try {
    const x = new URL(u)
    return /^https?:$/.test(x.protocol) ? x.hostname.replace(/^www\./, '').replace(/\.$/, '') : ''
  } catch {
    return ''
  }
}

function stepNodes(label) {
  const out = []
  const s = String(label)
  let last = 0
  for (const m of s.matchAll(/"([^"]*)"/g)) {
    if (m.index > last) out.push(s.slice(last, m.index))
    out.push(h('b', { text: m[1] }))
    last = m.index + m[0].length
  }
  if (last < s.length) out.push(s.slice(last))
  return out
}

function render() {
  const p = panel
  const running = !!p?.running
  const host = hostOf(p?.tab?.url || tab?.url || '')
  let state = 'idle'
  let text = 'Ready'
  if (!p) text = 'Side panel closed'
  else if (p.brain === 'app') text = 'Showing the PC app chat'
  if (running) {
    if (p.paused) [state, text] = ['paused', 'Paused · you have control']
    else if (p.waiting === 'approve') [state, text] = ['waiting', 'Waiting for your approval']
    else if (p.waiting === 'ask') [state, text] = ['waiting', 'Waiting for your answer']
    else [state, text] = ['working', `Working${host ? ` on ${host}` : ''}${p.stepNo ? ` · step ${p.stepNo}` : ''}`]
  }
  $('pop').className = `ex-popup is-${state}`
  $('mark').setAttribute('class', `gp-mark is-${state}`)
  $('status').textContent = text
  $('live').hidden = !(state === 'working' || state === 'waiting')
  $('live').className = state === 'waiting' ? 'gp-live wait' : 'gp-live'
  $('dot').hidden = !$('live').hidden
  $('dot').style.background = state === 'paused' || !p ? 'var(--gp-text-3)' : 'var(--gp-success)'

  const steps = (p?.steps || []).slice(-3)
  $('steps').hidden = !steps.length
  $('stepList').replaceChildren(...steps.map((s) => {
    const run = s.state === 'run' && running
    const live = run && !p.paused
    return h('li', { class: `gp-step ${s.state === 'fail' ? 'is-fail' : run ? 'is-run' : 'is-done'}` },
      h('span', { class: 'gp-st' }, live ? h('i', { class: 'gp-spin' }) : run ? icon('takeOver') : icon(s.state === 'fail' ? 'close' : 'done')),
      h('span', { class: `gp-step-txt${live ? ' gp-shimmer' : ''}` }, stepNodes(s.label)))
  }))

  $('controls').hidden = !running
  const t = $('takeover')
  t.className = `gp-btn ${p?.paused ? 'gp-btn-primary' : 'gp-btn-glass'}`
  t.replaceChildren(icon(p?.paused ? 'resume' : 'takeOver'), p?.paused ? 'Resume' : 'Take over')
  t.disabled = !!p?.waiting && !p?.paused

  const b = p?.brain || brain
  $('note').hidden = running
  $('note').textContent = b === 'app'
    ? 'Answers come from the Ghost-Prime PC app on this computer.'
    : !hasKey
      ? `Open the side panel and add your ${PROVIDERS[b]?.needs || 'Gemini API key'} in Settings to start.`
      : 'Open the side panel and ask Ghost-Prime to do something on this page.'
}

// Off for a site is off for everything below it too (siteCheck in background.js).
const isUnder = (host) => (site) => host === site || host.endsWith(`.${site}`)

async function renderPerm() {
  const host = hostOf(tab?.url || '')
  const label = $('perm')
  const input = $('permOn')
  if (!host) {
    label.className = 'ex-perm is-na'
    input.disabled = true
    input.checked = false
    $('permText').textContent = "Ghost-Prime can't act on browser pages"
    return
  }
  const { blockedSites = [] } = await chrome.storage.local.get({ blockedSites: [] })
  const off = blockedSites.find(isUnder(host))
  const on = !off
  input.disabled = false
  input.checked = on
  label.className = `ex-perm${on ? '' : ' is-off'}`
  $('permText').replaceChildren(...(on
    ? ['Can act on ', h('b', { text: host }), ' · asks before buying']
    : ['Off for ', h('b', { text: off }), ' · won\'t read or act here']))
}

$('permOn').addEventListener('change', async () => {
  const host = hostOf(tab?.url || '')
  if (!host) return
  const { blockedSites = [] } = await chrome.storage.local.get({ blockedSites: [] })
  const next = $('permOn').checked ? blockedSites.filter((site) => !isUnder(host)(site)) : [...new Set([...blockedSites, host])]
  await chrome.storage.local.set({ blockedSites: next })
  renderPerm()
})

// sidePanel.open needs the click's user gesture, so it's called straight from the handler with the
// window id looked up when the popup opened (no await before it).
$('open').addEventListener('click', () => {
  const opts = windowId != null ? { windowId } : { tabId: tab?.id }
  chrome.sidePanel.open(opts).then(
    () => window.close(),
    () => {
      $('note').hidden = false
      $('note').textContent = 'Couldn\'t open the side panel here. Right-click the page and pick "Open Ghost-Prime chat panel".'
    }
  )
})

const ask = (action) => chrome.runtime.sendMessage({ type: 'ghost:panel', windowId, action }).then((s) => {
  panel = s || null
  render()
}, () => {
  panel = null
  render()
})
$('stop').addEventListener('click', () => ask('stop'))
$('takeover').addEventListener('click', () => ask(panel?.paused ? 'resume' : 'takeover'))

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'ghost:panel-status' && msg.windowId === windowId) {
    panel = msg.status
    render()
  }
})

async function init() {
  const win = await chrome.windows.getCurrent()
  windowId = win.id
  const pinned = Number(new URLSearchParams(location.search).get('tab')) // tests open the popup as a page
  tab = pinned ? await chrome.tabs.get(pinned) : (await chrome.tabs.query({ active: true, windowId }))[0]
  const local = await chrome.storage.local.get({ brain: null, geminiKey: '', anthropicKey: '', azureKey: '' })
  brain = local.brain || 'gemini'
  hasKey = !!local[`${brain}Key`]
  const cmd = (await chrome.commands.getAll()).find((c) => c.name === 'open-side-panel')
  if (cmd?.shortcut) {
    $('kbd').textContent = cmd.shortcut
    $('kbd').hidden = false
  }
  render()
  renderPerm()
  await ask('status')
}
init()
