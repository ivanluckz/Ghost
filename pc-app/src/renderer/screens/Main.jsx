import { useEffect, useRef, useState } from 'react'
import MessageList from '../components/chat/MessageList.jsx'
import ChatInput from '../components/chat/ChatInput.jsx'
import SessionSidebar from '../components/SessionSidebar.jsx'
import SettingsPanel from '../components/SettingsPanel.jsx'
import ActivityPanel from '../components/ActivityPanel.jsx'
import TerminalPanel from '../components/TerminalPanel.jsx'
import ConfirmStack from '../components/ConfirmCard.jsx'
import RunBar from '../components/RunBar.jsx'
import GhostMark from '../components/GhostMark.jsx'
import {
  IconSidebar, IconVoiceOn, IconVoiceOff, IconSound, IconSoundOff, IconMirror, IconTerminal, IconActivity,
  IconSettings, IconMinimize, IconMaximize, IconClose, IconEye, IconPlay, IconAlert, IconPresenter, IconHand,
  IconDownload, IconFile
} from '../components/icons.jsx'
import { playActivate, isMuted, toggleMuted, onMuteChange } from '../audio.js'
import { createVoicePlayer } from '../voice-player.js'
import { applyAccent, resetAccent, setThemePref, resolvedTheme } from '../theme.js'

// Build identity, injected by electron.vite.config.js — shown in the topbar so it's obvious which
// build is live (the stamp changes every rebuild). typeof guard keeps it safe if not defined.
const GHOST_VERSION = typeof __GHOST_VERSION__ !== 'undefined' ? __GHOST_VERSION__ : '0.0.0'
const GHOST_BUILD = typeof __GHOST_BUILD__ !== 'undefined' ? __GHOST_BUILD__ : ''

const pick = (a) => a[Math.floor(Math.random() * a.length)]

// Files you can drop into the chat. Text-like files are inlined into the message (works with any
// brain); images are sent to the vision model. Others are declined with a note.
const TEXT_EXT = /\.(txt|md|markdown|json|jsonl|csv|tsv|log|ya?ml|xml|html?|css|scss|js|jsx|ts|tsx|mjs|cjs|py|rb|go|rs|java|kt|c|h|cpp|cc|hpp|cs|php|sh|bash|zsh|sql|toml|ini|cfg|conf|env|gitignore|dockerfile|makefile|svg|vue|svelte|astro)$/i
const MAX_TEXT_BYTES = 120 * 1024 // 120 KB of inlined text per file
const MAX_IMG_BYTES = 6 * 1024 * 1024 // 6 MB per image

// Autonomy modes, cycled with Shift+Tab (like Claude Code). `sub` is the badge's short promise and
// must stay true: PLAN is enforced by agent/plan-gate.js, AUTO's "Are you sure?" card by
// agent/confirm-gate.js, and FULL AUTO really does skip both.
const MODES = [
  { id: 'plan', label: 'PLAN', sub: 'only looks, changes nothing', Icon: IconEye, hint: 'PLAN: reads and plans only. Nothing is changed or run.' },
  { id: 'auto', label: 'AUTO', sub: 'asks before risky steps', Icon: IconPlay, hint: 'AUTO: risky steps (deleting, risky commands, paying or sending) wait for your OK.' },
  { id: 'full', label: 'FULL AUTO', sub: 'no checks', Icon: IconAlert, hint: 'FULL AUTO: no checks. Every step runs without asking.' }
]

// Launched for the showcase (bin/ghost-showcase → GHOST_SHOWCASE=1 → preload): presenter mode on,
// and a safer starting mode. Read once; /showcase toggles presenter mode at runtime.
const LAUNCHED_FOR_SHOWCASE = () => !!window.ghost?.platform?.showcase

