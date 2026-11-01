import { EventEmitter } from "node:events";
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { qrSvg } from "./qr.js";
import { detectInjection } from "../src/untrusted.js";

/**
 * Shared agent rooms: a few Ghost-Prime users plan something together ("Plan a trip with a friend").
 * The host's PC keeps the room and serves it on the local network (like Drop: off until a room is
 * hosted, random port, hashed tokens, constant-time compares, a Host check, size and rate limits).
 * Members join from their own Ghost-Prime with the room link; a phone or laptop on the same Wi-Fi can
 * join from any browser through a small web page (view, vote, chat).
 *
 * The link is http://<lan>:<port>/join?r=<room>&c=<invite>#k=<room key>. The key never reaches a
 * server (it's in the #fragment): Ghost-Prime members seal every request and response with it
 * (AES-256-GCM), so a relay the user puts in front (their own tunnel / reverse proxy, never ours)
 * only carries ciphertext and can't join. Browser members get plain JSON, so that path is LAN-only
 * and turned off for a room that uses a relay.
 *
 * Nothing in a room can act on anyone's browser: proposals ("pay my share") are only shown, and each
 * member approves them in their own Ghost-Prime (electron/rooms-ui.js). This file has no Electron.
 *
 * Rooms emits "change" (roomId) whenever a room's state changed (host or member side).
 */

export const LIMITS = {
  members: 8, chat: 300, chatLen: 500, options: 60, timeline: 200, shots: 24, shotBytes: 160_000,
  proposals: 20, json: 64 * 1024, name: 40, title: 140, goal: 1000, notes: 600, price: 40, url: 2000,
  writes: 30, // per member per 10 s
};
const INVITE_TTL = 7 * 24 * 3600_000; // an invite works for a week (host can make a new one)
const POLL_MS = Number(process.env.GP_ROOMS_POLL_MS) || 20_000; // long-poll hold
const SKEW = 10 * 60_000; // sealed requests older than this are refused (replays)
const COOKIE = "gproom";
const WEB = { "/room": ["rooms-web.html", "text/html; charset=utf-8"], "/app.js": ["rooms-web.js", "text/javascript; charset=utf-8"], "/app.css": ["rooms-web.css", "text/css; charset=utf-8"] };

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();
export const token = (n = 32) => crypto.randomBytes(n).toString("base64url");
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b)) && String(a).length === String(b).length;
const clip = (s, n) => String(s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, n);
const isWeb = (u) => { try { const x = new URL(u); return (x.protocol === "https:" || x.protocol === "http:") && String(u).length <= LIMITS.url; } catch { return false; } };

// ---------- End-to-end sealing (Ghost-Prime members) ----------

/** Seals obj with the room key (32 bytes, base64url). aad ties it to a room and a direction. */
export function seal(key, obj, aad = "") {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", Buffer.from(key, "base64url"), iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
}
/** Opens a sealed envelope, or returns null when the key or aad is wrong or it was tampered with. */
export function unseal(key, env, aad = "") {
  try {
    const b = Buffer.from(String(env), "base64url");
    if (b.length < 29) return null;
    const d = crypto.createDecipheriv("aes-256-gcm", Buffer.from(key, "base64url"), b.subarray(0, 12));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
  } catch { return null; }
}

/** Parses a room link → { base, room, code, key } or throws with a message for the user. */
export function parseLink(link) {
  let u;
  try { u = new URL(String(link ?? "").trim()); } catch { throw new Error("That isn't a room link. It starts with http:// and has /join in it."); }
  if (!/^https?:$/.test(u.protocol) || !u.pathname.endsWith("/join")) throw new Error("That isn't a room link. It starts with http:// and has /join in it.");
  const room = u.searchParams.get("r") ?? "", code = u.searchParams.get("c") ?? "";
  const key = new URLSearchParams(u.hash.slice(1)).get("k") ?? "";
  if (!/^[\w-]{6,40}$/.test(room) || !/^[\w-]{10,80}$/.test(code)) throw new Error("This room link is incomplete. Copy the whole link again.");
  if (!/^[\w-]{43}$/.test(key)) throw new Error("This room link is missing its key (the part after #). Copy the whole link from the host's Ghost-Prime.");
  return { base: `${u.origin}${u.pathname.slice(0, -"/join".length)}`, room, code, key };
}

