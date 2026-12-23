// Talk to the ghost: a compact glass chat beside the ghost buddy (ui/ghost-chat.*).
//
//   opening    a click on the ghost (electron/ghost-buddy.js act "chat"; the quick menu moved to right-click
//              and the chat's "⋯"), Ctrl+K "Talk to the ghost", or a spoken request: electron/voice-input.js
//              routes push-to-talk and conversation utterances here (its ctx.ghostChat → ask(text)), and a
//              leading "hey ghost" is dropped.
//   the panel  its own small window next to the ghost (never over it): right of it, or left near the edge;
//              it follows the ghost when it's dragged, and Esc or a click back in the browser collapses it.
//              The last few messages as bubbles, a one-line input (with "/" commands: electron/slash.js,
//              ui/gp-slash.js) and a mic (the voice module's conversation mode).
//   the talk   the SAME conversation as the sidebar: requests go through runTask like the sidebar's, and the
//              panel shows what the sidebar shows (main.js send("agent:event") → seen()). The sidebar is the
//              full history ("Open in sidebar"). Approval and question cards render here too and answer
//              through main.js resolvePending (the same as the sidebar's cards: no permission logic here).
//   acting     think while it works, nod when it answers, wave when it needs an OK, point when the answer
//              is about something on screen; replies are spoken with gpVoice (a toggle), the ghost's mouth
//              and glow following (electron/voice-events.js speaking-start/-stop).
//   Show me    "show me…", "explain this…", "where is…", "/show", "/explain": Show me answers, presented by the
//              ghost: it flies to what it points at, the card sits beside it (showme.setCardAnchor,
//              screen overlay cardAnchor), annotations draw on the page; on the whole screen when the browser
//              isn't in front. Alt+S is unchanged.
//
// INTEGRATION (main.js): ghostChat = setupGhostChat({ win, root, settings, saveSettings, look, tabs, buddy: () => ghostBuddy,
//   showme, runAgent(text, { hint }), post(event) (agentEvent: recorded + shown in the sidebar), answer(id, value),
//   running(), openSidebar(), voiceInput: () => voiceInput, slash: () => slash });
//   send("agent:event", e) → ghostChat.seen(e); the buddy's actions.chat → ghostChat.toggle().
// Tests: test/e2e-ghost-chat.js reads the panel's window.__ghostChat (messages, what it spoke).

import { BrowserWindow, ipcMain, session as electronSession } from "electron";
import { InAppLayer } from "./in-app-layer.js";
import { keepKeys, passThrough } from "./lazy-view.js";
import path from "node:path";
import { GHOST_SIZES, ghostOptions } from "./ghost-buddy-settings.js";
import { MODES } from "./voice-input.js"; // the conversation presets' hints, for spoken requests

