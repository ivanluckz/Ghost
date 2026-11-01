import { safeStorage } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { internalKit as K } from "./internal.js";
import { appOf } from "../src/message-filter.js";
import { wrapUntrusted, detectInjection } from "../src/untrusted.js";
import { decide, ruleText } from "../src/permissions.js";
import { APPS, prefsOf, contactKey, contactLabel, emptyStats, learn, addExample, profileOf, describe, confidence, gate, autoSendOn,
  draftPrompt, DRAFT_SYSTEM, MIN_SAMPLES, risksOf } from "../src/twin.js";

// Digital twin for your inbox (logic: src/twin.js). Opt-in and on this computer:
//  - learns from your own sent messages: replies you send from the island, and (only for the apps
//    you allow) the messages you sent that are visible in your open Discord / Gmail / Instagram
//    tabs, read by a careful read-only page reader in an isolated world;
//  - keeps a compact profile (counters, no message bodies) and a few anonymised examples in
//    twin.bin in the account folder, encrypted with the system keychain (safeStorage) like the Vault;
//  - makes Suggest draft "in your voice", with a confidence score;
//  - auto-sends low-stakes routine replies only where you turned it on, above the threshold,
//    within a daily cap, after a 10-second undo in the island; never for money, plans,
//    commitments, unknown senders or anything the injection detector flags.
// ghost://twin shows what it learned, the examples, the settings, the auto-send log and "Forget everything".
//
// ctx: { dir, settings, saveSettings, messages, llm(o), local() → bool, send, refreshIsland, hidePanel, openInternal,
//        tabs, panels, store, permissions?, undoMs? }

const UNDO_MS = Number(process.env.GP_TWIN_UNDO_MS) || 10_000;
const LOG_KEEP = 100, SEEN_KEEP = 3000;
const READ_EVERY = 5 * 60_000;
const LABEL = { discord: "Discord", gmail: "Gmail", instagram: "Instagram" };

// ---------- The page reader: runs in an isolated world, reads only, returns your own messages ----------
// It never clicks, scrolls, types or navigates. At most 40 messages of 600 characters.
const READER = (app, me) => `(() => {
  const me = ${JSON.stringify(String(me ?? "").trim().toLowerCase())};
  const out = [];
  const seen = (el) => el && (el.offsetParent !== null || el.getClientRects().length);
  const text = (el) => { if (!el) return ""; const c = el.cloneNode(true); c.querySelectorAll("blockquote,.gmail_quote,[class*=repliedMessage],[class*=embed],script,style").forEach((x) => x.remove());
    return (c.innerText || c.textContent || "").replace(/\\u00a0/g, " ").trim().slice(0, 600); };
  const push = (t) => { if (t && out.length < 40) out.push(t); };
  if (${JSON.stringify(app)} === "discord") {
    if (!me) return { texts: [], why: "name" };
    let author = "";
    for (const li of document.querySelectorAll('[id^="chat-messages-"]')) {
      const u = li.querySelector('[id^="message-username-"], h3 [class*="username"]');
      if (u) author = (u.innerText || u.textContent || "").trim().toLowerCase();
      const body = li.querySelector('[id^="message-content-"]');
      if (author && author === me && seen(body)) push(text(body));
    }
  } else if (${JSON.stringify(app)} === "gmail") {
    if (!me) return { texts: [], why: "name" };
    for (const msg of document.querySelectorAll(".adn")) {
      const from = msg.querySelector(".gD");
      const who = ((from && (from.getAttribute("email") || from.innerText)) || "").trim().toLowerCase();
      const body = msg.querySelector(".a3s");
      if (who && (who === me || who.includes(me)) && seen(body)) push(text(body));
    }
  } else if (${JSON.stringify(app)} === "instagram") {
    // Your bubbles sit on the right of the conversation.
    const pane = document.querySelector('[aria-label^="Messages in conversation"], [role="main"] [role="grid"], [role="main"]');
    if (!pane) return { texts: [] };
    const box = pane.getBoundingClientRect();
    for (const el of pane.querySelectorAll('div[dir="auto"]')) {
      if (el.querySelector('div[dir="auto"]') || !seen(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width && r.right > box.right - box.width * 0.2 && r.left > box.left + box.width * 0.35) push(text(el));
    }
  }
  return { texts: out };
})()`;

