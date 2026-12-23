import { useEffect, useState } from 'react'
import { IconHand, IconCheck, IconStop } from './icons.jsx'

// MCP tool names arrive namespaced (mcp__ghost-browser__browser_click): show the bare name.
const bare = (n) => (typeof n === 'string' && n.startsWith('mcp__') ? n.split('__').pop() : n)
const hhmm = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })

// The kit's run bar (.gp-runbar, Desktop board), just above the composer. Its states, all read from
// state Main already has:
//   working          live dot, the current step, and "Take over" (= Stop, the same stop as before)
//   waiting for you  amber live dot while an "Are you sure?" card is open
//   no internet      amber live dot while the task waits for it (agent/internet.js)
//   you have control after he stopped a task: the hand, and the window goes to the kit's paused look
//                    until his next message. There is no resume: a stopped task is stopped.
export default function RunBar({ busy, waiting, offline, queued = 0, tookOver, step, steps = 0, onTakeOver, onDismiss }) {
  // "You have control" fades by itself after a while, so it never lingers as stale news.
  const [, tick] = useState(0)
  useEffect(() => {
    if (!tookOver || busy) return
    const t = setTimeout(() => onDismiss?.(), 60000)
    return () => clearTimeout(t)
  }, [tookOver, busy])
  useEffect(() => {
    if (!busy) return
    const id = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [busy])

  if (busy) {
    const title = waiting ? 'Waiting for you' : offline ? 'No internet' : 'Working…'
    const sub = waiting
      ? 'Answer the "Are you sure?" card to carry on'
      : offline
        ? `${queued ? 'Your messages wait and go out' : steps ? 'The task waits and goes on' : 'Your message waits and goes out'} by ${queued ? 'themselves' : 'itself'} when it's back. Waiting since ${hhmm(offline)}.`
        : step
          ? `Step ${steps} · ${bare(step.name)}`
          : 'Thinking about the next step'
    return (
      <div className="runbar gp-runbar" data-lg="bar" role="status">
        <span className={`gp-live${waiting || offline ? ' wait' : ''}`} aria-hidden="true" />
        <div className="gp-runbar-txt">
          <b>{title}</b>
          <span>{sub}</span>
        </div>
        <button type="button" className="gp-btn gp-btn-glass sm" onClick={onTakeOver} title={offline ? "Stop waiting: it won't be sent" : 'Stop the task and take control'}>
          {offline ? <IconStop size={13} /> : <IconHand size={15} />}
          {offline ? 'Stop' : 'Take over'}
        </button>
      </div>
    )
  }
  if (tookOver) {
    return (
      <div className="runbar gp-runbar is-control" data-lg="bar" role="status">
        <IconHand size={18} />
        <div className="gp-runbar-txt">
          <b>You have control.</b>
          <span>Ghost-Prime stopped at {hhmm(tookOver)}. Send a message when you want it back.</span>
        </div>
        <button type="button" className="gp-btn gp-btn-ghost sm" onClick={onDismiss}>
          <IconCheck size={15} />
          OK
        </button>
      </div>
    )
  }
  return null
}
