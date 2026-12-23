import { useEffect, useRef, useState } from 'react'
import Message from './Message.jsx'
import ToolCard from '../tools/ToolCard.jsx'
import GhostMark from '../GhostMark.jsx'
import { IconGlobe, IconTerminal, IconBell, IconMemory, IconClock, IconAlert, IconCheck, IconSend } from '../icons.jsx'

// Start-screen suggestions: examples, all safe to click
// in front of an audience. Nothing here lists personal folders or reads private data aloud.
const EXAMPLES = [
  { Icon: IconGlobe, kind: 'Browser', text: 'Go to Wikipedia and explain photosynthesis in three simple sentences' },
  { Icon: IconTerminal, kind: 'Terminal', text: 'How much free space is left on this computer?' },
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

// Keeps the thread at its newest line while you are there and leaves it alone once you scroll up to
// read; scrolling back down to the end, or sending something yourself, takes it up again. The dock
// (composer, banners, terminal) floats over the end of the thread, so its height goes to the stylesheet
// as --dock-h, and a growing dock lifts the newest line with it, as a lower window does.
const NEAR = 80 // px from the end that count as being back there
function useFollow(messages, chatId, dockRef) {
  const listRef = useRef(null)
  const api = useRef(null)
  const [away, setAway] = useState(false)

  useEffect(() => {
    const list = listRef.current
    const dock = dockRef.current
    // The start screen is read from its top, however low the window: it has no newest line.
    const rest = () => (list.querySelector(':scope > .empty') ? 0 : list.scrollHeight - list.clientHeight - list.scrollTop)
    const watched = new WeakSet()
    let following = true
    let last = list.scrollTop
    let frame = 0
    let wait = 0

    // One glide for everything: each frame covers a share of what is left, so text that keeps arriving
    // only moves the goal. (A native smooth scroll starts over with every new line and falls behind.)
    const glide = () => {
      cancelAnimationFrame(frame)
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return jump()
      let before = performance.now()
      const step = (now) => {
        const todo = rest()
        if (!following || todo < 1) return
        list.scrollTop += Math.max(1, todo * (1 - Math.exp((before - now) / 70)))
        before = now
        frame = requestAnimationFrame(step)
      }
      frame = requestAnimationFrame(step)
    }
    const jump = () => {
      cancelAnimationFrame(frame)
      list.scrollTop += rest()
    }
    const set = (on) => {
      following = on
      setAway(!on && rest() > NEAR)
    }
    // Leaving is a move up, by any means; coming back is a move down that ends near the end.
    const onScroll = () => {
      const top = list.scrollTop
      if (top < last - 1 && rest() > 8) set(false)
      else if (top > last && rest() <= NEAR) set(true)
      else if (!following) set(false)
      if (Math.abs(top - last) > 1) last = top // a slow pull is many moves of less than a pixel
    }
    // The wheel says so before anything has moved, so the glide stands still for a moment and never fights it.
    // It doesn't count as leaving by itself: the turn may have been for a box in the thread, or sideways.
    const onWheel = (e) => {
      if (e.deltaY >= 0) return
      cancelAnimationFrame(frame)
      clearTimeout(wait)
      wait = setTimeout(() => {
        wait = 0
        if (following) glide()
      }, 400)
    }
    list.addEventListener('scroll', onScroll, { passive: true })
    list.addEventListener('wheel', onWheel, { passive: true })

    const grown = new ResizeObserver((all) => {
      const has = (el) => all.some((x) => x.target === el)
      if (has(dock)) list.parentElement.style.setProperty('--dock-h', `${dock.offsetHeight}px`)
      if (!following) set(false) // further from the end now: the button may be due
      else if (has(dock) || has(list)) jump()
      else if (!wait) glide()
    })
    grown.observe(dock)
    grown.observe(list, { box: 'border-box' }) // not its padding, which is the dock's height

    api.current = {
      // Every message is watched, because it can grow by itself: a picture loads, a card opens.
      watch() {
        for (const el of list.children) if (!watched.has(el)) (watched.add(el), grown.observe(el))
      },
      end(smooth) {
        set(true)
        if (smooth) glide()
        else jump()
      }
    }
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(wait)
      list.removeEventListener('scroll', onScroll)
      list.removeEventListener('wheel', onWheel)
      grown.disconnect()
    }
  }, [])

  // Your own message and another chat always show their end; other news only if you were already there.
  // Another chat is simply at its end, without a ride through it.
  const mine = messages.reduce((n, m) => n + (m.role === 'user' ? 1 : 0), 0)
  const shown = useRef(chatId)
  useEffect(() => {
    api.current.watch()
    if (shown.current !== chatId) api.current.end(false)
    shown.current = chatId
  }, [messages, chatId])
  useEffect(() => api.current.end(true), [mine])

  return { listRef, away, toEnd: () => api.current.end(true) }
}

export default function MessageList({ messages, chatId, dockRef, onExample, runningIds, trackColor, brainByReq }) {
  // The question a failed reply answered, so "Try again" can resend it word for word.
  const askedBefore = (i) => {
    for (let j = i - 1; j >= 0; j--) if (messages[j]?.role === 'user') return String(messages[j].content ?? '')
    return ''
  }
  const { listRef, away, toEnd } = useFollow(messages, chatId, dockRef)

  const isLive = (m) => !!(m.reqId && runningIds?.has(m.reqId))

  return (
    <>
      <div className={`messages${messages.length ? ' lg-fade' : ''}`} ref={listRef}>
        {messages.length === 0 && (
          <div className="empty">
            <div className="hero-mark" data-lg="lens" data-lg-cut='{"bezel":40,"bend":56}' aria-hidden="true">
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
                  className="example-chip lg-press"
                  data-lg="panel"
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
      </div>
      {away && (
        <button type="button" className="jump lg-press" data-lg="bar" onClick={toEnd} title="Jump to the newest message" aria-label="Jump to the newest message">
          <IconSend size={17} strokeWidth={2.2} />
        </button>
      )}
    </>
  )
}