const PARTITION = "gp-ghost-chat"; // in memory, no network
const EDGE = { top: 6, side: 16, bottom: 20 }; // around the panel in its layer, for the shadow and the drop beside it (ui/ghost-chat.css)
const W = 332 + EDGE.side * 2;
const CLOSING = 190; // ms the panel needs to go (ui/overlay-glass.css)
const KEEP = 40, SHOW = 10;
const SHOW_RE = /^(?:(?:hey|ok|okay)\s+ghost[\s,.!:-]*)?(?:show\s+me|explain|where(?:'s|\s+is|\s+are|\s+do\s+i)|point\s+(?:to|at|out)|highlight|which\s+(?:button|link|one|part)|what(?:'s|\s+is|\s+are|\s+does)\s+(?:this|that|these|those|here))\b/i;
const HEY_RE = /^(?:hey|hi|hello|ok|okay|yo)[\s,]+ghost\b[\s,.!:-]*/i;
const SCREEN_RE = /\b(here|this (?:button|link|box|field|tab|part|bit|one)|on (?:the|your) (?:screen|page)|(?:top|bottom|left|right)(?:[- ](?:left|right))? (?:corner|side|of the page)|highlighted|i(?:'ve| have) (?:marked|pointed))\b/i;
const plain = (t) => String(t ?? "").replace(/```[\s\S]*?```/g, " ").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`#>|~]+/g, "").replace(/\s+/g, " ").trim();

export function setupGhostChat(ctx) {
  const { win, root, settings, saveSettings, look, tabs, showme } = ctx;
  const buddy = () => ctx.buddy?.() ?? null;
  const ses = electronSession.fromPartition(PARTITION);
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: /^(https?|wss?|ftp):/i.test(d.url) && !/^https:\/\/fonts\.(googleapis|gstatic)\.com\//i.test(d.url) }));
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));

  let pw = null, ready = null, scopeOf = null, H = 260, side = "right", closing = false;
  let open = false, closedAt = 0, follow = null, lastAt = "";
  let msgs = []; // { id, role: "user" | "ghost" | "note" | "approval" | "ask", text, … }
  let seq = 0, step = "", mine = null, presenting = false, lipTimer = null, lastUse = 0;
  const prefs = () => ({ voice: true, ...(settings.ghostChat ?? {}) });
  const setPrefs = (p) => { settings.ghostChat = { ...prefs(), ...p }; saveSettings(); push(); };
  const T = { opened: 0, spoken: [], shows: [], anims: [] }; // for tests
  let voiceEvents = null;
  import("./voice-events.js").then((m) => { voiceEvents = m.voiceEvents ?? null; }).catch(() => {});
  const lip = (on, text = "") => { try { voiceEvents?.emit(on ? "speaking-start" : "speaking-stop", on ? { source: "ghost-chat", text } : { source: "ghost-chat", cancelled: false }); } catch {} };
  const act = (name) => { T.anims.push(name); try { return buddy()?.play?.(name) ?? false; } catch { return false; } };

  // ---------- The window ----------
  const scope = () => ghostOptions(settings).scope;
  function ensure() {
    const sc = scope();
    if (pw && !pw.isDestroyed() && scopeOf === sc) return pw;
    if (pw && !pw.isDestroyed()) pw.destroy();
    scopeOf = sc;
    // A layer inside the browser window, like the buddy it sits beside (electron/in-app-layer.js).
    const w = pw = new InAppLayer(win, { partition: PARTITION, preload: path.join(root, "electron/ghost-chat-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true, backgroundThrottling: false });
    w.webContents.on("will-navigate", (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    ready = new Promise((r) => w.webContents.once("did-finish-load", r));
    w.loadFile(path.join(root, "ui/ghost-chat.html"));
    // Around the panel, and while it goes, the mouse belongs to the ghost and the page.
    passThrough(win, w.view, (x, y) => { const b = w.getBounds(); return open && x >= EDGE.side && x < b.width - EDGE.side && y >= EDGE.top && y < b.height - EDGE.bottom; });
    // A click elsewhere in the browser collapses it (not a click on another app: it waits there).
    w.on("blur", () => setTimeout(() => { if (open && pw === w && !w.isDestroyed() && !w.isFocused() && BrowserWindow.getFocusedWindow() === win) close("blur"); }, 160));
    w.on("closed", () => { if (pw === w) { pw = null; open = false; stopFollow(); } });
    return w;
  }
  const toPanel = (ch, data) => {
    const w = pw;
    if (closing || !w || w.isDestroyed()) return;
    ready.then(() => { try { if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(ch, data); } catch {} }, () => {});
  };
  const fromPanel = (e) => !!pw && !pw.isDestroyed() && e.sender === pw.webContents;

  // ---------- Where it goes: beside the ghost ----------
  function ghostAt() {
    const st = buddy()?.state;
    const s = Math.round((GHOST_SIZES[st?.options?.size] ?? 62) * (st?.gaming ? 0.5 : 1));
    if (st?.pos && st.visible) return { x: st.pos.x, y: st.pos.y, s };
    const cb = win.getContentBounds(); // no ghost on screen: the browser's bottom-right corner
    return { x: cb.x + cb.width - 60, y: cb.y + cb.height - 60, s };
  }
  function place() {
    if (!pw || pw.isDestroyed()) return;
    const g = ghostAt();
    const room = win.getContentBounds(); // a layer inside the browser window (electron/in-app-layer.js)
    const gap = g.s * 0.5 + 16 - EDGE.side; // the panel itself starts 16 px from the ghost
    const fitsR = g.x + gap + W - EDGE.side <= room.x + room.width - 12, fitsL = g.x - gap - W + EDGE.side >= room.x + 12;
    // Keep the side it's on while it fits (no flapping while dragged), else whichever fits / has more room.
    side = side === "right" ? (fitsR || !fitsL ? (fitsR || (room.x + room.width - g.x) >= (g.x - room.x) ? "right" : "left") : "left")
      : (fitsL || !fitsR ? (fitsL || (g.x - room.x) > (room.x + room.width - g.x) ? "left" : "right") : "right");
    const h = Math.min(H, Math.max(120, room.height - 12));
    let x = side === "right" ? g.x + gap : g.x - gap - W;
    x = Math.min(Math.max(x, room.x + 10 - EDGE.side), room.x + room.width - W - 10 + EDGE.side);
    const y = Math.min(Math.max(g.y + g.s * 0.55 - 6 + EDGE.bottom - h, room.y + 6), room.y + room.height - h - 12 + EDGE.bottom); // bottoms line up
    const b = { x: Math.round(x), y: Math.round(y), width: W, height: Math.round(h) };
    const sig = JSON.stringify(b);
    if (sig !== lastAt) { lastAt = sig; pw.setBounds(b); toPanel("gchat:side", side); toPanel("gchat:at", { x: b.x, y: b.y }); } // at: the layer's screen spot (its screenX is the whole window's)
  }
  function startFollow() { stopFollow(); follow = setInterval(() => { if (open) place(); }, 50); }
  function stopFollow() { clearInterval(follow); follow = null; }

  // ---------- Open / close ----------
  function show({ focus = true } = {}) {
    if (closing || !win || win.isDestroyed()) return false;
    const w = ensure();
    open = true; T.opened++;
    lastAt = "";
    place();
    startFollow();
    push();
    ready.then(() => {
      if (!open || w.isDestroyed()) return;
      if (focus) { w.show(); w.focus(); w.webContents.focus(); toPanel("gchat:focus"); } else w.showInactive();
    });
    if (focus) keepKeys(win, w.webContents, [...tabs.tabs.values()].map((t) => t.wc), () => open && pw === w);
    return true;
  }
  function close(why = "") {
    if (!open) return;
    open = false;
    if (why === "blur") closedAt = Date.now();
    stopFollow();
    toPanel("gchat:closing");
    const w = pw;
    if (!w || w.isDestroyed()) return;
    if (look?.()?.reduced) w.hide();
    else setTimeout(() => { if (!open && !w.isDestroyed()) w.hide(); }, CLOSING);
  }
  // A click on the ghost: open, or close if it's open (a blur that just closed it counts as open).
  function toggle() {
    if (open) return close("toggle");
    if (Date.now() - closedAt < 450) return;
    show();
  }

  // ---------- The conversation (what the sidebar shows: main.js send("agent:event")) ----------
  const add = (m) => { const msg = { id: `m${++seq}`, at: Date.now(), ...m }; msgs.push(msg); if (msgs.length > KEEP) msgs = msgs.slice(-KEEP); return msg; };
  const isRunning = () => !!ctx.running?.();
  function state() {
    return { msgs: msgs.slice(-SHOW), running: isRunning() || !!mine, open, step, voice: prefs().voice, side, look: look?.(), mic: !!ctx.voiceInput?.()?.startConversation,
      calling: !!ctx.voiceInput?.()?.conversation, presenting };
  }
  const push = () => { if (pw && !pw.isDestroyed()) toPanel("gchat:state", state()); };

  function seen(e) {
    if (!e?.type) return;
    switch (e.type) {
      case "user": add({ role: "user", text: String(e.text ?? "").trim() }); step = ""; break;
      case "text": {
        const text = String(e.text ?? "").trim();
        if (!text) return;
        add({ role: "ghost", text });
        if (mine) mine.texts.push(text);
        break;
      }
      case "tool_start":
        if (e.name === "ask_user" || e.name === "request_approval") return;
        step = String(e.name ?? "").replace(/_/g, " ");
        if (mine) mine.texts = []; // the answer is what it says after its last step
        if (mine && e.name === "show_visual") mine.showed = true;
        break;
      case "approval": {
        add({ role: "approval", qid: e.id, action: String(e.action ?? ""), details: String(e.details ?? ""), resolved: null, card: e.card ?? null }); // card: the ghost's proposal (ui/gp-build-card.js)
        act("wave");
        if (!open && (mine || Date.now() - lastUse < 10 * 60_000)) show({ focus: false }); // talking to the ghost: the card comes to you
        break;
      }
      case "ask": add({ role: "ask", qid: e.id, question: String(e.question ?? ""), resolved: null }); if (!open && mine) show({ focus: false }); break;
      case "answered": for (const m of msgs) if (m.qid === e.id && m.resolved == null) m.resolved = typeof e.value === "boolean" ? e.value : true; break;
      case "result":
        step = "";
        for (const m of msgs) if (m.qid && m.resolved == null) m.resolved = false;
        if (e.subtype && e.subtype !== "success" && e.subtype !== "stopped" && mine) mine.failed = true;
        break;
      case "error": add({ role: "note", text: String(e.message ?? "Something went wrong."), error: true }); if (mine) mine.failed = true; break;
      case "setup": add({ role: "note", text: "Connect Ghost-Prime to an AI first: it's in the sidebar.", setup: true }); if (mine) mine.setup = true; break;
      default: return;
    }
    push();
  }
  ipcMain.on("agent:send", (_e, text) => { if (typeof text === "string" && text.trim() && settings.chatSource !== "app") add({ role: "user", text: text.trim() }); push(); }); // the sidebar's own messages (its bubble is drawn there)
  ipcMain.on("agent:new", () => { if (!isRunning()) { msgs = []; push(); } });
  ipcMain.on("chats:open", () => { msgs = []; push(); }); // another saved chat in the sidebar: it shows there

  // ---------- Asking ----------
  /** A request from the panel (typed) or a spoken one (voice: the voice module speaks the answer). → the answer text */
  async function submit(text, { voice = false, hint = "" } = {}) {
    let t = String(text ?? "").trim().slice(0, 4000);
    if (!t) return null;
    lastUse = Date.now();
    const sm = t.match(/^\/(show|explain)\b\s*([\s\S]*)$/i);
    if (sm || SHOW_RE.test(t)) {
      const q = !sm ? t.replace(HEY_RE, "").trim() : sm[1].toLowerCase() === "explain" ? `Explain ${sm[2].trim() || "this page"} simply` : sm[2].trim() || "Show me the most important part of this page";
      return present(q, { voice });
    }
    if (isRunning()) {
      if (t.startsWith("/")) { const r = ctx.slash?.()?.fromPrompt(t); if (r === true) return null; }
      add({ role: "note", text: "I'm still working on the last task. Ask me again when it's done, or follow it in the sidebar." });
      push();
      return voice ? "I'm still working on the last task. Ask me again when it's done." : null;
    }
    const m = mine = { texts: [], voice, failed: false, showed: false };
    act("think");
    presenting = true; // the agent's show_visual during this run is presented by the ghost too
    push();
    try { await ctx.runAgent(t, { hint }); }
    catch (err) { seen({ type: "error", message: err?.message ?? String(err) }); }
    finally { if (mine === m) mine = null; presenting = false; }
    const answer = m.texts.join("\n\n").trim();
    if (answer && !m.failed) {
      act("nod");
      if (!m.showed && SCREEN_RE.test(answer)) setTimeout(() => act("point"), 1300);
      if (!voice && prefs().voice) speak(answer);
    }
    push();
    if (answer) return answer;
    if (m.setup) return "Connect Ghost-Prime to an AI first: open Memory and account in the app menu.";
    return m.failed ? "Sorry, that didn't work." : voice ? "Done." : null;
  }
  function speak(text) {
    const t = plain(text).slice(0, 1200);
    if (!t) return;
    T.spoken.push(t);
    toPanel("gchat:speak", { text: t });
  }

  /** "show me…": Show me's answer, presented by the ghost (it points; the card goes beside it). */
  async function present(q, { voice = false, quiet = false } = {}) { // quiet: the request is already in the sidebar ("/show …" typed there)
    if (!quiet) ctx.post?.({ type: "user", text: q }); // into the conversation (and the sidebar)
    lastUse = Date.now();
    const inPage = win.isVisible() && !win.isMinimized() && /^(https?|file):/i.test(tabs.active?.wc?.getURL?.() ?? "") && (scope() !== "screen" || win.isFocused() || pw?.isFocused?.());
    const so = showme?.screen;
    close("present"); // out of the way: the ghost and its card take over
    act("think");
    presenting = true;
    T.shows.push({ q, inPage });
    let r;
    try {
      if (inPage || !so) r = await showme.askFrom(q);
      else {
        await new Promise((res) => setTimeout(res, CLOSING + 120)); // the panel is gone before the screen is captured
        if (!so.isOpen) await so.toggle();
        await so.ask(q);
        r = { speech: "" };
      }
    } catch (err) { r = { error: err?.message ?? String(err) }; }
    finally { presenting = false; }
    if (r?.error) { ctx.post?.({ type: "error", message: r.error }); act("oops"); return voice ? `Sorry: ${r.error}` : null; }
    const speech = String(r?.speech ?? "").trim();
    if (speech) ctx.post?.({ type: "text", text: speech });
    act("nod");
    // Show me's card speaks it (unless muted); the ghost's mouth and glow go along for about as long.
    if (speech && !settings.showMeMuted) { clearTimeout(lipTimer); lip(true, speech); lipTimer = setTimeout(() => lip(false), Math.min(30_000, 1200 + speech.split(/\s+/).length * 330)); }
    return voice ? null : speech; // a spoken request: the card already says it
  }

  // The cards go beside the ghost while it presents: on the side away from what it points at.
  // area: where cards can go (screen DIP). ui/showme.js placeNear puts a card right of the rect, else left of it.
  const CARD_W = 420;
  function anchorRect(dest, area) {
    const g = dest ?? ghostAt();
    const s = g.s ?? ghostAt().s;
    const r = { x: g.x - s / 2, y: g.y - s / 2, w: s, h: s };
    if (!dest?.left) return r; // it points from the right (or isn't pointing): the card on its right
    // It points from the target's left: the card on the ghost's left if there's room, else just under the ghost (never over the target).
    if (!area || g.x - s / 2 - area.x >= CARD_W + 40) return { ...r, w: 100000 };
    return { x: g.x - s / 2 - 30, y: g.y + s / 2 + 18, w: 0, h: 0 };
  }
  const tabArea = () => { const cb = win.getContentBounds(), tb = tabs.active?.view?.getBounds?.() ?? { x: 0, y: 0, width: cb.width, height: cb.height }; return { x: cb.x + tb.x, y: cb.y + tb.y, width: tb.width, height: tb.height }; };
  showme?.setCardAnchor?.(() => {
    if (!presenting) return null;
    const t = buddy()?.target;
    return anchorRect(t ? { ...t, s: ghostAt().s } : null, tabArea());
  });
  const so = showme?.screen;
  if (so) so.cardAnchor = ({ marks, origin = { x: 0, y: 0 } } = {}) => {
    if (!presenting) return null;
    const m = marks?.[0], b = buddy();
    if (!m || !b?.aim) return anchorRect(null);
    const rect = { x: origin.x + m.x, y: origin.y + m.y, w: m.w || 0, h: m.h || 0 };
    const { to, left, s } = b.aim(rect);
    return anchorRect({ ...to, left, s }, win.getContentBounds());
  };

  /** electron/voice-input.js: where push-to-talk and conversation utterances go. → the answer to speak */
  async function ask(text, o = {}) {
    const t = String(text ?? "").trim();
    const rest = t.replace(HEY_RE, "").trim();
    if (!open) show({ focus: false });
    if (!rest) { add({ role: "user", text: t }); add({ role: "ghost", text: "Hi! What can I do for you?" }); push(); act("wave"); return "Hi! What can I do for you?"; }
    // The same hints the voice module gives its own runs (electron/voice-input.js askAgent): only the AI sees them.
    const hint = o.source === "conversation" ? (o.first ? MODES[o.mode]?.hint ?? MODES.chat?.hint ?? "" : "(Voice, reply briefly in speech.)")
      : "(Spoken request by push-to-talk. Do what it asks with your tools if needed, then answer in one to three short spoken sentences: plain words, no markdown or lists.)";
    return submit(rest, { voice: true, hint });
  }

  // ---------- From the panel ----------
  const on = {
    "gchat:ready": (e) => { if (fromPanel(e)) push(); },
    "gchat:send": (e, text) => { if (fromPanel(e) && typeof text === "string") submit(text); },
    "gchat:answer": (e, a) => { if (!fromPanel(e) || !a?.id) return; const m = msgs.find((x) => x.qid === a.id); if (m && m.resolved == null) { ctx.answer?.(a.id, m.role === "approval" ? !!a.value : String(a.value ?? "")); } },
    "gchat:close": (e) => { if (fromPanel(e)) close("esc"); },
    "gchat:sidebar": (e) => { if (!fromPanel(e)) return; close("sidebar"); ctx.openSidebar?.(); },
    "gchat:menu": (e) => { if (!fromPanel(e)) return; close("menu"); buddy()?.openMenu?.(); },
    "gchat:voice": (e, on) => { if (fromPanel(e)) setPrefs({ voice: !!on }); },
    "gchat:mic": (e) => {
      if (!fromPanel(e)) return;
      const vi = ctx.voiceInput?.();
      if (!vi?.startConversation) return;
      try { if (vi.conversation) vi.endConversation?.(); else vi.startConversation("chat"); } catch (err) { seen({ type: "error", message: err?.message ?? String(err) }); }
      setTimeout(push, 300);
    },
    "gchat:speaking": (e, on) => { if (fromPanel(e)) lip(!!on); },
    "gchat:size": (e, h) => { if (!fromPanel(e)) return; const n = Math.round(Number(h)); if (Number.isFinite(n) && n > 60 && Math.abs(n - H) > 1) { H = Math.min(n, 620); lastAt = ""; if (open) place(); } },
  };
  for (const [ch, fn] of Object.entries(on)) ipcMain.on(ch, fn);

  function shutdown() {
    if (closing) return;
    closing = true;
    stopFollow(); clearTimeout(lipTimer);
    for (const [ch, fn] of Object.entries(on)) ipcMain.removeListener(ch, fn);
    if (pw && !pw.isDestroyed()) pw.destroy();
    pw = null;
  }
  win.once("closed", shutdown);
  for (const ev of ["minimize", "hide"]) win.on(ev, () => close("window"));

  const commands = () => [
    { id: "ghost-chat", title: "Talk to the ghost", sub: "A chat beside the ghost buddy · or click the ghost", group: "Agent & tasks", icon: "brain", run: () => setTimeout(() => show(), 80),
      keywords: "ghost chat talk buddy ask speak conversation bubble hey ghost" },
    { id: "ghost-chat-voice", title: prefs().voice ? "Stop the ghost speaking its replies" : "Let the ghost speak its replies", sub: "Ghost chat", group: "Settings & help", icon: "eye",
      run: () => setPrefs({ voice: !prefs().voice }), keywords: "ghost chat voice speak replies mute read aloud" },
  ];

  return {
    seen, toggle, show, close, ask, submit, commands, present,
    get isOpen() { return open; },
    get window() { return pw; },
    get messages() { return msgs.slice(); },
    get test() { return { ...T, open, side, presenting, msgs: msgs.slice(-SHOW), bounds: pw && !pw.isDestroyed() ? pw.getBounds() : null }; },
  };
}