export function setupTwin(ctx) {
  const { messages } = ctx;
  const file = path.join(ctx.dir, "twin.bin");
  const prefs = () => prefsOf(ctx.settings.twin);
  const setPrefs = (patch) => { ctx.settings.twin = { ...prefs(), ...patch }; ctx.saveSettings(); ctx.refreshIsland?.(); };

  // ---------- Storage: one file, encrypted as a whole when the system has a keychain ----------
  const blank = () => ({ v: 1, stats: emptyStats(), examples: [], seen: [], log: [], daily: { day: "", n: 0 } });
  let locked = false;
  const encrypted = () => { try { return safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== "basic_text"; } catch { return false; } };
  function load() {
    let raw;
    try { raw = fs.readFileSync(file); } catch { return blank(); }
    try {
      const text = raw.subarray(0, 4).toString() === "GPT0" ? raw.subarray(4).toString("utf8") : safeStorage.decryptString(raw);
      return { ...blank(), ...JSON.parse(text) };
    } catch (err) { console.warn("[twin] could not unlock:", err.message); locked = true; return blank(); }
  }
  let data = load();
  let saveTimer = null;
  function save(now = false) {
    if (locked) return;
    clearTimeout(saveTimer);
    const write = () => {
      try {
        const json = JSON.stringify(data);
        const buf = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(json) : Buffer.concat([Buffer.from("GPT0"), Buffer.from(json)]);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, buf);
      } catch (err) { console.warn("[twin] could not save:", err.message); }
    };
    if (now) write(); else saveTimer = setTimeout(write, 400);
  }
  const profile = () => profileOf(data.stats);
  const today = () => new Date().toISOString().slice(0, 10);
  const sentToday = () => (data.daily.day === today() ? data.daily.n : 0);
  const hash = (s) => crypto.createHash("sha256").update(String(s).trim().toLowerCase()).digest("base64").slice(0, 16);
  const log = (entry) => { data.log.unshift({ at: Date.now(), ...entry }); data.log = data.log.slice(0, LOG_KEEP); save(); };

  /** Learns from one message you wrote. source: "island" | "page". */
  function teach({ app, contact = "", text, source, names = [] }) {
    const p = prefs();
    text = String(text ?? "").trim();
    if (!p.learn || locked || !text || !APPS.includes(app)) return false;
    if (detectInjection(text).length) return false; // never learn from text that tries to steer an AI
    const h = hash(`${app}|${text}`);
    if (data.seen.includes(h)) return false;
    data.seen.push(h);
    if (data.seen.length > SEEN_KEEP) data.seen = data.seen.slice(-SEEN_KEEP);
    learn(data.stats, { app, contact, text, names: [...names, p.names[app]].filter(Boolean) });
    if (!risksOf(text).length) data.examples = addExample(data.examples, { app, text }, [...names, p.names[app]]);
    save();
    return true;
  }

  // ---------- Hooks on messages.js: learn from island replies; Suggest in your voice ----------
  const drafts = new Map(); // message id -> { text, score, routine, match, risks }
  let autoSending = null; // the message id an auto-send is replying to (not your own words)
  const reply = messages.reply.bind(messages);
  messages.reply = async (id, text) => {
    const m = messages.items.find((x) => x.id === id);
    const r = await reply(id, text);
    const own = autoSending !== id && String(text).trim() !== drafts.get(id)?.text; // an untouched draft isn't your words
    if (r?.ok && m && own) teach({ app: m.app, contact: contactKey(m), text, source: "island", names: [m.sender] });
    return r;
  };
  const plainSuggest = messages.suggest.bind(messages);
  const voiceReady = () => { const p = prefs(); return p.learn && p.voice && data.stats.n >= MIN_SAMPLES; };
  async function voiceDraft(m) {
    const p = prefs();
    if (p.localOnly && !ctx.local?.()) throw new Error("Voice drafts are set to stay on this computer: connect a local model on ghost://local-ai.");
    const contact = contactKey(m);
    const where = m.server ? `${m.channel} in ${m.server}` : m.subject ? `subject “${m.subject}”` : "";
    const prompt = draftPrompt({ profile: profile(), examples: data.examples, contact, from: m.sender, where, app: m.label, incoming: m.body, wrap: wrapUntrusted });
    const out = await ctx.llm({ system: DRAFT_SYSTEM, prompt, maxTokens: 200 });
    const text = String(out ?? "").trim().replace(/^["“]|["”]$/g, "").slice(0, 1000);
    const conf = confidence({ incoming: m.body, draft: text, profile: profile(), contact });
    const d = { text, ...conf, at: Date.now() };
    drafts.set(m.id, d);
    if (drafts.size > 20) drafts.delete(drafts.keys().next().value);
    return d;
  }
  messages.suggest = async (id) => {
    const m = messages.items.find((x) => x.id === id);
    if (!m || !voiceReady()) return plainSuggest(id);
    const d = await voiceDraft(m);
    ctx.refreshIsland?.();
    return d.text;
  };

  // ---------- Auto-send: a routine reply, after 10 seconds you can undo it in ----------
  const pending = new Map(); // id -> { id, msgId, app, to, text, score, sendAt, timer, contact, incoming }
  messages.on("new", (m) => { if (!m.countOnly) considerAuto(m).catch((err) => console.warn("[twin] auto-reply:", err.message)); });

  async function considerAuto(m) {
    const p = prefs(), contact = contactKey(m);
    if (!p.learn || !autoSendOn(p, m.app, contact) || !voiceReady()) return; // nothing to decide: no log line
    if (ctx.away?.()) return; // Ghost Mode answers while you're away (electron/ghost-mode.js): never both
    const incoming = String(m.body ?? "");
    const flagged = detectInjection(`${m.sender ?? ""}\n${m.subject ?? ""}\n${incoming}`).length > 0;
    const known = (data.stats.contacts[contact]?.n ?? 0) >= 1;
    const base = { app: m.app, to: m.sender, contact, incoming: incoming.slice(0, 120) };
    // Ruled out before drafting when the message alone settles it (no AI call for "lend me €50").
    const pre = gate({ prefs: p, app: m.app, contact, incoming, draft: "ok", conf: { score: 1 }, known, flagged, sentToday: sentToday() + pending.size });
    if (!pre.ok) return log({ ...base, outcome: "blocked", why: pre.why });
    // Your permission rules still apply: a "block send" rule for the app's site stops auto-replies there.
    const perm = sendRule(m.app);
    if (perm.policy === "block") return log({ ...base, outcome: "blocked", why: `your permission rules block sending on ${siteOf(m.app)} (${ruleText(perm.rule)})` });
    let d;
    try { d = await voiceDraft(m); } catch (err) { return log({ ...base, outcome: "blocked", why: `couldn't draft: ${err.message}` }); }
    const g = gate({ prefs: prefs(), app: m.app, contact, incoming, draft: d.text, conf: d, known, flagged, sentToday: sentToday() + pending.size });
    if (!g.ok) { ctx.refreshIsland?.(); return log({ ...base, draft: d.text, score: d.score, outcome: "blocked", why: g.why }); }
    const id = `tw-${crypto.randomUUID().slice(0, 8)}`;
    const item = { id, msgId: m.id, app: m.app, label: m.label, to: m.sender, contact, incoming: base.incoming, text: d.text, score: d.score, sendAt: Date.now() + UNDO_MS };
    item.timer = setTimeout(() => fire(id), UNDO_MS);
    pending.set(id, item);
    // The undo "toast": the pill pops with what will be sent; the expanded island has Undo.
    ctx.send?.("island:message", { id: m.id, label: "Auto-reply", sender: `Replying to ${m.sender} in ${Math.round(UNDO_MS / 1000)} s`, where: "open the island to undo",
      preview: `“${d.text}”`, icon: m.icon });
    ctx.refreshIsland?.();
  }

  async function fire(id) {
    const it = pending.get(id);
    if (!it) return;
    pending.delete(id);
    const p = prefs();
    if (sentToday() >= p.dailyCap || !p.learn || !autoSendOn(p, it.app, it.contact)) { ctx.refreshIsland?.(); return log({ ...strip(it), outcome: "blocked", why: "turned off or capped before sending" }); }
    if (sendRule(it.app).policy === "block") { ctx.refreshIsland?.(); return log({ ...strip(it), outcome: "blocked", why: "your permission rules block sending there" }); }
    data.daily = { day: today(), n: sentToday() + 1 };
    autoSending = it.msgId;
    let r;
    try { r = await messages.reply(it.msgId, it.text); } finally { autoSending = null; }
    if (!r?.ok) data.daily.n = Math.max(0, data.daily.n - 1);
    else ctx.permissions?.record?.({ at: Date.now(), source: "twin", tool: "auto-reply", site: siteOf(it.app), category: "send", what: `Auto-reply to ${it.to}: ${it.text.slice(0, 80)}`,
      rule: "Digital twin", decision: "allow", note: "routine auto-reply you turned on, after the 10-second undo" });
    log({ ...strip(it), outcome: r?.ok ? "sent" : "failed", why: r?.ok ? "" : r?.error ?? "" });
    ctx.refreshIsland?.();
  }
  const strip = ({ timer, sendAt, msgId, id, label, ...rest }) => rest;
  const siteOf = (app) => (app === "gmail" ? "mail.google.com" : `${app}.com`);
  const sendRule = (app) => (ctx.permissions ? decide(ctx.permissions.rules(), { site: siteOf(app), category: "send" }, { irreversibleAsk: false }) : { policy: "allow", rule: null });

  function undo(id) {
    const it = id ? pending.get(id) : [...pending.values()].at(-1);
    if (!it) return false;
    clearTimeout(it.timer);
    pending.delete(it.id);
    log({ ...strip(it), outcome: "undone", why: "you pressed Undo" });
    // A message you undid: it goes back to you, with the draft in its reply box.
    ctx.refreshIsland?.();
    return true;
  }

  // ---------- Reading your sent messages from open tabs (only the apps you allowed) ----------
  async function readPages(only = null) {
    const p = prefs();
    if (!p.learn) return { added: 0, read: 0, note: "Turn learning on first." };
    let added = 0, read = 0;
    const notes = [];
    const wcs = [...(ctx.tabs?.tabs?.values() ?? [])].map((t) => t.wc).concat((ctx.panels?.all?.() ?? []).map((x) => x.wc)).filter((wc) => wc && !wc.isDestroyed());
    for (const wc of wcs) {
      const app = appOf(wc.getURL(), messages.testHosts ?? {});
      if (!app || !p.readPages[app] || (only && app !== only)) continue;
      const me = p.names[app] || (app === "discord" ? messages.prefs.discord.myName : "");
      if (!me && app !== "instagram") { notes.push(`Add your ${LABEL[app]} name first.`); continue; }
      let res;
      try { res = await wc.executeJavaScriptInIsolatedWorld(1078, [{ code: READER(app, me) }]); } catch { continue; }
      for (const t of (res?.texts ?? []).slice(0, 40)) {
        if (typeof t !== "string") continue;
        read++;
        if (teach({ app, text: t, source: "page" })) added++;
      }
    }
    return { added, read, note: notes[0] ?? "" };
  }
  const reader = setInterval(() => { if (APPS.some((a) => prefs().readPages[a]) && prefs().learn) readPages().catch(() => {}); }, READ_EVERY);
  reader.unref?.();

  function forget() {
    for (const it of pending.values()) clearTimeout(it.timer);
    pending.clear();
    drafts.clear();
    data = blank();
    locked = false;
    try { fs.rmSync(file, { force: true }); } catch {}
    const p = prefs();
    setPrefs({ autoSend: { ...p.autoSend, contacts: {} } });
  }

  // ---------- The island (ui/twin-island.js) ----------
  function islandState() {
    const p = prefs();
    if (!p.learn && !pending.size) return null;
    return { learn: p.learn, voice: p.voice, ready: voiceReady(), samples: data.stats.n,
      pending: [...pending.values()].map((x) => ({ id: x.id, msgId: x.msgId, to: x.to, label: x.label, text: x.text, score: x.score, sendAt: x.sendAt, total: UNDO_MS })),
      drafts: Object.fromEntries([...drafts].map(([id, d]) => [id, { score: d.score, routine: d.routine, match: d.match, risky: d.risks.length > 0 }])) };
  }
  function act(action, arg) {
    switch (action) {
      case "twin-undo": return undo(arg ? String(arg) : null);
      case "twin-voice": setPrefs({ voice: !!arg }); return;
      case "twin-open": ctx.hidePanel?.(); return ctx.openInternal("twin");
    }
  }

  const commands = () => [
    { id: "twin", title: "Open digital twin", sub: "How you write, drafts in your voice, auto-replies", group: "Messages & phone", icon: "full", run: () => ctx.openInternal("twin"),
      keywords: "digital twin voice style auto reply auto-send drafts learn writing inbox" },
    { id: "twin-voice", title: `${prefs().voice ? "Turn off" : "Turn on"} drafts in my voice`, group: "Messages & phone", icon: "full", run: () => setPrefs({ voice: !prefs().voice }),
      keywords: "digital twin voice suggest drafts style" },
    ...(pending.size ? [{ id: "twin-undo", title: "Undo the auto-reply", sub: [...pending.values()].at(-1).text, group: "Messages & phone", icon: "full", run: () => undo(null), keywords: "undo auto reply twin cancel" }] : []),
  ];

  // ---------- ghost://twin ----------
  // Not async: other hosts must get null back at once, so the next page in main.js's chain is tried.
  function page(url, o) { return url.host === "twin" ? servePage(url, o) : null; }
  async function servePage(url, { action, form }) {
    const { back } = K;
    const to = (n) => back(`ghost://twin${n ? `?n=${encodeURIComponent(n)}` : ""}`);
    if (action === "save" && form) {
      const p = prefs();
      const contacts = { ...p.autoSend.contacts };
      for (const [k, v] of form) if (k.startsWith("c:")) { const key = k.slice(2); if (v === "on") contacts[key] = true; else if (v === "off") contacts[key] = false; else delete contacts[key]; }
      setPrefs({
        learn: form.has("learn"), voice: form.has("voice"), localOnly: form.has("localOnly"),
        readPages: Object.fromEntries(APPS.map((a) => [a, form.has(`read:${a}`)])),
        names: Object.fromEntries(APPS.map((a) => [a, String(form.get(`name:${a}`) ?? "").trim().slice(0, 80)])),
        autoSend: { apps: Object.fromEntries(APPS.map((a) => [a, form.has(`auto:${a}`)])), contacts },
        threshold: Number(form.get("threshold")) / 100, dailyCap: Number(form.get("dailyCap")),
      });
      return to("saved");
    }
    if (action === "read") { const r = await readPages(); return to(r.note || `read:${r.read}:${r.added}`); }
    if (action === "forget") { forget(); return to("forgot"); }
    if (action === "example-delete") { data.examples.splice(Number(url.searchParams.get("i")), 1); save(); return to(""); }
    if (action === "log-clear") { data.log = []; save(); return to(""); }
    if (action === "undo") { undo(url.searchParams.get("id")); return to("undone"); }
    return K.html(render(url.searchParams.get("n") ?? "", url.searchParams.get("confirm") === "1"));
  }

  function render(n, confirm) {
    const { esc, token: T } = K;
    const p = prefs(), pr = profile();
    const read = /^read:(\d+):(\d+)$/.exec(n);
    const notice = read ? `Read ${read[1]} of your messages in open tabs; learned from ${read[2]} new one${read[2] === "1" ? "" : "s"}.`
      : { saved: "Saved.", forgot: "Forgotten: the profile, examples and log are gone from this computer.", undone: "Undone." }[n] ?? (n || "");
    const box = (name, on, title, hint = "") => `<label class="tw-opt"><input type="checkbox" name="${name}"${on ? " checked" : ""}><span><b>${title}</b>${hint ? `<small>${hint}</small>` : ""}</span></label>`;
    const ai = ctx.local?.() ? "your local model (nothing leaves this computer)" : p.localOnly ? "nothing yet: connect a local model" : "your cloud AI (the message and your style profile are sent to it)";
    const lines = describe(pr);
    const contacts = pr.contacts.slice(0, 30);
    const seenContacts = [...new Set([...contacts.map((c) => c.key), ...Object.keys(p.autoSend.contacts)])];
    const sel = (key) => { const v = p.autoSend.contacts[key]; const o = (val, l) => `<option value="${val}"${(v === true ? "on" : v === false ? "off" : "") === val ? " selected" : ""}>${l}</option>`;
      return `<select class="tw-sel" name="c:${esc(key)}">${o("", "App setting")}${o("on", "Auto-send on")}${o("off", "Never auto-send")}</select>`; };
    const when = (ts) => new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const pend = [...pending.values()];
    return K.page({ title: "Digital twin", theme: ctx.store?.theme, style: STYLE, body: `<h1>Digital twin<span>.</span></h1>
      <p class="lede">Ghost-Prime learns how <i>you</i> write, from messages you send, and drafts replies in your voice. It's off until you turn it on, it learns on this computer, and what it keeps is a short profile and a few anonymised examples, encrypted ${encrypted() ? "with your system keychain" : "(no system keychain here: stored unencrypted)"}.</p>
      ${notice ? `<div class="card" role="status" style="padding:12px 16px">${esc(notice)}</div>` : ""}
      ${locked ? `<div class="card" role="alert" style="padding:12px 16px">The saved profile couldn't be unlocked this session, so nothing new is saved. Forget everything to start over.</div>` : ""}
      ${pend.map((x) => `<div class="card tw-pend" role="alert"><b>Sending “${esc(x.text)}” to ${esc(x.to)}</b> in a few seconds. <a class="gp-btn gp-btn-primary sm" href="ghost://twin/undo?id=${x.id}&t=${T}">Undo</a></div>`).join("")}
      <form method="post" action="ghost://twin/save"><input type="hidden" name="t" value="${T}">
      <div class="card danger-zone"><h2>Learning</h2>
        ${box("learn", p.learn, "Learn how I write", "From replies you send in the island, and from the apps you allow below. Never from messages others send you.")}
        ${box("voice", p.voice, "Drafts in my voice", `Suggest in the island writes like you, with a confidence score${pr.samples < MIN_SAMPLES ? ` (after ${MIN_SAMPLES} messages; ${pr.samples} so far)` : ""}. Off: the plain Suggest.`)}
        ${box("localOnly", p.localOnly, "Keep drafts on this computer", "Only draft with the local model (ghost://local-ai).")}
        <p class="tw-note">Drafts are written by ${esc(ai)}.</p>
        <h2 style="font-size:13px;margin:16px 0 6px">Also read my sent messages in open tabs</h2>
        <p class="tw-note">A read-only reader looks at the conversation you have open and takes only the messages you wrote (at most 40 at a time, every few minutes). It never clicks, scrolls or opens anything.</p>
        ${APPS.map((a) => `<div class="tw-row">${box(`read:${a}`, p.readPages[a], LABEL[a])}
          ${a === "instagram" ? '<small class="tw-note">Your messages are the ones on the right.</small>' : `<input class="tw-field" name="name:${a}" value="${esc(p.names[a] || (a === "discord" ? messages.prefs.discord.myName : ""))}" placeholder="${a === "gmail" ? "your address" : "your Discord name"}" aria-label="Your ${LABEL[a]} ${a === "gmail" ? "address" : "name"}">`}</div>`).join("")}
      </div>
      <div class="card danger-zone"><h2>Auto-send routine replies</h2>
        <p class="tw-note">Off everywhere until you turn it on. Only short, no-stakes replies (“lol yeah”, “on my way”, “thanks!”) to people you've written to before, above the confidence below, at most ${p.dailyCap} a day, and always after a ${Math.round(UNDO_MS / 1000)}-second Undo in the island. <b>Never</b> for money, plans or times, requests or promises, private details, unknown senders, or anything the injection detector flags.</p>
        ${APPS.map((a) => box(`auto:${a}`, p.autoSend.apps[a], `Auto-send on ${LABEL[a]}`)).join("")}
        <div class="tw-grid"><span>Confidence needed</span><span><input type="range" name="threshold" min="50" max="99" value="${Math.round(p.threshold * 100)}" oninput="this.nextElementSibling.textContent=this.value+'%'"> <output>${Math.round(p.threshold * 100)}%</output></span>
          <span>Daily cap</span><input class="tw-field" style="width:90px" type="number" min="0" max="100" name="dailyCap" value="${p.dailyCap}"></div>
        ${seenContacts.length ? `<h2 style="font-size:13px;margin:16px 0 6px">People and servers</h2><div class="tw-grid">${seenContacts.map((k) => `<span>${esc(contactLabel(k))}</span>${sel(k)}`).join("")}</div>` : ""}
      </div>
      <div class="btns" style="margin:0 0 18px"><button class="gp-btn gp-btn-primary sm" type="submit">Save</button>
        <a class="gp-btn gp-btn-glass sm" href="ghost://twin/read?t=${T}" title="Read the messages you sent in the open tabs you allowed">Read open tabs now</a></div>
      </form>
      <div class="card"><h2>What it learned</h2>
        ${lines.length ? `<p class="tw-note">From ${pr.samples} of your messages${Object.keys(pr.apps).length ? ` (${Object.entries(pr.apps).map(([a, c]) => `${LABEL[a] ?? a} ${c}`).join(", ")})` : ""}.</p><ul class="tw-list">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`
          : K.emptyState("Nothing yet.", p.learn ? "Reply to a message from the island, or allow an app above." : "Turn on “Learn how I write” to start.")}
        ${contacts.length ? `<h2 style="font-size:13px;margin:14px 0 6px">With each person</h2>${contacts.map((c) => `<div class="row"><div class="main"><b>${esc(contactLabel(c.key))}</b><small>${c.n} message${c.n === 1 ? "" : "s"} · ${c.style} · about ${Math.round(c.avgWords)} words${c.greeting ? ` · “${esc(c.greeting)}”` : ""}${c.emojiRate >= 0.2 ? " · emoji" : ""}</small></div></div>`).join("")}` : ""}
      </div>
      <div class="card"><h2>Examples</h2><p class="tw-note">A few of your messages, with names, numbers, addresses and links taken out. Drafts use them to sound like you.</p>
        ${data.examples.length ? data.examples.map((e, i) => `<div class="row"><div class="main"><b class="tw-ex">${esc(e.text)}</b><small>${esc(LABEL[e.app] ?? e.app)}</small></div>
          <a class="gp-ibtn sm del" title="Remove" aria-label="Remove example" href="ghost://twin/example-delete?i=${i}&t=${T}">${K.ICON.x}</a></div>`).join("") : K.emptyState("No examples yet.")}
      </div>
      <div class="card"><h2>Auto-send log</h2>
        ${data.log.length ? `<div class="tw-log">${data.log.slice(0, 40).map((x) => `<div class="row"><time>${esc(when(x.at))}</time><div class="main"><b><span class="tw-tag is-${esc(x.outcome)}">${esc(x.outcome)}</span> ${x.draft || x.text ? `“${esc(x.draft || x.text)}”` : ""} → ${esc(x.to ?? "")}</b>
          <small>${esc(LABEL[x.app] ?? x.app ?? "")} · “${esc(x.incoming ?? "")}”${x.score != null ? ` · ${Math.round(x.score * 100)}%` : ""}${x.why ? ` · ${esc(x.why)}` : ""}</small></div></div>`).join("")}</div>
          <div class="btns"><a class="gp-btn gp-btn-ghost sm" href="ghost://twin/log-clear?t=${T}">Clear log</a></div>` : K.emptyState("Nothing auto-sent or held back yet.")}
      </div>
      <div class="card danger-zone"><h2>Forget everything</h2><p>Deletes the profile, the examples and the log from this computer, and the per-person auto-send choices. Your settings above stay.</p>
        <div class="btns">${confirm ? `<a class="gp-btn gp-btn-glass sm" href="ghost://twin">Cancel</a><a class="gp-btn gp-btn-primary sm" id="forget-yes" href="ghost://twin/forget?t=${T}">Yes, forget everything</a>`
          : '<a class="gp-btn gp-btn-glass sm" id="forget" href="ghost://twin?confirm=1">Forget everything</a>'}</div></div>` });
  }

  return { islandState, act, page, commands, readPages, undo, forget, teach, prefs, setPrefs, profile, get data() { return data; }, pending };
}

const STYLE = `.tw-opt { display: flex; gap: 10px; align-items: flex-start; padding: 7px 0; cursor: pointer; }
  .tw-opt input { margin-top: 3px; accent-color: var(--gp-accent); }
  .tw-opt b { display: block; font-weight: 600; font-size: 13.5px; } .tw-opt small { display: block; font-size: 12px; color: var(--gp-text-3); margin-top: 2px; }
  .tw-note { font-size: 12.5px; color: var(--gp-text-3); margin: 4px 0 8px; }
  .tw-row { display: flex; gap: 14px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
  .tw-field { height: 32px; padding: 0 12px; border-radius: 10px; border: 0; color: var(--gp-text-1); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: inherit; outline: 0; width: 220px; }
  .tw-sel { height: 30px; padding: 0 10px; border-radius: 9px; border: 0; color: var(--gp-text-1); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: inherit; }
  .tw-grid { display: grid; grid-template-columns: 1fr auto; gap: 8px 14px; align-items: center; font-size: 13px; margin-top: 8px; }
  .tw-grid input[type=range] { accent-color: var(--gp-accent); vertical-align: middle; }
  .tw-list { margin: 0; padding-left: 18px; font-size: 13.5px; line-height: 1.75; color: var(--gp-text-1); }
  .tw-ex { font-weight: 500 !important; white-space: normal !important; }
  .tw-tag { font: 600 10.5px/1 var(--gp-mono); text-transform: uppercase; letter-spacing: .04em; padding: 3px 6px; border-radius: 6px; background: var(--gp-glass-1); color: var(--gp-text-2); }
  .tw-tag.is-sent { color: #3ddc97; } .tw-tag.is-blocked, .tw-tag.is-failed { color: #ff6b7a; } .tw-tag.is-undone { color: #f5b942; }
  .tw-log .row b { white-space: normal; font-weight: 500; font-size: 13px; }
  .tw-pend { padding: 12px 16px; display: flex; gap: 12px; align-items: center; justify-content: space-between; }`;
