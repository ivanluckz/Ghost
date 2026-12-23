import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { writeJsonAtomic } from "./json-file.js";

// Ghost-Prime's past conversations, one JSON file each in its private folder.
// A chat stores the sidebar events (so it can be redrawn exactly) and the Agent
// SDK session id plus which account it ran on (so it can be continued).
//
// Each tab can have its own sidebar chat (electron/tab-chats.js). A tab's slot is a "holder": an
// object with a `chat` property (the conversation, or null before the first message). The methods
// below act on the holder they are given, or on `this.holder`, the chat the sidebar shows (the active
// tab's, set by agent-run.js syncTabChats). `current` is that holder's chat, for code that only knows
// "the sidebar's chat" (the library).

const MAX_EVENTS = 4000;

/**
 * Each profile keeps its own chats, in <profile folder>/chats (other profiles never see them).
 * They used to live in the shared account folder; the default profile takes those over, once.
 */
export function profileChatsDir(profileDir, { isDefault = false, sharedDir = null } = {}) {
  const dir = path.join(profileDir, "chats");
  const old = sharedDir && path.join(sharedDir, "chats");
  if (isDefault && old && old !== dir) {
    try {
      if (fs.existsSync(old)) {
        fs.mkdirSync(dir, { recursive: true });
        for (const f of fs.readdirSync(old)) { const to = path.join(dir, f); if (!fs.existsSync(to)) fs.renameSync(path.join(old, f), to); }
        if (!fs.readdirSync(old).length) fs.rmdirSync(old);
      }
    } catch (err) { console.warn("[chats] couldn't move the old chats:", err?.message ?? err); }
  }
  return profileDir; // ChatStore adds "chats"
}

export class ChatStore {
  constructor(dir) {
    this.dir = path.join(dir, "chats");
    fs.mkdirSync(this.dir, { recursive: true });
    this.holder = { chat: null };
  }

  get current() { return this.holder.chat; }
  set current(chat) { this.holder.chat = chat; }

  #file(id) {
    return path.join(this.dir, `${id.replace(/[^\w-]/g, "")}.json`);
  }

  /** The chat new events go to, created on first use. */
  ensure(h = this.holder) {
    if (!h.chat) {
      const now = Date.now();
      h.chat = { id: crypto.randomUUID(), title: "New chat", created: now, updated: now, sessionId: null, auth: null, events: [] };
    }
    return h.chat;
  }

  record(event, h = this.holder) {
    // Setup cards are about connecting, not part of the conversation.
    if (!event || /^setup/.test(event.type)) return;
    const chat = this.ensure(h);
    if (event.type === "user" && chat.title === "New chat") chat.title = event.text.replace(/\s+/g, " ").trim().slice(0, 80) || "New chat";
    chat.events.push(event);
    if (chat.events.length > MAX_EVENTS) chat.events.splice(0, chat.events.length - MAX_EVENTS);
    chat.updated = Date.now();
    this.save(false, h);
  }

  /** The last web page the agent was on in this chat (where to continue it): { url, title }. Only http(s)/file. */
  setPage(page, h = this.holder) {
    if (!h.chat || !page?.url || !/^(https?|file):/.test(page.url)) return;
    if (h.chat.page?.url === page.url && h.chat.page?.title === page.title) return;
    h.chat.page = { url: String(page.url).slice(0, 2000), title: String(page.title ?? "").slice(0, 200) };
    this.save(false, h);
  }

  setSession(sessionId, auth, h = this.holder) {
    const chat = this.ensure(h);
    chat.sessionId = sessionId ?? chat.sessionId;
    chat.auth = auth;
    this.save(true, h);
  }

  save(now = false, h = this.holder) {
    const chat = h.chat;
    if (!chat || !chat.events.length) return;
    clearTimeout(h.saveTimer);
    const write = () => { try { writeJsonAtomic(this.#file(chat.id), chat); } catch {} };
    if (now) write(); else h.saveTimer = setTimeout(write, 500);
  }

  startNew(h = this.holder) {
    this.save(true, h);
    h.chat = null;
  }

  list() {
    const out = [];
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const c = JSON.parse(fs.readFileSync(path.join(this.dir, f), "utf8"));
        out.push({ id: c.id, title: c.title, updated: c.updated, turns: c.events.filter((e) => e.type === "user").length, page: c.page ?? null });
      } catch {}
    }
    return out.sort((a, b) => b.updated - a.updated);
  }

  open(id, h = this.holder) {
    this.save(true, h);
    try {
      h.chat = JSON.parse(fs.readFileSync(this.#file(id), "utf8"));
      return h.chat;
    } catch { return null; }
  }

  delete(id) {
    if (this.current?.id === id) this.current = null;
    fs.rmSync(this.#file(id), { force: true });
  }
}
