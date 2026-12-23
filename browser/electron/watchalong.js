import { ipcMain, WebContentsView, BrowserWindow, session as electronSession } from "electron";
import fs from "node:fs";
import path from "node:path";
import { parseJson } from "../src/llm.js";
import { passThrough } from "./lazy-view.js";
import { SYSTEM as SHOWME_SYSTEM } from "./showme-ai.js";
import { GRS_SYSTEM } from "./ghost-render-ai.js"; // Ghost Render answers for "Wait, what?" and auto-explain
import { INFO, CAPTIONS, act as actCode } from "./watchalong-page.js";
import { NOTES_SYSTEM, WRAP_SYSTEM, ASK_NOTE, EXPLAIN_NOTE, notesPrompt, askPrompt, wrapPrompt, readNotes, readWrap, readTerms,
  transcriptText, density, overlap, ankiCsv, toMarkdown, clock, SOURCE_LABEL, GRS_ASK_NOTE, GRS_EXPLAIN_NOTE } from "./watchalong-ai.js";

// Watch-along: Ghost-Prime follows a video while you watch it (YouTube or any HTML5 lecture video).
//
//   transcript  YouTube's own caption tracks (read from the player in the page, no API key), else the
//               video's <track> captions (WebVTT), else the tab's audio transcribed in parts through
//               meeting notes' OpenAI/Gemini path (electron/meetings.js) when there's a key, else
//               notes from frames of the video only.
//   live notes  every ~90 s of video (or sooner on a topic change) a few timestamped notes and key
//               terms; at the end a summary and flashcards. A side card (ui/watchalong.*, beside the
//               video, never on it when there's room) shows them building up; a timestamp seeks.
//   Wait, what? Alt+Q (or the card's button) pauses and asks about the last minute: transcript +
//               a frame of the video, answered through Show me (spoken, with a diagram card), then
//               Continue (or closing Show me) plays on.
//   auto-explain off by default: when the transcript gets dense (formulas, many new terms) it pauses
//               gently and Show me explains, at most once every few minutes.
//   the Library  "Notes: <video title>" (a report: summary, notes, terms, flashcards, transcript),
//               kept up to date as notes come in; the card exports Markdown and an Anki CSV.
//
// deps: { win, tabs, root, media, llmSee, aiReady(), showme, library(), transcribe(wav, previous) | null,
//         canTranscribe(), settings, saveSettings, look(), openInternal, dialog }
// Test knobs: GP_WATCH_NOTE_S (seconds of video per note), GP_WATCH_EXPLAIN_GAP_S, GP_WATCH_CHUNK_S,
// GP_WATCH_EXPORT_DIR (exports go there without a dialog).

const NOTE_S = Math.max(5, Number(process.env.GP_WATCH_NOTE_S) || 90);
const EXPLAIN_GAP_MS = Math.max(10, Number(process.env.GP_WATCH_EXPLAIN_GAP_S) || 240) * 1000;
const CHUNK_S = Math.max(5, Number(process.env.GP_WATCH_CHUNK_S) || 20);
const ASK_BACK_S = 60;
const DENSE = 0.35;
const CARD_W = 320;
const EDGE = { top: 6, side: 10, bottom: 20 }; // around the card in its view, for its shadow (ui/watchalong.css)
const CLOSING = 190; // ms the card needs to go (ui/overlay-glass.css)
const POLL_MS = 1000;
const PARTITION = "gp-watchalong"; // the card's and the audio capture's own in-memory session
const SILENT_RMS = 0.001;

