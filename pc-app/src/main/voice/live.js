import WebSocket from 'ws'

// Live voice: one open connection to Gemini's Live API that hears you all the time, instead of
// record → upload → transcribe → think. The live model only listens and hands work over: each thing
// you ask becomes a do_task call, which the window puts in the normal task queue, so the usual
// brain, tools, confirmations and history all apply. You can keep talking while a task runs.
//
//   talk     Ghost-Prime answers aloud, and says how a task went when it finishes.
//   instant  It only acts: no voice is ever played, and talking on never cuts a request off.
//
// Wire format: the BidiGenerateContent messages of @google/genai 3.12 (dist/genai.d.ts). The window
// captures the mic (16 kHz PCM) and plays the 24 kHz PCM that comes back.
const LIVE_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
const liveModel = () => process.env.GEMINI_LIVE_MODEL || 'gemini-3.8-live'
const MAX_RECONNECTS = 5 // in a row, without a working connection in between
const SETUP_TIMEOUT_MS = 15_000

export const LIVE_STYLES = ['talk', 'instant']

const TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'do_task',
        description:
          "Hand one task or question to Ghost-Prime, which controls the user's computer, browser, files and phone. Tasks run one after another in the order given.",
        behavior: 'NON_BLOCKING',
        parameters: {
          type: 'OBJECT',
          properties: { task: { type: 'STRING', description: "The request in the user's own words, complete enough to act on alone. Keep names, numbers and quoted text exact." } },
          required: ['task']
        }
      },
      {
        name: 'stop_tasks',
        description: 'Stop the running task and clear the ones waiting. Only when the user says stop, cancel or never mind.',
        behavior: 'NON_BLOCKING',
        parameters: { type: 'OBJECT', properties: {} }
      }
    ]
  }
]

const COMMON = `You are the ears of Ghost-Prime, an assistant that controls the user's computer. You cannot do anything yourself: call do_task.
- Call do_task as soon as a request is clear. Do not wait for more, do not ask whether to go ahead, and do not plan the steps.
- Several requests in one breath: one do_task call for each, in order. A request that builds on the last one ("and then open the first result") is a new do_task.
- Never call do_task twice for the same request.
- Ignore background talk, and speech that is plainly meant for someone else.`

export function liveInstructions(style) {
  return style === 'instant'
    ? `${COMMON}\n- SILENT MODE: never speak. No greeting, no "on it", no questions, no summary. Only call functions. Questions go to do_task too: the answer is shown on screen.`
    : `${COMMON}\n- Speak briefly, one short sentence at a time. Small talk you may answer yourself. When a task's result arrives, say how it went in one sentence. Never claim a task is done before its result arrives.`
}

export function liveSetup({ style, model = liveModel(), voice = 'Kore', handle = '' }) {
  const instant = style === 'instant'
  return {
    setup: {
      model: `models/${model}`,
      generationConfig: {
        responseModalities: ['AUDIO'], // the Live models only answer in audio; instant mode drops it
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
      },
      systemInstruction: { parts: [{ text: liveInstructions(style) }] },
      tools: TOOLS,
      inputAudioTranscription: {},
      realtimeInputConfig: {
        // Shorter silence = it acts sooner. In talk mode a longer pause keeps it from talking over you.
        automaticActivityDetection: { silenceDurationMs: instant ? 300 : 600 },
        activityHandling: instant ? 'NO_INTERRUPTION' : 'START_OF_ACTIVITY_INTERRUPTS'
      },
      contextWindowCompression: { slidingWindow: {} }, // without it an audio session ends after minutes
      sessionResumption: handle ? { handle } : {}
    }
  }
}

