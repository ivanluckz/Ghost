import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ipcMain } from "electron";
import { cleanSetup, setupProblem, guessSetup, checkDraft, mayAutoSend, draftPrompt, parseDraft, DRAFT_SYSTEM, theirOfferIn, withinLimit, betterThan,
  money, newText, OUTCOME_TEXT, TONES } from "../src/negotiation.js";
import { detectInjection } from "../src/untrusted.js";
import { decide, siteFromUrl, ruleText } from "../src/permissions.js";
import { readChat, sendChat } from "./negotiator-chat.js";
import { internalKit as K } from "./internal.js";

// Negotiator: "Negotiate <goal>" (the sidebar, the palette, the agent's start_negotiation tool).
// You set the goal, an opening position, a hard walk-away limit, the tone, the channel (a chat or
// email thread open in a tab, a Discord/Gmail/Instagram conversation from the island's messages,
// or "I'll send them myself") and the number of rounds. Each round the AI drafts a message
// (src/negotiation.js), the hard checks run on it (nothing past the limit; acceptance always held
// for you; a fact check for invented numbers, competitor quotes, loyalty claims, threats and
// impersonation), and the card in the sidebar and the island shows it for approval. With
// auto-send on, clean counter-offers inside the limit go out on their own; acceptances never do.
// Replies are read back from the page (or the messages island) and handed to the AI as untrusted
// data. Ghost-Prime never pays: an agreed deal says what's left for you to do.
// Every negotiation, with its transcript and outcome, is logged on ghost://negotiations.
//
// ctx: { dir, tabs, messages() → Messages, llm, send, notify, openInternal, win(), permissions,
//        theme(), testHosts, refreshIsland(), copy(text) }

const KEEP = 100;
const REPLY_MS = Number(process.env.GP_NEG_REPLY_MS) || 15 * 60_000; // how long to wait for an answer before "No reply yet"
const POLL_MS = 1000, SETTLE_MS = 1800;
const ACTIVE = new Set(["setup", "drafting", "review", "sending", "waiting", "quiet"]);
const STATUS_TEXT = { setup: "Set up", drafting: "Drafting…", review: "Waiting for you", sending: "Sending…", waiting: "Waiting for their reply", quiet: "No reply yet", done: "Finished" };

export class Negotiator extends EventEmitter {
  items = []; // newest first
  #busy = new Set();
  #base = new Map(); // id -> page text before our last message
  #inbox = new Map(); // id -> replies caught from the messages island

  constructor(ctx) {
    super();
    this.ctx = ctx;
    this.file = path.join(ctx.dir, "negotiations.json");
    try {
      // Anything mid-flight when the app closed waits for you again.
      this.items = JSON.parse(fs.readFileSync(this.file, "utf8")).map((n) => (["drafting", "sending", "waiting"].includes(n.status) ? { ...n, status: n.pending ? "review" : "quiet" } : n));
    } catch { this.items = []; }
  }

  get(id) { return this.items.find((n) => n.id === id) ?? null; }
  list() { return this.items; }
  active() { return this.items.filter((n) => ACTIVE.has(n.status)); }

