import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

// Ghost-Prime's past conversations, one JSON file each in its private folder.
// A chat stores the sidebar events (so it can be redrawn exactly) and the Agent
// SDK session id plus which account it ran on (so it can be continued).

const MAX_EVENTS = 4000;

export class ChatStore {
  constructor(dir) {
    this.dir = path.join(dir, "chats");
    fs.mkdirSync(this.dir, { recursive: true });
    this.current = null;
    this.timer = null;
  }

  #file(id) {
    return path.join(this.dir, `${id.replace(/[^\w-]/g, "")}.json`);
  }

  /** The chat new events go to, created on first use. */
  ensure() {
    if (!this.current) {
      const now = Date.now();
      this.current = { id: crypto.randomUUID(), title: "New chat", created: now, updated: now, sessionId: null, auth: null, events: [] };
    }
    return this.current;
  }

  record(event) {
    // Setup cards are about connecting, not part of the conversation.
    if (!event || /^setup/.test(event.type)) return;
    const chat = this.ensure();
    if (event.type === "user" && chat.title === "New chat") chat.title = event.text.replace(/\s+/g, " ").trim().slice(0, 80) || "New chat";
    chat.events.push(event);
    if (chat.events.length > MAX_EVENTS) chat.events.splice(0, chat.events.length - MAX_EVENTS);
    chat.updated = Date.now();
    this.save();
  }

  setSession(sessionId, auth) {
    const chat = this.ensure();
    chat.sessionId = sessionId ?? chat.sessionId;
    chat.auth = auth;
    this.save(true);
  }

  save(now = false) {
    const chat = this.current;
    if (!chat || !chat.events.length) return;
    clearTimeout(this.timer);
    const write = () => { try { fs.writeFileSync(this.#file(chat.id), JSON.stringify(chat)); } catch {} };
    if (now) write(); else this.timer = setTimeout(write, 500);
  }

  startNew() {
    this.save(true);
    this.current = null;
  }

  list() {
    const out = [];
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const c = JSON.parse(fs.readFileSync(path.join(this.dir, f), "utf8"));
        out.push({ id: c.id, title: c.title, updated: c.updated, turns: c.events.filter((e) => e.type === "user").length });
      } catch {}
    }
    return out.sort((a, b) => b.updated - a.updated);
  }

  open(id) {
    this.save(true);
    try {
      this.current = JSON.parse(fs.readFileSync(this.#file(id), "utf8"));
      return this.current;
    } catch { return null; }
  }

  delete(id) {
    if (this.current?.id === id) this.current = null;
    fs.rmSync(this.#file(id), { force: true });
  }
}
