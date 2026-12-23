// Command dispatch. Agent and Studio commands stream over a socket (Ghost Studio's, or the browser's for
// ask/attach/browse/stop); open, layout and studio are Ghost Studio's alone. PC-app commands go over its bridge.
import { createInterface } from 'node:readline/promises'
import { stdin, stdout, stderr } from 'node:process'
import { resolve } from 'node:path'
import { connectAny, connectBrowser, connectStudio, connectStudioFor, startStudio, studioPaths, waitForStudio } from './studio.js'
import { answerConfirm, listConfirms, pingPcApp, taskPcApp } from './pcapp.js'
import { describeEvent } from './frames.js'
import { handOver, terminalGhost } from './terminal.js'

/** The words this CLI answers itself; any other goes to the GHOST terminal's `ghost` where that is installed. */
export const OWN = ['ask', 'attach', 'browse', 'stop', 'open', 'layout', 'studio', 'status', 'pc']

export const HELP = `ghost — the terminal companion for Ghost Studio, the Ghost-Prime Browser and the Ghost PC app.

  ghost ask "<prompt>" [--cwd <dir>] [--yes]   run the agent; approvals asked here (or in the app)
  ghost attach                                  watch the current run and answer approvals
  ghost browse <url>                            open a page in a Ghost-Prime tab
  ghost stop                                    stop the agent's current turn

  These go to Ghost Studio when it's running, else to the Ghost-Prime Browser's agent.
  --studio or --browser (or GHOST_TARGET=studio|browser) picks one.

  ghost open <path[:line]>                      open a file (or a folder as the project) in Ghost Studio
  ghost layout <code|research|preview|debug|overview>   arrange Ghost Studio
  ghost studio start                            launch Ghost Studio if it is not running

  These need Ghost Studio, the code editor: the Ghost-Prime Browser has none.

  ghost status [--json]                         Studio, browser and PC app status

  ghost pc "<prompt>"                           queue a task for the Ghost PC app's agent
  ghost pc confirms [--json]                    list the PC app's pending "Are you sure?" cards
  ghost pc confirm <id> [--no]                  answer one

Env inside a Studio terminal: GHOST_SOCK, GHOST_TOKEN_FILE (set by Studio). Exit code 1 on failure.

With the GHOST terminal installed, one \`ghost\` does both: its commands (deck, find, fix, ports, ...) work
from here, and from its side \`ghost ask\` reaches this agent while Ghost Studio or the browser is running.`

const flags = (args) => {
  const out = { _: [] }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--json' || a === '--yes' || a === '--no' || a === '-y') out[a.replace(/^-+/, '')] = true
    else if (a === '--browser' || a === '--studio') out.target = a.slice(2)
    else if (a === '--cwd') out.cwd = args[++i]
    else out._.push(a)
  }
  return out
}

const say = (s = '') => stdout.write(s + '\n')
const warn = (s) => stderr.write(s + '\n')

async function askYesNo(question) {
  if (!stdin.isTTY) return false
  const rl = createInterface({ input: stdin, output: stdout })
  try { const a = (await rl.question(`${question} [y/N] `)).trim(); return /^y(es)?$/i.test(a) } finally { rl.close() }
}

