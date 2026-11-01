import { EventEmitter } from "node:events";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { APPS, appOf, parseMessage, classify, prefsOf, titleCount } from "../src/message-filter.js";
import { wrapUntrusted } from "../src/untrusted.js";

// Messages in the island: new Discord, Gmail and Instagram messages from the web apps you keep
// open (in a tab, or better a web panel), shown in the media island, filtered your way, and
// answered from there. Nothing reads your accounts directly: the page's own notifications are
// caught (electron/messages-preload.cjs), and an unread count in a page's title stands in for
// sites that don't notify. Replies are typed into the site's own message box, in that tab.
// Messages are kept in memory only, for this session.
//
// deps: { tabs, panels, ipcMain, session, root, settings, saveSettings, store, llm, runAgent(prompt) }
// Events: "change" (list changed), "new" (a message to show; pop: open the pill)

const KEEP = 60;
const ORIGIN = { discord: "https://discord.com", gmail: "https://mail.google.com", instagram: "https://www.instagram.com" };

// Each site's message box and how to send, run in the page's own world. Returns what happened.
// Exported for the Negotiator's chat hands (electron/negotiator-chat.js).
export const ADAPTERS = {
  // Discord and Instagram: a rich text box; Enter sends.
  discord: { box: ['div[role="textbox"][data-slate-editor="true"]', 'div[role="textbox"][contenteditable="true"]'], send: "enter" },
  instagram: { box: ['div[role="textbox"][contenteditable="true"]', 'textarea[placeholder]'], send: "enter" },
  // Gmail: open the reply first, then Ctrl+Enter sends.
  gmail: { before: ['[role="button"][aria-label="Reply"]', 'span[role="link"][aria-label="Reply"]', '[data-tooltip^="Reply"]'],
    box: ['div[role="textbox"][aria-label*="Message Body"]', 'div[g_editable="true"]', 'div[role="textbox"][contenteditable="true"]'], send: "ctrl-enter" },
};

const FIND = (selectors) => `(() => { for (const s of ${JSON.stringify(selectors)}) { const all = [...document.querySelectorAll(s)].filter((e) => e.offsetParent !== null || e.getClientRects().length);
  if (all.length) return all[all.length - 1]; } return null; })()`;

export class Messages extends EventEmitter {
  items = []; // newest first: { id, app, label, sender, server, channel, kind, subject, title, body, icon, at, read, source: { type, id }, nid }
  #counts = new Map(); // webContents id -> last unread count in its title