// The PC's address on the local network (as in electron/drop.js).
function lanAddress() {
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) => (list ?? []).map((a) => ({ name, ...a })))
    .filter((a) => a.family === "IPv4" && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address));
  const virtual = /vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|loopback|tailscale|zerotier/i;
  return (all.find((a) => /wi-?fi|wlan|wireless/i.test(a.name)) ?? all.find((a) => !virtual.test(a.name)) ?? all[0])?.address ?? null;
}

// ---------- Room state ----------

// What a member copies from the host's view (everything publicView sends except id and timeline).
const MERGE_FIELDS = ["title", "goal", "created", "closed", "v", "host", "members", "options", "votes", "ranks", "chat", "proposals", "agent"];

/** What a member sees: no token hashes, keys or invite codes. since: shots only for entries newer than it. */
export function publicView(room, since = -1) {
  return {
    id: room.id, title: room.title, goal: room.goal, created: room.created, closed: !!room.closed, v: room.v, host: room.hostName,
    members: room.members.map(({ id, name, kind, joined, left }) => ({ id, name, kind, joined, left: !!left })),
    timeline: room.timeline.map(({ shot, ...e }) => (shot && e.v > since ? { ...e, shot } : { ...e, hasShot: !!shot })),
    options: room.options, votes: room.votes, ranks: room.ranks, chat: room.chat, proposals: room.proposals, agent: room.agent ?? null,
  };
}

/** Thumbs and ranked choice (instant runoff over everyone's rankings). */
export function tally(room) {
  const opts = room.options.map((o) => {
    const v = Object.values(room.votes?.[o.id] ?? {});
    return { id: o.id, title: o.title, up: v.filter((x) => x > 0).length, down: v.filter((x) => x < 0).length };
  });
  const ids = new Set(room.options.map((o) => o.id));
  let ballots = Object.values(room.ranks ?? {}).map((b) => b.filter((id) => ids.has(id))).filter((b) => b.length);
  const rounds = [];
  let alive = new Set(ballots.flat());
  let winner = null;
  while (alive.size && ballots.length) {
    const count = new Map([...alive].map((id) => [id, 0]));
    for (const b of ballots) { const top = b.find((id) => alive.has(id)); if (top) count.set(top, count.get(top) + 1); }
    const total = [...count.values()].reduce((a, b) => a + b, 0);
    rounds.push(Object.fromEntries(count));
    const [best, n] = [...count].sort((a, b) => b[1] - a[1])[0];
    if (n * 2 > total || alive.size === 1) { winner = best; break; }
    const low = Math.min(...count.values());
    const out = [...count].filter(([, c]) => c === low).map(([id]) => id);
    if (out.length === alive.size) { winner = best; break; } // a full tie: the first listed
    for (const id of out) alive.delete(id);
    ballots = ballots.filter((b) => b.some((id) => alive.has(id)));
  }
  return { options: opts, ranked: { winner, rounds, ballots: Object.keys(room.ranks ?? {}).length } };
}

const flagsOf = (text) => detectInjection(text).map((h) => h.kind);

/**
 * Applies one member's action to the host's copy of a room. Returns an error message, or null.
 * kind: the member's kind ("host" | "app" | "web"): browser members can only chat, vote and rank.
 */