/** Streams one Studio run to the terminal; answers approvals from stdin (or --yes / deny when not a TTY). */
async function streamRun(studio, runId, { autoYes = false } = {}) {
  let col = 0
  return new Promise((resolve) => {
    const off = studio.on((f) => {
      // The browser refused the ask (its chat is busy, no AI set up, unsaved files, a bad --cwd): say why and stop.
      if (f.type === 'error' && f.id === runId) { off(); if (col) stdout.write('\n'); warn(f.message || 'The browser refused the request.'); resolve(1); return }
      if (f.type !== 'event' || f.id !== runId) return
      const d = describeEvent(f)
      if (!d) return
      if (d.inline) { stdout.write(d.inline); col += d.inline.length; return }
      if (d.line) { if (col) { stdout.write('\n'); col = 0 } say(d.line) }
      if (d.approval) {
        const r = d.approval.req
        if (col) { stdout.write('\n'); col = 0 }
        say(`\n┌ ${r.kind.toUpperCase()}: ${r.title}`)
        if (r.detail) say(r.detail.split('\n').slice(0, 24).map((l) => `│ ${l}`).join('\n'))
        const decide = autoYes ? Promise.resolve(true) : askYesNo('└ allow?')
        void decide.then((ok) => { say(ok ? '  ✓ allowed' : '  ✗ declined'); return studio.call({ type: 'answer', approvalId: d.approval.id, ok }) }).catch((e) => warn(`answer failed: ${e.message}`))
      }
      if (f.kind === 'result' || f.kind === 'error') { off(); resolve(f.kind === 'result' ? 0 : 1) }
    })
  })
}

