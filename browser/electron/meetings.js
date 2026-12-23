import { BrowserWindow, ipcMain, session } from "electron";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { internalKit as K } from "./internal.js";
import { writeJsonAtomic } from "./json-file.js";
import { complete, parseJson } from "../src/llm.js";
import { wrapUntrusted } from "../src/untrusted.js";

/**
 * Meeting notes: when a tab is in a call on Google Meet, Zoom or Teams on the web, the island
 * offers "Take notes". Nothing records until you click it (and, the first time, read a short
 * note about consent). While it listens, a red "Notes on" light shows on the pill and the tab,
 * and Stop is one click away. Ghost-Prime never posts anything in the meeting itself.
 *
 * Capture: a hidden window of our own (ui/meetings-capture.*) asks for getDisplayMedia, and the
 * session's display-media handler answers with the meeting tab's main frame for audio, with
 * local echo on so you still hear the call. The page mixes in your microphone if you ticked it,
 * downsamples to 16 kHz mono and hands over a WAV chunk every GP_MEETING_CHUNK_S seconds (30).
 * Chunks go to <account dir>/meetings/<id>/, are transcribed one by one with OpenAI
 * (gpt-4o-transcribe) or Gemini, whichever has a key, and are deleted once transcribed unless
 * "Keep audio" is on. When the call ends: a summary, decisions and action items on
 * ghost://meetings/<id>.
 *
 * Tests: GP_MEETING_HOSTS (comma-separated hosts treated as meetings), GP_OPENAI_BASE /
 * GP_OPENAI_KEY (and the Gemini ones) point transcription at a fake server.
 *
 * ctx: { app, tabs, store, settings, saveSettings, providers, llm, aiReady(), dir, root, openInternal,
 *        refreshIsland, hidePanel, send, micAllowed(url), startTask({ prompt, title }), ask(text), dialog, clipboard, win() }
 */
const CHUNK_S = Math.max(2, Number(process.env.GP_MEETING_CHUNK_S) || 30);
const RATE = 16000;
const SILENT_RMS = 0.001; // about -60 dBFS: nothing worth sending
const PARTITION = "gp-meetings"; // the capture window's own in-memory session

const TEST_HOSTS = String(process.env.GP_MEETING_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);

/** Which call app a URL is a meeting in: { app, strict } or null. strict: the URL alone says it's a call. */
export function meetingOf(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname.toLowerCase();
  if (TEST_HOSTS.includes(h)) return { app: h, strict: true };
  if (h === "meet.google.com" && /^\/[a-z]{3,4}-[a-z]{4}-[a-z]{3,4}\b/.test(u.pathname)) return { app: "Google Meet", strict: true };
  if (/(^|\.)zoom\.(us|com)$/.test(h) && /^\/(wc|j|s)\//.test(u.pathname)) return { app: "Zoom", strict: true };
  if (/^teams\.(microsoft\.com|live\.com|cloud\.microsoft)$/.test(h)) return { app: "Microsoft Teams", strict: false };
  return null;
}

const newId = () => `m-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
const clock = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s % 60).padStart(2, "0")}`; };
const minutes = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? "under a minute" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

// 16-bit mono PCM → a WAV file.
function wav(pcm, rate = RATE) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const NOTES_SYSTEM = `You turn a meeting transcript into notes. Reply with JSON only, no prose:
{"title": "a short name for the meeting (max 8 words)", "summary": "what the meeting was about and what came of it, 3-6 sentences",
 "decisions": ["each decision that was made"], "actions": [{"text": "the action item", "owner": "who, if said, else empty", "due": "when, if said, else empty"}]}
Only include decisions and action items that were actually said. Write in the transcript's language.`;