export default function Main() {
  const [messages, setMessages] = useState([]) // { role:'user'|'assistant'|'tool', reqId, ... }
  const [running, setRunning] = useState({}) // reqId -> { prompt, startedAt } — the single in-flight task
  const [queue, setQueue] = useState([]) // prompts waiting their turn (FIFO) — one task runs at a time
  // FULL AUTO by default; a showcase launch starts in AUTO so a public demo never begins with no checks.
  const [mode, setMode] = useState(() => (LAUNCHED_FOR_SHOWCASE() ? 'auto' : 'full'))
  const [presenter, setPresenter] = useState(LAUNCHED_FOR_SHOWCASE) // big-text projector mode
  // { model, effort, thinking } — runtime overrides via / commands. The model choice is remembered
  // across restarts, like Claude Code's /model; storage can be unavailable, so it is only a convenience.
  const [agent, setAgent] = useState(() => {
    try {
      const m = localStorage.getItem('ghost.model')
      return m ? { model: m } : {}
    } catch {
      return {}
    }
  })
  useEffect(() => {
    try {
      if (agent.model) localStorage.setItem('ghost.model', agent.model)
      else localStorage.removeItem('ghost.model')
    } catch {}
  }, [agent.model])

  const [voiceOut, setVoiceOut] = useState(false) // speak replies aloud
  const [ttsOk, setTtsOk] = useState(false)
  const [sessions, setSessions] = useState([])
  const [activeId, setActiveId] = useState(null)
  // Presenter mode opens with the chat list tucked away: old chat titles stay off the projector.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(LAUNCHED_FOR_SHOWCASE)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [mirror, setMirror] = useState(true) // auto-sync chat into Chrome's side panel

  const [activityOpen, setActivityOpen] = useState(() => !LAUNCHED_FOR_SHOWCASE()) // right-hand Mission Control activity panel
  const [browserTarget, setBrowserTarget] = useState('group') // which tab browser tools act on
  const [muted, setMutedState] = useState(isMuted()) // master sound mute (intro sting + sfx)
  const [shellSessions, setShellSessions] = useState([]) // live terminals (shared with the agent)
  const [termOpen, setTermOpen] = useState(false) // terminal dock visible
  const [voiceState, setVoiceState] = useState('idle') // the composer's mic: idle | listening | transcribing
  const [attachments, setAttachments] = useState([]) // dropped files pending on the next message
  const [dragOver, setDragOver] = useState(false) // show the drop overlay while a file is over the window
  const [confirms, setConfirms] = useState([]) // "Are you sure?" cards waiting for an answer
  const [dropNote, setDropNote] = useState('') // transient message about a rejected/too-big drop
  const [brainByReq, setBrainByReq] = useState({}) // reqId -> 'gemini' | 'claude' (which brain answered)
  // "You have control": set when HE presses Stop / Take over on a running task, cleared by the next
  // message, a new chat or another chat. Purely visual (the kit's paused look); Stop itself is unchanged.
  const [tookOver, setTookOver] = useState(null) // timestamp or null
  const prevShellCount = useRef(0)
  // Panel layout to restore when presenter mode is switched off. A showcase launch starts in
  // presenter mode, so "before" is the normal layout: history and Activity both open.
  const beforePresenter = useRef(LAUNCHED_FOR_SHOWCASE() ? { sidebarCollapsed: false, activityOpen: true } : null)
  const voiceOutRef = useRef(false)
  const sendRef = useRef(null) // latest send(), so externally-pushed tasks avoid a stale closure
  const newChatRef = useRef(null) // latest newChat(), so the global key handler avoids a stale closure
  const runningRef = useRef({}) // mirrors `running` (assigned during render) so stopAll is closure-proof
  // Per-request reply text, kept outside React state: onDone fires in the same tick as the last
  // delta, before React has rendered it, so reading `messages` there would miss the final chunk.
  const replyTextRef = useRef({})
  // Requests the user stopped (■, Stop, Ctrl+N, switching chat). The app can still send a few events
  // for them before 'done'; those are dropped so they never land in whatever chat is open now.
  const stoppedRef = useRef(new Set())
  const dragDepth = useRef(0) // nested dragenter/dragleave depth — dragleave fires on children too
  const ackedRef = useRef(new Set()) // reqIds we've already spoken an instant "on it" for

  // A short, tool-aware "instant acknowledgment" spoken the moment a task reaches for a tool, so
  // there's no silent wait while it works. The finished reply is spoken separately afterwards.
  const ackFor = (name = '') => {
    if (name.includes('browser')) return pick(['On it — checking that now.', 'Let me pull that up.', 'Looking now.'])
    if (name.includes('shell')) return pick(['On it — running that.', 'Working on it.', 'Give me a second.'])
    if (name.includes('file') || name.includes('undo')) return pick(['On it — handling those files.', 'Working on it.'])
    if (name.includes('reminder')) return 'Setting that up.'
    if (name.includes('memory')) return 'One sec.'
    return pick(['On it.', 'Working on it.', 'Give me a moment.', 'Let me take care of that.'])
  }

  const busy = Object.keys(running).length > 0
  const refreshSessions = () => window.ghost.recentSessions().then(setSessions).catch(() => {})

  // Presenter mode is a class on <html>, so presenter.css can restyle every panel (and the Settings
  // popover) from one place.
  useEffect(() => {
    document.documentElement.classList.toggle('presenter', presenter)
    return () => document.documentElement.classList.remove('presenter')
  }, [presenter])

  // Spoken replies on Windows: main sends Gemini's audio here to play (voice-player.js).
  useEffect(() => {
    if (!window.ghost.voice?.onAudio) return
    const player = createVoicePlayer()
    const off = window.ghost.voice.onAudio((msg) => player.handle(msg))
    return () => {
      off()
      player.close()
    }
  }, [])

  // Initial load: TTS availability, past sessions, current session id.
  useEffect(() => {
    window.ghost.voice?.ttsAvailable().then(setTtsOk).catch(() => setTtsOk(false))
    refreshSessions()
    window.ghost.activeSession?.().then(setActiveId).catch(() => {})
    window.ghost.browserTarget?.get().then(setBrowserTarget).catch(() => {})
  }, [])

  // Keyboard: Shift+Tab cycles autonomy mode; Ctrl/Cmd+N starts a new chat.
  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Tab' && e.shiftKey) {
        e.preventDefault()
        setMode((m) => {
          const ids = MODES.map((x) => x.id)
          return ids[(ids.indexOf(m) + 1) % ids.length]
        })
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'n' || e.key === 'N')) {
        e.preventDefault()
        newChatRef.current?.()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Find the index of the last message belonging to a given request.
  const lastIndexFor = (list, reqId) => {
    for (let i = list.length - 1; i >= 0; i--) if (list[i].reqId === reqId) return i
    return -1
  }

  useEffect(() => {
    // Streamed assistant text — routed to ITS request's bubble so parallel tasks never mix.
    const offDelta = window.ghost.onDelta(({ requestId, text }) => {
      if (stoppedRef.current.has(requestId)) return // stopped: late text must not land in any chat
      replyTextRef.current[requestId] = (replyTextRef.current[requestId] || '') + text
      setMessages((prev) => {
        const i = lastIndexFor(prev, requestId)
        if (i >= 0 && prev[i].role === 'assistant') {
          const next = [...prev]
          next[i] = { ...next[i], content: next[i].content + text }
          return next
        }
        // First text, or text resuming after a tool card — start a fresh bubble for this task.
        return [...prev, { role: 'assistant', content: text, reqId: requestId }]
      })
    })

    // Tool activity — tagged with its request so it sits in the right track.
    const offTool = window.ghost.onTool((ev) => {
      if (stoppedRef.current.has(ev.requestId)) return // no late cards, notices or spoken acks
      // Router telling us which brain is handling this turn — record it, render nothing.
      if (ev.kind === 'brain') {
        if (ev.requestId) setBrainByReq((prev) => ({ ...prev, [ev.requestId]: ev.brain }))
        return
      }
      // Agent runs are serialized globally (one at a time across the desktop and Discord). Say so
      // when this task has to wait for one that came in from elsewhere, e.g. a phone message.
      if (ev.kind === 'queued') {
        const who = ev.behind === 'discord' ? 'a task from Discord' : 'another task'
        setMessages((prev) => [...prev, { role: 'system', content: `⏳ Waiting — ${who} is running; this starts when it finishes.`, reqId: ev.requestId }])
        return
      }
      // "Can't reach Claude, retrying (2 of 10)…": one line per task, updated in place.
      if (ev.kind === 'status') {
        setMessages((prev) => {
          const i = prev.findIndex((m) => m.role === 'system' && m.statusOf === ev.requestId)
          const line = { role: 'system', content: `⚠ ${ev.text}`, reqId: ev.requestId, statusOf: ev.requestId }
          return i === -1 ? [...prev, line] : prev.map((m, j) => (j === i ? line : m))
        })
        return
      }
      // Instant acknowledgment: speak once, the first time a task uses a tool (if voice is on).
      if (ev.kind === 'tool_use' && voiceOutRef.current && ev.requestId && !ackedRef.current.has(ev.requestId)) {
        ackedRef.current.add(ev.requestId)
        window.ghost.voice?.speak(ackFor(ev.name || ''))
      }
      setMessages((prev) => {
        if (ev.kind === 'tool_use') {
          return [
            ...prev,
            { role: 'tool', id: ev.id, name: ev.name, input: ev.input, status: 'running', startedAt: Date.now(), reqId: ev.requestId }
          ]
        }
        if (ev.kind === 'tool_result') {
          return prev.map((m) =>
            m.role === 'tool' && m.id === ev.id
              ? {
                  ...m,
                  output: ev.output,
                  image: ev.image,
                  isError: ev.isError,
                  status: 'done',
                  durationMs: m.startedAt ? Date.now() - m.startedAt : null
                }
              : m
          )
        }
        return prev
      })
    })

    // Any tool still spinning for this request will never get a tool_result — close it out.
    const settleTools = (requestId, label) =>
      setMessages((prev) =>
        prev.some((m) => m.role === 'tool' && m.reqId === requestId && m.status === 'running')
          ? prev.map((m) =>
              m.role === 'tool' && m.reqId === requestId && m.status === 'running'
                ? { ...m, status: 'done', isError: true, output: m.output || label, durationMs: m.startedAt ? Date.now() - m.startedAt : null }
                : m
            )
          : prev
      )

    const offDone = window.ghost.onDone(({ requestId, aborted }) => {
      settleTools(requestId, aborted ? 'stopped' : 'no result')
      stoppedRef.current.delete(requestId) // nothing more comes for it after 'done'
      ackedRef.current.delete(requestId)
      setRunning((prev) => {
        const n = { ...prev }
        delete n[requestId]
        return n
      })
      refreshSessions() // a new/updated session may now have a title
      // Speak this task's finished reply aloud if voice output is on — not a reply the user just stopped.
      const reply = replyTextRef.current[requestId]
      delete replyTextRef.current[requestId]
      if (voiceOutRef.current && !aborted && reply) window.ghost.voice?.speak(reply)
    })

    const offError = window.ghost.onError(({ requestId, message }) => {
      settleTools(requestId, 'failed: ' + message)
      const wasStopped = stoppedRef.current.delete(requestId)
      if (!wasStopped) setMessages((prev) => {
        const i = lastIndexFor(prev, requestId)
        if (i >= 0 && prev[i].role === 'assistant') {
          const next = [...prev]
          next[i] = { ...next[i], content: next[i].content + `\n\n⚠️ ${message}`, error: true }
          return next
        }
        return [...prev, { role: 'assistant', content: `⚠️ ${message}`, error: true, reqId: requestId }]
      })
      ackedRef.current.delete(requestId)
      delete replyTextRef.current[requestId]
      setRunning((prev) => {
        const n = { ...prev }
        delete n[requestId]
        return n
      })
    })

    return () => {
      offDelta()
      offTool()
      offDone()
      offError()
    }
  }, [])

  // Keep the mute button in sync if the setting is toggled elsewhere.
  useEffect(() => onMuteChange(setMutedState), [])

  // A drag cancelled/leaving the window never fires drop; also reset the overlay when focus leaves.
  useEffect(() => {
    const onBlur = () => {
      dragDepth.current = 0
      setDragOver(false)
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [])

  // Live terminals: track the session list for the dock + toolbar badge.
  useEffect(() => {
    window.ghost.shell
      ?.list()
      .then((l) => setShellSessions(l || []))
      .catch(() => {})
    return window.ghost.shell?.onSessions((l) => setShellSessions(l || []))
  }, [])

  // Pop the terminal open the first time Ghost (or you) spins one up, so you can watch it work.
  useEffect(() => {
    const n = shellSessions.length
    if (prevShellCount.current === 0 && n > 0) setTermOpen(true)
    prevShellCount.current = n
  }, [shellSessions])

  // Pushes from main: right-click "Ask Ghost about this" in Chrome / the wake daemon (external tasks),
  // proactive lines (morning briefing / idle check-ins) and reminders — drop them into the chat as
  // they arrive, and speak them if voice output is on. Main buffers these until we say ui:ready, so
  // subscribe first, then announce readiness (order matters: the flush must not race the listeners).
  useEffect(() => {
    const offT = window.ghost.onExternalTask?.(({ prompt }) => prompt && sendRef.current?.(prompt))
    const offP = window.ghost.onProactive?.(({ text, kind }) => {
      if (!text) return
      setMessages((prev) => [...prev, { role: 'assistant', content: text, proactive: kind || 'checkin', reqId: `proactive_${Date.now()}` }])
      if (voiceOutRef.current) window.ghost.voice?.speak(text)
    })
    const offR = window.ghost.onReminder?.(({ text, label }) => {
      if (!text) return
      playActivate()
      setMessages((prev) => [...prev, { role: 'system', content: `⏰ ${label || 'Reminder'}: ${text}` }])
      if (voiceOutRef.current) window.ghost.voice?.speak(`${label || 'Reminder'}: ${text}`)
    })
    // A dangerous action is waiting for the user's OK (main: agent/confirm-gate.js).
    const offC = window.ghost.onConfirmRequest?.(({ id, title, detail, timeoutMs }) => {
      playActivate()
      setConfirms((prev) => [...prev, { id, title, detail, until: Date.now() + (timeoutMs || 90000) }])
      if (voiceOutRef.current) window.ghost.voice?.speak(`I need your OK first: ${title}.`)
    })
    const offCc = window.ghost.onConfirmClose?.(({ id }) => setConfirms((prev) => prev.filter((c) => c.id !== id)))
    window.ghost.uiReady?.()
    return () => {
      offT?.()
      offP?.()
      offR?.()
      offC?.()
      offCc?.()
    }
  }, [])

  const answerConfirm = (id, accepted) => {
    setConfirms((prev) => prev.filter((c) => c.id !== id))
    window.ghost.resolveConfirm?.(id, accepted)
  }

  // Mirror the transcript into Chrome's side panel while mirroring is on. Throttled so a fast
  // token stream doesn't flood the bridge — the panel just needs to keep up, not be frame-perfect.
  useEffect(() => {
    if (!mirror) return
    const id = setTimeout(() => {
      const snap = messages
        .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'system')
        .map(({ role, content }) => ({ role, content }))
      window.ghost.mirrorChat?.(snap, true)
    }, 200)
    return () => clearTimeout(id)
  }, [messages, mirror])

  function changeMirror(on) {
    setMirror(on)
    if (on) {
      const snap = messages
        .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'system')
        .map(({ role, content }) => ({ role, content }))
      window.ghost.mirrorChat?.(snap, true)
    } else {
      window.ghost.mirrorChat?.([], false) // tell the panel the mirror is off
    }
  }

  function toggleVoiceOut() {
    setVoiceOut((on) => {
      const next = !on
      voiceOutRef.current = next
      if (!next) window.ghost.voice?.stopSpeaking()
      return next
    })
  }

  function stopTask(reqId) {
    stoppedRef.current.add(reqId)
    window.ghost.abort(reqId)
    setRunning((prev) => {
      const n = { ...prev }
      delete n[reqId]
      return n
    })
  }

  function stopAll() {
    Object.keys(runningRef.current).forEach((id) => {
      stoppedRef.current.add(id)
      window.ghost.abort(id)
    })
    setRunning({})
    setQueue([]) // also drop anything waiting in the queue
  }

  // Stop pressed by him (composer Stop, run bar Take over, Activity "Clear all"): stop as before, then
  // show that he has control. stopAll() alone is also used by new chat / switching chat, which don't.
  function takeOver() {
    const wasBusy = Object.keys(runningRef.current).length > 0
    stopAll()
    if (wasBusy) setTookOver(Date.now())
  }

  function removeFromQueue(idx) {
    setQueue((q) => q.filter((_, i) => i !== idx))
  }

  async function newChat() {
    stopAll()
    setTookOver(null)
    window.ghost.voice?.stopSpeaking()
    // If sqlite failed to open, newSession resolves null / rejects — still clear the pane so
    // Ctrl+N / New chat always gives a fresh screen.
    const id = await window.ghost.newSession().catch(() => null)
    setActiveId(id)
    setMessages([])
    refreshSessions()
  }

  // Branch a sub-chat nested under an existing chat, and switch to it.
  async function newSubChat(parentId) {
    stopAll()
    setTookOver(null)
    window.ghost.voice?.stopSpeaking()
    const id = await window.ghost.newSession(parentId).catch(() => null) // no-DB: still clear the pane
    setActiveId(id)
    setMessages([])
    refreshSessions()
  }

  async function selectSession(id) {
    stopAll() // stop in-flight tasks so their stream doesn't bleed into the other chat
    setTookOver(null)
    window.ghost.voice?.stopSpeaking()
    await window.ghost.setActiveSession(id)
    const msgs = await window.ghost.sessionMessages(id)
    // Rows carry `modelContent` when a turn had attachments: the bubble shows the display text,
    // the brain keeps getting the inlined file / image on every later turn, exactly as live.
    setMessages(msgs.map((m) => ({ role: m.role, content: m.content, ...(m.modelContent != null ? { modelContent: m.modelContent } : {}) })))
    setActiveId(id)
  }

  async function clearAllChats() {
    stopAll()
    window.ghost.voice?.stopSpeaking()
    const newId = await window.ghost.deleteAllSessions().catch(() => null) // no-DB: still clear the pane
    setActiveId(newId)
    setMessages([])
    refreshSessions()
  }

  async function removeSession(id) {
    const wasActive = id === activeId
    if (wasActive) stopAll()
    setSessions((prev) => prev.filter((s) => s.id !== id)) // optimistic — the row vanishes instantly
    await window.ghost.deleteSession?.(id)
    // The delete removes the whole subtree; if the active chat was inside it (the row itself OR a
    // nested sub-chat), main has dropped its current session, so start a fresh one.
    const stillActive = await window.ghost.activeSession?.().catch(() => null)
    if (wasActive || !stillActive) {
      if (!wasActive) stopAll()
      window.ghost.voice?.stopSpeaking()
      setMessages([])
      const newId = await window.ghost.newSession()
      setActiveId(newId)
    }
    refreshSessions()
  }

  // Presenter mode on/off. Turning it on tucks both side panels away (the conversation gets the room,
  // old chat titles leave the projector); turning it off puts them back as they were.
  function changePresenter(on) {
    if (on === presenter) return
    if (on) {
      beforePresenter.current = { sidebarCollapsed, activityOpen }
      setSidebarCollapsed(true)
      setActivityOpen(false)
    } else if (beforePresenter.current) {
      setSidebarCollapsed(beforePresenter.current.sidebarCollapsed)
      setActivityOpen(beforePresenter.current.activityOpen)
      beforePresenter.current = null
    }
    setPresenter(on)
  }

  // Push a small dim "system note" into the transcript (used to confirm / commands).
  function note(content) {
    setMessages((prev) => [...prev, { role: 'system', content }])
  }

  // Handle a "/" command locally (model / effort / thinking / mode / voice). Returns true if the
  // text was a command and therefore should NOT be sent to the agent.
  function runCommand(text) {
    if (!text.startsWith('/')) return false
    const [cmd, ...rest] = text.slice(1).split(/\s+/)
    const arg = rest.join(' ').trim().toLowerCase()
    const c = (cmd || '').toLowerCase()
    const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
    switch (c) {
      case 'model':
        if (!arg) note(`Model is ${agent.model || 'sonnet (default)'}. Usage: /model <id>  e.g. claude-opus-5-5 | claude-sonnet-5-5 | claude-haiku-5-5 | claude-fable-5-1 | claude-mythos-5-1  (short aliases opus | sonnet | haiku | fable | mythos also work)`)
        else if (arg === 'default') { setAgent((a) => ({ ...a, model: undefined })); note('✓ Model → default (saved)') }
        else { setAgent((a) => ({ ...a, model: arg })); note(`✓ Model → ${arg} (saved)`) }
        return true
      case 'brain':
        if (!['auto', 'gemini', 'claude'].includes(arg))
          note(`Brain is ${agent.brain || 'auto'}. Usage: /brain auto | gemini | claude  (auto = cheap Gemini for simple asks, Claude for hard/long ones)`)
        else { setAgent((a) => ({ ...a, brain: arg })); note(`✓ Brain → ${arg}${arg === 'auto' ? ' (routing by task)' : ''}`) }
        return true
      case 'effort':
        if (!EFFORTS.includes(arg)) note('Usage: /effort low | medium | high | xhigh | max')
        else { setAgent((a) => ({ ...a, effort: arg })); note(`✓ Effort → ${arg}`) }
        return true
      case 'thinking':
        if (!['on', 'off', 'adaptive'].includes(arg)) note('Usage: /thinking off | adaptive')
        else { setAgent((a) => ({ ...a, thinking: arg === 'on' ? 'adaptive' : arg })); note(`✓ Thinking → ${arg}`) }
        return true
      case 'fast':
        setAgent((a) => ({ ...a, effort: 'low', thinking: 'off' }))
        note('⚡ Fast mode — effort low, thinking off')
        return true
      case 'smart':
      case 'thorough':
        setAgent((a) => ({ ...a, effort: 'high', thinking: 'adaptive' }))
        note('🧠 Thorough mode — effort high, thinking adaptive')
        return true
      case 'mode':
        if (!['plan', 'auto', 'full'].includes(arg)) note('Usage: /mode plan | auto | full')
        else { setMode(arg); note(`✓ Mode → ${arg}`) }
        return true
      case 'voice':
        if (arg !== 'on' && arg !== 'off') note('Usage: /voice on | off')
        else {
          const on = arg === 'on'
          setVoiceOut(on)
          voiceOutRef.current = on
          if (!on) window.ghost.voice?.stopSpeaking()
          note(`✓ Spoken replies → ${arg}`)
        }
        return true
      case 'tab':
        if (!['own', 'current', 'active', 'group'].includes(arg)) note('Usage: /tab own | current')
        else {
          const t = arg === 'current' || arg === 'active' ? 'active' : 'group'
          window.ghost.browserTarget?.set(t)
          setBrowserTarget(t)
          note(`✓ Browser acts on ${t === 'active' ? 'your current tab' : 'its own tab'}`)
        }
        return true
      case 'mirror':
        if (arg !== 'on' && arg !== 'off') note('Usage: /mirror on | off')
        else { changeMirror(arg === 'on'); note(`✓ Chrome side-panel mirror → ${arg}`) }
        return true
      case 'site': {
        const [sub, ...sr] = arg.split(/\s+/)
        const val = sr.join(' ').trim()
        window.ghost.sites?.get().then((pol) => {
          if (sub === 'open' || sub === 'strict') window.ghost.sites.set({ ...pol, mode: sub }).then(() => note(`✓ Site access → ${sub}`))
          else if (sub === 'allow' && val) window.ghost.sites.set({ ...pol, allow: [...pol.allow, val] }).then(() => note(`✓ Allowed ${val}`))
          else if (sub === 'block' && val) window.ghost.sites.set({ ...pol, block: [...pol.block, val] }).then(() => note(`✓ Blocked ${val}`))
          else if (sub === 'list') note(`Site access: ${pol.mode} · allow [${pol.allow.join(', ') || '—'}] · block [${pol.block.join(', ') || '—'}]`)
          else note('Usage: /site open|strict · /site allow <domain> · /site block <domain> · /site list')
        })
        return true
      }
      case 'hotkey':
      case 'shortcut':
        window.ghost.hotkey?.get().then((h) => {
          const show = (h?.accelerator || '').replace(/CommandOrControl/g, 'Ctrl').split('+').join(' + ') || '—'
          note(`Wake-up shortcut is ${show}. Record a new one in Settings (⚙) → Wake-up shortcut.`)
        })
        return true
      case 'settings':
        setSettingsOpen(true)
        return true
      case 'showcase':
      case 'presenter': {
        if (arg && arg !== 'on' && arg !== 'off') {
          note('Usage: /showcase (toggle) · /showcase on | off')
          return true
        }
        const on = arg ? arg === 'on' : !presenter
        changePresenter(on)
        note(on ? '✓ Presenter mode on: big text for the projector. /showcase off to leave.' : '✓ Presenter mode off')
        return true
      }
      case 'new':
        newChat()
        return true
      case 'status':
        note(`model ${agent.model || 'sonnet'} · effort ${agent.effort || 'low'} · thinking ${agent.thinking || 'adaptive'} · mode ${mode} · /clear · /compact · /export · /theme <hue|color> · /mcp`)
        return true
      case 'help':
        note('/model claude-opus-5-5|claude-sonnet-5-5|claude-haiku-5-5|claude-fable-5-1|claude-mythos-5-1 (or short: opus|sonnet|haiku|fable) · /brain auto|gemini|claude · /effort low…max · /thinking off|adaptive · /fast · /smart · /mode plan|auto|full · /voice on|off · /showcase on|off · /tab own|current · /mirror on|off · /site … · /hotkey · /settings · /status · /new · /clear · /compact · /export · /theme <hue|color> · /mcp')
        return true
      case 'clear':
        setMessages([])
        note('✓ Chat cleared')
        return true
      case 'compact': {
        const count = messages.filter((m) => m.role === 'user' || m.role === 'assistant').length
        note(`[ Compacted — earlier context trimmed (had ${count} messages) ]`)
        setMessages((prev) => [
          { role: 'system', content: '[ Compacted — earlier context trimmed ]' },
          ...prev.slice(-6)
        ])
        return true
      }
      case 'export': {
        const transcript = messages
          .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'system')
          .map((m) => {
            const label = m.role === 'user' ? 'User' : m.role === 'assistant' ? 'Ghost-Prime' : 'System'
            return `[${label}] ${m.content}`
          })
          .join('\n---\n')
        if (window.ghost.clipboard?.write) {
          window.ghost.clipboard.write(transcript)
        } else {
          navigator.clipboard.writeText(transcript).catch(() => {})
        }
        note('✓ Transcript copied to clipboard')
        return true
      }
      case 'theme': {
        if (arg === 'day' || arg === 'night' || arg === 'system' || arg === 'light' || arg === 'dark') {
          const p = setThemePref(arg === 'light' ? 'day' : arg === 'dark' ? 'night' : arg)
          note(`✓ Theme → ${p === 'system' ? `follow the system (${resolvedTheme()} now)` : p}`)
        } else if (!arg || arg === 'red' || arg === 'default' || arg === 'reset') {
          resetAccent()
          note('✓ Theme reset to the default red')
        } else if (arg === 'cyan') {
          applyAccent(188)
          note('✓ Theme → cyan')
        } else if (arg === 'orange') {
          applyAccent(30)
          note('✓ Theme → orange')
        } else if (arg === 'green') {
          applyAccent(130)
          note('✓ Theme → green')
        } else if (arg === 'blue') {
          applyAccent(220)
          note('✓ Theme → blue')
        } else if (arg === 'purple') {
          applyAccent(280)
          note('✓ Theme → purple')
        } else if (arg === 'pink') {
          applyAccent(320)
          note('✓ Theme → pink')
        } else {
          const hue = Number(arg)
          if (!isNaN(hue) && hue >= 0 && hue <= 359) {
            applyAccent(hue)
            note(`✓ Theme hue → ${arg}`)
          } else {
            note('Usage: /theme day · night · system · 0–359 · red (default) · orange · green · cyan · blue · purple · pink')
          }
        }
        return true
      }
      case 'mcp':
        note(`Ghost-Prime MCP server: http://localhost:3749/sse · Set GHOST_MCP_PORT to change · Connect Claude Code via: {"mcpServers":{"ghost-prime":{"type":"sse","url":"http://localhost:3749/sse"}}}`)
        return true
      default:
        note(`Unknown command "/${c}". Try /help`)
        return true
    }
  }

  // Send a prompt to the agent NOW. History is the conversation so far (each task runs sequentially,
  // so by the time we dispatch, prior replies are already in `messages` as context).
  // --- Dropped-file attachments ------------------------------------------
  const readText = (file) =>
    new Promise((resolve) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result || '').slice(0, MAX_TEXT_BYTES))
      r.onerror = () => resolve('')
      r.readAsText(file)
    })
  const readDataUrl = (file) =>
    new Promise((resolve) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result || ''))
      r.onerror = () => resolve('')
      r.readAsDataURL(file)
    })

  async function addFiles(fileList) {
    const files = Array.from(fileList || [])
    if (!files.length) return
    const added = []
    let rejected = 0
    for (const f of files) {
      const isImg = f.type.startsWith('image/')
      const isText = f.type.startsWith('text/') || TEXT_EXT.test(f.name)
      if (isImg) {
        if (f.size > MAX_IMG_BYTES) { rejected++; continue }
        added.push({ id: `att_${Date.now()}_${added.length}`, kind: 'image', name: f.name, size: f.size, dataUrl: await readDataUrl(f) })
      } else if (isText) {
        added.push({ id: `att_${Date.now()}_${added.length}`, kind: 'text', name: f.name, size: f.size, text: await readText(f) })
      } else {
        rejected++
      }
    }
    if (added.length) setAttachments((prev) => [...prev, ...added])
    if (rejected) {
      setDropNote(`${rejected} file(s) skipped — only text/code files and images are supported.`)
      setTimeout(() => setDropNote(''), 4000)
    }
  }
  const removeAttachment = (id) => setAttachments((prev) => prev.filter((a) => a.id !== id))
  function onDrop(e) {
    e.preventDefault()
    dragDepth.current = 0
    setDragOver(false)
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files)
  }

  // t = what the chat shows (text + 📎 chips); modelContent = what the brain gets (inlined text
  // files / image parts), kept on the message so EVERY later turn's history still carries the
  // attachment — both brains are stateless per turn and rebuild context from this list.
  function dispatch(t, modelContent) {
    playActivate() // swell as the Core powers up for this task
    const history = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map(({ role, content, modelContent: mc }) => ({
        role,
        content: typeof content === 'string' ? content : String(content),
        ...(mc != null && mc !== content ? { modelContent: mc } : {})
      }))
    const rich = modelContent != null && modelContent !== t
    history.push({ role: 'user', content: t, ...(rich ? { modelContent } : {}) }) // model may receive rich (array) content
    const reqId = window.ghost.sendMessage(history, mode, agent)
    setMessages((prev) => [...prev, { role: 'user', content: t, reqId, ...(rich ? { modelContent } : {}) }]) // chat shows the display string
    setRunning({ [reqId]: { prompt: t, startedAt: Date.now() } }) // exactly one task at a time
    setTookOver(null)
  }

  // One task runs at a time. If something's already running (or queued), this message waits its turn.
  function send(text) {
    const t = (text || '').trim()
    if (!t && attachments.length === 0) return
    if (t && runCommand(t)) return // a "/" command — handled locally, nothing goes to the agent

    const textFiles = attachments.filter((a) => a.kind === 'text')
    const imgs = attachments.filter((a) => a.kind === 'image')
    // Text files are inlined so any brain can read them; images ride along as vision content.
    let modelText = t
    for (const f of textFiles) modelText += `\n\n[Attached file: ${f.name}]\n\`\`\`\n${f.text}\n\`\`\``
    const display = t + (attachments.length ? (t ? '\n' : '') + attachments.map((a) => `📎 ${a.name}`).join('   ') : '')
    setAttachments([])

    const busy = Object.keys(running).length > 0 || queue.length > 0
    if (imgs.length && !busy) {
      const modelContent = [
        { type: 'text', text: modelText || 'Look at the attached image(s).' },
        ...imgs.map((a) => ({ type: 'image_url', image_url: { url: a.dataUrl } }))
      ]
      dispatch(display, modelContent)
    } else if (busy) {
      setQueue((q) => [...q, modelText + (imgs.length ? '\n(note: dropped images weren’t queued — resend when idle)' : '')])
    } else {
      dispatch(display || modelText, modelText)
    }
  }
  sendRef.current = send
  newChatRef.current = newChat
  runningRef.current = running

  // Drain the queue: whenever nothing is running and prompts are waiting, fire the next one.
  useEffect(() => {
    if (Object.keys(running).length > 0 || queue.length === 0) return
    const next = queue[0]
    setQueue((q) => q.slice(1))
    dispatch(next)
  }, [running, queue])

  const modeInfo = MODES.find((m) => m.id === mode) || MODES[1]
  const runningIds = new Set(Object.keys(running))
  const tools = messages.filter((m) => m.role === 'tool') // fed to the Mission Control activity panel

  return (
    <div
      className={`main fade-in${tookOver && !busy ? ' is-paused' : ''}`}
      onDragEnter={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return
        e.preventDefault()
        dragDepth.current += 1
        setDragOver(true)
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) e.preventDefault()
      }}
      onDragLeave={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setDragOver(false)
      }}
      onDrop={onDrop}
    >
      <ConfirmStack items={confirms} onAnswer={answerConfirm} />
      {dragOver && (
        <div className="drop-overlay">
          <div className="drop-overlay-inner">
            <IconDownload size={22} />
            Drop files to attach — text &amp; code inline, images sent to vision
          </div>
        </div>
      )}
      <header className="topbar">
        <button
          type="button"
          className="icon-btn sidebar-collapse"
          onClick={() => setSidebarCollapsed((c) => !c)}
          title={sidebarCollapsed ? 'Show chat history' : 'Hide chat history'}
          aria-label={sidebarCollapsed ? 'Show chat history' : 'Hide chat history'}
          aria-pressed={!sidebarCollapsed}
        >
          <IconSidebar />
        </button>
        <div className="topbar-drag" title="Drag to move window">
          <span className="brand">
            <GhostMark size={22} state={busy ? 'working' : tookOver ? 'paused' : 'idle'} className="brand-mark" />
            <span className="brand-word">Ghost</span>
            <span className="brand-accent">-Prime</span>
          </span>
          {/* Live status sits with the identity (left): its label changes length, and here that
              never shifts the controls on the right. The desktop HUD in small: working (live dot),
              ready, or "you have control" after he stopped a task. */}
          <span
            className={`status ${busy ? 'status-busy' : tookOver ? 'status-paused' : ''}`}
            role="status"
            title={busy ? 'Working' : tookOver ? 'You have control' : 'Ready'}
          >
            {busy ? <span className="gp-live" aria-hidden="true" /> : tookOver ? <IconHand size={14} /> : <span className="status-dot" aria-hidden="true" />}
            <span className="status-label">
              {busy
                ? `working${queue.length ? ` · ${queue.length} queued` : ''}`
                : queue.length
                  ? `${queue.length} queued`
                  : tookOver
                    ? 'you have control'
                    : 'ready'}
            </span>
          </span>
          <span className="brand-version" title={`Version ${GHOST_VERSION} · built ${GHOST_BUILD}`}>
            v{GHOST_VERSION}
            {GHOST_BUILD ? ` · ${GHOST_BUILD}` : ''}
          </span>
        </div>
        <div className="topbar-right">
          <span className={`mode mode-${mode}`} title={`${modeInfo.hint}  ·  Shift+Tab to switch`}>
            <modeInfo.Icon size={16} strokeWidth={2.1} />
            <span className="mode-label">{modeInfo.label}</span>
            <span className="mode-label-short">{modeInfo.label.split(' ')[0]}</span>
            <small className="mode-sub">{modeInfo.sub}</small>
            <kbd className="mode-hint" aria-hidden="true">⇧Tab</kbd>
          </span>
          <span className="tb-sep" aria-hidden="true" />
          {/* One tool strip: sound | view | settings. */}
          <div className="tb-tools" role="toolbar" aria-label="Window tools">
            <button
              type="button"
              className={`icon-btn voice-toggle ${voiceOut ? 'on' : ''}`}
              onClick={toggleVoiceOut}
              disabled={!ttsOk}
              aria-label="Spoken replies"
              aria-pressed={voiceOut}
              title={ttsOk ? (voiceOut ? 'Spoken replies: ON' : 'Spoken replies: OFF') : 'Voice output unavailable (no TTS engine)'}
            >
              {voiceOut ? <IconVoiceOn /> : <IconVoiceOff />}
            </button>
            <button
              type="button"
              className={`icon-btn voice-toggle ${muted ? '' : 'on'}`}
              onClick={() => setMutedState(toggleMuted())}
              title={muted ? 'Sound muted (intro + sfx) — click to unmute' : 'Sound on (intro + sfx) — click to mute'}
              aria-label="Toggle app sound"
              aria-pressed={!muted}
            >
              {muted ? <IconSoundOff /> : <IconSound />}
            </button>
            <button
              type="button"
              className={`icon-btn voice-toggle ${mirror ? 'on' : ''}`}
              onClick={() => changeMirror(!mirror)}
              title={mirror ? 'Chat mirrors to Chrome side panel: ON' : 'Mirror chat to Chrome side panel'}
              aria-label="Mirror chat to Chrome"
              aria-pressed={mirror}
            >
              <IconMirror />
            </button>
            <button
              type="button"
              className={`icon-btn voice-toggle term-toggle ${termOpen ? 'on' : ''}`}
              onClick={() => setTermOpen((o) => !o)}
              title={termOpen ? 'Hide terminal' : 'Show terminal'}
              aria-label="Toggle terminal"
              aria-pressed={termOpen}
            >
              <IconTerminal />
              {shellSessions.some((s) => s.alive) && <span className="term-badge" />}
            </button>
            <button
              type="button"
              className={`icon-btn voice-toggle ${activityOpen ? 'on' : ''}`}
              onClick={() => setActivityOpen((o) => !o)}
              title={activityOpen ? 'Hide activity panel' : 'Show activity panel'}
              aria-label="Toggle activity panel"
              aria-pressed={activityOpen}
            >
              <IconActivity />
            </button>
            <button
              type="button"
              className={`icon-btn voice-toggle ${settingsOpen ? 'on' : ''}`}
              onClick={() => setSettingsOpen((o) => !o)}
              title="Settings — browser tab, mirror, site access"
              aria-label="Settings"
              aria-pressed={settingsOpen}
            >
              <IconSettings />
            </button>
          </div>
          {presenter && (
            <button
              type="button"
              className="btn-exit-presenter"
              onClick={() => changePresenter(false)}
              title="Leave presenter mode (same as /showcase off)"
              aria-label="Exit presenter"
            >
              <IconPresenter size={18} />
              <span>Exit presenter</span>
            </button>
          )}
          {!window.ghost.platform?.nativeFrame && (
            <div className="win-controls">
              <span className="tb-sep" aria-hidden="true" />
              <button className="icon-btn win-btn" onClick={() => window.ghost.windowControls?.minimize()} title="Minimize" aria-label="Minimize">
                <IconMinimize />
              </button>
              <button className="icon-btn win-btn" onClick={() => window.ghost.windowControls?.maximize()} title="Maximize" aria-label="Maximize">
                <IconMaximize size={18} />
              </button>
              <button className="icon-btn win-btn win-close" onClick={() => window.ghost.windowControls?.close()} title="Close" aria-label="Close">
                <IconClose />
              </button>
            </div>
          )}
        </div>
      </header>
      {settingsOpen && (
        <SettingsPanel
          onClose={() => setSettingsOpen(false)}
          mirror={mirror}
          onMirrorChange={changeMirror}
          onChatsCleared={clearAllChats}
        />
      )}
      <div className="cols">
      <SessionSidebar
        sessions={sessions}
        activeId={activeId}
        onSelect={selectSession}
        onNew={newChat}
        onNewSub={newSubChat}
        onDelete={removeSession}
        collapsed={sidebarCollapsed}
        onPresenter={() => changePresenter(true)}
      />
      <div className="chat-pane">
        <MessageList messages={messages} onExample={send} runningIds={runningIds} brainByReq={brainByReq} />
        {termOpen && <TerminalPanel sessions={shellSessions} onClose={() => setTermOpen(false)} fontSize={presenter ? 17 : 12.5} />}
        {dropNote && <div className="drop-note">{dropNote}</div>}
        {attachments.length > 0 && (
          <div className="attach-row">
            {attachments.map((a) => (
              <span className={`attach-chip ${a.kind}`} key={a.id} title={a.name}>
                {a.kind === 'image' ? (
                  <img className="attach-thumb" src={a.dataUrl} alt="" />
                ) : (
                  <span className="attach-ico">
                    <IconFile size={16} />
                  </span>
                )}
                <span className="attach-name">{a.name}</span>
                <button className="attach-del" onClick={() => removeAttachment(a.id)} aria-label={`Remove ${a.name}`}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <RunBar
          busy={busy}
          waiting={confirms.length > 0}
          tookOver={tookOver}
          step={[...tools].reverse().find((t) => t.status === 'running' && runningIds.has(t.reqId))}
          steps={tools.filter((t) => runningIds.has(t.reqId)).length}
          onTakeOver={takeOver}
          onDismiss={() => setTookOver(null)}
        />
        <ChatInput onSend={send} onStop={takeOver} busy={busy} hasAttachments={attachments.length > 0} model={agent.model} onVoiceState={setVoiceState} />
      </div>
      {activityOpen && (
        <ActivityPanel
          running={running}
          queue={queue}
          tools={tools}
          mode={mode}
          agent={agent}
          browserTarget={browserTarget}
          shellSessions={shellSessions}
          voiceState={voiceState}
          onStopTask={(id) => {
            stopTask(id)
            setTookOver(Date.now())
          }}
          onRemoveQueued={removeFromQueue}
          onStopAll={takeOver}
          onClose={() => setActivityOpen(false)}
        />
      )}
      </div>
    </div>
  )
}
