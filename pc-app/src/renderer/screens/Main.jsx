import { useEffect, useRef, useState } from 'react'
import MessageList from '../components/chat/MessageList.jsx'
import ChatInput from '../components/chat/ChatInput.jsx'
import { pickedName } from '../components/chat/ModelPicker.jsx'
import SessionSidebar from '../components/SessionSidebar.jsx'
import PlanGo from '../components/PlanGo.jsx'
import SettingsPanel from '../components/SettingsPanel.jsx'
import ActivityPanel from '../components/ActivityPanel.jsx'
import TerminalPanel from '../components/TerminalPanel.jsx'
import ConfirmStack from '../components/ConfirmCard.jsx'
import RunBar from '../components/RunBar.jsx'
import GhostMark from '../components/GhostMark.jsx'
import {
  IconSidebar, IconVoiceOn, IconVoiceOff, IconSound, IconSoundOff, IconMirror, IconTerminal, IconActivity,
  IconSettings, IconMinimize, IconMaximize, IconClose, IconEye, IconPlay, IconAlert, IconHand,
  IconDownload, IconFile, IconBolt
} from '../components/icons.jsx'
import { attachedFile } from '../../main/agent/outside.js'
import { playActivate, isMuted, toggleMuted, onMuteChange } from '../audio.js'
import { createVoicePlayer } from '../voice-player.js'
import { startLiveMic } from '../live-mic.js'
import { applyAccent, resetAccent, setThemePref, resolvedTheme } from '../theme.js'

// Build identity, injected by electron.vite.config.js — shown in the topbar so it's obvious which
// build is live (the stamp changes every rebuild). typeof guard keeps it safe if not defined.
const GHOST_VERSION = typeof __GHOST_VERSION__ !== 'undefined' ? __GHOST_VERSION__ : '0.0.0'
const GHOST_BUILD = typeof __GHOST_BUILD__ !== 'undefined' ? __GHOST_BUILD__ : ''

const pick = (a) => a[Math.floor(Math.random() * a.length)]

// "mcp__ghost__browser_open_tab" -> "Browser open tab": what the phone shows while we work for it.
const stepLabel = (name = '') => {
  const s = String(name).replace(/^mcp__[^_]+(?:_[^_]+)*__/, '').replace(/[_-]+/g, ' ').trim()
  return s ? s[0].toUpperCase() + s.slice(1) : 'Working'
}

// Files you can drop into the chat. Text-like files are inlined into the message (works with any
// brain); images are sent to the vision model. Others are declined with a note.
const TEXT_EXT = /\.(txt|md|markdown|json|jsonl|csv|tsv|log|ya?ml|xml|html?|css|scss|js|jsx|ts|tsx|mjs|cjs|py|rb|go|rs|java|kt|c|h|cpp|cc|hpp|cs|php|sh|bash|zsh|sql|toml|ini|cfg|conf|env|gitignore|dockerfile|makefile|svg|vue|svelte|astro)$/i
const MAX_TEXT_BYTES = 120 * 1024 // 120 KB of inlined text per file
const MAX_IMG_BYTES = 6 * 1024 * 1024 // 6 MB per image

// Autonomy modes, cycled with Shift+Tab (like Claude Code). `sub` is the badge's short promise and
// must stay true: PLAN is enforced by agent/plan-gate.js, AUTO's "Are you sure?" card by
// agent/confirm-gate.js, and FULL AUTO really does skip both.
const MODES = [
  { id: 'plan', label: 'PLAN', sub: 'only looks, changes nothing', Icon: IconEye, hint: 'PLAN: reads and plans only. Nothing is changed or run. When the plan is in, press Run it.' },
  { id: 'auto', label: 'AUTO', sub: 'asks before risky steps', Icon: IconPlay, hint: 'AUTO: risky steps (deleting, risky commands, paying or sending) wait for your OK.' },
  { id: 'full', label: 'FULL AUTO', sub: 'no checks', Icon: IconAlert, hint: 'FULL AUTO: no checks. Every step runs without asking.' }
]

