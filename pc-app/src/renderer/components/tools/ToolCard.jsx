import { useEffect, useState } from 'react'
import { isReadOnlyCall } from '../../../main/agent/plan-gate.js'
import { confirmationFor } from '../../../main/agent/confirm-gate.js'
import {
  IconTerminal, IconFile, IconSearch, IconGlobe, IconPhone, IconCpu, IconSun, IconBell, IconPlay, IconMemory, IconTool,
  IconCamera, IconMonitor, IconBook, IconPointer, IconKeyboard, IconArrowLeft, IconRefresh, IconPencil, IconFilePlus,
  IconMove, IconTrash, IconUndo, IconDownload, IconWait, IconClock, IconClipboard, IconAlert, IconEye, IconSpinner,
  IconX, IconCheck, IconChevronRight
} from '../icons.jsx'

export const TOOL_META = {
  Bash: { glyph: '❯', kind: 'terminal' },
  terminal_run: { glyph: '❯', kind: 'terminal' },
  shell_run: { glyph: '❯', kind: 'terminal' },
  shell_open: { glyph: '❯', kind: 'terminal' },
  shell_read: { glyph: '❯', kind: 'terminal' },
  shell_list: { glyph: '❯', kind: 'terminal' },
  shell_kill: { glyph: '❯', kind: 'terminal' },
  Read: { glyph: '▤', kind: 'file' },
  file_read: { glyph: '▤', kind: 'file' },
  Write: { glyph: '✎', kind: 'file' },
  file_write: { glyph: '✎', kind: 'file' },
  Edit: { glyph: '✎', kind: 'file' },
  file_edit: { glyph: '✎', kind: 'file' },
  file_create: { glyph: '＋', kind: 'file' },
  file_move: { glyph: '⇄', kind: 'file' },
  file_delete: { glyph: '✕', kind: 'file' },
  undo_last: { glyph: '↶', kind: 'file' },
  undo_list: { glyph: '↶', kind: 'file' },
  Glob: { glyph: '⌕', kind: 'search' },
  file_search: { glyph: '⌕', kind: 'search' },
  Grep: { glyph: '⌕', kind: 'search' },
  file_grep: { glyph: '⌕', kind: 'search' },
  WebFetch: { glyph: '⤓', kind: 'web' },
  web_fetch: { glyph: '⤓', kind: 'web' },
  WebSearch: { glyph: '⌕', kind: 'web' },
  web_search: { glyph: '⌕', kind: 'web' },
  browser_navigate: { glyph: '◉', kind: 'browser' },
  browser_get_page: { glyph: '◎', kind: 'browser' },
  browser_get_text: { glyph: '▤', kind: 'browser' },
  browser_click_at: { glyph: '⊙', kind: 'browser' },
  browser_go_back: { glyph: '←', kind: 'browser' },
  browser_go_forward: { glyph: '→', kind: 'browser' },
  browser_reload: { glyph: '↻', kind: 'browser' },
  browser_wait_for: { glyph: '◷', kind: 'browser' },
  browser_wait_for_navigation: { glyph: '◷', kind: 'browser' },
  browser_close_tab: { glyph: '✕', kind: 'browser' },
  browser_list_browsers: { glyph: '◫', kind: 'browser' },
  browser_use_browser: { glyph: '◫', kind: 'browser' },
  browser_click: { glyph: '⊙', kind: 'browser' },
  browser_fill: { glyph: '✎', kind: 'browser' },
  browser_screenshot: { glyph: '◉', kind: 'browser' },
  browser_hover: { glyph: '☝', kind: 'browser' },
  browser_find: { glyph: '⌕', kind: 'browser' },
  browser_drag: { glyph: '⇢', kind: 'browser' },
  phone_pair: { glyph: '⌗', kind: 'phone' },
  phone_screenshot: { glyph: '▯', kind: 'phone' },
  phone_ui: { glyph: '☷', kind: 'phone' },
  phone_tap: { glyph: '◎', kind: 'phone' },
  phone_swipe: { glyph: '↕', kind: 'phone' },
  phone_type: { glyph: '⌨', kind: 'phone' },
  phone_key: { glyph: '◁', kind: 'phone' },
  phone_open_app: { glyph: '▶', kind: 'phone' },
  browser_read_pages: { glyph: '▤', kind: 'browser' },
  browser_scroll: { glyph: '↕', kind: 'browser' },
  browser_press_key: { glyph: '⌨', kind: 'browser' },
  browser_list_tabs: { glyph: '◫', kind: 'browser' },
  browser_use_tab: { glyph: '◫', kind: 'browser' },
  system_volume: { glyph: '🔊', kind: 'system' },
  system_brightness: { glyph: '🔆', kind: 'system' },
  system_power: { glyph: '⚡', kind: 'system' },
  system_telemetry: { glyph: '📊', kind: 'system' },
  weather_get: { glyph: '🌤', kind: 'weather' },
  reminder_set: { glyph: '⏰', kind: 'reminder' },
  reminder_list: { glyph: '⏰', kind: 'reminder' },
  reminder_cancel: { glyph: '⏰', kind: 'reminder' },
  action_later: { glyph: '⏰', kind: 'reminder' },
  wait: { glyph: '⏳', kind: 'reminder' },
  youtube_play: { glyph: '▶', kind: 'media' },
  memory_save: { glyph: '🧠', kind: 'memory' },
  memory_recall: { glyph: '🧠', kind: 'memory' },
  clipboard_read: { glyph: '📋', kind: 'system' },
  clipboard_write: { glyph: '📋', kind: 'system' },
  notify_user: { glyph: '🔔', kind: 'system' },
  screen_screenshot: { glyph: '🖥', kind: 'system' }
}

