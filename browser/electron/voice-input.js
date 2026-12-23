// Voice input: talk to Ghost-Prime instead of typing.
//
//  - Push-to-talk anywhere: hold a key (Right Ctrl by default, or a mouse side button, Caps Lock…)
//    in ANY app; a small "listening" pill with a level meter shows by the pointer; let go and what
//    you said goes to the agent, and its answer is spoken. Presses under 250 ms, and the key used in
//    a shortcut (Right Ctrl+C), are ignored. The hold is seen by a low-level hook helper
//    (electron/ptt.js → ptt-hook.cs), since Electron's globalShortcut has no key-up.
//  - Conversation mode ("call the ghost"): palette "Talk with Ghost-Prime", Ctrl+Alt+T or the island's
//    Talk tile. Energy-based voice activity detection (electron/vad.js, with a noise-floor
//    calibration) cuts your speech into utterances; each is transcribed and sent to the agent's
//    conversation, and the reply is spoken. Talk over it to interrupt (barge-in). Presets: chat
//    (the normal agent with tools), quiz (study) and rubber duck. A small card shows the live
//    transcript, the mic light and End call; it ends after a stretch of silence, on Esc or End call.
//  - Speech-to-text: electron/stt.js (local Whisper by default once downloaded, else OpenAI/Gemini/Azure Speech).
//  - Events for the avatar / ghost buddy: electron/voice-events.js.
//
// Privacy: the microphone is open only while the key is held or a call is on, and the pill or card
// (with a red mic light) is on screen the whole time. Nothing listens while Ghost-Prime is locked,
// and push-to-talk is off in gaming mode unless you allow it.
//
// routeUtterance(text, { source, mode, focused }) → Promise<string | null> (the answer to speak) is
// where a request goes: the sidebar agent (runTask) by default. Replace it with setRouter(fn), e.g.
// for a future "ghost-chat" module (ctx.ghostChat?.() is used automatically when it exists).
//
// settings.voiceInput = { ptt, pttKey, pttSuppress, pttGaming, speakAnswers, callHotkey, callMode, callSilenceS }
// settings.stt        = { engine: "auto" | "local" | "cloud" | "azure", size: "base" | "small" | "tiny", language: "en" | "auto" | …, autoDownload, azureRegion }
//
// ctx: { root, userData, settings, saveSettings, providers, gaming, lock, send, openInternal, theme(), look(), win(), tabs,
//        runAgent(text, { hint }) → Promise (resolves when the run ends; hint goes to the AI only), agentReady(), agentBusy(), openSidebar(), ghostChat?() }
// Tests: GP_TEST_STT=fake (electron/stt.js) also replaces the microphone with a scripted one and adds
// ghost://voice-input/test?op=… (down, up, combo, speech, silence, state, router).

import { BrowserWindow, globalShortcut, ipcMain, screen, session as electronSession, utilityProcess } from "electron";
import path from "node:path";
import { createSpeechToText, spawnUtilityWorker, STT_DEFAULTS } from "./stt.js";
import { MODELS, LANGUAGES, sizeOk, megabytes } from "./stt-engine.js";
import { createVad, meter } from "./vad.js";
import { PttHook, PTT_KEYS, isPttKey, suppressedByDefault } from "./ptt.js";
import { voiceEvents } from "./voice-events.js";
import { internalKit as K } from "./internal.js";

export const VOICE_INPUT_DEFAULTS = { ptt: true, pttKey: "RControl", pttSuppress: null, pttGaming: false, speakAnswers: true,
  callHotkey: "Ctrl+Alt+T", callMode: "chat", callSilenceS: 60 };
const PARTITION = "gp-voice-input"; // in memory, no network
const MIN_HOLD_MS = 250;
const SR = 16000;
export const MODES = {
  chat: { label: "Chat", hint: "(Voice conversation with Ghost-Prime. Reply in short, natural spoken sentences: no markdown, lists, tables or links read out. Use your browser tools when the request needs them, then say what you found.)" },
  quiz: { label: "Quiz me", hint: "(Voice study session, quiz mode. Help me study the topic I name, or what's on the current page if I don't. Ask ONE question at a time and wait for my spoken answer; then say briefly whether I'm right and why, and ask the next. Short spoken sentences, no markdown.)" },
  duck: { label: "Rubber duck", hint: "(Voice rubber-duck session. I'm thinking out loud about a problem, often code. Mostly listen: reply with one short reflection or one clarifying question at a time, and don't solve it for me unless I ask. Short spoken sentences, no markdown.)" },
};
const PTT_HINT = "(Spoken request by push-to-talk. Do what it asks with your tools if needed, then answer in one to three short spoken sentences: plain words, no markdown or lists.)";
const LATER_HINT = "(Voice, reply briefly in speech.)";

