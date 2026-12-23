import { useState, useRef, useEffect } from 'react'
import { IconMic, IconLive, IconStop, IconSend, IconCheck } from '../icons.jsx'

const COMMANDS = [
  ['/instant', 'just do it: acts at once, never talks'],
  ['/talk', 'talks with you while it works'],
  ['/live', 'on | off — hands-free voice, keep talking to queue tasks'],
  ['/fast', 'snappiest — effort low, as little thinking as it can'],
  ['/smart', 'most thorough — effort high + thinking'],
  ['/model', 'claude-opus-5-6 | claude-sonnet-5-6 | claude-haiku-5-5 | claude-fable-5-2 | (or short: opus | sonnet | haiku | fable)'],
  ['/brain', 'auto | gemini | claude | azure — which brain answers'],
  ['/effort', 'low | medium | high | xhigh | max'],
  ['/thinking', 'off | adaptive'],
  ['/mode', 'plan | auto | full'],
  ['/voice', 'on | off'],
  ['/tab', 'own | current — which tab Ghost drives'],
  ['/mirror', 'on | off — chat in Chrome side panel'],
  ['/site', 'open|strict · allow|block <domain> · list'],
  ['/settings', 'open the settings panel'],
  ['/status', 'show current settings'],
  ['/hotkey', 'show the wake-up shortcut'],
  ['/new', 'start a new chat'],
  ['/help', 'list commands'],
  ['/clear', 'clear the current chat view'],
  ['/compact', 'summarize and compress the conversation'],
  ['/export', 'copy the full transcript to clipboard'],
  ['/theme', '0–359 hue · red (default) · orange · green · cyan · blue · purple · pink'],
  ['/mcp', 'show Ghost-Prime MCP server info'],
]
// The /model picker, like Claude Code's: typing "/model" lists these, Enter switches straight away.
// '' means no override: the .env CLAUDE_AGENT_MODEL, else Sonnet.
export const MODELS = [
  ['', 'Default (recommended)', 'CLAUDE_AGENT_MODEL from .env, else Sonnet'],
  ['opus', 'Opus 5.6', 'for hard tasks · uses the allowance faster'],
  ['sonnet', 'Sonnet 5.6', 'balanced, reliable with the browser and tools'],
  ['haiku', 'Haiku 5.5', 'fastest, for quick answers · weaker at using tools'],
  ['fable', 'Fable 5.2', 'most capable, slower · uses the allowance fastest'],
]
const NEEDS_ARG = ['/model', '/brain', '/effort', '/thinking', '/mode', '/voice', '/tab', '/mirror', '/site', '/theme', '/live']

// Why voice input failed, in words you can act on (the raw reason stays in the console).
export function voiceProblem(error) {
  // The Windows port has no voice capture yet and says so in its own words: show that line as-is.
  if (/windows/i.test(String(error || ''))) return String(error).trim()
  const e = String(error || '').toLowerCase()
  if (!e || /nothing heard|no-speech|aborted/.test(e)) return "I didn't catch anything. Try again a little closer to the mic, or type it."
  if (/not recording/.test(e)) return 'The mic was not recording. Click the mic, speak, then click it again.'
  if (/429|quota|rate.?limit|resource.?exhausted|too many/.test(e)) return 'The free speech service is busy right now. Try again in a minute, or type it.'
  if (/network|fetch|enotfound|eai_again|econn|etimedout|offline|socket|unreachable/.test(e))
    return "I couldn't reach the speech service. Check the internet, or type it."
  if (/arecord|audio|capture|device|no such file|enoent|permission|not-allowed|microphone/.test(e))
    return "I couldn't use the microphone. Check that one is connected and that Linux may use it (on a Chromebook: Settings → Developers → Linux), or type it."
  return "Voice didn't work that time. Try again, or type it."
}

