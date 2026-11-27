import { useEffect, useRef } from 'react'
import Message from './Message.jsx'
import ToolCard from '../tools/ToolCard.jsx'
import GhostMark from '../GhostMark.jsx'
import { IconGlobe, IconTerminal, IconBell, IconMemory, IconClock, IconAlert, IconCheck } from '../icons.jsx'

// Start-screen suggestions: examples, all safe to click
// in front of an audience. Nothing here lists personal folders or reads private data aloud.
const EXAMPLES = [
  { Icon: IconGlobe, kind: 'Browser', text: 'Go to Wikipedia and explain photosynthesis in three simple sentences' },
  { Icon: IconTerminal, kind: 'Terminal', text: 'How much free space is left on this Chromebook?' },
  { Icon: IconBell, kind: 'Reminder', text: 'Remind me in two minutes to drink some water' },
  { Icon: IconMemory, kind: 'Memory', text: 'Remember that I like short, simple answers' }
]

// System lines get a quiet variant by what they are, so a reminder or a warning is not just a colour.
const sysKind = (t = '') => (t.startsWith('⏰') ? ' sys-reminder' : t.startsWith('⚠') || t.startsWith('⏳') ? ' sys-warn' : '')

// System lines are written with a leading symbol (⏰ reminder, ⏳ waiting, ⚠ warning, ✓ done). The
// stored text keeps it; on screen it becomes the matching line icon, never an emoji.
const SYS_ICON = [
  ['⏰', IconBell],
  ['⏳', IconClock],
  ['⚠', IconAlert],
  ['✓', IconCheck]
]
function SysLine({ text }) {
  const hit = SYS_ICON.find(([p]) => text.startsWith(p))
  if (!hit) return text
  const [p, Icon] = hit
  return (
    <>
      <Icon size={14} />
      <span>{text.slice(p.length).replace(/^\uFE0F?\s*/, '')}</span>
    </>
  )
}

export default function MessageList({ messages, onExample, runningIds, trackColor, brainByReq }) {
  // The question a failed reply answered, so "Try again" can resend it word for word.
  const askedBefore = (i) => {
    for (let j = i - 1; j >= 0; j--) if (messages[j]?.role === 'user') return String(messages[j].content ?? '')
    return ''
  }
  const endRef = useRef(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const isLive = (m) => !!(m.reqId && runningIds?.has(m.reqId))

  return (
    <div className="messages">
      {messages.length === 0 && (
        <div className="empty">
          <div className="hero-mark" aria-hidden="true">
            <span className="gp-halo" />
            <GhostMark size={88} glass state="idle" />
          </div>
          <h1 className="empty-title">
            Ask <em>Ghost-Prime</em> anything to begin.
          </h1>
          <p className="empty-sub">Talk or type. You'll see every step it takes, as it happens.</p>
          <div className="empty-examples">
            {EXAMPLES.map((ex, i) => (
              <button
                key={ex.text}
                className="example-chip"
                style={{ animationDelay: `${120 + i * 60}ms` }}
                onClick={() => onExample?.(ex.text)}
              >
                <span className="chip-glyph" aria-hidden="true">
                  <ex.Icon size={20} />
                </span>
                <span className="chip-body">
                  <span className="chip-kind">{ex.kind}</span>
                  <span className="chip-text">{ex.text}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
      {messages.map((m, i) => {
        const accent = trackColor?.(m.reqId)
        if (m.role === 'tool') {
          const card = (
            <ToolCard
              key={accent ? undefined : m.id || i}
              name={m.name}
              input={m.input}
              output={m.output}
              image={m.image}
              status={m.status}
              isError={m.isError}
              durationMs={m.durationMs}
              startedAt={m.startedAt}
            />
          )
          // Untracked cards are direct children of the thread, so consecutive calls join into one
          // panel (tools.css); a parallel-task card keeps its coloured track wrapper.
          return accent ? (
            <div key={m.id || i} className="track-wrap" style={{ borderLeftColor: accent }}>
              {card}
            </div>
          ) : (
            card
          )
        }
        return m.role === 'system' ? (
          <div key={i} className={`sys-note${sysKind(m.content)}`}>
            <SysLine text={String(m.content ?? '')} />
          </div>
        ) : (
          <Message
            key={i}
            role={m.role}
            content={m.content}
            error={m.error}
            streaming={isLive(m)}
            accent={accent}
            brain={m.role === 'assistant' && m.reqId ? brainByReq?.[m.reqId] : null}
            onAction={m.error && onExample && i === messages.length - 1 ? (kind) => {
              if (kind === 'retry') { const q = askedBefore(i); if (q) onExample(q) }
              else onExample('That last task failed. Explain in plain words what went wrong and what I can do about it. Don\'t retry it yet.')
            } : null}
          />
        )
      })}
      <div ref={endRef} />
    </div>
  )
}