export function setupMeetings(ctx) {
  const { tabs, note = (n) => ctx.send("island:message", n) } = ctx; // note: something for the island's pill (electron/island.js islandNote)
  const root = path.join(ctx.dir, "meetings");
  fs.mkdirSync(root, { recursive: true });
  const prefs = () => (ctx.settings.meetings ??= { keepAudio: false, mic: false, consented: false });
  const meetings = new Map(); // id -> meeting (meeting.json)
  let rec = null; // { m, tabId, win, started, micOn, stopping }
  let offer = null; // { tabId, app, host, title }
  const offered = new Set(); // meeting URLs already popped on the island
  const seenAudible = new Map(); // tab id -> the meeting URL it was audible on
  let lastDone = null; // { id, title, at }
  let queue = Promise.resolve();

  const fileOf = (m, name = "meeting.json") => path.join(root, m.id, name);
  const save = (m) => { if (!meetings.has(m.id)) return; try { writeJsonAtomic(fileOf(m), m, 1); } catch (e) { console.warn("[meetings]", e.message); } };

  // Earlier meetings. One that was still recording or transcribing when the app closed carries on.
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    try {
      const m = JSON.parse(fs.readFileSync(path.join(root, d.name, "meeting.json"), "utf8"));
      meetings.set(m.id, m);
      if (["recording", "transcribing", "summarizing"].includes(m.status)) {
        m.ended ??= m.chunks.at(-1) ? m.started + (m.chunks.at(-1).offset + CHUNK_S) * 1000 : m.started;
        m.status = "transcribing";
        m.interrupted = true;
        for (const c of m.chunks) if (c.state === "pending" && fs.existsSync(fileOf(m, c.file))) enqueue(m, c); else if (c.state === "pending") c.state = "lost";
        setTimeout(() => settle(m), 3000);
      }
    } catch {}
  }

  // ---------- Transcription: OpenAI or Gemini, whichever has a key ----------
  function transcriber() {
    if (ctx.providers.key("openai")) return { id: "openai", label: "OpenAI" };
    if (ctx.providers.key("gemini")) return { id: "gemini", label: "Gemini" };
    return null;
  }

  async function transcribe(buf, previous) {
    const t = transcriber();
    if (!t) throw new Error("Transcription needs an OpenAI or Gemini key.");
    const p = ctx.providers;
    if (t.id === "openai") {
      const form = new FormData();
      form.append("file", new Blob([buf], { type: "audio/wav" }), "chunk.wav");
      form.append("model", prefs().openaiModel || "gpt-4o-transcribe");
      form.append("response_format", "json");
      if (previous) form.append("prompt", previous.slice(-400));
      const r = await fetch(`${p.base("openai").replace(/\/+$/, "")}/audio/transcriptions`, { method: "POST", body: form,
        headers: { authorization: `Bearer ${p.key("openai")}` }, signal: AbortSignal.timeout(120000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error?.message ?? `OpenAI answered ${r.status}`);
      return String(j.text ?? "").trim();
    }
    const model = prefs().geminiModel || "gemini-2.5-flash";
    const r = await fetch(`${p.base("gemini").replace(/\/+$/, "")}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": p.key("gemini") }, signal: AbortSignal.timeout(120000),
      body: JSON.stringify({ contents: [{ role: "user", parts: [
        { text: `Transcribe this meeting audio word for word. Reply with only the transcript, no timestamps or notes. If nobody speaks, reply with nothing.${previous ? `\nIt continues from: "${previous.slice(-300)}"` : ""}` },
        { inline_data: { mime_type: "audio/wav", data: Buffer.from(buf).toString("base64") } }] }] }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j?.error?.message ?? `Gemini answered ${r.status}`);
    return (j.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? "").join("").trim();
  }

  // One chunk at a time, in order (each one's text helps the next).
  function enqueue(m, c) {
    queue = queue.then(async () => {
      if (!meetings.has(m.id) || c.state !== "pending") return;
      const file = fileOf(m, c.file);
      let buf;
      try { buf = fs.readFileSync(file); } catch { c.state = "lost"; return save(m); }
      const previous = m.transcript.map((x) => x.text).join(" ");
      let err;
      for (let i = 0; i < 2; i++) {
        try {
          const text = await transcribe(buf, previous);
          if (text) m.transcript.push({ t: c.offset, text });
          c.state = "done";
          err = null;
          break;
        } catch (e) { err = e; }
      }
      if (err) { c.state = "error"; c.error = err.message; m.error = `Some audio couldn't be transcribed: ${err.message}`; }
      else if (!m.keepAudio) fs.rmSync(file, { force: true });
      save(m);
      ctx.refreshIsland();
    }).then(() => settle(m)).catch((e) => console.warn("[meetings]", e.message));
  }

  // After the call: once every chunk is in, the notes.
  async function settle(m) {
    if (rec?.m === m || m.status !== "transcribing" || m.chunks.some((c) => c.state === "pending")) return;
    m.status = "summarizing";
    save(m);
    ctx.refreshIsland();
    await summarize(m);
    lastDone = { id: m.id, title: m.title, at: Date.now() };
    ctx.refreshIsland();
    note({ id: `meet:${m.id}`, done: true, label: "Meeting notes", sender: "Meeting notes ready", where: "", preview: m.title, icon: "" });
  }

  async function summarize(m) {
    const text = m.transcript.map((x) => `[${clock(x.t)}] ${x.text}`).join("\n");
    if (!text.trim()) {
      Object.assign(m, { status: "done", summary: "", decisions: [], actions: [], note: "Nothing was said that could be transcribed." });
      return save(m);
    }
    try {
      const prompt = `Meeting on ${m.app}, ${new Date(m.started).toLocaleString()}.\n\nTranscript:\n${text.slice(-120000)}`;
      let reply;
      if (ctx.aiReady()) reply = await ctx.llm({ system: NOTES_SYSTEM, prompt, maxTokens: 3000 });
      else {
        const t = transcriber();
        if (!t) throw new Error("No AI is set up for the summary.");
        const rt = ctx.providers.runtime(t.id);
        rt.model ||= t.id === "openai" ? "gpt-4o-mini" : "gemini-2.5-flash";
        reply = await complete({ system: NOTES_SYSTEM, prompt, maxTokens: 3000, provider: rt });
      }
      const j = parseJson(reply);
      const list = (a) => (Array.isArray(a) ? a : []).map((x) => (typeof x === "string" ? x : x?.text ?? "")).map((s) => String(s).trim()).filter(Boolean).slice(0, 40);
      m.summary = String(j.summary ?? "").trim();
      m.decisions = list(j.decisions);
      m.actions = (Array.isArray(j.actions) ? j.actions : []).map((a) => (typeof a === "string" ? { text: a } : a))
        .map((a) => ({ text: String(a?.text ?? "").trim(), owner: String(a?.owner ?? "").trim(), due: String(a?.due ?? "").trim() })).filter((a) => a.text).slice(0, 40);
      if (j.title && !m.renamed) m.title = String(j.title).trim().slice(0, 90);
      m.summaryError = null;
    } catch (e) {
      m.summaryError = e.message;
    }
    m.status = "done";
    save(m);
  }

  // ---------- Capture (ui/meetings-capture.html in a hidden window) ----------
  const ses = session.fromPartition(PARTITION);
  const isCapture = (wc) => !!rec?.win && !rec.win.isDestroyed() && wc === rec.win.webContents;
  // The tab's capture is asked for as "display-capture" (until Electron 45 it was "media" with no types);
  // "media" is the microphone, so audio only.
  ses.setPermissionRequestHandler((wc, permission, cb, d) => cb(isCapture(wc) && (permission === "display-capture" || (permission === "media" && (d.mediaTypes ?? []).every((t) => t === "audio")))));
  ses.setPermissionCheckHandler((wc, permission) => isCapture(wc) && (permission === "media" || permission === "display-capture"));
  // The capture page's getDisplayMedia gets the meeting tab: its audio (still playing for you) and,
  // because Chromium insists on a video track, its picture, which the page stops straight away.
  ses.setDisplayMediaRequestHandler((_req, cb) => {
    const t = rec && tabs.tabs.get(rec.tabId);
    if (!t || t.wc.isDestroyed()) return cb({});
    cb({ video: t.wc.mainFrame, audio: t.wc.mainFrame, enableLocalEcho: true });
  }, { useSystemPicker: false });

  ipcMain.on("meetings:chunk", (e, d) => {
    if (!isCapture(e.sender) || !d?.pcm) return;
    const m = rec.m;
    const pcm = Buffer.from(d.pcm.buffer ? new Uint8Array(d.pcm.buffer, d.pcm.byteOffset, d.pcm.byteLength) : new Uint8Array(d.pcm));
    if (!pcm.length) return;
    const c = { seq: m.chunks.length + 1, offset: Math.max(0, Number(d.offset) || 0) / 1000, file: `chunk-${String(m.chunks.length + 1).padStart(4, "0")}.wav`, state: "pending", rms: Number(d.rms) || 0 };
    m.chunks.push(c);
    if (c.rms < SILENT_RMS) { c.state = "silent"; c.file = null; return save(m); } // nothing to send (and nothing kept)
    fs.writeFileSync(fileOf(m, c.file), wav(pcm, Number(d.rate) || RATE));
    save(m);
    enqueue(m, c);
  });
  ipcMain.on("meetings:event", (e, ev) => {
    if (!isCapture(e.sender)) return;
    if (ev?.kind === "mic") { rec.micOn = !!ev.on; rec.micError = ev.error ?? null; ctx.refreshIsland(); }
    if (ev?.kind === "ended") stop(); // the tab's stream ended (it closed or crashed)
  });

  async function start(tabId, { mic = false, ack = false } = {}) {
    if (rec) return { error: "Already taking notes." };
    const t = tabs.tabs.get(tabId);
    const kind = t && meetingOf(t.wc.getURL());
    if (!kind) return { error: "That tab isn't in a call any more." };
    if (!transcriber()) return { error: "Transcription needs an OpenAI or Gemini key." };
    if (!prefs().consented && !ack) return { error: "consent" };
    if (ack && !prefs().consented) { prefs().consented = true; ctx.saveSettings(); }
    if (prefs().mic !== !!mic) { prefs().mic = !!mic; ctx.saveSettings(); }
    let host = "";
    try { host = new URL(t.wc.getURL()).hostname.replace(/^www\./, ""); } catch {}
    const m = { id: newId(), title: `${kind.app} call`, app: kind.app, host, url: t.wc.getURL(), started: Date.now(), ended: null, status: "recording",
      mic: !!mic, keepAudio: !!prefs().keepAudio, chunks: [], transcript: [], summary: "", decisions: [], actions: [] };
    fs.mkdirSync(path.join(root, m.id), { recursive: true });
    meetings.set(m.id, m);
    save(m);
    const win = new BrowserWindow({ show: false, width: 320, height: 200, skipTaskbar: true, focusable: false, title: "Ghost-Prime meeting notes",
      webPreferences: { partition: PARTITION, preload: path.join(ctx.root, "electron/meetings-capture-preload.cjs"), contextIsolation: true, sandbox: true,
        backgroundThrottling: false, autoplayPolicy: "no-user-gesture-required" } });
    rec = { m, tabId, win, started: m.started, micOn: false, micError: null };
    // A hidden window would keep the app running after the browser window closes.
    ctx.win()?.once("closed", () => { if (!win.isDestroyed()) win.destroy(); });
    tabs.notify();
    ctx.refreshIsland();
    try {
      await win.loadFile(path.join(ctx.root, "ui/meetings-capture.html"), { query: { chunk: String(CHUNK_S), mic: mic ? "1" : "" } });
      const r = await win.webContents.executeJavaScript("window.startCapture()", true);
      if (r?.error) throw new Error(r.error);
    } catch (e) {
      console.warn("[meetings] capture failed:", e.message);
      m.error = `Couldn't listen to the tab: ${e.message}`;
      await stop();
      return { error: m.error };
    }
    return { ok: true, id: m.id };
  }

  async function stop() {
    if (!rec || rec.stopping) return;
    rec.stopping = true;
    const { m, win } = rec;
    // The page hands over what it has left, then the window goes.
    if (!win.isDestroyed()) await Promise.race([win.webContents.executeJavaScript("window.stopCapture()").catch(() => null), new Promise((r) => setTimeout(r, 3000))]);
    await new Promise((r) => setTimeout(r, 150)); // the last chunk's message
    if (!win.isDestroyed()) win.destroy();
    rec = null;
    m.ended = Date.now();
    m.status = "transcribing";
    save(m);
    tabs.notify();
    ctx.refreshIsland();
    queue = queue.then(() => settle(m));
    const w = ctx.win();
    if (w && !w.isDestroyed() && (!m.error || m.chunks.length)) ctx.openInternal(`meetings/${m.id}`);
    return m.id;
  }

  // ---------- Which tab is in a call ----------
  function detect() {
    if (rec) {
      const t = tabs.tabs.get(rec.tabId);
      // The meeting tab closed or went to another site: notes stop there.
      if (!t || t.wc.isDestroyed() || !meetingOf(t.wc.getURL())) stop();
    }
    let found = null;
    for (const t of tabs.tabs.values()) {
      if (t.wc.isDestroyed()) continue;
      const url = t.wc.getURL(), kind = meetingOf(url);
      if (!kind) { seenAudible.delete(t.id); continue; }
      if (t.wc.isCurrentlyAudible()) seenAudible.set(t.id, url);
      const inCall = seenAudible.get(t.id) === url || (kind.strict && ctx.micAllowed(url));
      if (inCall && (!found || t.id === tabs.activeId)) found = { tabId: t.id, app: kind.app, url, title: t.title };
    }
    const was = offer?.tabId;
    offer = found;
    if (found && !rec && !offered.has(found.url)) {
      offered.add(found.url);
      note({ id: "meet:offer", label: "Meeting", sender: `In a call on ${found.app}`, where: "Meeting notes",
        preview: "Open the island to take notes. Nothing records until you start.", icon: "" });
    }
    if (was !== offer?.tabId) ctx.refreshIsland();
  }
  let detectTimer = null;
  tabs.on("change", () => { detectTimer ??= setTimeout(() => { detectTimer = null; detect(); }, 300); });
  setInterval(detect, 3000).unref?.();
  ctx.app.on("before-quit", () => { if (rec && !rec.win.isDestroyed()) rec.win.destroy(); }); // its meeting carries on at the next start

  // ---------- The island (ui/meetings-island.js) and the tab strip ----------
  function islandState() {
    const done = lastDone && Date.now() - lastDone.at < 30 * 60000 && meetings.has(lastDone.id) ? lastDone : null;
    const working = [...meetings.values()].find((m) => m.status === "transcribing" || m.status === "summarizing");
    if (!offer && !rec && !done && !working) return null;
    const r = rec && { id: rec.m.id, tabId: rec.tabId, app: rec.m.app, host: rec.m.host, started: rec.started, mic: rec.m.mic, micOn: rec.micOn, micError: rec.micError,
      lines: rec.m.transcript.length, last: rec.m.transcript.at(-1)?.text.slice(-140) ?? "", error: rec.m.error ?? null };
    return { offer: offer && !rec ? { tabId: offer.tabId, app: offer.app, title: offer.title } : null, rec: r,
      working: working && !rec ? { id: working.id, title: working.title, status: working.status } : null,
      done: done && !rec ? { id: done.id, title: done.title } : null,
      transcriber: transcriber()?.label ?? null, consented: !!prefs().consented, mic: !!prefs().mic };
  }
  const pill = () => (rec ? { app: rec.m.app, since: rec.started } : null);
  const decorate = (t) => (rec?.tabId === t.id ? { notes: true } : {});

  async function act(action, arg) {
    switch (action) {
      case "meet-start": {
        const r = await start(String(arg?.tabId ?? offer?.tabId ?? ""), { mic: !!arg?.mic, ack: !!arg?.ack });
        if (r?.error && r.error !== "consent") note({ id: "meet:err", done: true, label: "Meeting notes", sender: "Couldn't take notes", where: "", preview: r.error, icon: "" });
        return ctx.refreshIsland();
      }
      case "meet-stop": ctx.hidePanel(); return stop();
      case "meet-open": ctx.hidePanel(); return ctx.openInternal(`meetings${arg ? `/${encodeURIComponent(String(arg))}` : ""}`);
      case "meet-tab": ctx.hidePanel(); if (rec && tabs.tabs.has(rec.tabId)) tabs.activate(rec.tabId); return;
      case "meet-keys": ctx.hidePanel(); return ctx.openInternal("memory");
    }
  }

  const commands = () => [
    ...(offer && !rec ? [{ id: "meet-notes", title: "Take meeting notes…", sub: offer.app, group: "Media & island", icon: "full", run: () => { ctx.send("island:toggle-request"); }, keywords: "meeting notes transcribe record call" }] : []),
    ...(rec ? [{ id: "meet-stop", title: "Stop meeting notes", group: "Media & island", icon: "full", run: () => stop(), keywords: "meeting notes transcribe record call" }] : []),
    { id: "meetings", title: "Open meeting notes", group: "Media & island", icon: "full", run: () => ctx.openInternal("meetings"), keywords: "meeting notes transcript summary call zoom meet teams" },
  ];

  // ---------- Markdown ----------
  function markdown(m) {
    const when = new Date(m.started).toLocaleString([], { dateStyle: "full", timeStyle: "short" });
    return [`# ${m.title}`, "", `${m.app} · ${when}${m.ended ? ` · ${minutes(m.ended - m.started)}` : ""}`, "",
      ...(m.summary ? ["## Summary", "", m.summary, ""] : []),
      ...(m.decisions?.length ? ["## Decisions", "", ...m.decisions.map((d) => `- ${d}`), ""] : []),
      ...(m.actions?.length ? ["## Action items", "", ...m.actions.map((a) => `- [ ] ${a.text}${a.owner ? ` (${a.owner})` : ""}${a.due ? `, due ${a.due}` : ""}`), ""] : []),
      "## Transcript", "", ...(m.transcript.length ? m.transcript.map((x) => `**[${clock(x.t)}]** ${x.text}`) : ["(nothing transcribed)"]), ""].join("\n");
  }

  function remove(m) {
    if (rec?.m === m) return false;
    meetings.delete(m.id);
    fs.rmSync(path.join(root, m.id), { recursive: true, force: true }); // audio, transcript and notes
    if (lastDone?.id === m.id) lastDone = null;
    ctx.refreshIsland();
    return true;
  }

  // ---------- ghost://meetings and ghost://meetings/<id> ----------
  function page(url, { action, form }) {
    if (url.host !== "meetings") return null;
    const { back, esc, token: T } = K;
    const id = /^m-[a-z0-9-]+$/.test(action) ? action : url.searchParams.get("id") ?? "";
    const m = meetings.get(id);
    const to = (n, mid = m?.id) => back(`ghost://meetings${mid ? `/${mid}` : ""}${n ? `?n=${encodeURIComponent(n)}` : ""}`);
    if (action === "save" && form) {
      Object.assign(prefs(), { keepAudio: form.has("keepAudio"), mic: form.has("mic") });
      ctx.saveSettings();
      return to("saved", null);
    }
    if (action === "stop") { stop(); return to("", rec?.m.id ?? id); }
    if (m && action === "delete") { remove(m); return to("deleted", null); }
    if (m && action === "delete-audio") {
      for (const c of m.chunks) if (c.file && c.state !== "pending") { fs.rmSync(fileOf(m, c.file), { force: true }); c.file = null; }
      m.keepAudio = false; save(m); return to("audio-gone");
    }
    if (m && action === "retry") {
      for (const c of m.chunks) if (c.state === "error" && c.file && fs.existsSync(fileOf(m, c.file))) { c.state = "pending"; m.status = rec?.m === m ? m.status : "transcribing"; enqueue(m, c); }
      m.error = null; save(m); return to("retrying");
    }
    if (m && action === "resummarize" && m.status === "done") { m.status = "transcribing"; save(m); settle(m); return to(""); }
    if (m && action === "copy") { ctx.clipboard.writeText(markdown(m)); return to("copied"); }
    if (m && action === "export") {
      return ctx.dialog.showSaveDialog(ctx.win(), { title: "Export meeting notes", defaultPath: `${m.title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Meeting notes"}.md`, filters: [{ name: "Markdown", extensions: ["md"] }] })
        .then((r) => { if (r.canceled || !r.filePath) return to(""); fs.writeFileSync(r.filePath, markdown(m)); return to("exported"); });
    }
    if (m && (action === "task" || action === "followup")) {
      const a = m.actions?.[Number(url.searchParams.get("i"))];
      if (!a) return to("");
      const item = `${a.text}${a.owner ? ` (owner: ${a.owner})` : ""}${a.due ? ` (due: ${a.due})` : ""}`;
      if (action === "task") {
        ctx.startTask({ title: a.text.slice(0, 80), prompt: `An action item from my meeting of ${new Date(m.started).toLocaleDateString()}, in the words of the people who were in it:\n${wrapUntrusted("the meeting", `${m.title}: ${item}`)}\n\nGet it ready for me: look things up, draft what's needed. Ask me before sending, posting, buying or changing anything.` });
        return to("task");
      }
      ctx.ask(`Schedule a follow-up for this action item from my meeting "${m.title}": ${item}. `);
      return to("followup");
    }
    if (action && !m && /^m-/.test(action)) return to("gone", null);
    return K.html(m ? meetingPage(m, url.searchParams.get("n") ?? "", url.searchParams.get("confirm") === "1") : indexPage(url.searchParams.get("n") ?? ""));

    function meetingPage(m, n, confirm) {
      const a = (act, label, cls = "gp-btn-glass", q = "") => `<a class="gp-btn ${cls} sm" href="ghost://meetings/${act}?t=${T}&id=${encodeURIComponent(m.id)}${q}">${label}</a>`;
      const live = rec?.m === m;
      const when = new Date(m.started).toLocaleString([], { weekday: "long", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
      const dur = live ? `${minutes(Date.now() - m.started)} so far` : m.ended ? minutes(m.ended - m.started) : "";
      const notice = { copied: "Copied as Markdown.", exported: "Exported.", task: "Started as a background task. It's in the Tasks drawer, and it asks before doing anything that can't be undone.",
        followup: "Ghost-Prime's sidebar has the follow-up ready: finish the sentence and send it.", "audio-gone": "The audio is deleted.", retrying: "Trying those parts again." }[n] ?? "";
      const status = live ? `<div class="confirm notes-live" role="status"><p><b class="rec">●</b> <b>Notes on.</b> Listening to this call${m.mic ? " and your microphone" : ""}. The transcript fills in about every ${CHUNK_S} seconds. Tell participants you're taking notes.</p>
          <a class="gp-btn gp-btn-primary sm" href="ghost://meetings/stop?t=${T}&id=${encodeURIComponent(m.id)}">Stop notes</a></div>`
        : m.status === "transcribing" ? `<div class="confirm" role="status"><p>Transcribing the last of the call…</p></div>`
        : m.status === "summarizing" ? `<div class="confirm" role="status"><p>Writing the summary…</p></div>` : "";
      const refresh = live || m.status === "transcribing" || m.status === "summarizing" ? `<meta http-equiv="refresh" content="${live ? 5 : 2}">` : "";
      const errs = m.chunks.filter((c) => c.state === "error").length;
      const audio = m.chunks.filter((c) => c.file && c.state !== "pending").length;
      const summary = m.status === "done" ? (m.summary ? `<div class="card danger-zone"><h2>Summary</h2><p class="prose">${esc(m.summary)}</p></div>`
          : `<div class="card danger-zone"><h2>Summary</h2><p>${esc(m.note || (m.summaryError ? `The summary couldn't be written: ${m.summaryError}` : "No summary."))}</p>${m.summaryError ? `<div class="btns">${a("resummarize", "Try again")}</div>` : ""}</div>`) : "";
      const decisions = m.decisions?.length ? `<div class="card danger-zone"><h2>Decisions</h2><ul>${m.decisions.map((d) => `<li>${esc(d)}</li>`).join("")}</ul></div>` : "";
      const actions = m.actions?.length ? `<div class="card"><p class="day">Action items</p>${m.actions.map((x, i) => `<div class="row act"><span class="fav">☐</span>
          <div class="main"><b>${esc(x.text)}</b>${x.owner || x.due ? `<small>${esc([x.owner, x.due && `due ${x.due}`].filter(Boolean).join(" · "))}</small>` : ""}</div>
          <div class="actions">${a("task", "Add to tasks", "gp-btn-glass", `&i=${i}`)}${a("followup", "Schedule follow-up", "gp-btn-glass", `&i=${i}`)}</div></div>`).join("")}</div>` : "";
      const lines = m.transcript.map((x) => `<div class="line"><time>${clock(x.t)}</time><p>${esc(x.text)}</p></div>`).join("");
      const transcript = `<div class="card"><p class="day">Transcript</p>${lines || K.emptyState(live ? "Listening…" : "Nothing was transcribed.", live ? "The first lines show up within a minute." : "")}</div>`;
      const confirmBox = confirm ? `<div class="confirm" role="alert"><p>Delete this meeting? Its transcript, notes and any audio are removed from this PC.</p>${a("delete", "Delete", "gp-btn-primary")}<a class="gp-btn gp-btn-glass sm" href="ghost://meetings/${m.id}">Cancel</a></div>` : "";
      const tools = `<div class="bar">${a("export", "Export Markdown")}${a("copy", "Copy as Markdown")}${errs ? a("retry", `Retry ${errs} part${errs === 1 ? "" : "s"}`) : ""}
        ${audio ? a("delete-audio", `Delete audio (${audio} part${audio === 1 ? "" : "s"})`) : ""}${live ? "" : `<a class="gp-btn gp-btn-ghost sm" href="ghost://meetings/${m.id}?confirm=1">Delete</a>`}
        <a class="gp-btn gp-btn-ghost sm" href="ghost://meetings">All meetings</a></div>`;
      return K.page({ title: "Meetings", theme: ctx.store?.theme, style: STYLE, body: `${refresh}<h1>${esc(m.title)}<span>.</span></h1>
        <p class="lede">${esc(m.app)} · ${esc(when)}${dur ? ` · ${esc(dur)}` : ""}${m.interrupted ? " · the app closed during the call, so the end may be missing" : ""}</p>
        ${notice ? `<div class="confirm" role="status"><p>${esc(notice)}</p></div>` : ""}${m.error && !errs ? `<div class="confirm" role="alert"><p>${esc(m.error)}</p></div>` : ""}
        ${status}${confirmBox}${tools}${summary}${decisions}${actions}${transcript}` });
    }

    function indexPage(n) {
      const t = transcriber();
      const notice = { saved: "Saved.", deleted: "Deleted, with its audio and transcript.", gone: "That meeting was deleted." }[n] ?? "";
      const rows = [...meetings.values()].sort((x, y) => y.started - x.started).map((x) => `<div class="row"><span class="fav">${rec?.m === x ? '<b class="rec">●</b>' : "✎"}</span>
        <div class="main"><a href="ghost://meetings/${x.id}">${esc(x.title)}</a><small>${esc(x.app)} · ${esc(new Date(x.started).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }))}${x.ended ? ` · ${esc(minutes(x.ended - x.started))}` : ""}${x.status === "done" ? "" : ` · ${rec?.m === x ? "notes on" : esc(x.status)}`}</small></div></div>`).join("");
      const p = prefs();
      return K.page({ title: "Meetings", theme: ctx.store?.theme, style: STYLE, body: `<h1>Meeting notes<span>.</span></h1>
        <p class="lede">In a call on Google Meet, Zoom or Teams in a tab, open the island and choose <b>Take notes</b>. Ghost-Prime listens to that tab${p.mic ? " and your microphone" : ""}, writes a transcript as it goes, and afterwards a summary, decisions and action items.</p>
        ${notice ? `<div class="confirm" role="status"><p>${esc(notice)}</p></div>` : ""}
        ${t ? "" : `<div class="confirm" role="alert"><p>Transcription needs an OpenAI or Gemini key (Claude can't transcribe audio). Add one under <b>Memory &amp; account</b>.</p><a class="gp-btn gp-btn-primary sm" href="ghost://memory">Add a key</a></div>`}
        <div class="card">${rows || K.emptyState("No meeting notes yet.", "Join a call in a tab and open the island to take notes.")}</div>
        <div class="card danger-zone"><h2>Consent and privacy</h2>
          <p>Recording others may require their consent where you live. Tell participants you're taking notes. Ghost-Prime never starts on its own, posts nothing in the meeting, and shows a red <b>Notes on</b> light on the island and the tab while it listens. Stop anytime.</p>
          <p>Audio is saved in parts on this PC, sent to ${t ? esc(t.label) : "OpenAI or Gemini"} to be transcribed, and ${p.keepAudio ? "kept" : "deleted once transcribed"}. Deleting a meeting removes its audio and transcript.</p>
          <form method="post" action="ghost://meetings/save" class="opts"><input type="hidden" name="t" value="${T}">
            <label><input type="checkbox" name="keepAudio"${p.keepAudio ? " checked" : ""}> Keep the audio after it's transcribed</label>
            <label><input type="checkbox" name="mic"${p.mic ? " checked" : ""}> Include my microphone (asks for permission)</label>
            <div class="btns"><button class="gp-btn gp-btn-primary sm" type="submit">Save</button></div></form></div>` });
    }
  }

  return { islandState, pill, decorate, act, page, commands, meetings, markdown, stop,
    transcribe, canTranscribe: () => !!transcriber() }; // also used by watch-along (electron/watchalong.js)
}

const STYLE = `.line { display: flex; gap: 16px; padding: 9px 14px; border-radius: 16px; transition: background var(--gp-d-2); } .line:hover { background: var(--pg-hover); }
  .line time { flex: none; width: 52px; padding-top: 2px; font: 400 12px/1.5 var(--gp-mono); color: var(--gp-text-3); }
  .line p { margin: 0; font-size: 14px; line-height: 1.6; color: var(--gp-text-1); }
  .prose { font-size: 14px !important; line-height: 1.65; color: var(--gp-text-1) !important; }
  .danger-zone ul { margin: 0; padding-left: 18px; font-size: 14px; line-height: 1.7; }
  .row.act b { font-size: 14px; font-weight: 500; white-space: normal; }
  .rec { color: #ff3b4e; text-shadow: 0 0 8px #ff3b4e; animation: rec-pulse 1.6s ease-in-out infinite; }
  @keyframes rec-pulse { 50% { opacity: .45; } }
  @media (prefers-reduced-motion: reduce) { .rec { animation: none; } }
  .opts { display: flex; flex-direction: column; gap: 14px; font-size: 13.5px; } .opts label { display: flex; gap: 12px; align-items: center; cursor: pointer; } .opts .btns { margin-top: 4px; }`;
