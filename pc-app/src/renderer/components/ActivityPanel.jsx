import { pickedName } from './chat/ModelPicker.jsx'
import { useEffect, useState } from 'react'
import GhostMark from './GhostMark.jsx'
import { IconClose, IconGlobe, IconTerminal, IconCpu, IconShield, IconCheck, IconX, IconStop } from './icons.jsx'

// Tool names and argument summaries are shared with ToolCard so the panel and the cards never drift.
import { summarizeInput } from './tools/ToolCard'

// MCP tool names arrive namespaced (mcp__ghost-browser__browser_click) — show the bare name.
const cleanName = (n) => (typeof n === 'string' && n.startsWith('mcp__') ? n.split('__').pop() : n)
const fmtDur = (ms) => (ms == null ? '' : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`)
// Display-only: the panel is narrow, so drop the scheme and "www." (the tooltip keeps the full URL).
const shortUrl = (u) => (typeof u === 'string' ? u.replace(/^https?:\/\/(www\.)?/, '') : u)
const clock = (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '')
const MODE_WORD = { plan: 'PLAN', auto: 'AUTO', full: 'FULL AUTO' }

// Live "00:07" counter for the in-flight task.
function Elapsed({ since }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 500)
    return () => clearInterval(id)
  }, [])
  if (!since) return null
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000))
  return <span className="act-elapsed">{`${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`}</span>
}

// Mission Control — the right-hand operational panel. Everything it shows is derived from state that
// already lives in Main (the in-flight task, the queue, tool events, terminals, the mic) plus the
// browser target; it's presentational and never drives the agent loop.
export default function ActivityPanel({
  running,
  queue,
  tools,
  mode,
  agent,
  browserTarget,
  shellSessions = [],
  voiceState = 'idle',
  onStopTask,
  onRemoveQueued,
  onStopAll,
  onClose
}) {
  const runEntries = Object.entries(running || {})
  const busy = runEntries.length > 0
  const all = tools || []
  const feed = all.slice(-14).reverse() // newest action first
  const liveTool = [...all].reverse().find((t) => t.status === 'running')
  const browserActive = !!liveTool && /browser/.test(liveTool.name || '')
  const lastNav = [...all].reverse().find((t) => cleanName(t.name) === 'browser_navigate')
  const lastUrl = lastNav ? summarizeInput(lastNav.input) : ''
  const targetLabel = browserTarget === 'active' ? 'Your current tab' : "Ghost's own tab"
  const liveTerms = shellSessions.filter((s) => s.alive).length
  const listening = voiceState === 'listening' || voiceState === 'transcribing'

  // One phase at a time, from real state: the mic is on (LISTEN), a tool is running (ACT), or the
  // task is running between tools (THINK). Nothing lit = standby, or no internet.
  const offline = runEntries[0]?.[1].offline
  const phase = listening ? 'listen' : offline ? null : busy && liveTool ? 'act' : busy ? 'think' : null
  const status = phase === 'listen' ? 'Listening' : offline ? 'No internet' : busy ? 'Working' : 'Standby'
  const line =
    phase === 'listen'
      ? voiceState === 'transcribing'
        ? 'Turning your speech into text'
        : 'Mic is on. Click it again to send.'
      : phase === 'act'
        ? `Acting · ${cleanName(liveTool.name)}`
        : phase === 'think'
          ? 'Thinking about the next step'
          : offline
            ? 'Waiting for it. Then this goes on by itself.'
            : 'Ready when you are.'
  // Steps so far in the running task (its tool calls), for "Step 4 · file_write".
  const runId = runEntries[0]?.[0]
  const runSteps = runId ? all.filter((t) => t.reqId === runId) : []

  return (
    <aside className={`activity${busy ? ' is-busy' : ''}`} data-lg="panel" aria-label="Mission control">
      <div className="activity-head">
        <span className="activity-title">Mission control</span>
        {onClose && (
          <button className="icon-btn act-close" onClick={onClose} title="Hide activity panel" aria-label="Hide activity panel">
            <IconClose size={18} />
          </button>
        )}
      </div>

      <div className="activity-body">
        {/* Status: the mark (it shivers while acting, scans while thinking), the state word, and the
            Listen · Think · Act strip. */}
        <section className={`act-panel lg-tile act-status phase-${phase || 'idle'}`} aria-label="Status">
          <div className="act-status-top">
            <div className="act-core">
              <GhostMark size={34} orbit={(busy && !offline) || listening} state={phase === 'act' ? 'working' : phase === 'think' ? 'thinking' : phase === 'listen' || offline ? 'waiting' : 'idle'} />
            </div>
            <div className="act-status-text">
              <span className={`act-pill ${listening ? 'live' : offline ? 'wait' : busy ? 'live' : ''}`} role="status">
                <i className="gp-dot" aria-hidden="true" />
                {status}
              </span>
              <span className="act-status-line">{line}</span>
            </div>
          </div>
          <ol className="act-phases lg-seg" aria-label="What Ghost-Prime is doing">
            {[
              ['listen', 'Listen'],
              ['think', 'Think'],
              ['act', 'Act']
            ].map(([id, label]) => (
              <li key={id} className={phase === id ? 'on' : ''} aria-current={phase === id ? 'step' : undefined}>
                {label}
              </li>
            ))}
          </ol>
        </section>

        {/* What Ghost-Prime is set up with, all from live app state. */}
        <section className="act-panel lg-tile" aria-label="Systems">
          <div className="act-label">Systems</div>
          <ul className="act-sys">
            <li title={lastUrl || targetLabel}>
              <IconGlobe size={18} />
              <span className="act-sys-name">Browser</span>
              <span className="act-sys-val">{shortUrl(lastUrl) || targetLabel}</span>
              <span className={`act-st ${browserActive ? 'st-run' : 'st-idle'}`}>{browserActive ? 'Acting' : 'Idle'}</span>
            </li>
            <li>
              <IconTerminal size={18} />
              <span className="act-sys-name">Terminal</span>
              <span className="act-sys-val">{liveTerms ? `${liveTerms} open` : 'none open'}</span>
              <span className={`act-st ${liveTerms ? 'st-done' : 'st-idle'}`}>{liveTerms ? 'Live' : 'Idle'}</span>
            </li>
            <li>
              <IconCpu size={18} />
              <span className="act-sys-name">Model</span>
              <span className="act-sys-val">{pickedName(agent || {})}</span>
            </li>
            <li>
              <IconShield size={18} />
              <span className="act-sys-name">Mode</span>
              <span className={`act-sys-val act-mode-${mode}`}>{MODE_WORD[mode] || mode}</span>
            </li>
          </ul>
        </section>

        <section className="act-panel lg-tile" aria-label="Now running">
          <div className="act-label">
            Now running
            {busy && runEntries[0] && <Elapsed since={runEntries[0][1].startedAt} />}
          </div>
          {busy ? (
            runEntries.map(([id, t]) => (
              <div className="act-run" key={id}>
                <div className="act-run-main">
                  <span className="act-run-prompt" title={t.prompt}>
                    {t.prompt}
                  </span>
                  <span className="act-run-meta">
                    {runSteps.length ? `Step ${runSteps.length} · ${cleanName(runSteps[runSteps.length - 1].name)}` : 'Starting'}
                  </span>
                </div>
                <button className="act-stop" onClick={() => onStopTask(id)} title="Stop this task" aria-label="Stop this task">
                  <IconStop size={12} />
                  Stop
                </button>
              </div>
            ))
          ) : (
            <div className="act-idle">Nothing right now.</div>
          )}
        </section>

        <section className="act-panel lg-tile" aria-label="Queue">
          <div className="act-label">
            Queue · {queue.length}
            {queue.length > 0 && (
              <button className="act-clear" onClick={onStopAll} title="Stop the current task and clear the queue">
                Clear all
              </button>
            )}
          </div>
          {queue.length === 0 ? (
            <div className="act-idle">No tasks waiting.</div>
          ) : (
            queue.map((q, i) => (
              <div className="act-queued" key={i}>
                <span className="act-pos">{String(i + 1).padStart(2, '0')}</span>
                <span className="act-queued-text" title={q.text}>
                  {q.text}
                </span>
                <button className="act-x" onClick={() => onRemoveQueued(i)} title="Remove from queue" aria-label="Remove from queue">
                  <IconX size={16} />
                </button>
              </div>
            ))
          )}
        </section>

        <section className="act-panel lg-tile act-feed-panel" aria-label="Tool feed">
          <div className="act-label">
            Tool feed
            {busy && <span className="act-live">Live</span>}
          </div>
          {feed.length === 0 ? (
            <div className="act-idle">Each step Ghost-Prime takes will appear here, live.</div>
          ) : (
            <ul className="act-feed">
              {feed.map((t, i) => {
                const live = t.status === 'running'
                return (
                  <li className={`act-tool ${live ? 'running' : t.isError ? 'err' : 'done'}`} key={t.id || i} title={summarizeInput(t.input)}>
                    <span className="act-ts">{clock(t.startedAt)}</span>
                    <span className="act-tool-name">{cleanName(t.name)}</span>
                    <span className={`act-st ${live ? 'st-run' : t.isError ? 'st-fail' : 'st-done'}`}>
                      {live ? <span className="tool-spinner" aria-hidden="true" /> : t.isError ? <IconX size={13} strokeWidth={2.4} /> : <IconCheck size={13} strokeWidth={2.4} />}
                      {live ? 'Run' : t.isError ? 'Fail' : t.durationMs != null ? <span className="act-dur">{fmtDur(t.durationMs)}</span> : 'Done'}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      </div>
    </aside>
  )
}
