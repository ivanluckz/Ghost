import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconShield, IconCheck, IconX } from './icons.jsx'

// "Are you sure?" dialog for dangerous actions (main: agent/confirm-gate.js). The action waits in the
// main process until one of these buttons is pressed; nothing the model writes can press them. There
// is deliberately no keyboard shortcut for Confirm, so an Enter meant for the chat box can't approve.
// The card itself takes the focus when it opens, not a button: whoever is typing just then would press
// that button with the next space. Tab goes to the buttons, and Esc means Cancel.
function Countdown({ until }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return <span className="confirm-timer">{Math.max(0, Math.ceil((until - now) / 1000))}s</span>
}

export default function ConfirmStack({ items, onAnswer }) {
  const cardRef = useRef(null)
  const since = useRef(0)
  const c = items[0] // one at a time; the rest wait their turn behind it
  const id = c?.id

  // A click that was meant for what lay there a moment ago, or the second half of a double click on the card before
  // this one, must not say yes. The keyboard has to go to the button first, so it needs no such pause.
  useLayoutEffect(() => {
    since.current = performance.now()
  }, [id])
  const confirm = (e) => {
    if (e.detail && performance.now() - since.current < 500) return
    onAnswer(id, true)
  }

  // Each new card gets the focus, and gives it back when it goes, so you can go on typing where you were.
  useEffect(() => {
    if (id == null) return
    const was = document.activeElement
    cardRef.current.focus()
    return () => was?.focus({ preventScroll: true })
  }, [id])

  // Esc cancels. Captured first, so it doesn't also close Settings or clear the chat box.
  useEffect(() => {
    if (id == null) return
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onAnswer(id, false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [id, onAnswer])

  if (!c) return null
  // The kit's approval card (DesktopApproval board): a glass card with a turning crimson ring, the
  // shield, what will happen, and Cancel beside the primary Confirm. "Nothing happens until you
  // choose" is literally true: the main process waits for one of these buttons.
  return (
    <div className="confirm-scrim" role="presentation">
      <div
        key={c.id}
        ref={cardRef}
        tabIndex={-1}
        className="confirm-card"
        data-lg="sheet"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`confirm-t-${c.id}`}
        aria-describedby={c.detail ? `confirm-d-${c.id}` : undefined}
      >
        <span className="confirm-ring" aria-hidden="true" />
        <div className="confirm-body">
          <div className="confirm-head">
            <span className="confirm-icon" aria-hidden="true">
              <IconShield size={24} />
            </span>
            <div className="confirm-heading">
              <span className="confirm-eyebrow">Hard to undo · needs your OK</span>
              <h2 id={`confirm-t-${c.id}`} className="confirm-title">
                <span className="confirm-ask">Are you sure? </span>
                {c.title}
              </h2>
            </div>
          </div>
          <p className="confirm-sub">Ghost-Prime is waiting for your OK before it does this.</p>
          {c.detail && (
            <div className="confirm-what">
              <span className="confirm-verb">Details</span>
              <span id={`confirm-d-${c.id}`} className="confirm-detail">
                {c.detail}
              </span>
            </div>
          )}
          <dl className="confirm-grid">
            <div>
              <dt>If you wait</dt>
              <dd>
                It is cancelled in <Countdown until={c.until} />
              </dd>
            </div>
            {items.length > 1 && (
              <div>
                <dt>Also waiting</dt>
                <dd>{items.length - 1} more</dd>
              </div>
            )}
          </dl>
          <div className="confirm-actions">
            <button type="button" className="confirm-btn cancel" onClick={() => onAnswer(c.id, false)}>
              <IconX size={16} />
              Cancel
            </button>
            <button type="button" className="confirm-btn ok lg-tinted" onClick={confirm}>
              <IconCheck size={16} />
              Confirm
            </button>
          </div>
          <p className="confirm-esc">
            Nothing happens until you choose. <kbd>Esc</kbd> cancels.
          </p>
        </div>
      </div>
    </div>
  )
}