// The last real message is a finished assistant answer (not a system note or an error): in PLAN mode
// that answer is the plan, so the "Run it" bar may show.
function isPlanAnswer(messages) {
  const last = [...messages].reverse().find((m) => m.role !== 'system' && m.role !== 'tool')
  return !!last && last.role === 'assistant' && typeof last.content === 'string' && last.content.trim().length > 0 && !last.error && !last.proactive
}

// Why Live voice stopped, in words you can act on.
function liveProblem(error) {
  const e = String(error || '').toLowerCase()
  if (/gemini_api_key is not set/.test(e)) return 'Live voice needs a free Gemini API key (GEMINI_API_KEY in .env).'
  if (/api key/.test(e)) return 'Google refused the Gemini API key. Check GEMINI_API_KEY in .env.'
  if (/quota|429|billing|resource/.test(e)) return 'Live voice is out of free quota for now. Try later, or use the mic button.'
  if (/notallowed|permission|notfound|requested device|notreadable|microphone/.test(e)) return "I couldn't use the microphone. Check that this app may use it."
  if (/not found|not supported/.test(e)) return 'The live voice model is not available. Set GEMINI_LIVE_MODEL in .env to a current one.'
  return 'Live voice lost its connection. Check the internet, then turn it on again.'
}

export default function Main() {
  const [messages, setMessages] = useState([]) // { role:'user'|'assistant'|'tool', reqId, ... }
  const [running, setRunning] = useState({}) // reqId -> { prompt, startedAt } — the single in-flight task
  const [queue, setQueue] = useState([]) // { text, modelContent?, liveId? } waiting their turn (FIFO) — one task runs at a time
  const [mode, setMode] = useState('full') // FULL AUTO by default
  const [planDismissedAt, setPlanDismissedAt] = useState(-1) // messages.length when "Not now" was pressed
  // { model, effort, thinking } — runtime overrides via / commands. The model choice is remembered
  // across restarts, like Claude Code's /model; storage can be unavailable, so it is only a convenience.
  const [agent, setAgent] = useState(() => {
    try {
      const m = localStorage.getItem('ghost.model')
      const cap = localStorage.getItem('ghost.capMinutes')
      const brain = localStorage.getItem('ghost.brain')
      const geminiModel = localStorage.getItem('ghost.geminiModel')
      return { ...(m ? { model: m } : {}), ...(brain ? { brain } : {}), ...(geminiModel ? { geminiModel } : {}), ...(cap != null && cap !== '' ? { capMinutes: Number(cap) } : {}) }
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
  // Who answers is kept too: the button in the message box always says who it is.
  useEffect(() => {
    try {
      for (const [k, v] of [['ghost.brain', agent.brain === 'auto' ? '' : agent.brain], ['ghost.geminiModel', agent.geminiModel]]) v ? localStorage.setItem(k, v) : localStorage.removeItem(k)
    } catch {}
  }, [agent.brain, agent.geminiModel])
  useEffect(() => {
    try {
      if (Number.isFinite(agent.capMinutes)) localStorage.setItem('ghost.capMinutes', String(agent.capMinutes))
      else localStorage.removeItem('ghost.capMinutes')
    } catch {}
  }, [agent.capMinutes])

  // How it behaves while working: 'talk' (says what it's doing) or 'instant' (acts, never speaks).
  const [style, setStyle] = useState(() => {
    try {
      return localStorage.getItem('ghost.style') === 'instant' ? 'instant' : 'talk'
    } catch {
      return 'talk'
    }
  })
  const [live, setLive] = useState({ state: 'off', heard: '' }) // Live voice: off | connecting | on
  const styleRef = useRef(style)
  const liveRef = useRef(false) // Live voice is up (or connecting)
  const liveMicOff = useRef(null) // turns the live mic off
  const liveByReq = useRef({}) // reqId -> the live call that asked for it, owed a result
  const liveHandlers = useRef({}) // latest handlers, so the one-time subscription is closure-proof

  const [voiceOut, setVoiceOut] = useState(false) // speak replies aloud
  const [ttsOk, setTtsOk] = useState(false)
  const [sessions, setSessions] = useState([])
  const [activeId, setActiveId] = useState(null)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [mirror, setMirror] = useState(true) // auto-sync chat into Chrome's side panel

  const [activityOpen, setActivityOpen] = useState(true) // right-hand Mission Control activity panel
  const [browserTarget, setBrowserTarget] = useState('group') // which tab browser tools act on
  const [muted, setMutedState] = useState(isMuted()) // master sound mute (intro sting + sfx)
  const [shellSessions, setShellSessions] = useState([]) // live terminals (shared with the agent)
  const [termOpen, setTermOpen] = useState(false) // terminal dock visible
  const [voiceState, setVoiceState] = useState('idle') // the composer's mic: idle | listening | transcribing
  const [attachments, setAttachments] = useState([]) // dropped files pending on the next message
  const [dragOver, setDragOver] = useState(false) // show the drop overlay while a file is over the window
  const [confirms, setConfirms] = useState([]) // "Are you sure?" cards waiting for an answer
  const [dropNote, setDropNote] = useState('') // transient message about a rejected/too-big drop
  const [brainByReq, setBrainByReq] = useState({}) // reqId -> 'gemini' | 'claude' | 'azure' (which brain answered)
  // "You have control": set when HE presses Stop / Take over on a running task, cleared by the next
  // message, a new chat or another chat. Purely visual (the kit's paused look); Stop itself is unchanged.
  const [tookOver, setTookOver] = useState(null) // timestamp or null
  const prevShellCount = useRef(0)
  const voiceOutRef = useRef(false)
  const sendRef = useRef(null) // latest send(), so externally-pushed tasks avoid a stale closure
  const newChatRef = useRef(null) // latest newChat(), so the global key handler avoids a stale closure
  const queueRef = useRef([]) // mirrors `queue`, like runningRef
  const runningRef = useRef({}) // mirrors `running` (assigned during render) so stopAll is closure-proof
  // Per-request reply text, kept outside React state: onDone fires in the same tick as the last
  // delta, before React has rendered it, so reading `messages` there would miss the final chunk.
  const replyTextRef = useRef({})
  // Requests the user stopped (■, Stop, Ctrl+N, switching chat). The app can still send a few events
  // for them before 'done'; those are dropped so they never land in whatever chat is open now.
  const stoppedRef = useRef(new Set())
  const dragDepth = useRef(0) // nested dragenter/dragleave depth — dragleave fires on children too
  const ackedRef = useRef(new Set()) // reqIds we've already spoken an instant "on it" for

  // Everything read aloud goes through here: never in instant mode, and never while Live voice is up
  // (it has its own voice, and its open mic would hear this one).
  const say = (text) => {
    if (voiceOutRef.current && styleRef.current !== 'instant' && !liveRef.current) window.ghost.voice?.speak(text)
  }
  // Whoever handed us a task gets its result: the live call, or the phone that is following it.
  const fromPhone = (id) => typeof id === 'string' && id.startsWith('remote-')
  const finishLive = (liveId, result) => {
    if (!liveId) return
    if (!fromPhone(liveId)) return window.ghost.voice?.liveDone?.(liveId, result)
    const { reply, error, stopped } = result
    window.ghost.taskUpdate?.(liveId, { state: stopped ? 'stopped' : error ? 'failed' : 'done', reply: error || reply || '' })
  }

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
  const offline = Object.values(running).find((t) => t.offline)?.offline // since when it waits for the internet
  const dockRef = useRef(null) // everything that floats over the end of the thread; MessageList measures it

  // The wallpaper drifts while a task runs and rests otherwise, also while the task only waits for the internet:
  // that can take hours, and anything that moves has all the glass drawn again in every frame.
  const moving = busy && !offline
  useEffect(() => window.GpGlass.flow(moving), [moving])
  const refreshSessions = () => window.ghost.recentSessions().then(setSessions).catch(() => {})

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

  // TTS availability: at the start, and again when Settings closes (an Azure voice may have been added there).
  useEffect(() => {
    if (!settingsOpen) window.ghost.voice?.ttsAvailable().then(setTtsOk).catch(() => setTtsOk(false))
  }, [settingsOpen])

  // Initial load: past sessions, current session id.
  useEffect(() => {
    refreshSessions()
    window.ghost.activeSession?.().then(setActiveId).catch(() => {})
    window.ghost.browserTarget?.get().then(setBrowserTarget).catch(() => {})
  }, [])

  // Keyboard: Shift+Tab cycles autonomy mode; Ctrl/Cmd+N starts a new chat. In Settings and on an "Are you
  // sure?" card Shift+Tab goes back a field, as everywhere else: what Ghost may do must not change on the way.
  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Tab' && e.shiftKey) {
        if (e.target.closest?.('[role="dialog"], [role="alertdialog"]')) return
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
      // The line broke in the middle of a sentence and the brain writes it again: take the half back.
      if (ev.kind === 'take_back') {
        replyTextRef.current[ev.requestId] = (replyTextRef.current[ev.requestId] || '').slice(0, -ev.length)
        setMessages((prev) => {
          const i = lastIndexFor(prev, ev.requestId)
          if (i < 0 || prev[i].role !== 'assistant') return prev
          const content = prev[i].content.slice(0, -ev.length)
          return content ? prev.map((m, j) => (j === i ? { ...m, content } : m)) : prev.filter((_, j) => j !== i)
        })
        return
      }
      const phoneTask = liveByReq.current[ev.requestId]
      // No internet: the task keeps its place and goes on by itself (agent/internet.js). The run bar says so.
      if (ev.kind === 'offline' || ev.kind === 'online') {
        setRunning((prev) => (prev[ev.requestId] ? { ...prev, [ev.requestId]: { ...prev[ev.requestId], offline: ev.since } } : prev))
        if (ev.kind === 'online') setMessages((prev) => [...prev, { role: 'system', content: `✓ Back online after ${ev.after}. Going on.`, reqId: ev.requestId }])
        if (fromPhone(phoneTask)) window.ghost.taskUpdate?.(phoneTask, { step: ev.kind === 'offline' ? 'Waiting for the internet' : 'Back online' })
        return
      }
      if (ev.kind === 'tool_use' && fromPhone(phoneTask)) window.ghost.taskUpdate?.(phoneTask, { step: stepLabel(ev.name) })
      // Instant acknowledgment: speak once, the first time a task uses a tool (if voice is on).
      if (ev.kind === 'tool_use' && voiceOutRef.current && ev.requestId && !ackedRef.current.has(ev.requestId)) {
        ackedRef.current.add(ev.requestId)
        say(ackFor(ev.name || ''))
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
      if (!aborted && reply) say(reply)
      finishLive(liveByReq.current[requestId], { reply, stopped: !!aborted })
      delete liveByReq.current[requestId]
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
      finishLive(liveByReq.current[requestId], { error: message, stopped: wasStopped })
      delete liveByReq.current[requestId]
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
    // With an id it's a task the phone follows, with a time a timed action, with modelContent one that brought a page along:
    // like the live call's, straight into the queue.
    const offT = window.ghost.onExternalTask?.(({ prompt, modelContent, id, style, mode, dueAt }) => {
      if (id || dueAt || modelContent) setQueue((q) => [...q, { text: prompt, modelContent, liveId: id, style, mode, dueAt }])
      else if (prompt) sendRef.current?.(prompt, []) // the files in the message box are for what he is writing there
    })
    const offTs = window.ghost.onExternalStop?.(({ id }) => {
      const reqId = Object.keys(liveByReq.current).find((r) => liveByReq.current[r] === id)
      if (reqId) stopTask(reqId)
      setQueue((q) => q.filter((t) => t.liveId !== id))
      finishLive(id, { stopped: true })
    })
    const offP = window.ghost.onProactive?.(({ text, kind }) => {
      if (!text) return
      setMessages((prev) => [...prev, { role: 'assistant', content: text, proactive: kind || 'checkin', reqId: `proactive_${Date.now()}` }])
      say(text)
    })
    const offR = window.ghost.onReminder?.(({ text, label }) => {
      if (!text) return
      playActivate()
      setMessages((prev) => [...prev, { role: 'system', content: `⏰ ${label || 'Reminder'}: ${text}` }])
      say(`${label || 'Reminder'}: ${text}`)
    })
    // A dangerous action is waiting for the user's OK (main: agent/confirm-gate.js).
    const offC = window.ghost.onConfirmRequest?.(({ id, title, detail, timeoutMs }) => {
      playActivate()
      setConfirms((prev) => [...prev, { id, title, detail, until: Date.now() + (timeoutMs || 90000) }])
      say(`I need your OK first: ${title}.`)
    })
    const offCc = window.ghost.onConfirmClose?.(({ id }) => setConfirms((prev) => prev.filter((c) => c.id !== id)))
    window.ghost.uiReady?.()
    return () => {
      offT?.()
      offTs?.()
      offP?.()
      offR?.()
      offC?.()
      offCc?.()
    }
  }, [])

  // --- Live voice --------------------------------------------------------
  useEffect(() => {
    if (!window.ghost.voice?.onLive) return
    window.ghost.voice.liveStop() // a reload can leave the old connection open
    const player = createVoicePlayer()
    const off = window.ghost.voice.onLive((msg) => {
      player.handle(msg) // speech chunks and "stop"
      liveHandlers.current[msg.type]?.(msg)
    })
    return () => {
      off()
      liveMicOff.current?.()
      player.close()
    }
  }, [])
  liveHandlers.current = {
    state: ({ state, error }) => {
      if (state === 'off') {
        liveRef.current = false
        liveMicOff.current?.()
        liveMicOff.current = null
        if (error) {
          console.error('[live]', error)
          note(`⚠ ${liveProblem(error)}`)
        }
      }
      setLive((l) => ({ state: liveRef.current ? state : 'off', heard: state === 'on' ? l.heard : '' }))
    },
    heard: ({ text }) => setLive((l) => ({ ...l, heard: text })),
    // Straight into the queue: it starts now if nothing is running, otherwise when its turn comes.
    task: ({ id, task }) => setQueue((q) => [...q, { text: task, liveId: id }]),
    cancel: ({ ids }) => setQueue((q) => q.filter((t) => !ids.includes(t.liveId))),
    'stop-tasks': () => takeOver()
  }

  async function startLive() {
    if (liveRef.current || !window.ghost.voice?.liveStart) return
    liveRef.current = true
    window.ghost.voice.stopSpeaking()
    setLive({ state: 'connecting', heard: '' })
    try {
      const off = await startLiveMic((pcm) => window.ghost.voice.liveAudio(pcm))
      if (!liveRef.current) return off() // turned off while the mic was opening
      liveMicOff.current = off
      window.ghost.voice.liveStart(styleRef.current)
    } catch (e) {
      liveHandlers.current.state({ state: 'off', error: `${e?.name || ''} ${e?.message || e}` })
    }
  }
  function stopLive() {
    liveRef.current = false
    window.ghost.voice?.liveStop?.()
    liveHandlers.current.state({ state: 'off' })
  }

  function changeStyle(next) {
    setStyle(next)
    styleRef.current = next
    try {
      localStorage.setItem('ghost.style', next)
    } catch {}
    if (next === 'instant') window.ghost.voice?.stopSpeaking()
    if (liveMicOff.current) window.ghost.voice.liveStart(next) // reconnect with the other instructions
  }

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
    window.ghost.voice?.stopSpeaking() // it may be reading an earlier reply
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
    queueRef.current.forEach((t) => finishLive(t.liveId, { stopped: true }))
    setQueue([]) // also drop anything waiting in the queue
  }

  // Stop pressed by him (composer Stop, run bar Take over, Activity "Clear all"): stop as before, then
  // show that he has control. stopAll() alone is also used by new chat / switching chat, which don't.
  function takeOver() {
    const wasBusy = Object.keys(runningRef.current).length > 0
    stopAll()
    window.ghost.voice?.stopSpeaking()
    if (wasBusy) setTookOver(Date.now())
  }

  function removeFromQueue(idx) {
    finishLive(queue[idx]?.liveId, { stopped: true })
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

  // Push a small dim "system note" into the transcript (used to confirm / commands).
  function note(content) {
    setMessages((prev) => [...prev, { role: 'system', content }])
  }

  // The model button in the message box. It counts from the next message on, and is saved.
  function pickModel(choice) {
    const next = { ...agent, ...choice }
    setAgent((a) => ({ ...a, ...choice }))
    note(`✓ ${pickedName(next)}${next.brain === 'auto' ? ': Gemini for quick asks, Claude for the rest' : ' answers from now on'}${next.brain === 'azure' ? ', billed by Azure' : ''} (saved)`)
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
        if (!arg) note(`Model is ${agent.model || 'sonnet (default)'}. Usage: /model <id>  e.g. claude-opus-5-6 | claude-sonnet-5-6 | claude-haiku-5-5 | claude-fable-5-2 | claude-mythos-5-2  (short aliases opus | sonnet | haiku | fable | mythos also work)`)
        else if (arg === 'default') { setAgent((a) => ({ ...a, model: undefined })); note('✓ Model → default (saved)') }
        else { setAgent((a) => ({ ...a, model: arg })); note(`✓ Model → ${arg} (saved)`) }
        return true
      case 'brain':
        if (!['auto', 'gemini', 'claude', 'azure'].includes(arg))
          note(`Brain is ${agent.brain || 'auto'}. Usage: /brain auto | gemini | claude | azure  (auto = cheap Gemini for simple asks, Claude for hard/long ones; azure = your own deployment, billed by Azure)`)
        else if (arg === 'azure')
          window.ghost.azure.get().then((az) => {
            if (az.problem) return note(`${az.problem} The brain stays ${agent.brain || 'auto'}.`)
            setAgent((a) => ({ ...a, brain: arg }))
            note(`✓ Brain → azure (your deployment ${az.deployment}, billed by Azure) (saved)`)
          })
        else { setAgent((a) => ({ ...a, brain: arg })); note(`✓ Brain → ${arg}${arg === 'auto' ? ' (routing by task)' : ''} (saved)`) }
        return true
      case 'cap': {
        // Per-task time cap (main/agent/run-cap.js). Saved with the other agent settings.
        const m = arg === 'off' ? 0 : arg === 'default' ? undefined : Number(arg)
        if (arg && (m === undefined || (Number.isFinite(m) && m >= 0 && m <= 240))) {
          setAgent((a) => ({ ...a, capMinutes: m }))
          note(m === undefined ? '✓ Time cap → default (15 min, or GHOST_RUN_MAX_MINUTES)' : m === 0 ? '✓ Time cap → off' : `✓ Time cap → ${m} min per task`)
        } else note(`Time cap is ${agent.capMinutes === 0 ? 'off' : agent.capMinutes ? `${agent.capMinutes} min` : 'default (15 min)'}. Usage: /cap <minutes> | off | default`)
        return true
      }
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
        note('⚡ Fast mode — effort low, as little thinking as it can')
        return true
      case 'smart':
      case 'thorough':
        setAgent((a) => ({ ...a, effort: 'high', thinking: 'adaptive' }))
        note('🧠 Thorough mode — effort high, thinking adaptive')
        return true
      case 'instant':
        changeStyle('instant')
        note('✓ Just do it: I act straight away and stay quiet. /talk to switch back')
        return true
      case 'talk':
        changeStyle('talk')
        note('✓ Talking: I say what I am doing. /instant to make me just do it')
        return true
      case 'live':
        if (arg !== 'on' && arg !== 'off') note('Usage: /live on | off')
        else if (arg === 'on') startLive()
        else stopLive()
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
      case 'new':
        newChat()
        return true
      case 'status':
        note(`model ${agent.model || 'sonnet'} · effort ${agent.effort || 'low'} · thinking ${agent.thinking || 'adaptive'} · mode ${mode} · ${style === 'instant' ? 'just do it' : 'talking'} · /clear · /compact · /export · /theme <hue|color> · /mcp`)
        return true
      case 'help':
        note('/model claude-opus-5-6|claude-sonnet-5-6|claude-haiku-5-5|claude-fable-5-2 (or short: opus|sonnet|haiku|fable) · /brain auto|gemini|claude|azure · /cap <min>|off · /effort low…max · /thinking off|adaptive · /fast · /smart · /instant · /talk · /live on|off · /mode plan|auto|full · /voice on|off · /showcase on|off · /tab own|current · /mirror on|off · /site … · /hotkey · /settings · /status · /new · /clear · /compact · /export · /theme <hue|color> · /mcp')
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
  function dispatch(t, modelContent, modeOverride, { liveId, style: taskStyle, dueAt } = {}) {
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
    // Instant also skips thinking and keeps effort low, unless he set those himself.
    const how = taskStyle || style // the phone's own "Just do it" counts for the task it sent
    const settings = how === 'instant' ? { ...agent, style: how, effort: agent.effort || 'low', thinking: agent.thinking || 'off' } : agent
    const reqId = window.ghost.sendMessage(history, modeOverride || mode, dueAt ? { ...settings, dueAt } : settings)
    if (liveId) liveByReq.current[reqId] = liveId
    if (fromPhone(liveId)) window.ghost.taskUpdate?.(liveId, { state: 'running' })
    setMessages((prev) => [...prev, { role: 'user', content: t, reqId, ...(rich ? { modelContent } : {}) }]) // chat shows the display string
    setRunning({ [reqId]: { prompt: t, startedAt: Date.now() } }) // exactly one task at a time
    setTookOver(null)
  }

  // Dry run: PLAN mode answered with what it would do; "Run it" switches to AUTO and carries it out.
  function runPlan() {
    setMode('auto')
    dispatch('Go ahead and carry out the plan you just gave me, step by step.', undefined, 'auto')
  }

  // One task runs at a time. If something's already running (or queued), this message waits its turn.
  function send(text, files = attachments) {
    const t = (text || '').trim()
    if (!t && files.length === 0) return
    if (t && runCommand(t)) return // a "/" command — handled locally, nothing goes to the agent

    const textFiles = files.filter((a) => a.kind === 'text')
    const imgs = files.filter((a) => a.kind === 'image')
    // Text files are inlined so any brain can read them, marked as somebody else's words; images ride along as vision content.
    const modelText = [t, ...textFiles.map(attachedFile)].filter(Boolean).join('\n\n')
    const modelContent = !imgs.length
      ? modelText
      : [{ type: 'text', text: modelText || 'Look at the attached image(s).' }, ...imgs.map((a) => ({ type: 'image_url', image_url: { url: a.dataUrl } }))]
    const display = t + (files.length ? (t ? '\n' : '') + files.map((a) => `📎 ${a.name}`).join('   ') : '')
    if (files === attachments) setAttachments([])

    const busy = Object.keys(running).length > 0 || queue.length > 0
    if (busy) setQueue((q) => [...q, { text: display, modelContent }])
    else dispatch(display, modelContent)
  }
  sendRef.current = send
  newChatRef.current = newChat
  runningRef.current = running
  queueRef.current = queue

  // Drain the queue: whenever nothing is running and prompts are waiting, fire the next one.
  useEffect(() => {
    if (Object.keys(running).length > 0 || queue.length === 0) return
    const next = queue[0]
    setQueue((q) => q.slice(1))
    // FULL AUTO asks nothing, but speech gets misheard and he may not be at this screen: a task from the
    // phone still asks before risky steps, with a card on the phone. So does a timed action, unless FULL AUTO took it.
    const asks = fromPhone(next.liveId) || (next.mode && next.mode !== 'full')
    dispatch(next.text, next.modelContent, asks && mode === 'full' ? 'auto' : undefined, next)
  }, [running, queue])

  const modeInfo = MODES.find((m) => m.id === mode) || MODES[1]
  const runningIds = new Set(Object.keys(running))
  const tools = messages.filter((m) => m.role === 'tool') // fed to the Mission Control activity panel

  return (
    <div
      className={`main fade-in${tookOver && !busy ? ' is-paused' : ''}${offline ? ' is-offline' : ''}`}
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
          <div className="drop-overlay-inner lg-pop" data-lg="sheet">
            <IconDownload size={22} />
            Drop files to attach — text &amp; code inline, images sent to vision
          </div>
        </div>
      )}
      {/* Capsules of glass over the thread; the gaps between them still move the window. */}
      <header className="topbar">
        <div className="tb-cap tb-id" data-lg="bar">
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
          <span className="brand">
            <GhostMark size={22} state={offline ? 'waiting' : busy ? 'working' : tookOver ? 'paused' : 'idle'} className="brand-mark" />
            <span className="brand-word">Ghost</span>
            <span className="brand-accent">-Prime</span>
          </span>
          {/* Live status sits with the identity (left): its label changes length, and here that
              never shifts the controls on the right. The desktop HUD in small: working (live dot),
              ready, or "you have control" after he stopped a task. */}
          <span
            className={`status ${busy ? 'status-busy' : tookOver ? 'status-paused' : ''}`}
            role="status"
            title={offline ? 'No internet' : busy ? 'Working' : tookOver ? 'You have control' : 'Ready'}
          >
            {busy ? <span className={`gp-live${offline ? ' wait' : ''}`} aria-hidden="true" /> : tookOver ? <IconHand size={14} /> : <span className="status-dot" aria-hidden="true" />}
            <span className="status-label">
              {busy
                ? `${offline ? 'no internet' : 'working'}${queue.length ? ` · ${queue.length} queued` : ''}`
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
        <div className="topbar-drag" title="Drag to move window" />
        <div className="topbar-right">
          <span className={`mode mode-${mode}`} data-lg="bar" title={`${modeInfo.hint}  ·  Shift+Tab to switch`}>
            <modeInfo.Icon size={16} strokeWidth={2.1} />
            <span className="mode-label">{modeInfo.label}</span>
            <span className="mode-label-short">{modeInfo.label.split(' ')[0]}</span>
            <small className="mode-sub">{modeInfo.sub}</small>
            <kbd className="mode-hint" aria-hidden="true">⇧Tab</kbd>
          </span>
          {/* One tool strip: sound | view | settings. */}
          <div className="tb-cap tb-tools" data-lg="bar" role="toolbar" aria-label="Window tools">
            <button
              type="button"
              className={`icon-btn voice-toggle ${style === 'instant' ? 'on' : ''}`}
              onClick={() => changeStyle(style === 'instant' ? 'talk' : 'instant')}
              title={style === 'instant' ? 'Just do it: ON. Acts at once and never talks' : 'Just do it: OFF. It talks with you as it works'}
              aria-label="Just do it, without talking"
              aria-pressed={style === 'instant'}
            >
              <IconBolt />
            </button>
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
          {!window.ghost.platform?.nativeFrame && (
            <div className="tb-cap win-controls" data-lg="bar">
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
      />
      <div className="chat-pane">
        <MessageList messages={messages} chatId={activeId} dockRef={dockRef} onExample={send} runningIds={runningIds} brainByReq={brainByReq} />
        <div className="chat-dock" ref={dockRef}>
          {termOpen && <TerminalPanel sessions={shellSessions} onClose={() => setTermOpen(false)} />}
          {dropNote && <div className="drop-note" data-lg="bar">{dropNote}</div>}
          {attachments.length > 0 && (
            <div className="attach-row">
              {attachments.map((a) => (
                <span className={`attach-chip ${a.kind}`} data-lg="chip" key={a.id} title={a.name}>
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
          {mode === 'plan' && !busy && queue.length === 0 && planDismissedAt !== messages.length && isPlanAnswer(messages) && (
            <PlanGo onRun={runPlan} onDismiss={() => setPlanDismissedAt(messages.length)} />
          )}
          <RunBar
            busy={busy}
            waiting={confirms.length > 0}
            offline={offline}
            queued={queue.length}
            tookOver={tookOver}
            step={[...tools].reverse().find((t) => t.status === 'running' && runningIds.has(t.reqId))}
            steps={tools.filter((t) => runningIds.has(t.reqId)).length}
            onTakeOver={takeOver}
            onDismiss={() => setTookOver(null)}
          />
          <ChatInput onSend={send} onStop={takeOver} busy={busy} hasAttachments={attachments.length > 0} agent={agent} onPickModel={pickModel} onSetupAzure={() => setSettingsOpen(true)} onVoiceState={setVoiceState}
            live={live} instant={style === 'instant'} onToggleLive={() => (live.state === 'off' ? startLive() : stopLive())} hints={messages.length === 0} />
        </div>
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