// emit(msg), to the window:
//   { type: 'state', state: 'connecting' | 'on' | 'off', style, error? }
//   { type: 'heard', text }          what you are saying, as it is recognised
//   { type: 'task', id, task }       queue this
//   { type: 'cancel', ids }          the model took these back: drop them if they have not started
//   { type: 'stop-tasks' }
//   { type: 'chunk', seq, pcm, rate } / { type: 'stop', seq }   for voice-player.js
export function createLive({ emit, apiKey, voice, makeSocket = (url) => new WebSocket(url), retryMs = 1000 }) {
  let ws = null
  let ready = false
  let wanted = false
  let style = 'talk'
  let handle = ''
  let fails = 0
  let seq = 1 // one per spoken answer, so a barge-in silences exactly that answer
  let heard = ''
  let retry = null
  let setupTimer = null
  const open = new Map() // do_task calls still owed a result: id -> name

  const send = (obj) => {
    if (ws?.readyState === 1) ws.send(JSON.stringify(obj))
  }
  const respond = (id, name, response, scheduling) => send({ toolResponse: { functionResponses: [{ id, name, response, scheduling }] } })
  const state = (s, error) => emit({ type: 'state', state: s, style, ...(error ? { error } : {}) })

  function drop() {
    clearTimeout(retry)
    clearTimeout(setupTimer)
    const old = ws
    ws = null
    ready = false
    if (old) {
      try {
        old.close()
      } catch {}
    }
  }

  function connect() {
    drop()
    state('connecting')
    const sock = makeSocket(`${LIVE_URL}?key=${encodeURIComponent(apiKey())}`)
    ws = sock
    let why = ''
    const lost = (reason) => {
      if (sock !== ws) return // an older connection, already replaced
      drop()
      if (!wanted) return
      // A bad key, model or setup is refused with a 1007/1008-style reason: trying again won't help.
      const refused = /api key|not found|not supported|invalid|permission|denied|quota|billing|\b40[0134]\b/i.test(reason)
      if (refused || ++fails > MAX_RECONNECTS) {
        wanted = false
        return state('off', reason || 'the connection was lost')
      }
      if (/resum|handle|session/i.test(reason)) handle = ''
      state('connecting')
      retry = setTimeout(connect, retryMs * fails)
    }
    setupTimer = setTimeout(() => lost('no answer from the live service'), SETUP_TIMEOUT_MS)
    sock.on('open', () => sock === ws && send(liveSetup({ style, voice: voice(), handle })))
    sock.on('message', (data) => {
      if (sock !== ws) return
      let msg
      try {
        msg = JSON.parse(data.toString())
      } catch {
        return
      }
      onMessage(msg)
    })
    sock.on('error', (e) => (why = e?.message || 'connection error'))
    sock.on('close', (code, reason) => lost(String(reason || '') || why || `closed (${code})`))
  }

  function onMessage(msg) {
    if (msg.setupComplete) {
      clearTimeout(setupTimer)
      ready = true
      fails = 0
      state('on')
    }
    if (msg.sessionResumptionUpdate?.resumable && msg.sessionResumptionUpdate.newHandle) handle = msg.sessionResumptionUpdate.newHandle
    const c = msg.serverContent
    if (c) {
      if (c.inputTranscription?.text) {
        heard += c.inputTranscription.text
        emit({ type: 'heard', text: heard.trim() })
      }
      if (c.interrupted) emit({ type: 'stop', seq: seq++ })
      if (style !== 'instant') {
        for (const p of c.modelTurn?.parts || []) {
          if (!p.inlineData?.data) continue
          const rate = Number((/rate=(\d+)/i.exec(p.inlineData.mimeType || '') || [])[1]) || 24000
          emit({ type: 'chunk', seq, pcm: new Uint8Array(Buffer.from(p.inlineData.data, 'base64')), rate })
        }
      }
      if (c.turnComplete) heard = ''
    }
    for (const call of msg.toolCall?.functionCalls || []) onCall(call)
    if (msg.toolCallCancellation?.ids?.length) {
      for (const id of msg.toolCallCancellation.ids) open.delete(id)
      emit({ type: 'cancel', ids: msg.toolCallCancellation.ids })
    }
    // The server is about to hang up (sessions are time-limited): move to a new connection first.
    if (msg.goAway && wanted) connect()
  }

  function onCall({ id, name, args }) {
    const quiet = style === 'instant' ? 'SILENT' : 'WHEN_IDLE'
    if (name === 'stop_tasks') {
      emit({ type: 'stop-tasks' })
      return respond(id, name, { output: 'Stopped.' }, quiet)
    }
    const task = String(args?.task || '').trim()
    if (name !== 'do_task' || !task) return respond(id, name, { error: 'Nothing to do: give the task in words.' }, quiet)
    heard = ''
    // Instant: settled at once, so the model never waits and has nothing to talk about later.
    if (style === 'instant') respond(id, name, { output: 'Queued.' }, 'SILENT')
    else open.set(id, name)
    emit({ type: 'task', id, task })
  }

  return {
    start(nextStyle = 'talk') {
      style = LIVE_STYLES.includes(nextStyle) ? nextStyle : 'talk'
      if (!apiKey()) return state('off', 'GEMINI_API_KEY is not set')
      wanted = true
      fails = 0
      handle = ''
      heard = ''
      open.clear()
      connect()
    },
    stop() {
      wanted = false
      open.clear()
      drop()
      emit({ type: 'stop', seq: seq++ })
      state('off')
    },
    // 16-bit mono 16 kHz PCM from the window. Anything said while reconnecting is lost, not queued.
    audio(pcm) {
      if (ready) send({ realtimeInput: { audio: { data: Buffer.from(pcm).toString('base64'), mimeType: 'audio/pcm;rate=16000' } } })
    },
    // Talk mode: the task ended, so the model can say how it went.
    taskDone(id, { reply = '', error = '', stopped = false } = {}) {
      const name = open.get(id)
      if (!name) return
      open.delete(id)
      const text = String(error || reply || 'Done.').slice(0, 1500)
      respond(id, name, error ? { error: text } : { output: stopped ? 'The user stopped this task.' : text }, stopped ? 'SILENT' : 'WHEN_IDLE')
    }
  }
}
