import { useState } from 'react'
import { IconPlus, IconBranch, IconX, IconChevronRight, IconChat, IconPresenter } from './icons.jsx'

function fmtTime(ts) {
  const d = new Date(ts)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  if (sameDay) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

// Date bands for the history list (Today / Yesterday / This week / Earlier), from started_at.
function bandOf(ts) {
  const d = new Date(ts)
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const t = start.getTime()
  if (d.getTime() >= t) return 'Today'
  if (d.getTime() >= t - 86400000) return 'Yesterday'
  if (d.getTime() >= t - 6 * 86400000) return 'This week'
  return 'Earlier'
}

// The chat history column. Collapsed, it becomes a slim rail (new chat, presenter mode); the toggle
// itself lives at the left end of the top bar (Main.jsx).
export default function SessionSidebar({ sessions, activeId, onSelect, onNew, onNewSub, onDelete, collapsed, onPresenter }) {
  const [confirmId, setConfirmId] = useState(null)
  const [collapsedIds, setCollapsedIds] = useState(() => new Set()) // parent ids whose sub-chats are hidden

  // Two-step inline confirm — no native confirm() (it's slow/unreliable in a frameless Wayland window).
  function clickDelete(e, id) {
    e.stopPropagation()
    if (confirmId === id) {
      setConfirmId(null)
      onDelete?.(id)
    } else {
      setConfirmId(id)
      setTimeout(() => setConfirmId((c) => (c === id ? null : c)), 3000) // auto-cancel if ignored
    }
  }

  function toggleCollapse(e, id) {
    e.stopPropagation()
    setCollapsedIds((prev) => {
      const n = new Set(prev)
      n.has(id) ? n.delete(id) : n.add(id)
      return n
    })
  }

  function addSub(e, id) {
    e.stopPropagation()
    setCollapsedIds((prev) => {
      // make sure the parent is expanded so the new sub-chat is visible
      if (!prev.has(id)) return prev
      const n = new Set(prev)
      n.delete(id)
      return n
    })
    onNewSub?.(id)
  }

  // Build a parent→children tree from the flat list. A session whose parent isn't in the list
  // (e.g. trimmed by the query limit) is treated as a root so it never disappears.
  const ids = new Set(sessions.map((s) => s.id))
  const childrenOf = new Map()
  const roots = []
  for (const s of sessions) {
    if (s.parent_id && ids.has(s.parent_id)) {
      if (!childrenOf.has(s.parent_id)) childrenOf.set(s.parent_id, [])
      childrenOf.get(s.parent_id).push(s)
    } else {
      roots.push(s)
    }
  }
  // Root rows only reserve a disclosure column when at least one root actually has sub-chats.
  const anyNested = roots.some((s) => childrenOf.has(s.id))

  function renderRow(s, depth) {
    const kids = childrenOf.get(s.id) || []
    const isCollapsed = collapsedIds.has(s.id)
    const n = s.message_count || 0
    return (
      <div key={s.id} className="session-branch">
        <div className={`session-row${s.id === activeId ? ' is-active' : ''}`}>
          {kids.length > 0 ? (
            <button
              className={`session-twisty${isCollapsed ? '' : ' open'}`}
              onClick={(e) => toggleCollapse(e, s.id)}
              title={isCollapsed ? 'Expand' : 'Collapse'}
              aria-expanded={!isCollapsed}
            >
              <IconChevronRight size={14} strokeWidth={2.2} />
            </button>
          ) : (
            (depth > 0 || anyNested) && <span className="session-twisty-spacer" />
          )}
          <button
            className={`session-item${s.id === activeId ? ' active' : ''}`}
            onClick={() => onSelect(s.id)}
            title={s.title || 'Untitled chat'}
          >
            <span className="session-title">{s.title || 'Untitled chat'}</span>
            <span className="session-meta">
              {fmtTime(s.started_at)} · {n} {n === 1 ? 'message' : 'messages'}
              {kids.length > 0 && isCollapsed && <span className="session-kids"> · {kids.length} sub</span>}
            </span>
          </button>
          <span className="session-actions">
            <button className="session-sub" onClick={(e) => addSub(e, s.id)} title="New sub-chat under this" aria-label="New sub-chat">
              <IconBranch size={16} />
            </button>
            <button
              className={`session-del${confirmId === s.id ? ' confirming' : ''}`}
              onClick={(e) => clickDelete(e, s.id)}
              title={confirmId === s.id ? 'Click again to delete' : 'Delete chat'}
              aria-label="Delete chat"
            >
              {confirmId === s.id ? 'Delete?' : <IconX size={16} />}
            </button>
          </span>
        </div>
        {kids.length > 0 && !isCollapsed && (
          <div className="session-children">{kids.map((k) => renderRow(k, depth + 1))}</div>
        )}
      </div>
    )
  }

  // Roots arrive newest first; group them into date bands without reordering.
  const bands = []
  for (const s of roots) {
    const b = bandOf(s.started_at)
    if (!bands.length || bands[bands.length - 1].label !== b) bands.push({ label: b, rows: [] })
    bands[bands.length - 1].rows.push(s)
  }

  if (collapsed) {
    return (
      <aside className="sidebar collapsed" aria-label="Chat history (collapsed)">
        <button className="rail-btn rail-new" onClick={onNew} title="New chat (Ctrl+N)" aria-label="New chat">
          <IconPlus />
        </button>
        <span className="rail-fill" />
        {onPresenter && (
          <button className="rail-btn" onClick={onPresenter} title="Presenter mode (same as /showcase on)" aria-label="Presenter mode">
            <IconPresenter />
          </button>
        )}
      </aside>
    )
  }

  return (
    <aside className="sidebar" aria-label="Chat history">
      <div className="sidebar-head">
        <button className="btn-new" onClick={onNew} title="Start a new chat (Ctrl+N)">
          <IconPlus size={18} />
          <span className="btn-new-label">New chat</span>
          <kbd className="btn-new-kbd">Ctrl N</kbd>
        </button>
      </div>
      <div className="sidebar-list">
        {sessions.length === 0 && (
          <div className="sidebar-empty">
            <IconChat size={26} strokeWidth={1.5} />
            <span className="sidebar-empty-title">No saved chats yet</span>
            <span className="sidebar-empty-sub">Conversations you start will show up here.</span>
          </div>
        )}
        {bands.map((b) => (
          <section className="session-band" key={b.label} aria-label={b.label}>
            <h2 className="session-band-label">{b.label}</h2>
            {b.rows.map((s) => renderRow(s, 0))}
          </section>
        ))}
      </div>
      {onPresenter && (
        <button className="sidebar-presenter" onClick={onPresenter} title="Big text for a projector (same as /showcase on)">
          <IconPresenter size={18} />
          <span>Presenter mode</span>
        </button>
      )}
    </aside>
  )
}