// `hasAttachments` lets an attachment-only message go out (Main.send substitutes a default prompt).
// `onStop` stops the running task (and anything queued). Shown whenever a task runs, so it is also
// there when the Activity panel (with its own ■ buttons) is closed.
export default function ChatInput({ onSend, onStop, busy, hasAttachments = false, model = '', onVoiceState, live = { state: 'off', heard: '' }, instant = false, onToggleLive, hints = false }) {
  const [value, setValue] = useState('')
  const [voiceState, setVoiceState] = useState('idle') // idle | listening | transcribing
  const [voiceNote, setVoiceNote] = useState('') // a failed / empty recording, shown for a few seconds
  const [sel, setSel] = useState(0) // highlighted command in the menu (arrow-key navigation)
  const noteTimer = useRef(null)
  const taRef = useRef(null)
  const menuRef = useRef(null)

  const showVoiceNote = (text) => {
    clearTimeout(noteTimer.current)
    setVoiceNote(text)
    noteTimer.current = setTimeout(() => setVoiceNote(''), 6000)
  }
  useEffect(() => () => clearTimeout(noteTimer.current), [])
  // The Activity panel's LISTEN light follows the mic.
  useEffect(() => {
    onVoiceState?.(voiceState)
  }, [voiceState])

  // Global hotkey (Ctrl/Cmd+Shift+G) summons the window and lands the cursor right here.
  useEffect(() => window.ghost.onFocusInput?.(() => taRef.current?.focus()), [])
  // Grow with the text (one line by default, up to the CSS max-height) instead of scrolling inside
  // a fixed two-line box.
  useEffect(() => {
    const ta = taRef.current
    if (!ta) return
    // Empty: back to the CSS one-line height. Measuring now would count a long placeholder ("Busy —
    // your message will queue…") that wraps in a narrow composer, and the box stayed two lines tall.
    if (!value) {
      ta.style.height = ''
      ta.style.overflowY = 'hidden'
      return
    }
    ta.style.height = 'auto'
    const max = parseFloat(getComputedStyle(ta).maxHeight) || 170
    const h = ta.scrollHeight + 2 // + top/bottom border (scrollHeight excludes them)
    ta.style.height = `${Math.min(h, max)}px`
    ta.style.overflowY = h > max ? 'auto' : 'hidden'
  }, [value])

  const liveOn = live.state !== 'off'
  const canSend = !!value.trim() || hasAttachments

  // Send is never blocked: a message sent while a task is running is queued and runs next.
  function submit(e) {
    e.preventDefault()
    if (!canSend) return
    onSend(value)
    setValue('')
  }

  async function toggleMic() {
    if (voiceState === 'transcribing') return
    if (voiceState === 'idle') {
      clearTimeout(noteTimer.current)
      setVoiceNote('')
      setVoiceState('listening')
      window.ghost.voice.listenStart()
      return
    }
    // listening -> stop, transcribe, auto-send
    setVoiceState('transcribing')
    try {
      const res = await window.ghost.voice.listenStop()
      const text = res?.text?.trim()
      if (text) onSend(text)
      else {
        // Never fail silently: you need to know to try again or type.
        if (res?.error) console.error('[voice]', res.error)
        showVoiceNote(voiceProblem(res?.error))
      }
    } catch (e) {
      console.error('[voice]', e)
      showVoiceNote(voiceProblem(e?.message || e))
    } finally {
      setVoiceState('idle')
    }
  }

  const placeholder =
    voiceState === 'listening'
      ? 'Listening…'
      : voiceState === 'transcribing'
        ? 'Transcribing…'
        : busy
          ? 'Type to queue another task'
          : 'Ask Ghost-Prime to do something…'

  const v = value.trim()
  // "/model" or "/model <part>" shows the model list instead of the command list.
  const modelQuery = /^\/model(\s+\S*)?$/i.test(v) && value.length > 0 ? v.slice(6).trim().toLowerCase() : null
  const matches =
    modelQuery !== null
      ? MODELS.filter(([id, name]) => !modelQuery || id.startsWith(modelQuery) || name.toLowerCase().startsWith(modelQuery)).map(
          ([id, name, desc]) => [name, desc, id],
        )
      : /^\/[a-z]*$/i.test(v)
        ? COMMANDS.filter(([c]) => c.startsWith(v.toLowerCase()))
        : []
  const menuOpen = matches.length > 0
  const current = (model || '').toLowerCase()
  const pick = (c, id) => {
    if (modelQuery !== null) {
      onSend(id ? `/model ${id}` : '/model default')
      setValue('')
    } else setValue(NEEDS_ARG.includes(c) ? c + ' ' : c)
    taRef.current?.focus()
  }

  // Reset / clamp the highlight whenever the list of matches changes (e.g. as you keep typing).
  useEffect(() => {
    setSel((i) => (matches.length ? Math.min(i, matches.length - 1) : 0))
  }, [matches.length])
  // The model list opens on the model in use, as Claude Code's picker does.
  const modelOpen = modelQuery === ''
  useEffect(() => {
    if (modelOpen) setSel(Math.max(0, MODELS.findIndex(([id]) => id === current)))
  }, [modelOpen])
  // Keep the highlighted item scrolled into view in a long menu.
  useEffect(() => {
    if (!menuOpen) return
    menuRef.current?.querySelector('.cmd-item.sel')?.scrollIntoView({ block: 'nearest' })
  }, [sel, menuOpen])

  return (
    <form className="chat-input" onSubmit={submit}>
      {menuOpen && modelQuery !== null && (
        <div className="cmd-menu lg-pop" data-lg="sheet">
          <div className="cmd-list model-menu" ref={menuRef} role="listbox" aria-label="Choose a model">
            <div className="model-head">
              <span className="model-head-title">Choose a model</span>
              <span className="model-head-note">Saved for all chats</span>
            </div>
            {matches.map(([c, d, id], i) => (
              <button
                type="button"
                key={c}
                role="option"
                aria-selected={i === sel}
                className={`cmd-item model-item${i === sel ? ' sel' : ''}`}
                onMouseEnter={() => setSel(i)}
                onMouseDown={(e) => {
                  e.preventDefault()
                  pick(c, id)
                }}
              >
                <span className="model-text">
                  <span className="model-name">
                    {c.replace(' (recommended)', '')}
                    {id === '' && <span className="tag tag-ro">recommended</span>}
                  </span>
                  <span className="model-desc">{d}</span>
                </span>
                {id === current ? (
                  <span className="model-current">
                    <IconCheck size={15} strokeWidth={2.4} />
                    current
                  </span>
                ) : (
                  i === sel && <kbd className="model-enter">Enter</kbd>
                )}
              </button>
            ))}
            <div className="cmd-hint" aria-hidden="true">
              <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
              <span><kbd>Enter</kbd> choose</span>
              <span><kbd>Esc</kbd> close</span>
            </div>
          </div>
        </div>
      )}
      {menuOpen && modelQuery === null && (
        <div className="cmd-menu lg-pop" data-lg="sheet">
          <div className="cmd-list" ref={menuRef} role="listbox" aria-label="Commands">
            {matches.map(([c, d], i) => (
              <button
                type="button"
                key={c}
                role="option"
                aria-selected={i === sel}
                className={`cmd-item${i === sel ? ' sel' : ''}`}
                onMouseEnter={() => setSel(i)}
                onMouseDown={(e) => {
                  e.preventDefault()
                  pick(c)
                }}
              >
                <span className="cmd-name">{c}</span>
                <span className="cmd-desc">{d}</span>
                {i === sel && <kbd className="cmd-enter">Enter</kbd>}
              </button>
            ))}
            <div className="cmd-hint" aria-hidden="true">
              <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
              <span><kbd>Tab</kbd> fill in</span>
              <span><kbd>Enter</kbd> choose</span>
              <span><kbd>Esc</kbd> close</span>
            </div>
          </div>
        </div>
      )}
      {/* Voice state, big enough to read from across the room; floats above the composer. */}
      {(voiceState !== 'idle' || voiceNote) && (
        <div className={`voice-banner voice-banner-${voiceState !== 'idle' ? voiceState : 'note'}`} data-lg="bar" role="status" aria-live="polite">
          {voiceState === 'listening' ? (
            <>
              <span className="voice-banner-dot" aria-hidden="true" />
              <span className="voice-banner-text">
                <strong>Listening…</strong>
                <span>Click the mic again to send.</span>
              </span>
            </>
          ) : voiceState === 'transcribing' ? (
            <>
              <span className="tool-spinner" aria-hidden="true" />
              <span className="voice-banner-text">
                <strong>Turning your speech into text…</strong>
              </span>
            </>
          ) : (
            <span className="voice-banner-text">{voiceNote}</span>
          )}
        </div>
      )}
      {liveOn && voiceState === 'idle' && (
        <div className="voice-banner voice-banner-live" data-lg="bar" role="status">
          <span className="voice-banner-dot" aria-hidden="true" />
          <span className="voice-banner-text">
            <strong>{live.state === 'on' ? (instant ? 'Live · just does it' : 'Live · talking') : 'Connecting…'}</strong>
            <span className="voice-banner-heard">{live.heard || (live.state === 'on' ? 'Keep talking: each request joins the queue.' : 'One moment.')}</span>
          </span>
        </div>
      )}
      {/* One composer surface: mic, text and Send share a single glass box (focus ring included). */}
      <div className={`composer composer-${voiceState}`} data-lg="bar">
        <button
          type="button"
          className={`btn btn-mic mic-${voiceState}`}
          onClick={toggleMic}
          disabled={voiceState === 'transcribing' || liveOn}
          title="Voice input (local Whisper / Gemini / Azure)"
          aria-label="Voice input"
        >
          {voiceState === 'transcribing' ? <span className="tool-spinner" aria-hidden="true" /> : <IconMic size={22} />}
        </button>
        {onToggleLive && (
          <button
            type="button"
            className={`btn btn-mic btn-live ${liveOn ? 'mic-listening' : ''}`}
            onClick={onToggleLive}
            disabled={voiceState !== 'idle'}
            title={liveOn ? 'Live voice: ON. Click to hang up' : 'Live voice: hands-free, keep talking to queue tasks'}
            aria-label="Live voice"
            aria-pressed={liveOn}
          >
            <IconLive size={20} />
          </button>
        )}
        <textarea
          ref={taRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            // When the command menu is open, the arrow keys drive it (like Claude Code):
            // ↑/↓ move the highlight, Tab/Enter accept it, Esc dismisses it.
            if (menuOpen) {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSel((i) => (i + 1) % matches.length)
                return
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSel((i) => (i - 1 + matches.length) % matches.length)
                return
              }
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing && e.keyCode !== 229)) {
                e.preventDefault()
                const m = matches[sel] ?? matches[0]
                // Enter runs a command that needs nothing more. Only filling it in left it in the box
                // with the menu still open, so every further Enter picked it again and it never ran.
                if (e.key === 'Enter' && modelQuery === null && !NEEDS_ARG.includes(m[0])) {
                  onSend(m[0])
                  setValue('')
                } else pick(m[0], m[2])
                return
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                setValue('')
                return
              }
            }
            // Enter during IME composition (CJK, dead keys) confirms the candidate — never sends.
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing && e.keyCode !== 229) submit(e)
          }}
          placeholder={placeholder}
          rows={1}
        />
        {busy && onStop && (
          <button type="button" className="btn btn-stop" onClick={onStop} title="Stop the running task" aria-label="Stop the running task">
            <IconStop size={14} />
            <span className="btn-send-label">Stop</span>
          </button>
        )}
        <button type="submit" className={`btn btn-send${canSend ? ' lg-tinted' : ''}`} disabled={!canSend}>
          <span className="btn-send-label">Send</span>
          <IconSend size={18} strokeWidth={2.2} />
        </button>
      </div>
      {/* Only on the start screen: later the thread itself runs under here. */}
      {hints && (
        <div className="input-hint" aria-hidden="true">
          <span><kbd>Enter</kbd> send</span>
          <span><kbd>Shift+Enter</kbd> newline</span>
          <span><kbd>/</kbd> commands</span>
          <span><kbd>Shift+Tab</kbd> mode</span>
        </div>
      )}
    </form>
  )
}