export function setupVoiceInput(ctx) {
  if (process.env.GP_NO_VOICE_INPUT) throw new Error("turned off (GP_NO_VOICE_INPUT)"); // A/B checks in tests
  const { settings } = ctx;
  const fake = process.env.GP_TEST_STT === "fake";
  const prefs = () => {
    const v = { ...VOICE_INPUT_DEFAULTS, ...(settings.voiceInput ?? {}) };
    if (!isPttKey(v.pttKey)) v.pttKey = "RControl";
    if (!MODES[v.callMode]) v.callMode = "chat";
    v.callSilenceS = Math.min(600, Math.max(10, Number(v.callSilenceS) || 60));
    return v;
  };
  const sttPrefs = () => {
    const s = { ...STT_DEFAULTS, ...(settings.stt ?? {}) };
    if (!["auto", "local", "cloud", "azure"].includes(s.engine)) s.engine = "auto";
    if (!sizeOk(s.size)) s.size = STT_DEFAULTS.size;
    if (!LANGUAGES.some(([c]) => c === s.language)) s.language = "en";
    return s;
  };
  const setPrefs = (p) => { settings.voiceInput = { ...prefs(), ...p }; ctx.saveSettings(); applyPrefs(); return prefs(); };
  const setSttPrefs = (p) => { const before = sttPrefs(); settings.stt = { ...before, ...p }; ctx.saveSettings(); stt.setPrefsChanged(before, sttPrefs()); return sttPrefs(); };

  // ---------- Speech-to-text (shared: Show me and Watch-along use it too) ----------
  const stt = createSpeechToText({ dir: process.env.GP_STT_DIR || path.join(ctx.userData, "models", "stt"), prefs: sttPrefs, providers: ctx.providers,
    gaming: ctx.gaming, spawn: (file) => spawnUtilityWorker(utilityProcess, file) });
  const locked = () => !!ctx.lock?.locked;
  const gamingOn = () => !!ctx.gaming?.isOn;
  const emit = (name, payload) => { voiceEvents.emit(name, payload); if (fake) { evLog.push({ name, ...(name === "level" ? {} : payload) }); if (evLog.length > 200) evLog.shift(); } };
  const evLog = [];
  function startDownload() {
    if (stt.local.downloaded || stt.local.downloading) return;
    stt.local.download().catch((err) => console.warn("[voice-input] speech model download failed:", err?.message ?? err));
  }

  // ---------- The window: the pill (push-to-talk) and the card (conversation) ----------
  let vw = null, vwReady = null, idleTimer = null, view = "hidden";
  const ses = electronSession.fromPartition(PARTITION);
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: /^(https?|wss?|ftp):/i.test(d.url) }));
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb(perm === "media" && wc === vw?.webContents && (details.mediaTypes ?? []).every((t) => t === "audio")));
  ses.setPermissionCheckHandler((wc, perm, _o, details) => perm === "media" && wc === vw?.webContents && details.mediaType !== "video");
  function ensureWin() {
    clearTimeout(idleTimer);
    if (vw && !vw.isDestroyed()) return vw;
    vw = new BrowserWindow({ width: 320, height: 70, frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, alwaysOnTop: true, skipTaskbar: true, focusable: false, show: false, hasShadow: false, backgroundColor: "#00000000", title: "Ghost-Prime voice",
      webPreferences: { preload: path.join(ctx.root, "electron/voice-input-preload.cjs"), partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, spellcheck: false } });
    vw.setAlwaysOnTop(true, "screen-saver");
    const wc = vw.webContents;
    wc.on("will-navigate", (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    vwReady = new Promise((r) => wc.once("did-finish-load", r));
    vw.loadFile(path.join(ctx.root, "ui/voice-input.html"));
    vw.on("closed", () => { vw = null; vwReady = null; view = "hidden"; });
    return vw;
  }
  const toWin = (ch, data) => { if (disposed) return; const w = ensureWin(); vwReady.then(() => { if (!w.isDestroyed()) w.webContents.send(ch, data); }); };
  const fromWin = (e) => !!vw && !vw.isDestroyed() && e.sender === vw.webContents;
  const EDGE = { top: 6, side: 12, bottom: 20 }; // around the pill and the card, for their shadow (ui/voice-input.css)
  const SIZES = { pill: { w: 328 + EDGE.side * 2, h: 60 + EDGE.top + EDGE.bottom }, card: { w: 364 + EDGE.side * 2, h: 314 + EDGE.top + EDGE.bottom } };
  const CLOSING = 190; // ms a piece needs to go (ui/overlay-glass.css)
  let leaving = null;
  function show(kind, state) {
    if (disposed) return;
    ensureWin();
    clearTimeout(leaving);
    const size = SIZES[kind];
    if (view !== kind || !vw.isVisible()) {
      let x, y;
      if (kind === "pill") {
        const p = screen.getCursorScreenPoint(), a = screen.getDisplayNearestPoint(p).workArea;
        x = Math.min(a.x + a.width - size.w, Math.max(a.x, p.x + 8)); y = Math.min(a.y + a.height - size.h, Math.max(a.y, p.y + 20));
      } else {
        const w = ctx.win?.(), ref = w && !w.isDestroyed() && w.isVisible() && !w.isMinimized() ? w.getBounds() : null;
        const a = (ref ? screen.getDisplayMatching(ref) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())).workArea;
        x = a.x + a.width - size.w - 14; y = a.y + a.height - size.h - 6;
      }
      vw.setBounds({ x: Math.round(x), y: Math.round(y), width: size.w, height: size.h });
      view = kind;
    }
    toWin("vi:state", { view: kind, look: ctx.look?.() ?? null, ...state });
    if (!vw.isVisible()) vw.showInactive();
  }
  function hide(after = 0) {
    const doHide = () => {
      if (conv || ptt) return;
      view = "hidden";
      if (vw && !vw.isDestroyed()) {
        const w = vw;
        w.webContents.send("vi:state", { view: "hidden" });
        clearTimeout(leaving);
        leaving = setTimeout(() => { if (!w.isDestroyed() && view === "hidden") w.hide(); }, ctx.look?.()?.reduced ? 0 : CLOSING);
      }
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { if (!conv && !ptt && !speaking.size && vw && !vw.isDestroyed()) vw.destroy(); }, 5 * 60_000);
      idleTimer.unref?.();
    };
    if (after) setTimeout(doHide, after); else doHide();
  }

  // ---------- The microphone ----------
  // Real: the window's getUserMedia at 16 kHz, frames over IPC. Tests (fake): a scripted source here.
  let mic = null; // { onFrames, fakeTimer }
  const script = []; // fake: [{ kind: "speech" | "silence", ms }]
  function openMic(onFrames) {
    closeMic();
    mic = { onFrames };
    if (fake) {
      let phase = 0;
      mic.fakeTimer = setInterval(() => {
        const n = 1024, f = new Float32Array(n);
        const cur = script[0];
        const loud = cur ? cur.kind === "speech" : !!mic?.pttSpeech;
        for (let i = 0; i < n; i++) { phase++; f[i] = loud ? 0.25 * Math.sin(phase * 0.11) * (0.6 + 0.4 * Math.sin(phase * 0.003)) + (Math.random() - 0.5) * 0.02 : (Math.random() - 0.5) * 0.004; }
        if (cur) { cur.ms -= (n / SR) * 1000; if (cur.ms <= 0) script.shift(); }
        mic?.onFrames(f);
      }, (1024 / SR) * 1000);
      return;
    }
    toWin("vi:mic", { cmd: "start" });
  }
  function closeMic() {
    if (!mic) return;
    clearInterval(mic.fakeTimer);
    mic = null;
    if (!fake && vw && !vw.isDestroyed()) vw.webContents.send("vi:mic", { cmd: "stop" });
  }
  let lastLevel = 0;
  function levelOut(source, f) {
    const now = Date.now();
    if (now - lastLevel < 80) return;
    lastLevel = now;
    const m = meter(f);
    emit("level", { source, level: m.level, rms: m.rms });
  }

  // ---------- Speaking (gpVoice in the window) ----------
  const speaking = new Map(); // id → { resolve, source }
  let sayId = 0;
  function say(text, source) {
    const clean = speakable(text);
    if (!clean) return Promise.resolve({ cancelled: false });
    const id = `say${++sayId}`;
    if (fake) { spokenLog.push(clean); if (spokenLog.length > 30) spokenLog.shift(); }
    return new Promise((resolve) => {
      speaking.set(id, { resolve, source, text: clean });
      toWin("vi:say", { id, text: clean });
      // A voice that never reports back (no audio device) doesn't hang the conversation.
      setTimeout(() => { if (speaking.has(id)) finishSay(id, false); }, Math.min(180_000, 8000 + clean.length * 120)).unref?.();
    });
  }
  const spokenLog = [];
  function finishSay(id, cancelled) {
    const s = speaking.get(id);
    if (!s) return;
    speaking.delete(id);
    if (s.started) emit("speaking-stop", { source: s.source, cancelled: !!cancelled });
    s.resolve({ cancelled: !!cancelled });
  }
  function hush() { if (vw && !vw.isDestroyed()) vw.webContents.send("vi:hush"); for (const id of [...speaking.keys()]) finishSay(id, true); }

  // ---------- Where a request goes ----------
  let collector = null; // the voice-started run's events: { texts, errors, source }
  async function askAgent(text, { source, mode, first, focused }) {
    if (!ctx.agentReady?.()) return "Connect Ghost-Prime to an AI first: open Memory and account in the app menu.";
    if (ctx.agentBusy?.()) return "I'm still working on the last task. Ask me again when it's done.";
    const hint = source === "conversation" ? (first ? MODES[mode]?.hint ?? MODES.chat.hint : LATER_HINT) : PTT_HINT;
    if (focused) ctx.openSidebar?.();
    const c = collector = { texts: [], errors: [], source };
    try { await ctx.runAgent(text, { hint }); }
    finally { if (collector === c) collector = null; }
    const answer = c.texts.join(" ").trim();
    if (answer) return answer;
    if (c.errors.length) return `Sorry, that didn't work: ${c.errors.at(-1)}`;
    return "Done.";
  }
  const defaultRoute = (text, o) => {
    const chat = ctx.ghostChat?.();
    if (chat?.ask) return chat.ask(text, o); // a "ghost-chat" module, when there is one
    return askAgent(text, o);
  };
  let router = defaultRoute;
  const routeUtterance = (text, o = {}) => router(text, { focused: anyFocused(), ...o });
  function anyFocused() { return BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w !== vw && w.isFocused()); }

  /** main.js calls this with every sidebar agent event (agentEvent). */
  function agentEvent(e) {
    const c = collector;
    if (!c || !e) return;
    if (e.type === "text" && e.text) c.texts.push(String(e.text));
    else if (e.type === "tool_start") c.texts = []; // the answer is what it says after its last step
    else if (e.type === "error" && e.message) c.errors.push(String(e.message));
    else if ((e.type === "approval" || e.type === "ask") && !c.toldApproval) {
      c.toldApproval = true;
      say(e.type === "approval" ? "I need your OK for a step. It's in the sidebar." : "I have a question for you in the sidebar.", c.source);
      ctx.openSidebar?.();
    }
  }

  // ---------- Push-to-talk ----------
  let ptt = null; // { t0, frames, n, seq }
  let pttSeq = 0;
  const hook = new PttHook({ root: ctx.root, binDir: path.join(ctx.userData, "bin"), key: prefs().pttKey, suppress: prefs().pttSuppress ?? null });
  hook.on("down", () => pttDown());
  hook.on("up", () => pttUp());
  hook.on("combo", () => pttCancel("combo"));
  hook.on("ready", ({ key }) => console.log(`[voice-input] push-to-talk ready (${key})`));
  hook.on("fail", ({ message }) => console.warn("[voice-input] push-to-talk helper:", message));
  const pttAllowed = () => prefs().ptt && !locked() && !(gamingOn() && !prefs().pttGaming) && !conv;

  function pttDown() {
    if (!pttAllowed() || ptt) return;
    hush(); // talking over an answer: it stops and listens
    const engine = stt.available();
    if (!engine) {
      if (sttPrefs().autoDownload && !gamingOn() && !process.env.GP_OFFLINE) startDownload();
      const d = stt.local.downloading;
      show("pill", { phase: "info", text: d ? `Getting the speech model… ${d.pct}%` : "Speech-to-text isn't set up",
        sub: d ? `Once, ≈${megabytes(sttPrefs().size)} MB. Then it works offline.` : "Download it on ghost://voice-input" });
      hide(3500);
      return;
    }
    const p = ptt = { t0: Date.now(), frames: [], n: 0, seq: ++pttSeq };
    if (engine === "local") stt.local.warm(); // loads while you talk
    show("pill", { phase: "listening", text: "Listening…", sub: `Let go of ${keyLabel(prefs().pttKey)} to send`, mic: true });
    openMic((f) => { if (ptt !== p) return; if (p.n < SR * 60) { p.frames.push(f); p.n += f.length; } levelOut("ptt", f); });
    if (mic) mic.pttSpeech = true;
    emit("listening-start", { source: "ptt" });
  }
  function pttCancel(reason) {
    const p = ptt;
    if (!p) return;
    ptt = null;
    closeMic();
    emit("listening-stop", { source: "ptt", reason: "cancelled" });
    if (reason !== "short") console.log(`[voice-input] push-to-talk cancelled (${reason})`);
    hide();
  }
  async function pttUp() {
    const p = ptt;
    if (!p) return;
    if (Date.now() - p.t0 < MIN_HOLD_MS) return pttCancel("short");
    ptt = null;
    closeMic();
    emit("listening-stop", { source: "ptt", reason: "released" });
    const pcm = join(p.frames);
    if (!fake && meter(pcm).rms < 0.0015) { show("pill", { phase: "info", text: "I didn't hear anything", sub: "Check the microphone, then hold and talk." }); return hide(2500); }
    show("pill", { phase: "transcribing", text: "Got it…", mic: false });
    let r;
    try { r = await stt.transcribe({ pcm, sampleRate: SR }, { purpose: "question" }); }
    catch (err) { emit("error", { source: "ptt", message: err.message }); show("pill", { phase: "error", text: "Couldn't turn that into text", sub: err.message }); return hide(4000); }
    if (!r.text) { show("pill", { phase: "info", text: "Didn't catch that", sub: "Hold the key and try again." }); return hide(2500); }
    emit("utterance", { source: "ptt", text: r.text, engine: r.engine, ms: r.ms });
    show("pill", { phase: "thinking", text: r.text, sub: "Ghost-Prime is on it…" });
    emit("thinking", { source: "ptt", text: r.text });
    let answer;
    try { answer = await routeUtterance(r.text, { source: "ptt" }); }
    catch (err) { answer = `Sorry, that didn't work: ${err.message}`; }
    if (pttSeq !== p.seq || ptt) return; // a newer press took over
    if (!answer || !prefs().speakAnswers) return hide();
    show("pill", { phase: "speaking", text: speakable(answer).slice(0, 160), sub: "" });
    await say(answer, "ptt");
    if (pttSeq === p.seq && !ptt) hide(600);
  }

  // ---------- Conversation mode ----------
  let conv = null; // { mode, vad, phase, lines, first, pending, silence, id }
  let convSeq = 0;
  function startConversation(mode = prefs().callMode) {
    if (conv) return true;
    if (locked()) return false;
    if (!MODES[mode]) mode = "chat";
    const engine = stt.available();
    if (!engine) {
      if (sttPrefs().autoDownload && !gamingOn() && !process.env.GP_OFFLINE) startDownload();
      const d = stt.local.downloading;
      show("card", { phase: "info", mode, modeLabel: MODES[mode].label, text: d ? `Getting the speech model… ${d.pct}%` : "Speech-to-text isn't set up",
        sub: d ? "Start the call again once it's done." : "Download the offline model on ghost://voice-input, or add an OpenAI, Gemini or Azure Speech key.", lines: [] });
      setTimeout(() => { if (!conv) hide(); }, 5000);
      return false;
    }
    hush();
    if (ptt) pttCancel("call");
    const c = conv = { id: ++convSeq, mode, vad: createVad({ sampleRate: SR }), phase: "listening", lines: [], first: true, pending: null, silence: null, turns: 0 };
    if (engine === "local") stt.local.warm();
    paint();
    openMic((f) => onConvFrames(c, f));
    emit("conversation", { on: true, mode });
    emit("listening-start", { source: "conversation", mode });
    armSilence(c);
    ctx.onChange?.();
    return true;
  }
  function paint(extra = {}) {
    const c = conv;
    if (!c) return;
    const label = { listening: "Listening…", transcribing: "Got it…", thinking: "Thinking…", speaking: "Speaking (talk to interrupt)" }[c.phase] ?? "";
    show("card", { phase: c.phase, mode: c.mode, modeLabel: MODES[c.mode].label, text: label, lines: c.lines.slice(-8), mic: true, silenceS: prefs().callSilenceS, ...extra });
  }
  function armSilence(c) {
    clearTimeout(c.silence);
    c.silence = setTimeout(() => { if (conv === c && c.phase === "listening" && !c.vad.speaking) endConversation("silence"); }, prefs().callSilenceS * 1000);
  }
  function onConvFrames(c, f) {
    if (conv !== c) return;
    levelOut("conversation", f);
    for (const ev of c.vad.push(f)) {
      if (ev.type === "speech-start") {
        clearTimeout(c.silence);
        emit("speech-start", { source: "conversation" });
        if (c.phase === "speaking" || speaking.size) { hush(); emit("barge-in", { source: "conversation" }); c.phase = "listening"; c.vad.setStrict(false); paint(); }
      } else if (ev.type === "speech-end") onUtterance(c, ev.pcm);
      else if (ev.type === "discard" && c.phase === "listening") armSilence(c);
    }
  }
  async function onUtterance(c, pcm) {
    if (conv !== c) return;
    if (c.phase === "transcribing" || c.phase === "thinking") { c.pending = pcm; return; } // said while it works: next
    c.phase = "transcribing"; paint();
    let r;
    try { r = await stt.transcribe({ pcm, sampleRate: SR }, { purpose: "question" }); }
    catch (err) { if (conv !== c) return; emit("error", { source: "conversation", message: err.message }); c.lines.push({ who: "note", text: `Couldn't transcribe that (${err.message}).` }); return back(c); }
    if (conv !== c) return;
    if (!r.text) return back(c);
    c.lines.push({ who: "you", text: r.text });
    emit("utterance", { source: "conversation", text: r.text, engine: r.engine, ms: r.ms });
    c.phase = "thinking"; paint();
    emit("thinking", { source: "conversation", text: r.text });
    let answer;
    try { answer = await routeUtterance(r.text, { source: "conversation", mode: c.mode, first: c.first }); }
    catch (err) { answer = `Sorry, that didn't work: ${err.message}`; }
    c.first = false; c.turns++;
    if (conv !== c) return;
    if (answer) {
      c.lines.push({ who: "ghost", text: speakable(answer) });
      if (c.pending) { back(c); return; } // you already said something new: answer that instead of reading this out
      c.phase = "speaking"; c.vad.setStrict(true); paint();
      await say(answer, "conversation");
      if (conv !== c) return;
      c.vad.setStrict(false);
    }
    back(c);
  }
  function back(c) {
    if (conv !== c) return;
    c.phase = "listening"; c.vad.setStrict(false); paint(); armSilence(c);
    const next = c.pending;
    c.pending = null;
    if (next) onUtterance(c, next);
  }
  function endConversation(reason = "ended") {
    const c = conv;
    if (!c) return;
    conv = null;
    clearTimeout(c.silence);
    closeMic();
    hush();
    emit("listening-stop", { source: "conversation", reason: "ended" });
    emit("conversation", { on: false, mode: c.mode, reason });
    show("card", { phase: "ended", mode: c.mode, modeLabel: MODES[c.mode].label, text: reason === "silence" ? "Call ended (it went quiet)" : "Call ended", lines: c.lines.slice(-8), mic: false });
    hide(1600);
    ctx.onChange?.();
  }
  const toggleConversation = (mode) => (conv ? (endConversation("ended"), false) : startConversation(mode));

  // Esc ends a call (or stops a spoken answer) when a Ghost-Prime window has the keyboard.
  const onKey = (e, input) => {
    if (input.type !== "keyDown" || input.key !== "Escape") return;
    if (conv) { endConversation("esc"); }
    else if (speaking.size) hush();
  };
  const hooked = new WeakSet();
  const hookWc = (wc) => { if (!wc || hooked.has(wc)) return; hooked.add(wc); wc.on("before-input-event", onKey); };
  try { hookWc(ctx.win?.()?.webContents); } catch {}
  ctx.tabs?.on?.("created", (wc) => hookWc(wc));
  for (const t of ctx.tabs?.tabs?.values?.() ?? []) hookWc(t.wc);

  // Locking ends a call and silences push-to-talk.
  ctx.lock?.on?.("lock", () => { if (conv) endConversation("locked"); if (ptt) pttCancel("locked"); hush(); });
  ctx.gaming?.on?.("change", () => { if (gamingOn() && !prefs().pttGaming && ptt) pttCancel("gaming"); });

  // ---------- The window's messages ----------
  ipcMain.on("vi:frames", (e, f) => {
    if (!fromWin(e) || !mic || fake) return;
    const arr = f instanceof Float32Array ? f : new Float32Array(f?.buffer ?? f ?? []);
    if (arr.length) mic.onFrames(arr);
  });
  ipcMain.on("vi:mic", (e, m) => {
    if (!fromWin(e)) return;
    if (m?.error) {
      emit("error", { source: conv ? "conversation" : "ptt", message: m.error });
      if (conv) { conv.lines.push({ who: "note", text: m.error }); endConversation("error"); }
      else if (ptt) { ptt = null; closeMic(); emit("listening-stop", { source: "ptt", reason: "error" }); show("pill", { phase: "error", text: "No microphone", sub: m.error }); hide(3500); }
    }
  });
  ipcMain.on("vi:speaking", (e, m) => {
    if (!fromWin(e) || !m?.id) return;
    const s = speaking.get(m.id);
    if (!s) return;
    if (m.on) { if (!s.started) { s.started = true; emit("speaking-start", { source: s.source, text: s.text }); } }
    else finishSay(m.id, !!m.cancelled);
  });
  ipcMain.on("vi:end", (e) => { if (fromWin(e)) { if (conv) endConversation("button"); else { hush(); if (ptt) pttCancel("button"); hide(); } } });

  // ---------- Settings ----------
  let hotkey = null;
  function applyPrefs() {
    const p = prefs();
    hook.setKey(p.pttKey, p.pttSuppress ?? null);
    if (p.ptt && process.platform === "win32" && !process.env.GP_NO_PTT) hook.start(); else hook.stop();
    if (hotkey !== p.callHotkey) {
      if (hotkey) { try { globalShortcut.unregister(hotkey); } catch {} hotkey = null; }
      if (p.callHotkey && !process.env.GP_NO_GLOBAL_HOTKEYS) {
        try { if (globalShortcut.register(p.callHotkey, () => { if (!locked()) toggleConversation(); })) hotkey = p.callHotkey; else console.warn(`[voice-input] ${p.callHotkey} is taken by another app.`); }
        catch (err) { console.warn("[voice-input] hotkey:", err?.message ?? err); }
      }
    }
  }
  // GP_TEST_STT=fake: no real hook or global hotkey (the test sends down/up itself).
  if (!fake) applyPrefs();

  const keyLabel = (k) => PTT_KEYS.find(([id]) => id === k)?.[1]?.replace(/ \(.*\)$/, "") ?? k;
  const sttLabel = () => {
    const a = stt.available(), d = stt.local.downloading;
    return a === "local" ? `Offline (Whisper ${sttPrefs().size})` : a === "openai" ? "OpenAI" : a === "gemini" ? "Gemini" : a === "azure" ? "Azure Speech" : a === "fake" ? "Test" : d ? `Downloading ${d.pct}%` : "Not set up";
  };

  const commands = () => [
    conv ? { id: "talk:end", title: "End the call with Ghost-Prime", sub: `${MODES[conv.mode].label} · Esc`, group: "Agent & tasks", icon: "mic", run: () => endConversation("palette"), keywords: "talk voice call conversation end hang up stop listening" }
      : { id: "talk", title: "Talk with Ghost-Prime", sub: `A voice conversation · ${prefs().callHotkey || "no hotkey"}`, keys: prefs().callHotkey || undefined, group: "Agent & tasks", icon: "mic",
        run: () => startConversation("chat"), keywords: "talk voice call conversation speak ghost listen hands free chat microphone" },
    ...(conv ? [] : [
      { id: "talk:quiz", title: "Talk with Ghost-Prime: quiz me", sub: "A spoken study session, one question at a time", group: "Agent & tasks", icon: "mic", run: () => startConversation("quiz"), keywords: "quiz study flashcards test me voice talk exam revise" },
      { id: "talk:duck", title: "Talk with Ghost-Prime: rubber duck", sub: "Think out loud; it listens and asks", group: "Agent & tasks", icon: "mic", run: () => startConversation("duck"), keywords: "rubber duck debugging think out loud voice talk code" },
    ]),
    prefs().ptt ? { id: "ptt:off", title: "Turn off push-to-talk", sub: `Hold ${keyLabel(prefs().pttKey)} anywhere to talk`, group: "Settings & help", icon: "mic", run: () => setPrefs({ ptt: false }), keywords: "push to talk ptt hold key voice microphone off disable right ctrl" }
      : { id: "ptt:on", title: "Turn on push-to-talk", sub: `Hold ${keyLabel(prefs().pttKey)} anywhere to talk to Ghost-Prime`, group: "Settings & help", icon: "mic", run: () => setPrefs({ ptt: true }), keywords: "push to talk ptt hold key voice microphone on enable right ctrl" },
    { id: "voice-input", title: "Voice input settings", sub: `Speech-to-text: ${sttLabel()} · ghost://voice-input`, group: "Settings & help", icon: "mic", run: () => ctx.openInternal?.("voice-input"),
      keywords: "speech to text stt whisper transcribe dictation microphone push to talk model download language" },
  ];

  const hubControls = () => ({
    sttEngine: { title: "Speech-to-text", desc: "How what you say becomes text (push-to-talk, calls, Show me, Watch-along). Offline runs Whisper on this computer.", k: "speech to text stt whisper transcribe dictation offline cloud openai gemini azure",
      options: [["auto", "Offline when downloaded, else cloud"], ["local", "Offline only (Whisper)"], ["cloud", "Prefer OpenAI / Gemini"], ...(stt.azureReady() ? [["azure", "Azure Speech"]] : [])], get: () => sttPrefs().engine, set: (v) => setSttPrefs({ engine: v }), state: sttLabel },
    sttSize: { title: "Speech model", desc: "Bigger is more accurate but slower. Download it on ghost://voice-input.", k: "whisper model size tiny base small download",
      options: Object.entries(MODELS).map(([k, m]) => [k, m.label]), get: () => sttPrefs().size, set: (v) => setSttPrefs({ size: v }),
      state: () => (stt.local.downloaded ? "Downloaded" : stt.local.downloading ? `Downloading ${stt.local.downloading.pct}%` : "Not downloaded") },
    sttLanguage: { title: "Language you speak", desc: "English by default; Detect works out the language each time (a little slower).", k: "language speech whisper english detect", options: LANGUAGES,
      get: () => sttPrefs().language, set: (v) => setSttPrefs({ language: v }) },
    pttOn: { title: "Push-to-talk anywhere", desc: "Hold a key in any app to talk to Ghost-Prime; let go to send. The mic is only on while you hold it.", k: "push to talk ptt hold key voice global microphone",
      get: () => prefs().ptt, set: (v) => setPrefs({ ptt: !!v }) },
    pttKey: { title: "Push-to-talk key", desc: "Caps Lock stops toggling while it's the key; the mouse side buttons stop going back and forward.", k: "push to talk key right ctrl caps lock mouse button xbutton",
      options: PTT_KEYS, get: () => prefs().pttKey, set: (v) => setPrefs({ pttKey: v, pttSuppress: null }) },
    pttGaming: { title: "Push-to-talk in gaming mode", desc: "Off: the key does nothing while gaming mode is on.", k: "push to talk gaming game mode", get: () => prefs().pttGaming, set: (v) => setPrefs({ pttGaming: !!v }) },
    talkSpeak: { title: "Speak voice answers", desc: "Answers to push-to-talk requests are read out with the voice above.", k: "speak answers read aloud voice reply", get: () => prefs().speakAnswers, set: (v) => setPrefs({ speakAnswers: !!v }) },
  });

  // ---------- ghost://voice-input ----------
  let azureSaid = null; // what came of the Azure Speech form: { note } or { error, region }, never its key
  async function page(url, { action, form }) {
    if (url.host !== "voice-input") return null;
    const f = (k) => String(form?.get(k) ?? url.searchParams.get(k) ?? "");
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    const state = () => ({ stt: { ...stt.local.status(), available: stt.available(), prefs: sttPrefs() }, prefs: prefs(), ptt: { running: hook.running, ready: hook.isReady },
      conversation: conv ? { mode: conv.mode, phase: conv.phase, lines: conv.lines, turns: conv.turns } : null, listening: !!mic });
    if (action === "status") return json(state());
    if (action === "set") {
      const p = {}, s = {};
      for (const k of ["engine", "size", "language"]) if (f(k)) s[k] = f(k);
      if (f("pttKey")) { p.pttKey = f("pttKey"); p.pttSuppress = null; }
      for (const k of ["ptt", "pttGaming", "speakAnswers"]) if (f(k)) p[k] = f(k) === "1" || f(k) === "true";
      if (f("callSilenceS")) p.callSilenceS = Number(f("callSilenceS"));
      if (Object.keys(s).length) setSttPrefs(s);
      if (Object.keys(p).length) setPrefs(p);
      return json(state());
    }
    if (action === "download") { startDownload(); return json(state()); }
    if (action === "cancel-download") { stt.local.cancelDownload(); return json(state()); }
    if (action === "delete") { stt.local.deleteModel(); return json(state()); }
    if (action === "azure" && form) { // only from the form: a key never goes in an address
      try {
        const first = !stt.azureReady(), { region, note } = await ctx.providers.connectSpeech({ key: form.get("key"), region: form.get("region") });
        setSttPrefs({ azureRegion: region, ...(first ? { engine: "azure" } : {}) });
        azureSaid = { note: `Saved. ${note ?? (first ? "Ghost-Prime now listens with it." : "")}` };
      } catch (err) { azureSaid = { error: err.message, region: form.get("region") }; }
      return K.back("ghost://voice-input?n=azure#azure");
    }
    if (action === "remove-azure") {
      ctx.providers.removeSpeech();
      setSttPrefs({ azureRegion: "", ...(sttPrefs().engine === "azure" ? { engine: "auto" } : {}) });
      return K.back("ghost://voice-input#azure");
    }
    if (action === "talk") { startConversation(f("mode") || "chat"); return json(state()); }
    if (action === "end") { endConversation("page"); return json(state()); }
    if (action === "test" && fake) return json(testOp(f("op"), f));
    if (action) return K.back("ghost://voice-input");
    return K.html(render(url.searchParams.get("n") === "azure" ? azureSaid : null));
  }

  function testOp(op, f) {
    if (op === "down") hook.simulate("down");
    else if (op === "up") hook.simulate("up");
    else if (op === "combo") hook.simulate("combo");
    else if (op === "speech" || op === "silence") script.push({ kind: op, ms: Number(f("ms")) || 1000 });
    else if (op === "texts") stt.setFake(JSON.parse(f("list") || "[]"));
    else if (op === "talk") startConversation(f("mode") || "chat");
    else if (op === "end") endConversation("test");
    else if (op === "reset-log") { evLog.length = 0; spokenLog.length = 0; }
    return { ok: true, events: evLog.slice(-120), spoken: spokenLog.slice(), conversation: conv ? { mode: conv.mode, phase: conv.phase, lines: conv.lines, turns: conv.turns } : null,
      ptt: !!ptt, listening: !!mic, speaking: speaking.size, script: script.length, locked: locked(), view };
  }

  function render(said) {
    const { esc, token } = K, azure = stt.azureReady();
    const p = prefs(), s = sttPrefs(), st = stt.local.status();
    const opt = (v, l, cur) => `<option value="${esc(v)}"${String(v) === String(cur) ? " selected" : ""}>${esc(l)}</option>`;
    return K.page({ title: "Voice input", theme: ctx.theme?.(), style: `
      .vgrid { display: grid; grid-template-columns: minmax(130px, 190px) 1fr; gap: 14px 20px; align-items: center; margin-top: 6px; }
      .vgrid label.l { font-size: 13.5px; color: var(--gp-text-2); } .vgrid > span { font-size: 13.5px; }
      .vsel { min-width: 260px; justify-self: start; max-width: 100%; }
      .vrow { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; } .vrow > .muted { flex: 1; min-width: 200px; }
      .bar-out { height: 8px; border-radius: 4px; background: var(--lg-track); box-shadow: var(--lg-dent), var(--lg-line); overflow: hidden; width: 100%; max-width: 420px; }
      .bar-in { height: 100%; width: 0; border-radius: inherit; background: var(--gp-ember-grad); transition: width .3s; }
      .muted { margin: 0; color: var(--gp-text-2); font-size: 13px; line-height: 1.55; } .vnote { margin: 14px 0 0; } #prog[hidden], .vrow [hidden] { display: none; }
      kbd { font: 500 12px var(--gp-ui); padding: 3px 8px; border-radius: 8px; color: var(--gp-text-1); background: var(--lg-tile-hot); box-shadow: var(--lg-lip), var(--lg-line); }`, body: `
      <h1>Voice input<span>.</span></h1>
      <p class="lede">Talk to Ghost-Prime: hold <kbd>${esc(keyLabel(p.pttKey))}</kbd> in any app and speak, or start a call with <kbd>${esc(p.callHotkey || "Ctrl+K → Talk with Ghost-Prime")}</kbd>. Speech-to-text runs on this computer with <b>Whisper</b> once its model is downloaded: what you say isn't sent anywhere to be transcribed, unless you pick a cloud service below.</p>
      <div class="card"><h2>Speech-to-text</h2><div class="vgrid">
        <label class="l" for="engine">Engine</label><select class="vsel" id="engine">${opt("auto", "Offline when downloaded, else OpenAI / Gemini / Azure", s.engine)}${opt("local", "Offline only (Whisper)", s.engine)}${opt("cloud", "Prefer OpenAI / Gemini (needs a key)", s.engine)}${azure ? opt("azure", "Azure Speech", s.engine) : ""}</select>
        <label class="l" for="language">Language you speak</label><select class="vsel" id="language">${LANGUAGES.map(([c, l]) => opt(c, l, s.language)).join("")}</select>
        <label class="l">Right now</label><span id="avail">${esc(sttLabel())}</span>
      </div><p class="vnote" id="azlang" hidden>Azure Speech can't detect the language: pick the one you speak.</p></div>
      <div class="card" id="model"><h2>Offline speech model (Whisper)</h2>
        <p id="mstate" class="muted"></p>
        <div id="prog" hidden><div class="bar-out"><div class="bar-in" id="bar"></div></div><p class="muted" id="ptext"></p></div>
        <div class="vrow" style="margin-top:10px">
          <select class="vsel" id="size" aria-label="Model size">${Object.entries(MODELS).map(([k, m]) => opt(k, m.label, s.size)).join("")}</select>
          <button class="gp-btn gp-btn-primary sm" id="download" type="button">Download (≈${megabytes(s.size)} MB)</button>
          <button class="gp-btn gp-btn-glass sm" id="cancel" type="button" hidden>Cancel</button>
          <button class="gp-btn gp-btn-ghost sm" id="delete" type="button">Delete model</button></div>
        <p class="muted vnote">Downloaded once from huggingface.co (onnx-community, MIT licence), resumable, then offline. Base turns a short question into text in under a second on a recent laptop; Small is more accurate and about twice as slow. Stored in <code class="gp-code">${esc(st.dir)}</code>.</p></div>
      <div class="card" id="azure"><h2>Azure Speech</h2>
        <p class="muted">Another way to turn speech into text, for computers where Whisper is slow. Free for 5 hours of listening a month with a Speech resource on the free tier (F0) at portal.azure.com. What you say is sent to Microsoft. It has to know the language you speak, and it doesn't understand Kinyarwanda. When it can't be used, the offline model steps in if it's downloaded.</p>
        ${said?.error ? `<div class="confirm" role="alert" style="margin:12px 0 0"><p>${esc(said.error)}</p></div>` : said ? `<p class="vnote" role="status">${esc(said.note)}</p>` : ""}
        <form method="post" action="ghost://voice-input/azure" class="vrow" style="margin-top:12px"><input type="hidden" name="t" value="${esc(token)}">
          <input class="vsel" name="key" type="password" autocomplete="off" aria-label="Key" placeholder="${azure ? "Replace key (blank keeps it)" : "Key 1 or Key 2"}"${azure ? "" : " required"}>
          <input class="vsel" name="region" aria-label="Region" placeholder="Region, e.g. southafricanorth" value="${esc(said?.region ?? s.azureRegion)}" spellcheck="false" required>
          <button class="gp-btn gp-btn-primary sm" type="submit">${azure ? "Save" : "Save and use it"}</button>
          ${azure ? `<a class="gp-btn gp-btn-ghost sm" href="ghost://voice-input/remove-azure?t=${esc(token)}">Remove</a>` : ""}</form></div>
      <div class="card"><h2>Push-to-talk anywhere</h2><div class="vgrid">
        <label class="l" for="ptt">On</label><div class="vrow"><input type="checkbox" id="ptt"${p.ptt ? " checked" : ""}> <span class="muted">Hold the key, talk, let go. Under 250 ms, or with another key (Right Ctrl+C), it does nothing.</span></div>
        <label class="l" for="pttKey">Key</label><select class="vsel" id="pttKey">${PTT_KEYS.map(([k, l]) => opt(k, l, p.pttKey)).join("")}</select>
        <label class="l" for="pttGaming">In gaming mode</label><div class="vrow"><input type="checkbox" id="pttGaming"${p.pttGaming ? " checked" : ""}> <span class="muted">Off: the key does nothing while gaming mode is on.</span></div>
        <label class="l" for="speakAnswers">Speak answers</label><div class="vrow"><input type="checkbox" id="speakAnswers"${p.speakAnswers ? " checked" : ""}></div>
      </div><p class="muted vnote">A tiny helper (<code class="gp-code">ptt-hook.exe</code>, built on this PC from Ghost-Prime's source with Windows' own compiler) watches only that one key. It doesn't work over apps running as administrator. It's off while Ghost-Prime is locked.</p></div>
      <div class="card"><h2>Talk with Ghost-Prime (calls)</h2>
        <p class="muted">A conversation: it listens, answers out loud, and you can talk over it to interrupt. Ends after <b>${p.callSilenceS} s</b> of silence, on Esc or End call. The red mic light is on whenever it listens.</p>
        <div class="vrow" style="margin-top:10px"><button class="gp-btn gp-btn-primary sm" data-talk="chat" type="button">Talk</button>
          <button class="gp-btn gp-btn-glass sm" data-talk="quiz" type="button">Quiz me</button><button class="gp-btn gp-btn-glass sm" data-talk="duck" type="button">Rubber duck</button></div></div>
      <script>(() => {
        const T = ${JSON.stringify(token)}, $ = (id) => document.getElementById(id);
        const call = (a, q = "") => fetch("ghost://voice-input/" + a + "?t=" + T + q);
        const set = (k, v) => call("set", "&" + k + "=" + encodeURIComponent(v)).then((r) => r.json()).then(paint).catch(() => {});
        const mb = (b) => (b / 1e6).toFixed(b > 1e8 ? 0 : 1) + " MB";
        let poll = 0;
        function paint(s) {
          const m = s.stt, d = m.downloading;
          $("prog").hidden = !d;
          if (d) { $("bar").style.width = (d.pct || 0) + "%"; $("ptext").textContent = "Downloading… " + (d.pct || 0) + "%" + (d.total ? " (" + mb(d.loaded) + " of " + mb(d.total) + ")" : ""); }
          $("mstate").textContent = m.downloaded ? "Downloaded (" + mb(m.bytes) + "). Ready, offline." : d ? "Downloading the model…" : m.error ? "Couldn't download: " + m.error : m.bytes ? "Partly downloaded (" + mb(m.bytes) + "): Download picks up where it stopped." : "Not downloaded yet.";
          $("download").hidden = !!m.downloaded || !!d; $("cancel").hidden = !d;
          $("delete").hidden = !m.downloaded && !m.bytes;
          $("avail").textContent = { local: "Offline (Whisper)", openai: "OpenAI", gemini: "Gemini", azure: "Azure Speech", fake: "Test" }[m.available] || "Not set up: download the model, or add an OpenAI, Gemini or Azure Speech key";
          $("azlang").hidden = m.available !== "azure" || m.prefs.language !== "auto";
          clearTimeout(poll); if (d) poll = setTimeout(refresh, 700);
        }
        const refresh = () => call("status").then((r) => r.json()).then(paint).catch(() => {});
        for (const k of ["engine", "language", "pttKey"]) $(k).onchange = () => set(k, $(k).value);
        $("size").onchange = () => set("size", $("size").value).then(() => location.reload());
        for (const k of ["ptt", "pttGaming", "speakAnswers"]) $(k).onchange = () => set(k, $(k).checked ? "1" : "0");
        $("download").onclick = () => call("download").then((r) => r.json()).then(paint);
        $("cancel").onclick = () => call("cancel-download").then((r) => r.json()).then(paint);
        $("delete").onclick = () => { if (confirm("Delete the offline speech model?")) call("delete").then((r) => r.json()).then(paint); };
        document.querySelectorAll("[data-talk]").forEach((b) => b.onclick = () => call("talk", "&mode=" + b.dataset.talk));
        refresh();
      })();</script>` });
  }

  function islandAct(action) {
    if (action === "talk") return toggleConversation();
  }

  // The browser window closing takes ours with it (else "window-all-closed" would never come).
  try { ctx.win?.()?.once?.("closed", () => dispose()); } catch {}
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (conv) { clearTimeout(conv.silence); conv = null; emit("conversation", { on: false, reason: "quit" }); }
    ptt = null;
    closeMic();
    hook.stop();
    if (hotkey) { try { globalShortcut.unregister(hotkey); } catch {} }
    stt.dispose();
    if (vw && !vw.isDestroyed()) vw.destroy();
  }

  return {
    stt, events: voiceEvents, prefs, setPrefs, sttPrefs, setSttPrefs, page, commands, hubControls, agentEvent, islandAct, dispose,
    startConversation, endConversation, toggleConversation, say, hook,
    routeUtterance, setRouter: (fn) => { router = typeof fn === "function" ? fn : defaultRoute; }, get defaultRoute() { return defaultRoute; },
    get conversation() { return conv ? { mode: conv.mode, phase: conv.phase } : null; }, get listening() { return !!mic; },
    /** For Show me / Watch-along: the shared speech-to-text, or null when none is available. */
    transcribeWav: async (wav, o) => (await stt.transcribe(wav, o)).text,
    canTranscribe: () => !!stt.available(),
  };
}

const join = (frames) => { const n = frames.reduce((a, f) => a + f.length, 0), out = new Float32Array(n); let o = 0; for (const f of frames) { out.set(f, o); o += f.length; } return out; };

/** Text as it should be said: no markdown, no raw links, not too long. */
export function speakable(text) {
  let s = String(text ?? "")
    .replace(/```[\s\S]*?```/g, " (code in the sidebar) ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ").trim();
  if (s.length > 1200) { const cut = s.lastIndexOf(". ", 1100); s = `${s.slice(0, cut > 400 ? cut + 1 : 1100)} The rest is in the sidebar.`; }
  return s;
}