export async function main(argv) {
  const f = flags(argv)
  const [cmd, ...rest] = f._
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { say(HELP); return 0 }
  if (!OWN.includes(cmd)) { // not ours: the GHOST terminal's, when that is installed
    const terminal = terminalGhost()
    if (terminal) return handOver(terminal, argv)
    throw new Error(`unknown command "${cmd}" — try \`ghost help\``)
  }

  if (cmd === 'studio') { // Ghost Studio, the code editor (the browser has none)
    if (rest[0] !== 'start') throw new Error('ghost studio start')
    try { const s = await connectStudio(); s.close(); say('Ghost Studio is already running.'); return 0 } catch {}
    const bin = startStudio()
    say(`starting ${bin}…`)
    const s = await waitForStudio()
    say(`Ghost Studio is up (project: ${s.ready.project ?? 'none'}).`); s.close(); return 0
  }

  if (cmd === 'status') {
    const out = { studio: null, browser: null, pcApp: null }
    try { const s = await connectStudio(); const r = await s.call({ type: 'status' }); out.studio = { project: r.project, agent: r.agent, tabs: r.tabs, version: r.version, socket: s.paths.sock }; s.close() } catch (e) { out.studio = { error: e.message } }
    try { const s = await connectBrowser(); const r = await s.call({ type: 'status' }); out.browser = { agent: r.agent, tabs: r.tabs, version: r.version, socket: s.paths.sock }; s.close() } catch (e) { out.browser = { error: e.message } }
    out.pcApp = (await pingPcApp()) ?? { error: 'not running' }
    if (!out.pcApp.error) { // how many "Are you sure?" cards wait (the GHOST terminal's dock shows the number)
      try { const r = await listConfirms(); const list = r?.pending ?? r ?? []; out.pcApp.confirms = Array.isArray(list) ? list.length : 0 } catch {}
    }
    if (f.json) { say(JSON.stringify(out, null, 2)); return 0 }
    const st = out.studio
    say(st.error ? `Ghost Studio: ${st.error}` : `Ghost Studio ${st.version}: project ${st.project ?? 'none'} · agent ${st.agent?.status ?? '?'} ($${Number(st.agent?.cost ?? 0).toFixed(3)}) · ${st.tabs} Ghost tab${st.tabs === 1 ? '' : 's'}`)
    const br = out.browser
    say(br.error ? `Ghost-Prime Browser: ${br.error}` : `Ghost-Prime Browser ${br.version}: agent ${br.agent?.status ?? '?'} · ${br.tabs} tab${br.tabs === 1 ? '' : 's'}`)
    const pc = out.pcApp
    say(pc.error ? `Ghost PC app: ${pc.error}` : `Ghost PC app: up · browser ${pc.browser ? 'connected' : 'not connected'} · phone ${pc.phone ? 'connected' : 'not connected'} · ${(pc.devices || []).length} device${(pc.devices || []).length === 1 ? '' : 's'}${pc.confirms ? ` · ${pc.confirms} card${pc.confirms === 1 ? '' : 's'} waiting` : ''}`)
    return 0
  }

  if (cmd === 'pc') {
    const sub = rest[0]
    if (sub === 'confirms') { const r = await listConfirms(); const list = r?.pending ?? r ?? []; if (f.json) { say(JSON.stringify(Array.isArray(list) ? list : [])); return 0 } if (!Array.isArray(list) || !list.length) say('No pending cards.'); else for (const c of list) say(`${c.id}  ${c.title ?? c.action ?? JSON.stringify(c).slice(0, 80)}`); return 0 }
    if (sub === 'confirm') { if (!rest[1]) throw new Error('pc confirm needs an id'); await answerConfirm(rest[1], !f.no); say(f.no ? 'declined' : 'accepted'); return 0 }
    const prompt = rest.join(' ').trim()
    if (!prompt) throw new Error('ghost pc "<prompt>"')
    await taskPcApp(prompt)
    say('queued for the Ghost PC app.'); return 0
  }

  // open and layout are Ghost Studio's alone (the code editor); the browser has no editor to open a file in.
  if (cmd === 'open' || cmd === 'layout') {
    const studio = await connectStudioFor(cmd, f.target ?? process.env.GHOST_TARGET)
    try {
      if (cmd === 'open') {
        const target = rest[0]
        if (!target) throw new Error('ghost open <path[:line]>')
        const m = /^(.*?)(?::(\d+))?$/.exec(target)
        const r = await studio.call({ type: 'open', path: resolve(m[1]), ...(m[2] && { line: Number(m[2]) }) })
        say(`opened ${r.kind}: ${r.opened}`); return 0
      }
      if (!['code', 'research', 'preview', 'debug', 'overview'].includes(rest[0])) throw new Error('ghost layout <code|research|preview|debug|overview>')
      const r = await studio.call({ type: 'layout', mode: rest[0] }); say(r.note ?? `layout: ${rest[0]}`); return 0
    } finally { studio.close() }
  }

  // Everything below goes to Ghost Studio, or the Ghost-Prime Browser's agent (--studio / --browser to choose).
  const studio = await connectAny({ target: f.target })
  try {
    switch (cmd) {
      case 'ask': {
        const text = rest.join(' ').trim()
        if (!text) throw new Error('ghost ask "<prompt>"')
        const cwd = f.cwd ? resolve(f.cwd) : undefined
        const runId = studio.send({ type: 'ask', text, ...(cwd && { cwd }) })
        return await streamRun(studio, runId, { autoYes: Boolean(f.yes || f.y) })
      }
      case 'attach': {
        say(`attached to ${studio.label} — answering approvals here; Ctrl+C to detach.`)
        return await new Promise((resolve) => {
          studio.on((fr) => {
            if (fr.type !== 'event') return
            const d = describeEvent(fr)
            if (!d) return
            if (d.inline) stdout.write(d.inline)
            if (d.line) say(d.line)
            if (d.approval) { const r = d.approval.req; say(`\n┌ ${r.kind.toUpperCase()}: ${r.title}`); if (r.detail) say(r.detail.split('\n').slice(0, 24).map((l) => `│ ${l}`).join('\n')); void askYesNo('└ allow?').then((ok) => studio.call({ type: 'answer', approvalId: d.approval.id, ok })).catch(() => {}) }
          })
          process.on('SIGINT', () => resolve(0))
        })
      }
      case 'browse': {
        if (!rest[0]) throw new Error('ghost browse <url>')
        const r = await studio.call({ type: 'browse', url: rest[0] })
        say(studio.target === 'browser' ? `opened ${r.url} in the browser.` : `opened in Ghost Prime (tab ${r.tab}).`); return 0
      }
      case 'stop': { await studio.call({ type: 'stop' }); say('stopped.'); return 0 }
      default: throw new Error(`unknown command "${cmd}" — try \`ghost help\``)
    }
  } finally { if (cmd !== 'attach') studio.close() }
}

export { studioPaths }