  #save() {
    this.items = this.items.slice(0, KEEP);
    try { fs.writeFileSync(this.file, JSON.stringify(this.items, null, 1)); } catch (err) { console.warn("[negotiator] couldn't save:", err.message); }
    this.emit("change");
  }
  #log(n, text) { (n.events ??= []).push({ at: Date.now(), text }); n.updated = Date.now(); }

  /** A new negotiation, waiting for you to check the setup and press Start. */
  create(fields = {}, { channel = null, source = "sidebar" } = {}) {
    const n = { id: randomUUID(), created: Date.now(), updated: Date.now(), status: "setup", source, setup: cleanSetup(fields), channel, rounds: [], pending: null,
      concessions: [], outcome: null, error: null, events: [], dismissed: false };
    this.items.unshift(n);
    this.#save();
    return n;
  }

  // ---------- Channels ----------
  /** The ways a message can go: open web tabs, and conversations caught by the messages island. */
  choices() {
    const tabs = [...this.ctx.tabs.tabs.entries()].map(([id, t]) => ({ id, title: t.title || t.wc?.getURL?.() || "", url: t.wc && !t.wc.isDestroyed() ? t.wc.getURL() : "" }))
      .filter((t) => /^(https?|file):/.test(t.url));
    const msgs = (this.ctx.messages?.()?.list() ?? []).filter((m) => m.canReply).slice(0, 12)
      .map((m) => ({ id: m.id, label: `${m.label}: ${m.sender}${m.subject ? ` · ${m.subject}` : m.channel ? ` · ${m.channel}` : ""}` }));
    return { tabs, messages: msgs, tones: TONES };
  }
  /** "tab:<id>" | "msg:<id>" | "manual" → a channel. */
  channelFrom(value) {
    const v = String(value ?? "");
    if (v.startsWith("tab:")) {
      const id = isNaN(Number(v.slice(4))) ? v.slice(4) : Number(v.slice(4));
      const t = this.ctx.tabs.tabs.get(id) ?? this.ctx.tabs.tabs.get(v.slice(4));
      if (!t) return null;
      const url = t.wc.getURL();
      return { type: "tab", tabId: t.id ?? id, url, site: siteFromUrl(url), label: t.title || new URL(url).host };
    }
    if (v.startsWith("msg:")) {
      const m = this.ctx.messages?.()?.items.find((x) => x.id === v.slice(4));
      if (!m) return null;
      return { type: "message", messageId: m.id, app: m.app, sender: m.sender, server: m.server ?? null, chan: m.channel ?? null, site: siteFromUrl(m.app === "gmail" ? "https://mail.google.com" : `https://${m.app}.com`), label: `${m.label}: ${m.sender}` };
    }
    if (v === "manual") return { type: "manual", label: "You send them yourself" };
    return null;
  }
  #tabChannel(tabId) {
    if (tabId == null) return null;
    const t = this.ctx.tabs.tabs.get(tabId);
    if (!t || t.wc.isDestroyed() || !/^(https?|file):/.test(t.wc.getURL())) return null;
    return this.channelFrom(`tab:${tabId}`);
  }
  #wc(n) { return n.channel?.type === "tab" ? this.ctx.tabs.tabs.get(n.channel.tabId)?.wc ?? null : null; }

  // ---------- The flow ----------
  /** Start (from the setup card): the fields you checked, then the first draft. → { ok, error? } */
  start(id, fields = null) {
    const n = this.get(id);
    if (!n || n.status !== "setup") return { ok: false, error: "That negotiation already started." };
    if (fields) {
      n.setup = cleanSetup({ ...n.setup, ...fields, autoSend: fields.autoSend ?? false });
      if (fields.channel) n.channel = this.channelFrom(fields.channel) ?? n.channel;
    }
    const problem = setupProblem(n.setup) ?? (!n.channel ? "Pick where the messages go." : null);
    if (problem) { n.error = problem; this.#save(); return { ok: false, error: problem }; }
    n.error = null;
    this.#log(n, `Started: ${n.setup.goal} · limit ${money(n.setup.limit, n.setup)} · ${n.setup.maxRounds} rounds · ${n.channel.label}`);
    this.#draft(n);
    return { ok: true };
  }

  async #draft(n, feedback = null) {
    n.status = "drafting";
    n.pending = null;
    this.#save();
    try {
      let d = await this.#ask(n, feedback);
      if (n.status !== "drafting") return; // stopped meanwhile
      let check = this.#check(n, d);
      // One automatic redraft when the checks found something.
      if (check.flags.length) {
        const again = await this.#ask(n, check.flags.map((f) => f.text).join(" "));
        if (n.status !== "drafting") return;
        const check2 = this.#check(n, again);
        this.#log(n, `Redrafted after: ${check.flags.map((f) => f.kind).join(", ")}`);
        if (!check2.blocked || check.blocked) { d = again; check = check2; }
        d.redrafted = true;
      }
      n.pending = { ...d, check, at: Date.now() };
      if (mayAutoSend(n, d, check) && this.#permission(n, "send").policy !== "block") {
        this.#log(n, "Auto-sent (inside your limit, nothing flagged)");
        return this.#send(n, "auto");
      }
      n.status = "review";
      this.#save();
      this.ctx.notify?.(check.acceptance ? `Accept the deal? · ${n.setup.goal}` : `Approve the next message? · ${n.setup.goal}`, d.message, () => this.reveal(n.id));
    } catch (err) {
      if (n.status !== "drafting") return;
      n.status = "review";
      n.error = `Couldn't draft the message: ${err.message}`;
      this.#save();
    }
  }

  async #ask(n, feedback) {
    const out = await Promise.race([this.ctx.llm({ system: DRAFT_SYSTEM, prompt: draftPrompt(n, feedback), maxTokens: 700 }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("the AI took too long")), 120_000))]);
    const d = parseDraft(out);
    // Their offer, as the AI read it, only counts if their message really says it.
    const last = n.rounds.at(-1);
    if (last?.theirs && last.theirs.offer == null && d.theirOffer != null) last.theirs.offer = theirOfferIn(last.theirs.text, n.setup, d.theirOffer);
    return d;
  }

  #check(n, d) {
    const check = checkDraft(d, n);
    const sent = n.rounds.filter((r) => r.ours?.sent).length;
    // Out of rounds: only accepting (inside the limit) or closing is left.
    if (sent >= n.setup.maxRounds && !check.acceptance && d.action !== "walk_away")
      check.flags.push({ kind: "rounds", severity: "block", text: `That's all ${n.setup.maxRounds} rounds: accept their offer (if it's inside your limit) or walk away.` });
    check.blocked = check.flags.some((f) => f.severity === "block");
    return check;
  }

  #permission(n, category) {
    const p = this.ctx.permissions;
    if (!p || n.channel?.type === "manual") return { policy: "allow", rule: null };
    return decide(p.rules(), { site: n.channel?.site ?? "", category }, { irreversibleAsk: false });
  }

  /** You approved the draft (maybe edited). → { ok, error? } */
  async approve(id, text = null) {
    const n = this.get(id);
    if (!n || n.status !== "review" || !n.pending || this.#busy.has(id)) return { ok: false, error: "There's nothing to approve." };
    if (text != null && String(text).trim() && String(text).trim() !== n.pending.message) {
      const edited = { ...n.pending, message: String(text).trim() };
      n.pending = { ...edited, check: this.#check(n, edited), edited: true };
    }
    if (n.pending.check.blocked) { this.#save(); return { ok: false, error: n.pending.check.flags.filter((f) => f.severity === "block").map((f) => f.text).join(" ") }; }
    const perm = this.#permission(n, "send");
    if (perm.policy === "block") {
      n.error = `Your permission rules block sending on ${n.channel.site} (${ruleText(perm.rule)}). Change it on ghost://permissions.`;
      this.ctx.permissions?.record?.({ at: Date.now(), source: "negotiator", tool: "negotiation", site: n.channel.site, category: "send", what: "Negotiation message", rule: ruleText(perm.rule), decision: "block" });
      this.#save();
      return { ok: false, error: n.error };
    }
    return this.#send(n, "you");
  }

  async #send(n, by) {
    const d = n.pending;
    this.#busy.add(n.id);
    n.status = "sending";
    n.error = null;
    this.#save();
    try {
      const wc = this.#wc(n);
      let r;
      if (n.channel.type === "tab") {
        // The tab may have moved on since the negotiation started: only type into the same site.
        const now = wc && !wc.isDestroyed() ? siteFromUrl(wc.getURL()) : null;
        if (now == null || now !== (n.channel.site ?? "")) { n.status = "review"; n.error = `The tab isn't on ${n.channel.site} any more, so nothing was sent. Go back to the chat and approve again.`; this.#save(); return { ok: false, error: n.error }; }
        this.#base.set(n.id, await readChat(wc, { testHosts: this.ctx.testHosts }));
        r = await sendChat(wc, d.message, { testHosts: this.ctx.testHosts });
      } else if (n.channel.type === "message") {
        const msgs = this.ctx.messages?.();
        const latest = msgs?.items.find((m) => m.app === n.channel.app && m.sender === n.channel.sender) ?? msgs?.items.find((m) => m.id === n.channel.messageId);
        r = latest ? await msgs.reply(latest.id, d.message) : { ok: false, error: "That conversation isn't in the messages island any more." };
      } else {
        this.ctx.copy?.(d.message);
        r = { ok: true };
      }
      if (!r.ok) { n.status = "review"; n.error = r.error; this.#save(); return r; }
      this.ctx.permissions?.record?.({ at: Date.now(), source: "negotiator", tool: "negotiation", site: n.channel.site ?? "", category: "send",
        what: `Negotiation message: ${d.message.slice(0, 80)}`, rule: "Negotiator", decision: by === "auto" ? "allow" : "approved", note: by === "auto" ? "auto-send inside the limit" : "approved on the negotiation card" });
      const prev = n.rounds.map((x) => x.ours?.offer).filter((v) => v != null).at(-1);
      const offer = d.check.value ?? d.offer ?? null;
      n.rounds.push({ n: n.rounds.length + 1, ours: { text: d.message, offer, sent: true, by, at: Date.now(), action: d.check.acceptance ? "accept" : d.action, note: d.note, flags: d.check.flags }, theirs: null });
      if (prev != null && offer != null && betterThan(prev, offer, n.setup)) n.concessions.push(`Moved from ${money(prev, n.setup)} to ${money(offer, n.setup)}`);
      n.pending = null;
      if (d.check.acceptance) return this.#finish(n, "agreed", offer, `Agreed at ${money(offer, n.setup)}. Ghost-Prime doesn't pay or book anything: finish it yourself (or ask Ghost-Prime, which asks before paying).`);
      if (d.action === "walk_away") return this.#finish(n, "walked_away", null, "You walked away politely.");
      n.status = "waiting";
      n.waitingSince = Date.now();
      this.#save();
      if (n.channel.type !== "manual") this.#awaitReply(n);
      return { ok: true };
    } catch (err) {
      n.status = "review"; n.error = err.message; this.#save();
      return { ok: false, error: err.message };
    } finally { this.#busy.delete(n.id); }
  }

  async #awaitReply(n) {
    const end = Date.now() + REPLY_MS;
    const ours = n.rounds.map((r) => r.ours?.text).filter(Boolean);
    let last = "", stableSince = 0;
    while (Date.now() < end && n.status === "waiting") {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (n.status !== "waiting") return;
      let got = "";
      if (n.channel.type === "tab") {
        const wc = this.#wc(n);
        if (!wc || wc.isDestroyed()) { n.status = "quiet"; n.error = "The chat's tab was closed. Paste their reply, or stop."; this.#save(); return; }
        got = newText(this.#base.get(n.id) ?? "", await readChat(wc, { testHosts: this.ctx.testHosts }), ours);
      } else if (n.channel.type === "message") {
        got = (this.#inbox.get(n.id) ?? []).join("\n");
      }
      if (!got) continue;
      if (got !== last) { last = got; stableSince = Date.now(); continue; }
      if (Date.now() - stableSince >= SETTLE_MS - POLL_MS) { this.#inbox.delete(n.id); return this.reply(n.id, got); }
    }
    if (n.status === "waiting") { n.status = "quiet"; this.#save(); }
  }

  /** A message from a conversation in the messages island: theirs, if a negotiation is waiting on it. */
  onMessage(m) {
    for (const n of this.items) {
      if (n.channel?.type !== "message" || !["waiting", "quiet"].includes(n.status) || m.app !== n.channel.app || m.sender !== n.channel.sender) continue;
      if (n.status === "quiet") { this.reply(n.id, m.body); continue; }
      this.#inbox.set(n.id, [...(this.#inbox.get(n.id) ?? []), m.body]);
    }
  }

  /** Their reply (read from the page, caught by the island, or pasted by you): the next draft. */
  reply(id, text) {
    const n = this.get(id);
    text = String(text ?? "").trim();
    if (!n || !["waiting", "quiet"].includes(n.status) || !text) return { ok: false, error: "Nothing to add." };
    const r = n.rounds.at(-1);
    r.theirs = { text: text.slice(0, 4000), offer: theirOfferIn(text, n.setup), at: Date.now() };
    const inj = detectInjection(text);
    if (inj.length) { r.theirs.injection = inj.map((i) => i.kind); this.#log(n, "Their message contained instructions aimed at the AI; ignored."); }
    const sent = n.rounds.filter((x) => x.ours?.sent).length;
    const offer = r.theirs.offer;
    if (sent >= n.setup.maxRounds && !(offer != null && withinLimit(offer, n.setup))) {
      return this.#finish(n, "no_deal", null, `No deal after ${sent} rounds: their last offer${offer != null ? ` (${money(offer, n.setup)})` : ""} isn't inside your limit.`);
    }
    this.#draft(n);
    return { ok: true };
  }

  #finish(n, result, value, summary) {
    n.status = "done";
    n.pending = null;
    n.outcome = { result, value, at: Date.now(), summary, rounds: n.rounds.filter((r) => r.ours?.sent).length };
    this.#log(n, `${OUTCOME_TEXT[result] ?? result}: ${summary}`);
    this.#save();
    if (result === "agreed") this.ctx.notify?.(`Deal · ${n.setup.goal}`, summary, () => this.reveal(n.id));
    return { ok: true };
  }

  /** The card's other buttons. */
  act(id, action, text = "") {
    const n = this.get(id);
    if (!n) return { ok: false, error: "That negotiation is gone." };
    switch (action) {
      case "approve": return this.approve(id, text);
      case "redraft": if (n.status !== "review" && n.status !== "quiet") return { ok: false }; this.#draft(n, `The user asked for a different draft.${text ? ` Their note: ${text}` : ""}`); return { ok: true };
      case "walk": if (!ACTIVE.has(n.status) || n.status === "setup") return { ok: false }; this.#draft(n, "The user wants to walk away now: write a short, polite closing message with no new offer, action \"walk_away\"."); return { ok: true };
      case "paste": return this.reply(id, text);
      case "check": if (n.status === "quiet" && n.channel?.type !== "manual") { n.status = "waiting"; this.#save(); this.#awaitReply(n); } return { ok: true };
      case "stop": if (!ACTIVE.has(n.status)) return { ok: false }; return this.#finish(n, "stopped", null, n.status === "setup" ? "Cancelled before it started." : "You stopped it.");
      case "dismiss": n.dismissed = true; this.#save(); return { ok: true };
      case "open-tab": if (n.channel?.type === "tab" && this.ctx.tabs.tabs.has(n.channel.tabId)) this.ctx.tabs.activate(n.channel.tabId); return { ok: true };
      case "log": this.ctx.openInternal?.("negotiations"); return { ok: true };
      default: return { ok: false, error: "Unknown action." };
    }
  }

  remove(id) { this.items = this.items.filter((n) => n.id !== id || ACTIVE.has(n.status)); this.#save(); }
  clearFinished() { this.items = this.items.filter((n) => ACTIVE.has(n.status)); this.#save(); }

  /** Brings the sidebar forward on a negotiation's card. */
  reveal(id) {
    const w = this.ctx.win?.();
    if (w && !w.isDestroyed()) { if (w.isMinimized()) w.restore(); w.show(); w.webContents.focus(); }
    this.ctx.send?.("fx:open-sidebar");
    this.ctx.send?.("negotiator:focus", id);
  }

  // ---------- What the sidebar and the island show ----------
  card(n) {
    const s = n.setup;
    const sent = n.rounds.filter((r) => r.ours?.sent).length;
    const track = n.rounds.flatMap((r) => [r.ours?.offer != null ? { who: "you", value: r.ours.offer, label: money(r.ours.offer, s) } : null,
      r.theirs?.offer != null ? { who: "them", value: r.theirs.offer, label: money(r.theirs.offer, s) } : null]).filter(Boolean);
    return { id: n.id, status: n.status, statusText: STATUS_TEXT[n.status] ?? n.status, setup: s, limitText: money(s.limit, s), channel: n.channel, round: sent, error: n.error,
      rounds: n.rounds.map((r) => ({ n: r.n, ours: r.ours && { text: r.ours.text, offer: r.ours.offer, by: r.ours.by }, theirs: r.theirs && { text: r.theirs.text, offer: r.theirs.offer, injection: r.theirs.injection ?? null } })),
      track, concessions: n.concessions, outcome: n.outcome && { ...n.outcome, label: OUTCOME_TEXT[n.outcome.result] ?? n.outcome.result, valueText: money(n.outcome.value, s) },
      pending: n.pending && { message: n.pending.message, offer: n.pending.check.value, offerText: money(n.pending.check.value, s), action: n.pending.check.acceptance ? "accept" : n.pending.action,
        note: n.pending.note, flags: n.pending.check.flags, blocked: n.pending.check.blocked, edited: !!n.pending.edited } };
  }
  uiState() {
    const list = this.items.filter((n) => !n.dismissed && (ACTIVE.has(n.status) || Date.now() - (n.outcome?.at ?? 0) < 6 * 3600_000)).slice(0, 6).map((n) => this.card(n));
    return { list, choices: list.some((c) => c.status === "setup") ? this.choices() : null };
  }
  islandState() {
    const act = this.active().filter((n) => n.status !== "setup");
    if (!act.length) return null;
    return act.slice(0, 3).map((n) => { const c = this.card(n); const t = c.track.filter((x) => x.who === "them").at(-1);
      return { id: c.id, goal: c.setup.goal, status: c.status, statusText: c.statusText, round: c.round, max: c.setup.maxRounds, theirs: t?.label ?? null, limit: c.limitText,
        pending: !!c.pending, accept: c.pending?.action === "accept", blocked: !!c.pending?.blocked }; });
  }
}

/** Wires the Negotiator into the app (main.js). → { negotiator, fromPrompt, toolsApi, commands, page, islandState, islandAct } */
export function setupNegotiator(ctx) {
  const neg = new Negotiator(ctx);
  const push = () => { ctx.send?.("negotiator:state", neg.uiState()); ctx.refreshIsland?.(); };
  let timer = null;
  const soon = () => { timer ??= setTimeout(() => { timer = null; push(); }, 80); };
  neg.on("change", soon);
  ctx.tabs.on?.("change", () => { if (neg.items.some((n) => n.status === "setup" && !n.dismissed)) soon(); });
  const msgs = ctx.messages?.();
  msgs?.on?.("new", (m) => neg.onMessage(m));
  msgs?.on?.("change", () => { if (neg.items.some((n) => n.status === "setup" && !n.dismissed)) soon(); });

  const fromUi = (e) => e.sender === ctx.win?.()?.webContents;
  ipcMain.on("negotiator:get", (e) => { if (fromUi(e)) e.sender.send("negotiator:state", neg.uiState()); });
  ipcMain.on("negotiator:start", async (e, { id, fields } = {}) => {
    if (!fromUi(e)) return;
    const r = neg.start(String(id), fields ?? null);
    if (!r.ok) e.sender.send("negotiator:result", { id, ...r });
  });
  ipcMain.on("negotiator:act", async (e, { id, action, text } = {}) => {
    if (!fromUi(e)) return;
    const r = await neg.act(String(id), String(action), String(text ?? ""));
    e.sender.send("negotiator:result", { id, action, ...r });
    soon();
  });

  /** "Negotiate <goal>" in the sidebar: a setup card, prefilled from what you wrote. True when it took it. */
  function fromPrompt(prompt) {
    const m = String(prompt ?? "").trim().match(/^negotiat(?:e|ion)\b\s*[:\-–—]?\s*(.{3,})$/is);
    if (!m) return false;
    const n = neg.create(guessSetup(m[1]), { channel: defaultChannel(), source: "sidebar" });
    ctx.send?.("agent:event", { type: "text", text: `Let's negotiate **${n.setup.goal}**. Check the card: your opening, a walk-away limit I'll never go past, the tone and where the messages go, then press **Start**. Every message waits for your approval unless you turn on auto-send.` });
    reveal(n);
    return true;
  }
  const defaultChannel = () => { const id = ctx.tabs.activeId; const t = ctx.tabs.tabs.get(id); return t && /^(https?|file):/.test(t.wc.getURL()) ? neg.channelFrom(`tab:${id}`) : null; };
  const reveal = (n) => { push(); setTimeout(() => neg.reveal(n.id), 50); };

  // The agent's start_negotiation (src/tools.js): a setup card you confirm, never a running negotiation.
  const toolsApi = {
    start: (o = {}) => {
      const fields = cleanSetup(o);
      const tabCh = o.tabId != null ? neg.channelFrom(`tab:${o.tabId}`) : null;
      const n = neg.create({ ...fields, autoSend: false }, { channel: tabCh ?? defaultChannel(), source: "agent" });
      reveal(n);
      const problem = setupProblem(n.setup);
      return `Set up a negotiation card in the sidebar for "${n.setup.goal}" (opening ${n.setup.opening || "not set"}, walk-away limit ${money(n.setup.limit, n.setup)}, ${n.setup.maxRounds} rounds, channel: ${n.channel?.label ?? "not picked yet"}).${problem ? ` Still needed: ${problem}` : ""} The user checks it and presses Start; the Negotiator then drafts each message for their approval. Don't type negotiation messages yourself, and never agree to or pay anything on your own.`;
    },
    list: () => neg.items.slice(0, 10).map((n) => `- ${n.setup.goal}: ${STATUS_TEXT[n.status] ?? n.status}${n.outcome ? ` (${OUTCOME_TEXT[n.outcome.result]}${n.outcome.value != null ? ` at ${money(n.outcome.value, n.setup)}` : ""})` : ""}`).join("\n") || "No negotiations yet.",
  };

  const commands = () => [
    { id: "negotiate", title: "Negotiate…", sub: "Late checkout, a discount, a counter-offer: within a limit you set", group: "Agent & tasks", icon: "chat",
      keywords: "negotiate negotiation haggle bargain discount counter offer price deal late checkout cancel subscription",
      run: () => { ctx.win?.()?.webContents.focus(); ctx.send?.("ui:ask", { text: "Negotiate ", prefill: true }); } },
    { id: "negotiations", title: "Open negotiation log", sub: "Past negotiations and their outcomes", group: "Agent & tasks", icon: "note", keywords: "negotiations log outcomes deals haggle",
      run: () => ctx.openInternal?.("negotiations") },
  ];

  function islandAct(action, arg) {
    if (action === "neg-open") return neg.reveal(String(arg));
    if (action === "neg-approve") return neg.approve(String(arg));
    if (action === "neg-log") return ctx.openInternal?.("negotiations");
  }

  // ---------- ghost://negotiations ----------
  function page(url, { action }) {
    if (url.host !== "negotiations") return null;
    const id = url.searchParams.get("id");
    if (action === "delete" && id) { neg.remove(id); return K.back("ghost://negotiations?n=deleted"); }
    if (action === "clear") { neg.clearFinished(); return K.back("ghost://negotiations?n=cleared"); }
    if (action === "open" && id) { neg.reveal(id); return K.back(`ghost://negotiations?open=${encodeURIComponent(id)}`); }
    return K.html(logPage(url));
  }

  function logPage(url) {
    const { esc, token } = K;
    const open = url.searchParams.get("open");
    const note = { deleted: "Deleted.", cleared: "Finished negotiations cleared." }[url.searchParams.get("n")] ?? "";
    const date = (ts) => new Date(ts).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const done = neg.items.filter((n) => n.outcome);
    const deals = done.filter((n) => n.outcome.result === "agreed");
    const row = (n) => {
      const c = neg.card(n), s = n.setup;
      const res = n.outcome ? c.outcome.label : c.statusText;
      const cls = n.outcome?.result ?? "active";
      const turns = n.rounds.map((r) => `${r.ours ? `<div class="ng-turn me"><b>You${r.ours.by === "auto" ? " (auto-sent)" : ""}</b>${r.ours.offer != null ? ` <span class="ng-amt">${esc(money(r.ours.offer, s))}</span>` : ""}<p>${esc(r.ours.text)}</p></div>` : ""}
        ${r.theirs ? `<div class="ng-turn them"><b>Them</b>${r.theirs.offer != null ? ` <span class="ng-amt">${esc(money(r.theirs.offer, s))}</span>` : ""}<p>${esc(r.theirs.text)}</p>${r.theirs.injection ? '<small class="ng-warn">Contained instructions aimed at the AI (ignored)</small>' : ""}</div>` : ""}`).join("");
      return `<details class="card ng ng-${esc(cls)}" id="n-${esc(n.id)}"${open === n.id ? " open" : ""}><summary>
          <span class="ng-dot"></span><span class="main"><b>${esc(s.goal)}</b><small>${esc(date(n.created))} · ${esc(n.channel?.label ?? "no channel")} · ${c.round}/${s.maxRounds} rounds · limit ${esc(c.limitText)}</small></span>
          <span class="ng-res">${esc(res)}${n.outcome?.value != null ? ` · ${esc(c.outcome.valueText)}` : ""}</span></summary>
        ${n.outcome?.summary ? `<p class="ng-sum">${esc(n.outcome.summary)}</p>` : ""}
        <p class="ng-meta">Opening: ${esc(s.opening || "—")} · ${s.better === "lower" ? "the most you'd pay" : "the least you'd take"}: ${esc(c.limitText)} · tone: ${esc(s.tone)}${s.autoSend ? " · auto-send on" : ""}</p>
        ${c.track.length ? `<p class="ng-track">${c.track.map((t) => `<span class="${t.who}">${t.who === "you" ? "You" : "Them"} ${esc(t.label)}</span>`).join("<i>→</i>")}</p>` : ""}
        ${n.concessions.length ? `<p class="ng-meta">Concessions: ${n.concessions.map(esc).join(" · ")}</p>` : ""}
        <div class="ng-turns">${turns || "<p class='ng-meta'>No messages yet.</p>"}</div>
        <p class="btns">${ACTIVE.has(n.status) ? `<a class="gp-btn gp-btn-primary sm" href="ghost://negotiations/open?id=${esc(n.id)}&t=${token}">Open the card</a>`
          : `<a class="gp-btn gp-btn-glass sm" href="ghost://negotiations/delete?id=${esc(n.id)}&t=${token}">Delete</a>`}</p></details>`;
    };
    return K.page({ title: "Negotiations", theme: ctx.theme?.(), style: STYLE, body: `
      <h1>Negotiations<span>.</span></h1>
      <p class="lede">Every negotiation Ghost-Prime ran for you, with what was said and how it ended. Start one with <b>Negotiate …</b> in the sidebar or Ctrl+K → Negotiate…. It never goes past your walk-away limit, and an acceptance always waits for you.</p>
      ${note ? `<div class="card" style="padding:12px 16px">${esc(note)}</div>` : ""}
      <p class="ng-stats"><span><b>${neg.items.length}</b> negotiations</span><span><b>${deals.length}</b> deals</span><span><b>${done.filter((n) => n.outcome.result !== "agreed").length}</b> without a deal</span></p>
      ${neg.items.length ? neg.items.map(row).join("") : `<div class="card">${K.emptyState("No negotiations yet.", "Type “Negotiate a late checkout” in the sidebar to start one.")}</div>`}
      ${done.length ? `<div class="bar"><a class="gp-btn gp-btn-ghost sm" href="ghost://negotiations/clear?t=${token}">Clear finished</a></div>` : ""}` });
  }

  return { negotiator: neg, fromPrompt, toolsApi, commands, page, islandState: () => neg.islandState(), islandAct, push };
}

const STYLE = `
  .ng { padding: 12px 16px; }
  .ng > summary { display: flex; gap: 12px; align-items: center; cursor: pointer; list-style: none; }
  .ng > summary::-webkit-details-marker { display: none; }
  .ng .main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .ng .main b { font-size: 14px; font-weight: 600; }
  .ng .main small, .ng-meta { color: var(--gp-text-3); font-size: 12px; }
  .ng-res { font-size: 12.5px; color: var(--gp-text-2); white-space: nowrap; }
  .ng-dot { flex: none; width: 9px; height: 9px; border-radius: 50%; background: var(--gp-accent); }
  .ng-agreed .ng-dot { background: #46a758; } .ng-no_deal .ng-dot, .ng-walked_away .ng-dot { background: var(--gp-text-3); } .ng-stopped .ng-dot, .ng-error .ng-dot { background: var(--gp-danger); }
  .ng-sum { font-size: 13px; margin: 10px 0 4px; }
  .ng-track { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 12px; margin: 8px 0; }
  .ng-track span { padding: 3px 8px; border-radius: 8px; background: var(--gp-hover); } .ng-track span.you { box-shadow: inset 0 0 0 1px var(--gp-accent); }
  .ng-track i { color: var(--gp-text-3); font-style: normal; }
  .ng-turns { display: flex; flex-direction: column; gap: 6px; margin: 8px 0; }
  .ng-turn { padding: 8px 12px; border-radius: 12px; background: var(--gp-glass-1); font-size: 13px; max-width: 85%; }
  .ng-turn.me { align-self: flex-end; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--gp-accent) 40%, transparent); }
  .ng-turn p { margin: 4px 0 0; white-space: pre-wrap; } .ng-amt { font-size: 11.5px; color: var(--gp-text-2); }
  .ng-warn { color: var(--gp-danger); font-size: 11.5px; }
  .ng-stats { display: flex; gap: 16px; font-size: 13px; color: var(--gp-text-2); }`;