export function summarizeInput(input) {
  if (!input || typeof input !== 'object') return ''
  if (input.command) return input.command
  if (input.path) return input.path
  if (input.file_path) return input.file_path
  if (input.url) return input.url
  if (input.selector) return input.value ? `${input.selector} ← ${input.value}` : input.selector
  if (input.pattern) return input.pattern
  if (input.query) return input.query
  if (input.action) return input.value ? `${input.action} (${input.value})` : input.action
  if (input.location) return input.location
  if (input.text) return input.text
  try {
    return JSON.stringify(input).slice(0, 140)
  } catch {
    return ''
  }
}

function fmtDuration(ms) {
  if (ms == null) return ''
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

// Card-only presentation of the argument summary. When summarizeInput had nothing better than raw
// JSON ({"ref":4,"value":"Lisbon"}), show the pairs as `key value` instead of braces and quotes;
// an empty input ({}) shows nothing. The shared summarizeInput (used by the Activity rail) is untouched.
function argView(input) {
  const text = summarizeInput(input)
  let raw = null
  try {
    raw = JSON.stringify(input).slice(0, 140)
  } catch {
    /* unserialisable input: keep the plain summary */
  }
  if (!text || text !== raw || Array.isArray(input)) return { text, pairs: null }
  const pairs = Object.entries(input).map(([k, v]) => {
    let val = typeof v === 'string' ? v : JSON.stringify(v)
    if (typeof val === 'string' && val.length > 60) val = `${val.slice(0, 59)}…`
    return [k, val ?? String(v)]
  })
  return { text: pairs.length ? text : '', pairs }
}

// One-line plain-text form of the same view, for the Activity rail: `ref 6 · value photosynthesis`
// instead of {"ref":6,"value":"photosynthesis"}, and nothing at all for an empty {}.
export function plainArg(input) {
  const { text, pairs } = argView(input)
  if (!text) return ''
  return pairs ? pairs.map(([k, v]) => `${k} ${v}`).join(' · ') : text
}

// Read-only vs risky comes from the same code the main process enforces, so a tag never claims more
// than the gates do: plan-gate decides what PLAN mode may run, confirm-gate what AUTO asks about.
// Both modules are plain functions with no Node imports, so the renderer can bundle them.
export function riskOf(name, input) {
  const bare = typeof name === 'string' && name.startsWith('mcp__') ? name.split('__').pop() : name
  let danger = null
  try {
    danger = confirmationFor(bare, input || {})
  } catch {
    danger = null
  }
  return { readOnly: !danger && isReadOnlyCall(bare, input || {}), danger }
}

// One line icon per tool family, keyed by the kind in TOOL_META, with a few tool-specific overrides.
const KIND_ICON = {
  terminal: IconTerminal,
  file: IconFile,
  search: IconSearch,
  web: IconGlobe,
  browser: IconGlobe,
  phone: IconPhone,
  system: IconCpu,
  weather: IconSun,
  reminder: IconBell,
  media: IconPlay,
  memory: IconMemory,
  tool: IconTool
}
const NAME_ICON = {
  browser_screenshot: IconCamera,
  phone_screenshot: IconCamera,
  screen_screenshot: IconMonitor,
  browser_get_text: IconBook,
  browser_read_pages: IconBook,
  browser_get_page: IconBook,
  file_read: IconBook,
  Read: IconBook,
  browser_click: IconPointer,
  browser_click_at: IconPointer,
  phone_tap: IconPointer,
  browser_fill: IconKeyboard,
  browser_press_key: IconKeyboard,
  phone_type: IconKeyboard,
  browser_go_back: IconArrowLeft,
  browser_reload: IconRefresh,
  browser_find: IconSearch,
  file_write: IconPencil,
  Write: IconPencil,
  Edit: IconPencil,
  file_edit: IconPencil,
  file_create: IconFilePlus,
  file_move: IconMove,
  file_delete: IconTrash,
  undo_last: IconUndo,
  undo_list: IconUndo,
  web_fetch: IconDownload,
  WebFetch: IconDownload,
  wait: IconWait,
  action_later: IconClock,
  clipboard_read: IconClipboard,
  clipboard_write: IconClipboard
}
export function toolIcon(name) {
  const meta = TOOL_META[name] || { kind: 'tool' }
  return NAME_ICON[name] || KIND_ICON[meta.kind] || IconTool
}

// Live "00:07" counter on a running card (mono, so the digits don't jitter).
function Elapsed({ since }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [])
  if (!since) return null
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000))
  return <>{`${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`}</>
}