  constructor({ tabs, panels, ipcMain, session, root, settings, saveSettings, store, llm, runAgent, testHosts = {} }) {
    super();
    Object.assign(this, { tabs, panels, settings, saveSettings, store, llm, runAgent, testHosts });
    session.registerPreloadScript({ type: "frame", id: "gp-messages", filePath: path.join(root, "electron/messages-preload.cjs") });
    // Which app a page is, if you've turned it on: the preload asks before the page's scripts run.
    ipcMain.on("messages:app", (e) => {
      const src = this.#source(e.sender);
      const app = src && appOf(e.sender.getURL(), testHosts);
      e.returnValue = app && this.prefs.enabled && this.prefs.apps[app] !== false ? app : null;
    });
    ipcMain.on("messages:notify", (e, n) => {
      const src = this.#source(e.sender);
      const app = src && appOf(e.sender.getURL(), testHosts);
      if (app && n?.id) this.#add({ app, source: src, wc: e.sender, nid: n.id, title: n.title, body: n.body, icon: n.icon || this.#favicon(src) });
    });
    // Sites that don't notify (or not without push): a rising unread count in the title.
    const watch = (wc) => wc.on("page-title-updated", (_e, title) => this.#titleChanged(wc, title));
    tabs.on("created", watch);
    for (const t of tabs.tabs.values()) watch(t.wc);
    this.watchPanel = watch;
  }

  get prefs() { return prefsOf(this.settings.messages); }

  setPrefs(patch) {
    this.settings.messages = { ...prefsOf(this.settings.messages), ...patch };
    this.saveSettings();
    this.emit("change");
  }

  /** Discord servers seen so far (for the settings page), with their rule. */
  servers() {
    const p = this.prefs;
    const seen = new Set([...Object.keys(p.discord.servers), ...this.items.filter((m) => m.server).map((m) => m.server)]);
    return [...seen].sort().map((name) => ({ name, rule: p.discord.servers[name] ?? "all" }));
  }

  // A tab or web panel this webContents belongs to: { type: "tab" | "panel", id }.
  #source(wc) {
    for (const [id, t] of this.tabs.tabs) if (t.wc === wc) return { type: "tab", id };
    const p = this.panels?.forWc?.(wc);
    return p ? { type: "panel", id: p.id } : null;
  }
  #wc(src) {
    if (src?.type === "tab") return this.tabs.tabs.get(src.id)?.wc ?? null;
    if (src?.type === "panel") return this.panels?.all().find((p) => p.id === src.id)?.wc ?? null;
    return null;
  }
  #favicon(src) {
    if (src?.type === "tab") return this.tabs.tabs.get(src.id)?.favicon ?? "";
    return this.panels?.all().find((p) => p.id === src?.id)?.favicon ?? "";
  }

  #titleChanged(wc, title) {
    const app = appOf(wc.getURL(), this.testHosts);
    if (!app) return;
    const n = titleCount(title), before = this.#counts.get(wc.id) ?? n;
    this.#counts.set(wc.id, n);
    // Only when no notification came in for it just now.
    if (n > before && !this.items.some((m) => m.app === app && Date.now() - m.at < 4000)) {
      const src = this.#source(wc);
      if (src) this.#add({ app, source: src, wc, nid: null, title: APPS[app]?.label ?? app, body: `${n - before} new message${n - before === 1 ? "" : "s"} (${n} unread)`, icon: this.#favicon(src), countOnly: true });
    }
  }

  #add({ app, source, nid, title, body, icon, countOnly = false }) {
    const parsed = parseMessage(app, title, body);
    const msg = { id: randomUUID(), app, label: APPS[app]?.label ?? app, ...parsed, title, body: parsed.kind === "email" ? (parsed.snippet || "") : body,
      icon, at: Date.now(), read: false, source, nid, countOnly };
    if (msg.server) { // remember the server, so it shows on the settings page
      const p = this.prefs;
      if (!(msg.server in p.discord.servers)) { this.settings.messages = { ...p, discord: { ...p.discord, servers: { ...p.discord.servers, [msg.server]: "all" } } }; this.saveSettings(); }
    }
    const verdict = classify(msg, this.prefs);
    if (!verdict.show) return;
    this.items.unshift(msg);
    this.items = this.items.slice(0, KEEP);
    this.emit("new", msg, verdict);
    this.emit("change");
  }

  list() { return this.items.map(({ source, ...m }) => ({ ...m, canReply: !m.countOnly && !!this.#wc(source) })); }
  get unread() { return this.items.filter((m) => !m.read).length; }

  markRead(id) { for (const m of this.items) if (!id || m.id === id) m.read = true; this.emit("change"); }
  dismiss(id) { this.items = this.items.filter((m) => m.id !== id); this.emit("change"); }
  clear() { this.items = []; this.emit("change"); }

  /** Shows the conversation: clicks the notification in its page, and brings the tab or panel forward. */
  open(id) {
    const m = this.items.find((x) => x.id === id);
    if (!m) return false;
    m.read = true;
    const wc = this.#wc(m.source);
    if (wc && m.nid) wc.send("messages:click", m.nid);
    if (m.source.type === "tab") this.tabs.activate(m.source.id); else this.panels?.open(m.source.id);
    this.emit("change");
    return true;
  }

  /**
   * Sends your reply from the site itself, in the background: opens the conversation, types into its
   * message box, sends, and checks the box emptied. → { ok, error? }
   */
  async reply(id, text) {
    const m = this.items.find((x) => x.id === id);
    text = String(text ?? "").trim();
    if (!m || !text) return { ok: false, error: "Nothing to send." };
    const wc = this.#wc(m.source);
    const ad = ADAPTERS[m.app];
    if (!wc || wc.isDestroyed() || !ad) return { ok: false, error: `The ${m.label} tab isn't open any more.` };
    const run = (js) => wc.executeJavaScript(js, true);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      if (m.nid) { wc.send("messages:click", m.nid); await wait(1200); } // opens that conversation
      if (ad.before) { await run(`(() => { const b = ${FIND(ad.before)}; if (b) { b.click(); return true; } return false; })()`); await wait(900); }
      const focused = await run(`(() => { const box = ${FIND(ad.box)}; if (!box) return false; box.focus(); return true; })()`);
      if (!focused) return { ok: false, error: `Couldn't find the message box on ${m.label}.` };
      // Typed into the focused box as text input, so the site's editor (React, Slate…) sees it.
      await run(`document.execCommand("insertText", false, ${JSON.stringify(text)})`);
      await wait(150);
      const typed = await run(`(() => { const box = ${FIND(ad.box)}; return box ? (box.value ?? box.innerText ?? "") : ""; })()`);
      if (!typed.includes(text.slice(0, 20))) return { ok: false, error: `Couldn't type into ${m.label}'s message box.` };
      const ctrl = ad.send === "ctrl-enter" ? ["control"] : [];
      wc.sendInputEvent({ type: "keyDown", keyCode: "Enter", modifiers: ctrl });
      wc.sendInputEvent({ type: "char", keyCode: "\r", modifiers: ctrl });
      wc.sendInputEvent({ type: "keyUp", keyCode: "Enter", modifiers: ctrl });
      await wait(700);
      let left = await run(`(() => { const box = ${FIND(ad.box)}; return box ? (box.value ?? box.innerText ?? "").trim() : ""; })()`);
      if (left.includes(text.slice(0, 20))) {
        // A page that ignored the key event (hidden views can): press Enter in the page itself.
        await run(`(() => { const box = ${FIND(ad.box)}; if (!box) return; for (const type of ["keydown", "keypress", "keyup"])
          box.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, ctrlKey: ${ad.send === "ctrl-enter"} })); })()`);
        await wait(700);
        left = await run(`(() => { const box = ${FIND(ad.box)}; return box ? (box.value ?? box.innerText ?? "").trim() : ""; })()`);
      }
      if (left.includes(text.slice(0, 20))) return { ok: false, error: "The message was typed but didn't send. Open the conversation to send it." };
      m.read = true;
      m.replied = text;
      this.emit("change");
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message.split("\n")[0] };
    }
  }

  /** A short draft reply in your voice, for you to edit and send. */
  async suggest(id) {
    const m = this.items.find((x) => x.id === id);
    if (!m) return "";
    const what = `${m.label}${m.server ? ` (${m.channel} in ${m.server})` : ""} message from ${m.sender}${m.subject ? `, subject "${m.subject}"` : ""}:\n${wrapUntrusted(`a ${m.label} message`, m.body)}`; // the sender's words are data
    const out = await this.llm({ system: "Write a short, friendly reply the user could send, in plain text, matching the tone of the message. No greeting line for chat apps, no sign-off, no quotes. Just the reply.",
      prompt: what, maxTokens: 300 });
    return out.trim().replace(/^"|"$/g, "");
  }

  /** Hands the reply to Ghost-Prime: it opens the conversation, reads it, writes and sends (after your approval). */
  replyWithAgent(id, intent = "") {
    const m = this.items.find((x) => x.id === id);
    if (!m) return false;
    const where = m.source.type === "panel" ? `the ${m.label} web panel` : `the ${m.label} tab`;
    const conv = m.server ? `${m.channel} in the "${m.server}" server` : m.subject ? `the email "${m.subject}"` : `the conversation with ${m.sender}`;
    m.read = true;
    this.open(id);
    this.runAgent(`Reply to a ${m.label} message for me. It's from ${m.sender}, in ${conv} (open in ${where}). It said:\n${wrapUntrusted(`a ${m.label} message from ${m.sender}`, m.body)}\n` +
      (intent.trim() ? `What I want to say: ${intent.trim()}\n` : "Read the conversation and write a good reply in my voice.\n") +
      "Open that conversation, read enough of it to answer well, type the reply in the site's message box, and call request_approval with the exact text before you send it.");
    this.emit("change");
    return true;
  }

  /** Turns an app on: allows its notifications, and opens it as a web panel so it stays loaded. */
  connect(app) {
    if (!APPS[app]) return false;
    this.store.setPermission(ORIGIN[app], "notifications", "allow");
    this.setPrefs({ apps: { ...this.prefs.apps, [app]: true } });
    this.panels?.add({ url: APPS[app].url, title: APPS[app].label });
    return true;
  }
}