export function applyAct(room, member, act) {
  if (room.closed) return "This room is closed.";
  const t = String(act?.type ?? "");
  const web = member.kind === "web", host = member.kind === "host";
  const now = Date.now();
  const opt = (id) => room.options.find((o) => o.id === id);
  switch (t) {
    case "chat": {
      const text = clip(act.text, LIMITS.chatLen);
      if (!text) return "Nothing to send.";
      room.chat.push({ id: token(6), at: now, by: member.id, name: member.name, text, flags: flagsOf(text) });
      if (room.chat.length > LIMITS.chat) room.chat.splice(0, room.chat.length - LIMITS.chat);
      return null;
    }
    case "vote": {
      if (!opt(act.option)) return "That option isn't there any more.";
      const v = Number(act.value) > 0 ? 1 : Number(act.value) < 0 ? -1 : 0;
      room.votes[act.option] ??= {};
      if (v) room.votes[act.option][member.id] = v; else delete room.votes[act.option][member.id];
      return null;
    }
    case "rank": {
      const order = (Array.isArray(act.order) ? act.order : []).map(String).filter((id, i, a) => opt(id) && a.indexOf(id) === i).slice(0, LIMITS.options);
      if (order.length) room.ranks[member.id] = order; else delete room.ranks[member.id];
      return null;
    }
    case "option": {
      if (web) return "Add options from Ghost-Prime.";
      if (room.options.length >= LIMITS.options) return "The board is full.";
      const title = clip(act.title, LIMITS.title);
      if (!title) return "An option needs a title.";
      const link = clip(act.link, LIMITS.url);
      if (link && !isWeb(link)) return "The link has to start with http:// or https://.";
      const o = { id: token(6), title, price: clip(act.price, LIMITS.price), link, notes: clip(act.notes, LIMITS.notes), by: member.id, byName: act.byAgent && host ? "Ghost-Prime" : member.name, at: now };
      o.flags = flagsOf(`${o.title}\n${o.notes}`);
      room.options.push(o);
      return null;
    }
    case "remove-option": {
      const o = opt(act.option);
      if (!o) return null;
      if (!host && o.by !== member.id) return "Only the host or whoever added it can remove it.";
      room.options = room.options.filter((x) => x !== o);
      delete room.votes[o.id];
      for (const k of Object.keys(room.ranks)) room.ranks[k] = room.ranks[k].filter((id) => id !== o.id);
      return null;
    }
    case "respond": { // a member's own answer to a proposal: never on anyone else's behalf
      const p = room.proposals.find((x) => x.id === act.proposal);
      if (!p) return "That proposal isn't there any more.";
      if (web) return "Answer proposals in Ghost-Prime.";
      const status = ["opened", "declined", "done"].includes(act.status) ? act.status : null;
      if (!status) return "Bad answer.";
      p.responses[member.id] = { status, at: now, name: member.name };
      return null;
    }
    // ---- the host only ----
    case "goal": if (!host) return "Only the host can change the goal."; room.goal = clip(act.goal, LIMITS.goal); return null;
    case "proposal": {
      if (!host) return "Only the host can propose payments.";
      if (room.proposals.length >= LIMITS.proposals) return "Too many proposals in this room.";
      const url = clip(act.url, LIMITS.url);
      if (!isWeb(url)) return "A checkout needs an http:// or https:// link.";
      const title = clip(act.title, LIMITS.title);
      if (!title) return "A proposal needs a title.";
      room.proposals.push({ id: token(6), at: now, by: member.id, byName: act.byAgent ? "Ghost-Prime" : member.name, kind: "checkout",
        title, amount: clip(act.amount, LIMITS.price), url, note: clip(act.note, LIMITS.notes), responses: {} });
      return null;
    }
    case "timeline": {
      if (!host) return "Only the host's agent writes the timeline.";
      const e = { id: token(6), at: now, kind: ["step", "text", "status", "shot"].includes(act.kind) ? act.kind : "step", text: clip(act.text, 400), v: room.v + 1 };
      if (typeof act.shot === "string" && act.shot.length <= LIMITS.shotBytes && /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(act.shot)) e.shot = act.shot;
      room.timeline.push(e);
      if (room.timeline.length > LIMITS.timeline) room.timeline.splice(0, room.timeline.length - LIMITS.timeline);
      const withShots = room.timeline.filter((x) => x.shot);
      for (const x of withShots.slice(0, -LIMITS.shots)) delete x.shot; // only the newest few keep their pictures
      return null;
    }
    case "agent": if (!host) return "Only the host runs the agent."; room.agent = act.agent ? { status: clip(act.agent.status, 20), job: clip(act.agent.job, 60) } : null; return null;
    default: return "Unknown action.";
  }
}

// ---------- The store: hosted and joined rooms, both kept in rooms.json ----------

export class Rooms extends EventEmitter {
  #server = null;
  #waiters = new Set(); // { roomId, since, done }
  #fails = new Map(); // ip -> { n, since }
  #writes = new Map(); // memberId -> [timestamps]
  #nonces = new Map(); // nonce -> at
  #clients = new Map(); // roomId -> { stop }
  #saveTimer = null;