export function setupWatchAlong(deps) {
  const { win, tabs, root, settings, saveSettings } = deps;
  const prefs = () => (settings.watchAlong ??= { autoExplain: false });
  const ses = electronSession.fromPartition(PARTITION);
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: /^(https?|wss?|ftp):/i.test(d.url) && !/^https:\/\/fonts\.(googleapis|gstatic)\.com\//i.test(d.url) }));

  let W = null; // the session: see begin()
  let card = null, cardReady = null;

  // ---------- The side card ----------
  function ensureCard() {
    if (card && !card.webContents.isDestroyed()) return card;
    card = new WebContentsView({ webPreferences: { partition: PARTITION, preload: path.join(root, "electron/watchalong-preload.cjs"), sandbox: true, contextIsolation: true,
      nodeIntegration: false, spellcheck: false, backgroundThrottling: false } });
    card.setBackgroundColor("#00000000");
    card.setVisible(false);
    const wc = card.webContents;
    cardReady = new Promise((r) => wc.once("did-finish-load", r));
    wc.on("will-navigate", (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("before-input-event", (e, input) => keys(e, input));
    wc.loadFile(path.join(root, "ui/watchalong.html"));
    // Around the card (and while it goes) the video and the page keep the mouse.
    passThrough(win, card, (x, y) => { const b = card.getBounds(); return !!W && x >= EDGE.side && x < b.width - EDGE.side && y >= EDGE.top && y < b.height - EDGE.bottom; });
    win.contentView.addChildView(card);
    return card;
  }
  const toCard = (ch, data) => { ensureCard(); const wc = card.webContents; cardReady.then(() => { if (!wc.isDestroyed()) wc.send(ch, data); }); };
  const fromCard = (e) => !!card && !card.webContents.isDestroyed() && e.sender === card.webContents;
  const raise = () => { if (card && W && !win.isDestroyed()) win.contentView.addChildView(card); };

  function place() {
    if (!card || card.webContents.isDestroyed() || win.isDestroyed()) return;
    const t = W && tabs.tabs.get(W.tabId);
    if (!W || !t || tabs.activeId !== W.tabId || W.hidden) { card.setVisible(false); return; }
    const tb = t.view.getBounds();
    const z = W.zoom || 1, v = W.rect && { x: W.rect.x * z, y: W.rect.y * z, w: W.rect.w * z, h: W.rect.h * z };
    const pad = 12, full = Math.min(tb.height - pad * 2, 640);
    const compact = W.compact || (showing() && !W.expanded);
    let x = tb.width - CARD_W - pad, y = pad, h = full, beside = true;
    if (v) {
      const right = tb.width - (v.x + v.w), below = tb.height - (v.y + v.h);
      if (right >= CARD_W + pad * 2) x = Math.max(v.x + v.w + pad, tb.width - CARD_W - pad);
      else if (v.x >= CARD_W + pad * 2) x = pad;
      else if (below >= 200) { y = v.y + v.h + pad; h = tb.height - y - pad; }
      else beside = false; // no room beside it: the card starts folded
    }
    if (compact || (!beside && !W.expanded)) { h = 96; if (showing()) { x = pad; y = tb.height - h - pad; } }
    card.setBounds({ x: tb.x + Math.round(x) - EDGE.side, y: tb.y + Math.round(y) - EDGE.top, width: CARD_W + EDGE.side * 2, height: Math.max(96, Math.round(h)) + EDGE.top + EDGE.bottom });
    card.setVisible(true);
    const folded = compact || (!beside && !W.expanded);
    if (folded !== W.folded) { W.folded = folded; push(); }
  }
  const showing = () => !!W?.showmeUp && !!deps.showme?.open;

  /** What the card shows. */
  function view() {
    if (!W) return { phase: "closed" };
    return { phase: W.phase, title: W.title, url: W.url, source: W.source, sourceLabel: SOURCE_LABEL[W.source] ?? "", position: W.pos, duration: W.duration,
      paused: W.paused, notes: W.notes, terms: W.terms, flashcards: W.flashcards, summary: W.summary, autoExplain: !!prefs().autoExplain,
      busy: W.busy, error: W.error, hint: W.hint, saved: !!W.itemId, folded: !!W.folded, answer: W.answer ?? "", look: deps.look?.(), cues: W.cues.length };
  }
  let pushTimer = null;
  function push() {
    pushTimer ??= setTimeout(() => { pushTimer = null; toCard("wa:state", view()); }, 30);
  }

  // ---------- The page ----------
  const run = (wc, code, ms = 8000) => Promise.race([wc.executeJavaScript(code, true), new Promise((_, rej) => setTimeout(() => rej(new Error("The page didn't answer.")), ms))]);
  const info = (wc) => run(wc, INFO, 4000).catch(() => null);
  const act = (a, v) => W && !W.wc.isDestroyed() ? run(W.wc, actCode(a, v), 4000).catch(() => false) : false;

  // A frame of the video (or the tab), for the AI.
  async function frame() {
    if (!W || W.wc.isDestroyed()) return null;
    try {
      const z = W.wc.getZoomFactor?.() || 1, r = W.rect;
      const rect = r ? { x: Math.max(0, Math.round(r.x * z)), y: Math.max(0, Math.round(r.y * z)), width: Math.max(1, Math.round(r.w * z)), height: Math.max(1, Math.round(r.h * z)) } : undefined;
      const img = await W.wc.capturePage(rect);
      if (!img || img.isEmpty()) return null;
      const small = img.getSize().width > 960 ? img.resize({ width: 960, quality: "good" }) : img;
      return { data: small.toJPEG(72).toString("base64"), type: "image/jpeg" };
    } catch { return null; }
  }

  // ---------- Starting and stopping ----------
  /** Alt+W, the palette, the island: starts on the tab that's playing (or the one you're on), or stops. */
  async function toggle(tabId) {
    if (W) {
      if (W.phase === "done" || W.phase === "nomedia" || W.phase === "error") return close();
      return finish();
    }
    return begin(tabId);
  }

  async function begin(tabId) {
    let t = tabId ? tabs.tabs.get(tabId) : null;
    if (!t) {
      const act0 = tabs.active, m = deps.media?.current && tabs.tabs.get(deps.media.current);
      const i = act0 && !act0.wc.isDestroyed() ? await info(act0.wc) : null;
      t = i?.has ? act0 : m ?? act0;
    }
    if (!t || t.wc.isDestroyed()) return null;
    if (W) await finish({ quiet: true }).then(() => close());
    const s = W = { id: `w-${Date.now().toString(36)}`, tabId: t.id, wc: t.wc, title: t.title || "Video", url: t.wc.getURL(), source: "none", cues: [], notes: [], terms: [],
      flashcards: [], summary: "", pos: 0, duration: 0, paused: true, covered: 0, phase: "starting", busy: false, error: null, hint: "", itemId: null, rect: null,
      zoom: t.wc.getZoomFactor?.() || 1, lastExplain: 0, started: Date.now(), timeMap: [], queue: Promise.resolve() };
    if (tabs.activeId !== t.id) tabs.activate(t.id);
    ensureCard();
    raise();
    push();
    place();
    if (!deps.aiReady()) return fail("Connect Ghost-Prime to an AI first (Memory & account in the app menu).", "error");
    const i = await info(t.wc);
    if (W !== s) return null;
    if (!i?.has) return fail("There's no video playing in this tab. Start one, then press Alt+W.", "nomedia");
    Object.assign(s, { title: i.title || s.title, url: i.url, pos: i.position, duration: i.duration, paused: i.paused, rect: i.rect });
    s.onNav = (d) => { if (d?.isMainFrame && !d.isSameDocument && W === s) finish({ quiet: true }).then(() => { if (W === s) close(); }); };
    s.onInPage = (_e, url, isMain) => { if (isMain && W === s && videoId(url) !== videoId(s.url)) finish({ quiet: true }).then(() => { if (W === s) close(); }); };
    s.onGone = () => { if (W === s) { finish({ quiet: true }); close(); } };
    t.wc.on("did-start-navigation", s.onNav);
    t.wc.on("did-navigate-in-page", s.onInPage);
    t.wc.once("destroyed", s.onGone);
    s.poll = setInterval(() => tick(s), POLL_MS);
    // The transcript: captions, else the audio, else frames only.
    s.hint = "Looking for captions…";
    push();
    const caps = await run(t.wc, CAPTIONS, 20000).catch(() => null);
    if (W !== s) return null;
    if (caps?.source && Array.isArray(caps.cues) && caps.cues.length) {
      s.source = caps.source;
      s.cues = caps.cues.slice(0, 20000).map((c) => ({ t: Math.max(0, Number(c.t) || 0), d: Math.max(0, Number(c.d) || 0), text: String(c.text ?? "").slice(0, 2000) })).filter((c) => c.text);
      s.hint = "";
    } else if (deps.canTranscribe?.() && deps.transcribe) {
      s.source = "audio";
      s.hint = "No captions: listening to the tab's audio (sent to be transcribed in parts).";
      startCapture(s).catch((err) => { if (W === s) { s.source = "frames"; s.hint = `Couldn't listen to the tab (${err.message}): notes from the video frames only.`; push(); } });
    } else {
      s.source = "frames";
      s.hint = "No captions, and no OpenAI or Gemini key to transcribe the audio: notes from the video frames only.";
    }
    s.phase = "watching";
    s.covered = Math.max(0, Math.min(s.pos, s.pos - 2)); // notes start from where you are
    if (s.covered < NOTE_S) s.covered = 0;
    push();
    return s.id;
  }
  const videoId = (u) => { try { const x = new URL(u); return x.searchParams.get("v") ?? x.pathname; } catch { return u; } };

  function fail(message, phase = "error") {
    if (!W) return null;
    W.phase = phase;
    W.error = String(message ?? "Something went wrong.").slice(0, 300);
    push();
    place();
    const s = W;
    clearTimeout(s.errTimer);
    s.errTimer = setTimeout(() => { if (W === s && W.phase === phase) close(); }, 6000);
    return null;
  }

  /** Hides the card and forgets the session (what was taken stays in the Library). */
  function close() {
    const s = W;
    if (!s) return;
    W = null;
    clearInterval(s.poll);
    clearTimeout(s.errTimer);
    s.ac?.abort();
    stopCapture(s);
    if (!s.wc.isDestroyed()) {
      s.wc.removeListener("did-start-navigation", s.onNav ?? (() => {}));
      s.wc.removeListener("did-navigate-in-page", s.onInPage ?? (() => {}));
      s.wc.removeListener("destroyed", s.onGone ?? (() => {}));
    }
    if (card && !card.webContents.isDestroyed()) {
      card.webContents.send("wa:state", { phase: "closed" });
      setTimeout(() => { if (!W && !win.isDestroyed() && !card.webContents.isDestroyed()) card.setVisible(false); }, CLOSING);
    }
  }

  // ---------- Following the video ----------
  async function tick(s) {
    if (W !== s || s.wc.isDestroyed()) return;
    const i = await info(s.wc);
    if (W !== s || !i) return;
    const moved = Math.abs(i.position - s.pos) >= 1 || i.paused !== s.paused;
    Object.assign(s, { pos: i.position, duration: i.duration || s.duration, paused: i.paused, rect: i.rect, zoom: s.wc.getZoomFactor?.() || 1 });
    if (i.title && i.title !== s.title && s.phase !== "done") { s.title = i.title; push(); }
    if (s.capture) { s.timeMap.push({ at: Date.now(), pos: i.position, paused: i.paused }); if (s.timeMap.length > 4000) s.timeMap.splice(0, 1000); }
    place();
    if (moved) toCard("wa:pos", { position: s.pos, duration: s.duration, paused: s.paused });
    // Show me's answer closed: play on.
    if (s.phase === "waiting" && s.showmeUp && !deps.showme?.open) { s.showmeUp = false; resume(); return; }
    if (s.phase === "watching" && i.ended) { finish(); return; }
    if (s.phase === "watching" && !s.busy) maybeNote(s);
  }

  // Notes every NOTE_S seconds of video, or sooner when the topic changes.
  function maybeNote(s) {
    const live = s.source === "audio" ? Math.min(s.pos, s.cues.reduce((m, c) => Math.max(m, c.t + c.d), 0)) : s.pos;
    if (s.pos + 2 < s.covered) return; // rewound: wait until it's past what's noted
    if (live - s.covered > NOTE_S * 3) s.covered = Math.max(0, live - NOTE_S); // jumped ahead
    const len = live - s.covered;
    if (len >= NOTE_S) return takeNote(s, s.covered, live);
    if (len >= Math.max(20, NOTE_S / 2) && s.cues.length) {
      const prev = transcriptText(s.cues, Math.max(0, s.covered - NOTE_S), s.covered, 4000), now = transcriptText(s.cues, live - 20, live, 2000);
      if (prev && now && overlap(prev, now) < 0.08) return takeNote(s, s.covered, live, "topic");
    }
  }

  async function takeNote(s, from, to) {
    s.busy = true;
    push();
    try {
      const text = transcriptText(s.cues, from, to);
      const image = s.source === "frames" || !text ? await frame() : null;
      if (!text && !image) { s.covered = to; return; }
      const prompt = notesPrompt({ title: s.title, url: s.url, from, to, transcript: text, knownTerms: s.terms.map((t) => t.term), frame: !!image });
      const { text: out } = await deps.llmSee({ system: NOTES_SYSTEM, prompt, blindPrompt: notesPrompt({ title: s.title, url: s.url, from, to, transcript: text, knownTerms: s.terms.map((t) => t.term) }),
        image, maxTokens: 1500 });
      if (W !== s) return;
      let r;
      try { r = readNotes(parseJson(out), { from, to }); } catch { r = { notes: String(out ?? "").trim() ? [{ t: from, text: String(out).replace(/\s+/g, " ").trim().slice(0, 400) }] : [], terms: [], topic: "", dense: false }; }
      for (const n of r.notes) s.notes.push({ ...n, topic: r.topic || undefined });
      s.notes.sort((a, b) => a.t - b.t);
      const fresh = addTerms(s, r.terms);
      s.covered = to;
      s.error = null;
      save(s);
      const dense = r.dense || density(text, fresh) >= DENSE;
      if (dense && prefs().autoExplain && s.phase === "watching" && !s.paused && Date.now() - s.lastExplain >= EXPLAIN_GAP_MS) explain(s, from, to);
    } catch (err) {
      if (W === s) { s.error = `Couldn't take notes: ${err.message}`; s.covered = to; }
    } finally {
      if (W === s) { s.busy = false; push(); }
    }
  }
  function addTerms(s, list) {
    let n = 0;
    for (const t of list) {
      const have = s.terms.find((x) => x.term.toLowerCase() === t.term.toLowerCase());
      if (have) { if (!have.def && t.def) have.def = t.def; continue; }
      s.terms.push(t);
      n++;
    }
    return n;
  }

  // ---------- Wait, what? and auto-explain (answered through Show me) ----------
  async function waitWhat(question) {
    const s = W;
    if (!s || !["watching", "waiting"].includes(s.phase)) return;
    if (s.phase === "waiting") return resume();
    question = String(question ?? "").replace(/\s+/g, " ").trim().slice(0, 1000) || "Wait, what? Explain what was just said, more simply.";
    await answer(s, { kind: "ask", question, from: Math.max(0, s.pos - ASK_BACK_S), system: `${SHOWME_SYSTEM}\n\n${ASK_NOTE}` });
  }
  async function explain(s, from, to) {
    s.lastExplain = Date.now();
    await answer(s, { kind: "explain", question: "Explain this part simply, with a diagram.", from, to, system: `${SHOWME_SYSTEM}\n\n${EXPLAIN_NOTE}` });
  }

  async function answer(s, { kind, question, from, to, system }) {
    const wasPlaying = !s.paused;
    await act("pause");
    if (W !== s) return;
    const i = await info(s.wc);
    if (i) Object.assign(s, { pos: i.position, paused: true, rect: i.rect });
    const at = s.pos;
    s.phase = kind === "ask" ? "asking" : "explaining";
    s.resumeAfter = wasPlaying;
    s.answer = "";
    s.error = null;
    push();
    if (tabs.activeId !== s.tabId) tabs.activate(s.tabId);
    const ac = s.ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 90_000);
    try {
      const text = transcriptText(s.cues, from, to ?? at + 1, 6000);
      const image = await frame();
      const base = { title: s.title, url: s.url, at, transcript: text, question, notes: s.notes };
      // Ghost Render (the default): streamed straight into Show me as it's written (electron/showme.js streamVisual).
      let speech = null, visuals = [], streamed = false, legacy = null;
      if (deps.showme?.ghostRender && deps.showme?.streamVisual) {
        s.showmeUp = true;
        const note = kind === "ask" ? GRS_ASK_NOTE : GRS_EXPLAIN_NOTE, tail = "\n\nReply with GRS lines only, scene line first.";
        const g = await deps.showme.streamVisual({ system: `${GRS_SYSTEM}\n\n${note}`, prompt: askPrompt({ ...base, frame: !!image }) + tail, blindPrompt: askPrompt(base) + tail, image, signal: ac.signal, question });
        if (W !== s) return;
        if (g && !g.legacy) { speech = g.speech; streamed = true; } else { s.showmeUp = false; legacy = g?.legacy ?? null; } // legacy: answered in the old format anyway
      }
      if (!streamed) {
        const out = legacy ?? (await deps.llmSee({ system, prompt: askPrompt({ ...base, frame: !!image }), blindPrompt: askPrompt(base), image, maxTokens: 8000, signal: ac.signal })).text;
        if (W !== s) return;
        let a;
        try { a = parseJson(out); } catch { a = { speech: String(out ?? "").replace(/\s+/g, " ").trim().slice(0, 600), visuals: [] }; }
        visuals = (Array.isArray(a?.visuals) ? a.visuals : []).filter((v) => v && (v.kind === "card" || v.kind === "scene"))
          .map((v) => (v.kind === "card" ? { ...v, anchor: "side" } : v)).slice(0, 2);
        speech = String(a?.speech ?? "").trim();
      }
      if (!speech && !visuals.length && !streamed) throw new Error("The AI had nothing to say about that.");
      s.notes.push({ t: at, kind, text: kind === "ask" ? `You asked: ${question.slice(0, 160)} — ${speech.slice(0, 300)}` : `Explained: ${speech.slice(0, 300)}` });
      s.notes.sort((x, y) => x.t - y.t);
      s.answer = speech;
      save(s);
      s.phase = "waiting";
      if (!streamed && deps.showme?.fromAgent) {
        s.showmeUp = true;
        await deps.showme.fromAgent({ speech, mode: "replace", visuals });
      }
      push();
      place();
    } catch (err) {
      if (W !== s) return;
      s.phase = "waiting";
      s.error = ac.signal.aborted ? "That took too long. Continue, or try again." : `Couldn't answer: ${err.message}`;
      push();
    } finally { clearTimeout(timer); }
  }

  /** Continue: puts Show me away and plays on. */
  async function resume() {
    const s = W;
    if (!s) return;
    s.ac?.abort();
    if (s.showmeUp && deps.showme?.open) deps.showme.dismiss();
    s.showmeUp = false;
    s.answer = "";
    if (["waiting", "asking", "explaining"].includes(s.phase)) s.phase = "watching";
    if (s.resumeAfter !== false) await act("play");
    s.resumeAfter = null;
    push();
    place();
  }

  // ---------- The end: summary, flashcards, the Library ----------
  async function finish({ quiet = false } = {}) {
    const s = W;
    if (!s || s.phase === "done" || s.phase === "wrapping") return;
    if (!["watching", "waiting", "asking", "explaining"].includes(s.phase)) return;
    if (s.showmeUp && deps.showme?.open) deps.showme.dismiss();
    s.showmeUp = false;
    s.phase = "wrapping";
    s.hint = "Writing the summary and flashcards…";
    push();
    stopCapture(s);
    try {
      await waitIdle(s);
      if (s.pos - s.covered >= 8 && (s.cues.length || s.source === "frames")) await takeNote(s, s.covered, s.pos);
      const text = transcriptText(s.cues, 0, Infinity, 24000);
      if (s.notes.length || text) {
        const { text: out } = await deps.llmSee({ system: WRAP_SYSTEM, prompt: wrapPrompt({ title: s.title, url: s.url, notes: s.notes, transcript: text, terms: s.terms }), maxTokens: 4000 });
        const r = readWrap(parseJson(out));
        s.summary = r.summary;
        s.flashcards = r.flashcards;
        addTerms(s, r.terms);
      }
      s.error = null;
    } catch (err) {
      s.error = `Couldn't write the summary: ${err.message}`;
    }
    save(s);
    s.phase = "done";
    s.hint = s.itemId ? "Saved to the Library." : "";
    if (W === s) { push(); place(); }
    if (quiet) return;
  }
  const waitIdle = async (s) => { for (let i = 0; i < 200 && s.busy; i++) await new Promise((r) => setTimeout(r, 100)); };

  function save(s) {
    const lib = deps.library?.();
    if (!lib || (!s.notes.length && !s.cues.length && !s.flashcards.length)) return;
    const content = toMarkdown(s);
    try {
      if (s.itemId && lib.get?.(s.itemId)) lib.update(s.itemId, { content, title: `Notes: ${s.title}` });
      else s.itemId = lib.add({ kind: "report", title: `Notes: ${s.title}`, content, source: { kind: "watchalong", title: s.title, url: s.url }, sites: [s.url],
        tags: ["watch-along", "notes", "flashcards"] }).id;
    } catch (err) { console.warn("[watchalong] library:", err?.message ?? err); }
  }

  async function exportAs(fmt) {
    const s = W;
    if (!s) return { error: "Nothing to export." };
    const base = `Notes ${s.title}`.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Notes";
    const [name, data] = fmt === "anki" ? [`${base} (Anki).csv`, ankiCsv(s.flashcards, s.title)] : [`${base}.md`, toMarkdown(s, { withTitle: true })];
    if (fmt === "anki" && !s.flashcards.length) return { error: "No flashcards yet: they're made when you finish." };
    let file;
    if (process.env.GP_WATCH_EXPORT_DIR) file = path.join(process.env.GP_WATCH_EXPORT_DIR, name);
    else {
      const r = await deps.dialog.showSaveDialog(win, { defaultPath: name, filters: fmt === "anki" ? [{ name: "CSV (Anki)", extensions: ["csv"] }] : [{ name: "Markdown", extensions: ["md"] }] });
      if (r.canceled || !r.filePath) return { canceled: true };
      file = r.filePath;
    }
    fs.writeFileSync(file, fmt === "anki" ? `﻿${data}` : data);
    return { ok: true, file };
  }

  // ---------- The tab's audio, when there are no captions (meeting notes' capture page and transcription) ----------
  ses.setDisplayMediaRequestHandler((_req, cb) => {
    const t = W?.capture && tabs.tabs.get(W.tabId);
    if (!t || t.wc.isDestroyed()) return cb({});
    cb({ video: t.wc.mainFrame, audio: t.wc.mainFrame, enableLocalEcho: true });
  }, { useSystemPicker: false });
  const isCapture = (wc) => !!W?.capture && !W.capture.win.isDestroyed() && wc === W.capture.win.webContents;
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(isCapture(wc) && (perm === "media" || perm === "display-capture")));
  ses.setPermissionCheckHandler((wc, perm) => isCapture(wc) && (perm === "media" || perm === "display-capture"));

  async function startCapture(s) {
    const cw = new BrowserWindow({ show: false, width: 320, height: 200, skipTaskbar: true, focusable: false, title: "Ghost-Prime watch-along",
      webPreferences: { partition: PARTITION, preload: path.join(root, "electron/watchalong-capture-preload.cjs"), contextIsolation: true, sandbox: true,
        backgroundThrottling: false, autoplayPolicy: "no-user-gesture-required" } });
    s.capture = { win: cw, t0: 0 };
    win.once("closed", () => { if (!cw.isDestroyed()) cw.destroy(); });
    await cw.loadFile(path.join(root, "ui/meetings-capture.html"), { query: { chunk: String(CHUNK_S) } });
    const r = await cw.webContents.executeJavaScript("window.startCapture()", true);
    if (r?.error) { stopCapture(s); throw new Error(r.error); }
    s.capture.t0 = Date.now();
  }
  function stopCapture(s) {
    const c = s?.capture;
    if (!c) return;
    s.capture = null;
    if (!c.win.isDestroyed()) {
      Promise.race([c.win.webContents.executeJavaScript("window.stopCapture()").catch(() => null), new Promise((r) => setTimeout(r, 2000))])
        .then(() => setTimeout(() => { if (!c.win.isDestroyed()) c.win.destroy(); }, 200));
    }
  }
  // Where the video was when a part of the audio started.
  const posAt = (s, at) => {
    let best = null;
    for (const m of s.timeMap) if (!best || Math.abs(m.at - at) < Math.abs(best.at - at)) best = m;
    return best ? best.pos : s.pos;
  };
  ipcMain.on("watchalong:chunk", (e, d) => {
    const s = W;
    if (!s?.capture || e.sender !== s.capture.win.webContents || !d?.pcm) return;
    const pcm = Buffer.from(d.pcm.buffer ? new Uint8Array(d.pcm.buffer, d.pcm.byteOffset, d.pcm.byteLength) : new Uint8Array(d.pcm));
    if (!pcm.length || (Number(d.rms) || 0) < SILENT_RMS) return; // silence (or paused): nothing to send
    const t = posAt(s, s.capture.t0 + (Number(d.offset) || 0));
    const buf = wav(pcm, Number(d.rate) || 16000);
    s.queue = s.queue.then(async () => {
      if (W !== s) return;
      const previous = s.cues.slice(-6).map((c) => c.text).join(" ");
      try {
        const text = await deps.transcribe(buf, previous);
        if (W !== s || !text) return;
        s.cues.push({ t, d: pcm.length / 2 / (Number(d.rate) || 16000), text });
        s.cues.sort((a, b) => a.t - b.t);
        push();
      } catch (err) { if (W === s) { s.error = `Couldn't transcribe part of the audio: ${err.message}`; push(); } }
    });
  });
  ipcMain.on("watchalong:event", (e, ev) => {
    if (W?.capture && e.sender === W.capture.win.webContents && ev?.kind === "ended") stopCapture(W);
  });

  // ---------- Keys: Alt+W starts / stops, Alt+Q is "Wait, what?" ----------
  function keys(e, input) {
    if (input.type !== "keyDown" || !input.alt || input.control || input.meta || input.shift || input.isAutoRepeat) return;
    const k = String(input.key).toLowerCase();
    if (input.code === "KeyW" || k === "w") { e.preventDefault(); toggle(); }
    else if ((input.code === "KeyQ" || k === "q") && W) { e.preventDefault(); waitWhat(); }
  }
  const hooked = new WeakSet();
  const hook = (wc) => { if (hooked.has(wc)) return; hooked.add(wc); wc.on("before-input-event", (e, input) => keys(e, input)); };
  for (const t of tabs.tabs.values()) hook(t.wc);
  tabs.on("created", (wc) => { hook(wc); if (W) setImmediate(raise); });
  win.webContents.on("before-input-event", (e, input) => keys(e, input));
  tabs.on("change", () => place());
  win.on("resize", () => place());

  // ---------- The card's messages ----------
  ipcMain.on("wa:seek", async (e, t) => {
    if (!fromCard(e) || !W || !Number.isFinite(Number(t))) return;
    const s = W;
    if (["asking", "explaining", "waiting"].includes(s.phase)) { s.resumeAfter = false; await resume(); }
    await act("seekto", Math.max(0, Number(t)));
    if (W === s) { s.pos = Number(t); toCard("wa:pos", { position: s.pos, duration: s.duration, paused: s.paused }); }
  });
  ipcMain.on("wa:wait", (e, q) => { if (fromCard(e)) waitWhat(q); });
  ipcMain.on("wa:continue", (e) => { if (fromCard(e)) resume(); });
  ipcMain.on("wa:auto", (e, on) => { if (fromCard(e)) { prefs().autoExplain = !!on; saveSettings(); push(); } });
  ipcMain.on("wa:finish", (e) => { if (fromCard(e)) finish(); });
  ipcMain.on("wa:close", (e) => { if (!fromCard(e) || !W) return; if (["done", "nomedia", "error"].includes(W.phase)) close(); else { const s = W; finish({ quiet: true }).then(() => { if (W === s) close(); }); W.hidden = true; place(); } });
  ipcMain.on("wa:expand", (e, on) => { if (fromCard(e) && W) { W.expanded = !!on; W.compact = false; place(); push(); } });
  ipcMain.on("wa:library", (e) => { if (fromCard(e) && W?.itemId) deps.openInternal("library", `?open=${encodeURIComponent(W.itemId)}`); });
  ipcMain.handle("wa:export", (e, fmt) => (fromCard(e) ? exportAs(fmt === "anki" ? "anki" : "md").catch((err) => ({ error: err.message })) : null));
  ipcMain.on("wa:ready", (e) => { if (fromCard(e)) push(); });

  // "Open source" on a Library item: the video again (at the start).
  const lib = deps.library?.();
  if (lib?.openers) lib.openers.watchalong = (src) => { if (src?.url) tabs.create(src.url); };

  // ---------- Entry points ----------
  const commands = () => [
    W && !["done", "nomedia", "error"].includes(W.phase)
      ? { id: "watchalong-stop", title: "Stop watch-along", sub: "Summary and flashcards, saved to the Library", keys: "Alt+W", group: "Media & island", icon: "note", run: () => finish(), keywords: "watch along video lecture notes stop finish flashcards" }
      : { id: "watchalong", title: "Watch along", sub: "Live notes, flashcards and “Wait, what?” for the video that's playing", keys: "Alt+W", group: "Media & island", icon: "note", run: () => setTimeout(() => toggle(), 80),
        keywords: "watch along video youtube lecture notes transcript captions flashcards study learn explain" },
    ...(W && ["watching", "waiting"].includes(W.phase) ? [{ id: "watchalong-wait", title: "Wait, what?", sub: "Pause and explain the last minute", keys: "Alt+Q", group: "Media & island", icon: "eye", run: () => setTimeout(() => waitWhat(), 80), keywords: "wait what explain pause video confused" }] : []),
    { id: "watchalong-auto", title: prefs().autoExplain ? "Turn off watch-along auto-explain" : "Turn on watch-along auto-explain", sub: "Pauses for a diagram when a video gets dense", group: "Media & island", icon: "eye",
      run: () => { prefs().autoExplain = !prefs().autoExplain; saveSettings(); push(); }, keywords: "watch along auto explain dense pause diagram" },
  ];
  /** The island's buttons (ui/watchalong-island.js): "watch-along" toggles, "watch-wait" asks. */
  function islandAct(action) {
    if (action === "watch-along") return toggle();
    if (action === "watch-wait") return waitWhat();
  }

  return { toggle, start: begin, finish, close, waitWhat, resume, commands, islandAct, exportAs,
    get active() { return !!W; }, get state() { return W ? view() : null; }, get webContents() { return card?.webContents ?? null; } };
}

// 16-bit mono PCM → a WAV file (as in electron/meetings.js).
function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

export { clock };