export default function ToolCard({ name, input, output, image, status, isError, durationMs, startedAt }) {
  const [open, setOpen] = useState(true)
  // Clean up SDK MCP tool names (mcp__ghost-browser__browser_navigate → browser_navigate).
  const displayName = typeof name === 'string' && name.startsWith('mcp__') ? name.split('__').pop() : name
  const meta = TOOL_META[displayName] || { glyph: '∎', kind: 'tool' }
  const Icon = toolIcon(displayName)
  const { readOnly, danger } = riskOf(displayName, input)
  const arg = argView(input)
  const hasBody = !!output || !!image
  const running = status === 'running'
  const state = running ? 'running' : isError ? 'failed' : 'done'
  const toggle = () => hasBody && setOpen((o) => !o)
  const cls = [
    'toolcard',
    status,
    `tool-${meta.kind}`,
    isError && 'tool-error',
    danger && 'tool-danger',
    hasBody && 'has-body',
    hasBody && open && 'is-open'
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={cls}>
      {danger && (
        <div className="tc-warnbar">
          <IconAlert size={14} strokeWidth={2.2} />
          <span>{danger.title}</span>
        </div>
      )}
      <div
        className="toolcard-head"
        onClick={toggle}
        role={hasBody ? 'button' : undefined}
        tabIndex={hasBody ? 0 : undefined}
        aria-expanded={hasBody ? open : undefined}
        onKeyDown={(e) => {
          if (hasBody && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
            toggle()
          }
        }}
      >
        <span className="tool-glyph" aria-hidden="true">
          <Icon size={19} />
        </span>
        <span className="tool-main">
          <span className="tool-name-row">
            <span className="tool-name">{displayName}</span>
            {readOnly && (
              <span className="tag tag-ro" title="Only looks: allowed in PLAN mode">
                <IconEye size={12} strokeWidth={2.2} />
                read-only
              </span>
            )}
            {danger && (
              <span className="tag tag-danger" title="Hard to undo: AUTO mode asks you first">
                risky
              </span>
            )}
          </span>
          {arg.text && (
            <code className="tool-arg" title={arg.text}>
              {arg.pairs
                ? arg.pairs.map(([k, v], i) => (
                    <span key={k} className="tool-arg-pair">
                      {i > 0 && ' '}
                      <span className="tool-arg-key">{k}</span> {v}
                    </span>
                  ))
                : arg.text}
            </code>
          )}
        </span>
        <span className="tool-meta">
          <span className="tool-time">{running ? <Elapsed since={startedAt} /> : durationMs != null ? fmtDuration(durationMs) : ''}</span>
          <span className={`tool-pill pill-${state}`}>
            {running ? <IconSpinner size={14} /> : isError ? <IconX size={14} strokeWidth={2.4} /> : <IconCheck size={14} strokeWidth={2.4} />}
            <span className="tool-pill-word">{running ? 'Running' : isError ? 'Failed' : 'Done'}</span>
          </span>
          {hasBody && <IconChevronRight size={16} strokeWidth={2} className="tool-chevron" />}
        </span>
      </div>
      {running && <div className="tool-progress" aria-hidden="true" />}
      {open && hasBody && (
        <div className="toolcard-body">
          {image && <img className="tool-shot" src={image} alt="browser screenshot" />}
          {output && <pre className="tool-output">{output}</pre>}
        </div>
      )}
    </div>
  )
}