  /** ctx: { dir (userData), uiDir } */
  constructor(ctx) {
    super();
    this.ctx = ctx;
    this.file = path.join(ctx.dir, "rooms.json");
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch {}
    this.state = { name: "", relay: "", port: 0, rooms: [], ...saved };
  }

  get rooms() { return this.state.rooms; }
  get running() { return !!this.#server?.listening; }
  get address() { return this.running ? `http://${this.host}:${this.port}` : null; }
  room(id) { return this.rooms.find((r) => r.id === id) ?? null; }
  get name() { return this.state.name || os.userInfo().username || "Me"; }
  setName(n) { this.state.name = clip(n, LIMITS.name); this.#save(); }
  /** Your own relay (a tunnel or reverse proxy you run that forwards to this PC): "" to turn it off. */
  setRelay(url) {
    url = String(url ?? "").trim().replace(/\/+$/, "");
    if (url && !/^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/i.test(url)) throw new Error("A relay address looks like https://my-tunnel.example.com");
    this.state.relay = url;
    this.#save();
    this.emit("change", null);
  }
  get relay() { return this.state.relay || ""; }

  #save(now = false) {
    clearTimeout(this.#saveTimer);
    const write = () => { try { fs.writeFileSync(this.file, JSON.stringify(this.state)); } catch {} };
    if (now) write(); else this.#saveTimer = setTimeout(write, 400);
  }
  flush() { this.#save(true); }
  #changed(room) {
    if (room.role === "host") room.v++;
    this.#save();
    this.emit("change", room.id);
    if (room.role === "host") for (const w of [...this.#waiters]) if (w.roomId === room.id) w.done();
  }

  // ---------- Host side ----------

  /** Creates a room you host and starts the server (off until the first room). */
  async create({ title, goal = "", name } = {}) {
    if (name) this.setName(name);
    title = clip(title, LIMITS.title) || "Our plan";
    const me = { id: token(6), name: this.name, kind: "host", joined: Date.now() };
    const room = { id: token(9), role: "host", title, goal: clip(goal, LIMITS.goal), created: Date.now(), closed: false, v: 1, hostName: this.name,
      key: token(32), invite: { code: token(18), expires: Date.now() + INVITE_TTL }, relay: this.relay, me: me.id,
      members: [me], timeline: [], options: [], votes: {}, ranks: {}, chat: [], proposals: [], agent: null };
    this.rooms.unshift(room);
    await this.start();
    this.#changed(room);
    return room;
  }

  /** The link to share: the relay's address when one is set, else this PC's on the LAN. */
  link(room) {
    if (room?.role !== "host" || room.closed || !this.running) return null;
    if (room.invite.expires < Date.now()) room.invite = { code: token(18), expires: Date.now() + INVITE_TTL };
    const base = room.relay || this.address;
    return `${base}/join?r=${room.id}&c=${room.invite.code}#k=${room.key}`;
  }
  qr(room) { const l = this.link(room); return l ? qrSvg(l, { label: "Scan to join the room" }) : ""; }
  newInvite(id) { const r = this.room(id); if (r?.role === "host") { r.invite = { code: token(18), expires: Date.now() + INVITE_TTL }; this.#save(); this.emit("change", id); } }
  removeMember(id, memberId) {
    const r = this.room(id);
    const m = r?.role === "host" && r.members.find((x) => x.id === memberId && x.kind !== "host");
    if (!m) return;
    m.left = true; m.hash = null;
    this.#changed(r);
  }

  /** The host's own action on a room it hosts (and actions the host's agent makes). */
  hostAct(id, act) {
    const r = this.room(id);
    if (!r || r.role !== "host") return "No such room.";
    const me = r.members.find((m) => m.id === r.me);
    const err = applyAct(r, me, act);
    if (!err) this.#changed(r);
    return err;
  }

  close(id) {
    const r = this.room(id);
    if (!r) return;
    if (r.role === "host") { r.closed = true; r.invite = { code: token(18), expires: 0 }; for (const m of r.members) m.hash = null; this.#changed(r); setTimeout(() => this.#maybeStop(), 3000); } // members' polls get "closed" first
    else { this.#clients.get(id)?.stop(); r.closed = true; r.left = true; this.#save(); this.emit("change", id); }
  }
  /** Forgets a room on this PC (closing it first when you host it). */
  forget(id) {
    const r = this.room(id);
    if (!r) return;
    if (!r.closed) this.close(id);
    this.state.rooms = this.rooms.filter((x) => x !== r);
    this.#save();
    this.emit("change", id);
  }

  async start() {
    if (this.running) return;
    this.host = process.env.GP_ROOMS_HOST || lanAddress() || "127.0.0.1";
    const server = http.createServer((req, res) => this.#handle(req, res).catch((err) => {
      if (!res.headersSent) this.#json(res, 500, { error: "Something went wrong." }); else res.destroy();
      console.warn("[rooms]", err.message);
    }));
    server.requestTimeout = 60_000;
    const listen = (port) => new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, this.host, () => { server.off("error", reject); resolve(); });
    });
    try { await listen(this.state.port || 0); } catch { await listen(0); }
    this.#server = server;
    this.port = server.address().port;
    if (this.state.port !== this.port) { this.state.port = this.port; this.#save(); }
  }
  /** On launch: serve again only if a hosted room is still open. Joined rooms reconnect. */
  async resume() {
    if (this.rooms.some((r) => r.role === "host" && !r.closed)) await this.start().catch((e) => console.warn("[rooms]", e.message));
    for (const r of this.rooms) if (r.role === "member" && !r.closed) this.#connect(r);
  }
  #maybeStop() { if (!this.rooms.some((r) => r.role === "host" && !r.closed)) this.stop(); }
  stop() {
    for (const w of [...this.#waiters]) w.done();
    this.#server?.close();
    this.#server?.closeAllConnections?.();
    this.#server = null;
  }
  shutdown() { this.stop(); for (const c of this.#clients.values()) c.stop(); this.flush(); }

  #headers(res, type) {
    res.setHeader("Content-Type", type);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
  }
  #send(res, status, type, body) { this.#headers(res, type); res.writeHead(status); res.end(body); }
  #json(res, status, obj) { this.#send(res, status, "application/json; charset=utf-8", JSON.stringify(obj)); }
  #refuse(req, res, status, error) {
    const ip = req.socket.remoteAddress ?? "?";
    const f = this.#fails.get(ip);
    if (!f || Date.now() - f.since > 60_000) this.#fails.set(ip, { n: 1, since: Date.now() }); else f.n++;
    if (req.url.startsWith("/api/")) return this.#json(res, status, { error });
    const e = String(error).replace(/[&<>"]/g, "");
    this.#send(res, status, "text/html; charset=utf-8", `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ghost-Prime room</title>
<body style="font:16px system-ui;margin:40px 24px;background:#0b0b10;color:#eee"><h1 style="font-size:22px">Ghost-Prime room</h1><p>${e}</p></body>`);
  }
  async #body(req, limit = LIMITS.json) {
    const chunks = [];
    let n = 0;
    for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error("too big"), { status: 413 }); chunks.push(c); }
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  }
  #member(room, tok) {
    if (!tok || tok.length > 200 || !room) return null;
    const h = sha(tok);
    let found = null;
    for (const m of room.members) if (m.hash && crypto.timingSafeEqual(h, Buffer.from(m.hash, "hex"))) found = m;
    return found;
  }
  #rate(member) {
    const now = Date.now();
    const list = (this.#writes.get(member.id) ?? []).filter((t) => now - t < 10_000);
    list.push(now);
    this.#writes.set(member.id, list);
    return list.length <= LIMITS.writes;
  }
  // A sealed request's payload, checked for freshness and replays.
  #fresh(p) {
    if (!p || typeof p.n !== "string" || p.n.length > 64 || Math.abs(Date.now() - Number(p.at)) > SKEW) return false;
    const now = Date.now();
    for (const [n, at] of this.#nonces) if (now - at > 2 * SKEW) this.#nonces.delete(n);
    if (this.#nonces.has(p.n)) return false;
    this.#nonces.set(p.n, now);
    return true;
  }
  // Waits until the room changes past `since`, or POLL_MS.
  #wait(room, since, req) {
    if (room.v > since || room.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const w = { roomId: room.id, since, done: () => { clearTimeout(timer); this.#waiters.delete(w); resolve(); } };
      const timer = setTimeout(w.done, POLL_MS);
      req.on("close", w.done);
      this.#waiters.add(w);
    });
  }

  async #handle(req, res) {
    const ip = req.socket.remoteAddress ?? "?";
    const f = this.#fails.get(ip);
    if (f && f.n >= 30 && Date.now() - f.since < 60_000) return this.#json(res, 429, { error: "Too many tries. Wait a minute." });
    // Only our own address (or the relay's): no DNS rebinding from a web page.
    const relayHosts = new Set(this.rooms.filter((r) => r.role === "host" && r.relay).map((r) => { try { return new URL(r.relay).host; } catch { return ""; } }));
    const lan = req.headers.host === `${this.host}:${this.port}`;
    if (!lan && !relayHosts.has(req.headers.host)) return this.#refuse(req, res, 421, "Wrong address.");
    const url = new URL(req.url, this.address);
    const rid = url.searchParams.get("r") ?? "";

    // ---- Browser members (LAN only, plain JSON, a cookie) ----
    if (req.method === "GET" && url.pathname === "/join") {
      const room = this.room(rid);
      if (!room || room.role !== "host" || room.closed || !lan || room.relay || room.invite.expires < Date.now() || !same(url.searchParams.get("c") ?? "", room.invite.code))
        return this.#refuse(req, res, 403, "This room link has expired, the room was closed, or it only works in Ghost-Prime. Ask the host for a new link.");
      if (room.members.filter((m) => !m.left).length >= LIMITS.members) return this.#refuse(req, res, 403, "This room is full.");
      const tok = token(32);
      const n = room.members.filter((m) => m.kind === "web").length + 1;
      const m = { id: token(6), name: `Guest ${n}`, kind: "web", hash: sha(tok).toString("hex"), joined: Date.now() };
      room.members.push(m);
      this.#changed(room);
      res.setHeader("Set-Cookie", `${COOKIE}_${room.id}=${tok}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Strict`);
      res.setHeader("Location", `/room?r=${room.id}`);
      this.#headers(res, "text/plain");
      res.writeHead(303);
      return res.end();
    }
    if (url.pathname === "/room" || url.pathname === "/app.js" || url.pathname === "/app.css" || url.pathname.startsWith("/api/web/")) {
      if (!lan) return this.#refuse(req, res, 403, "The browser page only works on the same Wi-Fi.");
      if (req.method === "GET" && (url.pathname === "/app.js" || url.pathname === "/app.css")) {
        const [file, type] = WEB[url.pathname];
        return this.#send(res, 200, type, fs.readFileSync(path.join(this.ctx.uiDir, file)));
      }
      const room = this.room(rid);
      const cookie = (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}_${rid}=`))?.slice(COOKIE.length + rid.length + 2);
      const m = room?.role === "host" && !room.relay ? this.#member(room, cookie) : null;
      if (!m || m.kind !== "web") return this.#refuse(req, res, 401, "You're not in this room. Open the room link (or scan its code) again.");
      this.#fails.delete(ip);
      if (req.method === "GET" && url.pathname === "/room") { const [file, type] = WEB["/room"]; return this.#send(res, 200, type, fs.readFileSync(path.join(this.ctx.uiDir, file))); }
      if (req.method === "GET" && url.pathname === "/api/web/state") {
        await this.#wait(room, Number(url.searchParams.get("since") ?? -1), req);
        return this.#json(res, 200, { me: m.id, name: m.name, room: publicView(room), tally: tally(room) });
      }
      if (req.method === "POST" && url.pathname === "/api/web/act") {
        if (req.headers["x-gp-room"] !== "1" || (req.headers.origin && req.headers.origin !== this.address)) return this.#json(res, 403, { error: "Refused." });
        if (!this.#rate(m)) return this.#json(res, 429, { error: "Slow down a little." });
        let act;
        try { act = await this.#body(req); } catch (e) { return this.#json(res, e.status ?? 400, { error: e.status ? "Too long." : "Bad request." }); }
        if (act?.type === "name") { m.name = clip(act.name, LIMITS.name) || m.name; this.#changed(room); return this.#json(res, 200, { ok: true }); }
        const err = applyAct(room, m, act);
        if (err) return this.#json(res, 400, { error: err });
        this.#changed(room);
        return this.#json(res, 200, { ok: true, v: room.v });
      }
      return this.#json(res, 404, { error: "Not found." });
    }

    // ---- Ghost-Prime members: every body sealed with the room key ----
    if (req.method !== "POST" || !url.pathname.startsWith("/api/")) return this.#refuse(req, res, 404, "Not found.");
    if (req.headers["x-gp-room"] !== "1" || req.headers.origin) return this.#json(res, 403, { error: "Refused." }); // no web page sends these
    let body;
    try { body = await this.#body(req); } catch (e) { return this.#json(res, e.status ?? 400, { error: e.status ? "Too long." : "Bad request." }); }
    const room = this.room(String(body?.r ?? ""));
    if (!room || room.role !== "host") return this.#refuse(req, res, 404, "No such room.");
    const p = unseal(room.key, body.env, `${room.id}:req`);
    if (!p || !this.#fresh(p)) return this.#refuse(req, res, 401, "Refused.");
    const reply = (status, obj) => this.#json(res, status, { env: seal(room.key, obj, `${room.id}:res`) });
    if (room.closed) return reply(410, { closed: true, room: publicView(room) });

    if (url.pathname === "/api/join") {
      if (room.invite.expires < Date.now() || !same(String(p.c ?? ""), room.invite.code)) return this.#refuse(req, res, 403, "This invite has expired. Ask the host for a new link.");
      if (room.members.filter((m) => !m.left).length >= LIMITS.members) return reply(403, { error: "This room is full." });
      const tok = token(32);
      const m = { id: token(6), name: clip(p.name, LIMITS.name) || "Friend", kind: "app", hash: sha(tok).toString("hex"), joined: Date.now() };
      room.members.push(m);
      this.#fails.delete(ip);
      this.#changed(room);
      return reply(200, { token: tok, me: m.id, room: publicView(room) });
    }
    const m = this.#member(room, String(p.token ?? ""));
    if (!m || m.kind !== "app") return this.#refuse(req, res, 401, "You're not in this room any more.");
    this.#fails.delete(ip);
    if (url.pathname === "/api/events") {
      const since = Number(p.since ?? -1);
      await this.#wait(room, since, req);
      if (res.destroyed) return;
      return reply(room.closed ? 410 : 200, { closed: !!room.closed, room: publicView(room, since) });
    }
    if (url.pathname === "/api/act") {
      if (!this.#rate(m)) return reply(429, { error: "Slow down a little." });
      const err = applyAct(room, m, p.act);
      if (err) return reply(400, { error: err });
      this.#changed(room);
      return reply(200, { ok: true, v: room.v });
    }
    return this.#json(res, 404, { error: "Not found." });
  }

  // ---------- Member side: rooms joined from someone else's Ghost-Prime ----------

  #post(base, pathName, body, signal) {
    return new Promise((resolve, reject) => {
      const u = new URL(`${base}${pathName}`);
      const data = JSON.stringify(body);
      const lib = u.protocol === "https:" ? https : http;
      const req = lib.request(u, { method: "POST", signal, headers: { "content-type": "application/json", "x-gp-room": "1", "content-length": Buffer.byteLength(data) } }, (res) => {
        const chunks = [];
        let n = 0;
        res.on("data", (c) => { n += c.length; if (n > 8 * 1024 * 1024) res.destroy(); else chunks.push(c); });
        res.on("end", () => { let j = null; try { j = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {} resolve({ status: res.statusCode, json: j }); });
        res.on("error", reject);
      });
      req.setTimeout(POLL_MS + 15_000, () => req.destroy(new Error("timed out")));
      req.on("error", reject);
      req.end(data);
    });
  }
  async #call(room, pathName, payload, signal) {
    const env = seal(room.key, { ...payload, at: Date.now(), n: token(12) }, `${room.id}:req`);
    const r = await this.#post(room.base, pathName, { r: room.id, env }, signal);
    const out = r.json?.env ? unseal(room.key, r.json.env, `${room.id}:res`) : null;
    if (r.json?.env && !out) throw new Error("The room's answer couldn't be verified.");
    return { status: r.status, data: out, error: out?.error ?? r.json?.error ?? null };
  }

  /** Joins a room from its link. Returns the local copy. */
  async join(link, name) {
    const { base, room: rid, code, key } = parseLink(link);
    if (name) this.setName(name);
    const existing = this.room(rid);
    if (existing && !existing.closed) return existing;
    const stub = { id: rid, base, key };
    const r = await this.#call(stub, "/api/join", { c: code, name: this.name }).catch((e) => { throw new Error(`Couldn't reach the room (${e.message}). Are you on the same network as the host?`); });
    if (r.status !== 200 || !r.data?.token) throw new Error(r.error || (r.status === 410 ? "This room was closed." : "The host's Ghost-Prime refused the link."));
    const room = { ...r.data.room, id: rid, role: "member", base, key, token: r.data.token, me: r.data.me, joinedAt: Date.now(), shots: {}, online: true };
    this.#mergeShots(room, r.data.room);
    this.state.rooms = [room, ...this.rooms.filter((x) => x.id !== rid)];
    this.#save();
    this.emit("change", room.id);
    this.#connect(room);
    return room;
  }

  #mergeShots(local, view) {
    local.shots ??= {};
    for (const e of view.timeline) if (e.shot) local.shots[e.id] = e.shot;
    const keep = new Set(view.timeline.map((e) => e.id));
    for (const id of Object.keys(local.shots)) if (!keep.has(id)) delete local.shots[id];
    const ids = Object.keys(local.shots);
    for (const id of ids.slice(0, Math.max(0, ids.length - LIMITS.shots))) delete local.shots[id];
    local.timeline = view.timeline.map(({ shot, ...e }) => ({ ...e, hasShot: !!(shot || local.shots[e.id]) }));
  }
  // Only the fields publicView() sends: a (malicious) host can't overwrite our role, base URL,
  // key, token, member id or the room id.
  #merge(local, view) {
    if (!view || typeof view !== "object") return;
    for (const k of MERGE_FIELDS) if (Object.hasOwn(view, k)) local[k] = view[k];
    if (Array.isArray(view.timeline)) this.#mergeShots(local, view);
  }

  // Long-polls the host for changes until the room closes or we leave.
  #connect(room) {
    if (this.#clients.has(room.id)) return;
    let stopped = false;
    const ac = new AbortController();
    const client = { stop: () => { stopped = true; ac.abort(); this.#clients.delete(room.id); } };
    this.#clients.set(room.id, client);
    (async () => {
      let backoff = 1000;
      while (!stopped) {
        try {
          const r = await this.#call(room, "/api/events", { token: room.token, since: room.v ?? -1 }, ac.signal);
          if (stopped) break;
          if (r.status === 200 || r.status === 410) {
            backoff = 1000;
            const was = room.v;
            this.#merge(room, r.data.room);
            const online = room.online;
            room.online = true;
            if (r.data.closed) { room.closed = true; this.#save(); this.emit("change", room.id); client.stop(); break; }
            if (room.v !== was || !online) { this.#save(); this.emit("change", room.id); }
          } else if (r.status === 401 || r.status === 404) {
            room.closed = true; room.removed = true; this.#save(); this.emit("change", room.id); client.stop(); break;
          } else throw new Error(r.error || `status ${r.status}`);
        } catch (e) {
          if (stopped) break;
          if (room.online !== false) { room.online = false; this.emit("change", room.id); }
          await new Promise((res) => setTimeout(res, backoff));
          backoff = Math.min(backoff * 2, 15_000);
        }
      }
    })();
  }

  /** A member's action on a room joined from elsewhere (or the host's own). */
  async act(id, act) {
    const room = this.room(id);
    if (!room) throw new Error("No such room.");
    if (room.role === "host") { const err = this.hostAct(id, act); if (err) throw new Error(err); return; }
    if (room.closed) throw new Error("This room is closed.");
    const r = await this.#call(room, "/api/act", { token: room.token, act });
    if (r.status !== 200) throw new Error(r.error || "The host's Ghost-Prime didn't take that.");
  }

  /** A room as the pages show it: the public view with the shots this PC has. */
  view(id) {
    const room = this.room(id);
    if (!room) return null;
    if (room.role === "host") return { ...publicView(room), role: "host", me: room.me, online: true, relay: room.relay };
    const shots = room.shots ?? {};
    return { ...room, key: undefined, token: undefined, shots: undefined, timeline: room.timeline.map((e) => (shots[e.id] ? { ...e, shot: shots[e.id] } : e)) };
  }
}
