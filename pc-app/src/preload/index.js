import { contextBridge, ipcRenderer } from 'electron'

let reqCounter = 0

// Local onError subscribers, so a chat:send whose invoke itself rejects (IPC failure, handler
// missing, unserializable payload) still ends the request in the UI with a chat:error instead of
// leaving it on "working…" forever — main can only emit chat:error once its handler runs.
const localErrorCbs = new Set()

// Main decides the frame (it has .env; the renderer env doesn't) and passes it via additionalArguments.
const nativeFrame = process.argv.includes('--ghost-native-frame=1')

// The only bridge between renderer and main. No node, no remote — typed wrappers only.
contextBridge.exposeInMainWorld('ghost', {
  platform: {
    isLinux: process.platform === 'linux',
    nativeFrame
  },
  // Main.jsx calls this once its push listeners are attached; main flushes buffered pushes then.
  uiReady: () => ipcRenderer.send('ui:ready'),
  sendMessage(messages, mode, settings) {
    const requestId = `req_${Date.now()}_${reqCounter++}`
    // Driven via events (chat:delta/done/error); the invoke promise only matters if it REJECTS —
    // then main never got to emit chat:error, so synthesize one for the UI.
    ipcRenderer.invoke('chat:send', { requestId, messages, mode, settings }).catch((e) => {
      // Never show Electron's "Error invoking remote method…" wrapper or a stack in the chat.
      const raw = String(e?.message || e || '').replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/i, '')
      const payload = { requestId, message: `Something went wrong sending that message: ${raw.split('\n')[0].slice(0, 160) || 'unknown error'}. Please try again.` }
      for (const cb of localErrorCbs) {
        try {
          cb(payload)
        } catch {}
      }
    })
    return requestId
  },
  abort(requestId) {
    ipcRenderer.send('chat:abort', { requestId })
  },
  onDelta(cb) {
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('chat:delta', listener)
    return () => ipcRenderer.removeListener('chat:delta', listener)
  },
  onTool(cb) {
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('chat:tool', listener)
    return () => ipcRenderer.removeListener('chat:tool', listener)
  },
  onDone(cb) {
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('chat:done', listener)
    return () => ipcRenderer.removeListener('chat:done', listener)
  },
  onError(cb) {
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('chat:error', listener)
    localErrorCbs.add(cb)
    return () => {
      ipcRenderer.removeListener('chat:error', listener)
      localErrorCbs.delete(cb)
    }
  },
  recentSessions() {
    return ipcRenderer.invoke('db:recent-sessions')
  },
  sessionMessages(sessionId) {
    return ipcRenderer.invoke('db:session-messages', sessionId)
  },
  newSession(parentId) {
    return ipcRenderer.invoke('db:new-session', parentId || null)
  },
  setActiveSession(sessionId) {
    return ipcRenderer.invoke('db:set-active-session', sessionId)
  },
  activeSession() {
    return ipcRenderer.invoke('db:active-session')
  },
  deleteSession(sessionId) {
    return ipcRenderer.invoke('db:delete-session', sessionId)
  },
  deleteAllSessions() {
    return ipcRenderer.invoke('db:delete-all-sessions')
  },
  memoryCount() {
    return ipcRenderer.invoke('db:memory-count')
  },
  allMemories() {
    return ipcRenderer.invoke('db:all-memories')
  },
  deleteMemory(id) {
    return ipcRenderer.invoke('db:delete-memory', id)
  },
  clearMemory() {
    return ipcRenderer.invoke('db:clear-memory')
  },
  // Proactive lines (morning briefing / idle check-ins) pushed from main.
  onProactive(cb) {
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('proactive-message', listener)
    return () => ipcRenderer.removeListener('proactive-message', listener)
  },
  // A scheduled reminder came due.
  onReminder(cb) {
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('reminder-fired', listener)
    return () => ipcRenderer.removeListener('reminder-fired', listener)
  },
  // "Are you sure?" before a dangerous action: main asks, only these buttons answer.
  onConfirmRequest(cb) {
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('confirm:request', listener)
    return () => ipcRenderer.removeListener('confirm:request', listener)
  },
  onConfirmClose(cb) {
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('confirm:close', listener)
    return () => ipcRenderer.removeListener('confirm:close', listener)
  },
  resolveConfirm(id, accepted) {
    ipcRenderer.send('confirm:resolve', { id, accepted: accepted === true })
  },
  onFocusInput(cb) {
    const listener = () => cb()
    ipcRenderer.on('focus-input', listener)
    return () => ipcRenderer.removeListener('focus-input', listener)
  },
  onExternalTask(cb) {
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('external-task', listener)
    return () => ipcRenderer.removeListener('external-task', listener)
  },
  onExternalStop(cb) {
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('external-stop', listener)
    return () => ipcRenderer.removeListener('external-stop', listener)
  },
  // Tell the phone how the task it gave us is going: { state?, step?, reply? }
  taskUpdate(id, patch) {
    ipcRenderer.send('task:update', { ...patch, id })
  },
  windowControls: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close')
  },
  // Which tab the browser tools act on: 'group' (Ghost's own tab) or 'active' (your focused tab).
  browserTarget: {
    get() {
      return ipcRenderer.invoke('browser:get-target')
    },
    set(target) {
      return ipcRenderer.invoke('browser:set-target', target)
    }
  },
  // Phone pairing QR (host = the Chromebook's Wi-Fi IP).
  phone: {
    pairInfo(host) {
      return ipcRenderer.invoke('phone:pair-info', host)
    }
  },
  // Per-site permissions (allow/block lists + strict mode).
  sites: {
    get() {
      return ipcRenderer.invoke('sites:get')
    },
    set(policy) {
      return ipcRenderer.invoke('sites:set', policy)
    }
  },
  // Push the current transcript to the Chrome side panel (mirroring=false tells it the mirror's off).
  mirrorChat(messages, mirroring) {
    ipcRenderer.send('chat:mirror', { messages, mirroring })
  },
  // Recordable global wake-up shortcut. get() -> { accelerator, default };
  // set(accelerator) -> { ok, accelerator, default, error? } and re-registers it live.
  hotkey: {
    get() {
      return ipcRenderer.invoke('hotkey:get')
    },
    set(accelerator) {
      return ipcRenderer.invoke('hotkey:set', accelerator)
    }
  },
  // Control from Discord. get() -> { enabled, tokenSet, allowed, online, user }; set(on) -> the same.
  discord: {
    get() {
      return ipcRenderer.invoke('discord:get')
    },
    set(on) {
      return ipcRenderer.invoke('discord:set', !!on)
    }
  },
  // The user's own Azure. get() -> { address, deployment, hasKey, source, problem, voice, voices, used, onlyFile }, never a
  // key; set({ limit }) saves the month's stop; set({ chat } or { voice }) tests it, saves it and -> the same + { error, unknownHost, note }; remove('chat' | 'voice') -> the same.
  // What the model button can offer: { gemini: { ready, first, models: [{ id, name }], error? }, azure: { ready, deployment }, mode }.
  models: {
    get() {
      return ipcRenderer.invoke('models:get')
    }
  },
  azure: {
    get() {
      return ipcRenderer.invoke('azure:get')
    },
    set(input) {
      return ipcRenderer.invoke('azure:set', input)
    },
    remove(part) {
      return ipcRenderer.invoke('azure:remove', part)
    }
  },
  // Live multi-session terminals (node-pty), shared with the agent. data/sessions arrive as events.
  shell: {
    list() {
      return ipcRenderer.invoke('shell:list')
    },
    open(opts) {
      return ipcRenderer.invoke('shell:open', opts || {})
    },
    kill(id) {
      return ipcRenderer.invoke('shell:kill', id)
    },
    scrollback(id) {
      return ipcRenderer.invoke('shell:scrollback', id)
    },
    write(id, data) {
      ipcRenderer.send('shell:write', { id, data })
    },
    resize(id, cols, rows) {
      ipcRenderer.send('shell:resize', { id, cols, rows })
    },
    onData(cb) {
      const listener = (_e, payload) => cb(payload)
      ipcRenderer.on('shell:data', listener)
      return () => ipcRenderer.removeListener('shell:data', listener)
    },
    onSessions(cb) {
      const listener = (_e, payload) => cb(payload)
      ipcRenderer.on('shell:sessions', listener)
      return () => ipcRenderer.removeListener('shell:sessions', listener)
    }
  },
  voice: {
    listenStart() {
      ipcRenderer.send('voice:listen-start')
    },
    listenStop() {
      return ipcRenderer.invoke('voice:listen-stop')
    },
    ttsAvailable() {
      return ipcRenderer.invoke('voice:tts-available')
    },
    speak(text) {
      ipcRenderer.send('voice:speak', { text })
    },
    stopSpeaking() {
      ipcRenderer.send('voice:stop-speaking')
    },
    // { azure, gemini, hasKey, voice, voices: [{ name, style }], local }; azure: the Azure voice in use, or ''
    info: () => ipcRenderer.invoke('voice:info'),
    setVoice: (name) => ipcRenderer.invoke('voice:set-voice', name),
    // Live voice: style is 'talk' | 'instant'; messages are listed in main/voice/live.js.
    liveStart: (style) => ipcRenderer.send('voice:live-start', style),
    liveStop: () => ipcRenderer.send('voice:live-stop'),
    liveAudio: (pcm) => ipcRenderer.send('voice:live-audio', pcm),
    liveDone: (id, result) => ipcRenderer.send('voice:live-done', { ...result, id }),
    onLive(cb) {
      const listener = (_e, msg) => cb(msg)
      ipcRenderer.on('voice:live', listener)
      return () => ipcRenderer.removeListener('voice:live', listener)
    },
    // Windows: the spoken reply's audio, { type: 'chunk', seq, pcm, rate } or { type: 'stop', seq }.
    onAudio(cb) {
      const listener = (_e, msg) => cb(msg)
      ipcRenderer.on('voice:audio', listener)
      return () => ipcRenderer.removeListener('voice:audio', listener)
    }
  }
})
