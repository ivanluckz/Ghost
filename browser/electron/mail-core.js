// The mail checker's logic, with no Electron in it (tested by test/mail.js and test/mail-reader.js):
// reading Gmail's own page (its title and its unread rows), tidying them, what is new since the last
// look, quiet hours and mute, when a check may run, and the words of a notification, the island
// moment and the read-aloud. electron/mail.js does the loading, timing and showing.
//
// Settings (settings.mail): { on (always true: the checker is part of the browser), everyMinutes, notify,
//   quiet: { from, to } ("HH:MM" or null), readAloud, whenClosed, mutedUntil (ms; -1 = off until turned on),
//   accounts: [{ index, email }] }
// A reading (what the page reader returns): { kind: "inbox" | "signed-out" | "other" | "loading" | "unknown",
//   title, account, count, rows: [raw rows], hash, confidence 0..1, notes: [what fell back] }
// An account's state: { index, email, status: "ok" | "signed-out" | "unreadable", count, rows, checkedAt, source, confidence }

export const DEFAULTS = Object.freeze({ on: true, everyMinutes: 10, notify: true, quiet: { from: null, to: null }, readAloud: false, whenClosed: true, mutedUntil: 0, accounts: [] });
export const MIN_EVERY = 5, MAX_EVERY = 120;
export const TAB_READ_MS = 30_000; // an open Gmail tab is read at most this often (it is only a few DOM lookups)
export const MAX_BACKOFF_MS = 3_600_000;
export const MAX_ACCOUNTS = 6;
export const SEEN_CAP = 300;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const CONTROL = /[\u0000-\u001f\u007f\u0080-\u009f​-‏‪-‮⁦-⁩﻿]/g;
/** Text from a mail, made safe to show anywhere: no control or direction-changing characters, one line. */
export const tidy = (s, max = 200) => String(s ?? "").replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max);

export function cleanMail(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const every = Math.round(Number(r.everyMinutes));
  const q = r.quiet ?? {};
  const quietOk = TIME.test(q.from ?? "") && TIME.test(q.to ?? "");
  const accounts = (Array.isArray(r.accounts) ? r.accounts : [])
    .filter((a) => a && Number.isInteger(a.index) && a.index >= 0 && a.index < MAX_ACCOUNTS && typeof a.email === "string" && a.email.includes("@"))
    .map((a) => ({ index: a.index, email: tidy(a.email, 120).toLowerCase() }));
  const muted = Number(r.mutedUntil);
  return {
    on: true, // part of the browser: it is muted, never removed
    everyMinutes: Number.isFinite(every) && every > 0 ? Math.min(MAX_EVERY, Math.max(MIN_EVERY, every)) : DEFAULTS.everyMinutes,
    notify: r.notify !== false,
    quiet: quietOk ? { from: q.from, to: q.to } : { from: null, to: null },
    readAloud: r.readAloud === true,
    whenClosed: r.whenClosed !== false,
    mutedUntil: Number.isFinite(muted) && (muted > 0 || muted === -1) ? muted : 0,
    accounts,
  };
}

/**
 * Gmail's tab title: "Inbox (3) - name@x.com - Gmail". It runs inside the page too (see readerScript), so it
 * uses nothing outside itself. count: the number in brackets, 0 when there is none; label: what comes first
 * (the folder, or a mail's subject when a thread is open).
 */
export function parseTitle(title) {
  const none = { gmail: false, count: null, account: null, label: "" };
  try {
    const t = String(title ?? "").replace(/ | /g, " ").trim();
    const m = t.match(/^(.*?)\s+-\s+([^\s@]+@[^\s@]+\.[^\s@]+)\s+-\s+(Gmail|Mail)$/);
    if (!m) return none;
    const c = m[1].match(/^(.*?)\s*\((\d[\d.,\s]*)\)\s*$/);
    const label = (c ? c[1] : m[1]).trim();
    const count = c ? Number(c[2].replace(/[^\d]/g, "")) : 0;
    return { gmail: true, count: Number.isFinite(count) ? count : null, account: m[2].toLowerCase(), label };
  } catch { return none; }
}

/**
 * Reads Gmail's own page, whatever it can find, and never throws. Written to run inside the page, so it uses
 * nothing from this file: it takes the document and the title parser. Google changes its markup, so each
 * piece has fallbacks; `confidence` says how much of the picture agreed (the title's count, the rows, and
 * whether they match), and `notes` says which fallbacks were used.
 */
export function readGmailPage(doc, parse) {
  const out = { kind: "unknown", title: "", account: null, count: null, rows: [], hash: "", confidence: 0, notes: [] };
  try {
    const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
    const q1 = (root, sels) => { for (const s of sels) { try { const e = root.querySelector(s); if (e) return e; } catch {} } return null; };
    const loc = doc.location ?? {};
    out.title = clean(doc.title, 200);
    out.hash = clean(loc.hash, 80);
    const host = String(loc.hostname ?? "");
    const t = parse(doc.title);
    out.account = t.account;
    const anyRows = doc.querySelectorAll("tr.zA").length;

    // Signed out: Google's sign-in page, or an email field and no mailbox.
    const signIn = /(^|\.)accounts\.google\.[a-z.]+$/.test(host) || !!q1(doc, ["#identifierId", "input[type=email][name=identifier]"]);
    if (!t.gmail && !anyRows && (signIn || /^(sign in|inloggen|iniciar sesi|anmelden|connexion)\b/i.test(out.title))) {
      out.kind = "signed-out"; out.confidence = 1; return out;
    }
    // A page still starting up shows "Gmail" and a loading note.
    if (!t.gmail && !anyRows) {
      out.kind = /^gmail$/i.test(out.title) || !!doc.getElementById("loading") || doc.readyState === "loading" ? "loading" : "unknown";
      return out;
    }

    // Which view: the inbox list is "#inbox" or no hash; "#inbox/<id>" is a mail, "#search/..." a search.
    const h = out.hash.replace(/^#/, "");
    const list = h === "" || /^inbox(\?.*)?$/i.test(h);
    if (!anyRows && t.gmail && !list) { out.kind = "other"; out.account = t.account; return out; }
    out.kind = "inbox";
    out.count = t.gmail ? (list || /\(\d/.test(out.title) || t.count > 0 ? t.count : null) : null;

    // Unread rows: Gmail marks them tr.zA.zE. Fallbacks: its bold sender (.zF) or subject (.bqe) styling.
    let els = [...doc.querySelectorAll("tr.zA.zE")];
    if (!els.length) {
      const bold = [...doc.querySelectorAll("tr.zA")].filter((r) => !r.classList.contains("yO") && q1(r, [".zF", ".bqe"]));
      if (bold.length) { els = bold; out.notes.push("rows: bold fallback"); }
    }
    for (const r of els.slice(0, 60)) {
      const who = q1(r, [".yX .yW span[email]", ".yW span[email]", "span[email]", ".yW span", ".yX span"]);
      const subj = q1(r, [".y6 span.bog", "span.bog", ".bog", ".y6"]);
      const snip = q1(r, [".y2", ".xT .y2"]);
      const when = q1(r, [".xW span[title]", "td.xW span", ".xW"]);
      const idEl = r.hasAttribute("data-legacy-thread-id") || r.hasAttribute("data-thread-id") ? r : q1(r, ["[data-legacy-thread-id]", "[data-thread-id]"]);
      out.rows.push({
        legacyId: clean(idEl?.getAttribute("data-legacy-thread-id"), 40),
        dataId: clean(idEl?.getAttribute("data-thread-id"), 60),
        sender: clean(who?.getAttribute("name") || who?.textContent, 120),
        senderEmail: clean(who?.getAttribute("email"), 120),
        subject: clean(subj?.textContent, 240),
        snippet: clean(snip?.textContent, 300),
        time: clean(when?.getAttribute("title") || when?.textContent, 80),
        timeText: clean(when?.textContent, 40),
      });
      if (!who?.getAttribute("email")) out.notes.push("sender: no email attribute");
      if (!q1(r, [".y6 span.bog"])) out.notes.push("subject: fallback");
    }
    out.notes = [...new Set(out.notes)];

    // How much agrees: the title's count, readable rows, and the two matching.
    let c = 0;
    if (out.count != null) c += 0.4;
    const readable = out.rows.length > 0 && out.rows.every((r) => r.subject && (r.sender || r.senderEmail));
    if (readable || (out.rows.length === 0 && out.count === 0)) c += 0.4;
    if (out.count != null && (out.rows.length === out.count || (out.count > out.rows.length && out.rows.length >= 15))) c += 0.2;
    if (out.count > 0 && !out.rows.length) out.notes.push("rows: none found though the title counts mail");
    if (out.notes.some((n) => n.startsWith("rows: bold"))) c = Math.min(c, 0.8);
    out.confidence = Math.round(c * 100) / 100;
    return out;
  } catch (err) {
    return { ...out, kind: "unknown", confidence: 0, notes: [...out.notes, `reader error: ${String(err?.message ?? err).slice(0, 80)}`] };
  }
}

/** The text the main process runs in a Gmail page. */
export const readerScript = () => `(${readGmailPage})(document, ${parseTitle})`;

/** A reading → "ok" | "signed-out" | "other" (Gmail, but not the inbox list) | "unreadable". */
export function statusOf(r) {
  if (!r) return "unreadable";
  if (r.kind === "signed-out") return "signed-out";
  if (r.kind === "other") return "other";
  if (r.kind === "inbox" && (r.confidence ?? 0) >= 0.4 && (r.count != null || (r.rows?.length ?? 0) > 0)) return "ok";
  return "unreadable";
}

// ---------- Rows ----------

/** A thread's address form: the hex id Gmail's address bar takes. "" when there isn't a trustworthy one. */
export function threadHex({ legacy = "", id = "" } = {}) {
  const l = String(legacy ?? "").trim();
  if (/^[0-9a-f]{6,32}$/i.test(l)) return l.toLowerCase();
  const m = String(id ?? "").match(/thread-[a-z]:(\d{1,24})/i);
  if (m) { try { return BigInt(m[1]).toString(16); } catch { return ""; } }
  return "";
}

export function normaliseRows(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [], seen = new Set();
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const senderEmail = tidy(r.senderEmail, 120).toLowerCase();
    const sender = tidy(r.sender, 80) || senderEmail;
    const subject = tidy(r.subject, 160);
    const snippet = tidy(String(r.snippet ?? "").replace(/^\s*[-–—]\s*/, ""), 200);
    if (!sender && !subject && !snippet) continue;
    const row = { threadId: threadHex({ legacy: r.legacyId ?? r.threadId, id: r.dataId }), sender, senderEmail, subject: subject || "(no subject)", snippet,
      time: tidy(r.time, 80), timeText: tidy(r.timeText, 40) };
    const key = row.threadId || `${senderEmail || sender}|${row.subject}|${row.time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

/** What identifies a mail across checks: its thread, else who sent it, its subject and its time. */
export const rowKey = (row, index = 0) =>
  `${index}:${row.threadId || `${String(row.senderEmail || row.sender || "").toLowerCase()}|${String(row.subject ?? "").toLowerCase()}|${row.time ?? ""}`}`;

/** The rows not seen before. The first look at an account (seen: null) announces nothing. */
export function diffNew(seen, rows, index = 0) {
  if (seen == null) return [];
  const had = seen instanceof Set ? seen : new Set(seen);
  return rows.filter((r) => !had.has(rowKey(r, index)));
}

/** The seen keys plus these rows, the oldest dropped past `cap`. */
export function mergeSeen(seen, rows, index = 0, cap = SEEN_CAP) {
  const s = new Set(seen ?? []);
  for (const r of rows) { const k = rowKey(r, index); s.delete(k); s.add(k); }
  return new Set([...s].slice(-cap));
}

// ---------- Quiet hours, mute, timing ----------

const minutesOf = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

export function inQuietHours(date, quiet) {
  if (!quiet || !TIME.test(quiet.from ?? "") || !TIME.test(quiet.to ?? "")) return false;
  const from = minutesOf(quiet.from), to = minutesOf(quiet.to);
  if (from === to) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  return from < to ? now >= from && now < to : now >= from || now < to;
}

/** kind: "hour" | "tomorrow" (8:00 next morning) | "off" (until turned on) | "none". */
export function muteUntil(kind, now = Date.now()) {
  if (kind === "hour") return now + 3_600_000;
  if (kind === "off") return -1;
  if (kind === "tomorrow") {
    const d = new Date(now);
    const eight = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 8, 0, 0, 0);
    if (eight.getTime() <= now) eight.setDate(eight.getDate() + 1);
    return eight.getTime();
  }
  return 0;
}

export const isMuted = (settings, now = Date.now()) => { const u = settings?.mutedUntil ?? 0; return u === -1 || u > now; };

export function intervalMs(settings, { onBattery = false } = {}) {
  const m = Math.max(MIN_EVERY, settings?.everyMinutes ?? DEFAULTS.everyMinutes);
  return (onBattery ? Math.max(20, m) : m) * 60_000;
}

/** The wait before the next hidden check: the interval, doubled for each failure in a row, an hour at most. */
export const nextDelayMs = (settings, { onBattery = false, failures = 0 } = {}) =>
  Math.min(MAX_BACKOFF_MS, Math.max(intervalMs(settings, { onBattery }), intervalMs(settings, { onBattery }) * 2 ** Math.min(Math.max(0, failures), 6)));

/**
 * May a check run now, and from where? tabs: how many Gmail tabs are open. With one, its page is read (cheap) and
 * no hidden window is ever opened. force: the refresh button. Never while locked, in gaming mode, or while another runs.
 */
export function shouldCheck({ now, lastAt = 0, settings, onBattery = false, failures = 0, locked = false, gaming = false, busy = false, tabs = 0, force = false }) {
  const source = tabs > 0 ? "tab" : "hidden";
  const no = (reason) => ({ run: false, source, reason });
  if (locked) return no("locked");
  if (gaming) return no("gaming");
  if (busy) return no("busy");
  if (source === "tab") return force || now - lastAt >= TAB_READ_MS ? { run: true, source, reason: "due" } : no("not-due");
  if (force) return { run: true, source, reason: "due" };
  if (settings.whenClosed === false) return no("closed-off");
  return now - lastAt >= nextDelayMs(settings, { onBattery, failures }) ? { run: true, source, reason: "due" } : no("not-due");
}

/** Which alerts may go out: they follow the notify switch, mute and quiet hours, and stay quiet while you are looking at Gmail. */
export function shouldAlert({ settings, now = Date.now(), viewing = false }) {
  const quiet = isMuted(settings, now) || inQuietHours(new Date(now), settings.quiet) || viewing || settings.notify === false;
  return { notify: !quiet, island: !quiet, speak: !quiet && settings.readAloud === true };
}

// ---------- Words ----------

const plural = (n) => `${n} new mail${n === 1 ? "" : "s"}`;
const line = (r) => `${tidy(r.sender, 60) || "Someone"}: ${tidy(r.subject, 90)}`;

export function notificationText(rows) {
  if (rows.length === 1) return { title: tidy(rows[0].sender, 80) || "New mail", body: tidy(rows[0].subject, 160) };
  const lines = rows.slice(0, 3).map(line);
  if (rows.length > 3) lines.push(`+${rows.length - 3} more`);
  return { title: plural(rows.length), body: lines.join("\n") };
}

export function islandLine(rows) {
  if (rows.length === 1) return { sender: "New mail", where: "Gmail", preview: line(rows[0]) };
  return { sender: plural(rows.length), where: "Gmail", preview: `${line(rows[0])} +${rows.length - 1}` };
}

/** What is spoken: sender and subject, never the snippet. */
export function speechText(rows) {
  const end = (s) => (/[.!?…]$/.test(s) ? s : `${s}.`);
  const one = (r) => `${tidy(r.sender, 60) || "someone"}: ${tidy(r.subject, 90)}`;
  if (rows.length === 1) return end(`New mail from ${one(rows[0])}`);
  const parts = rows.slice(0, 3).map((r) => end(`From ${one(r)}`));
  if (rows.length > 3) parts.push(`And ${rows.length - 3} more.`);
  return `${plural(rows.length)}. ${parts.join(" ")}`;
}

// ---------- Addresses ----------

export function mailBase(env = process.env) {
  const b = String(env?.GP_MAIL_BASE ?? "").trim();
  return /^https?:\/\/[^\s]+$/i.test(b) ? b.replace(/\/+$/, "") : "https://mail.google.com";
}
export const accountUrl = (base, index) => `${base}/mail/u/${Number(index) || 0}/#inbox`;
export const threadUrl = (base, index, threadId) => `${base}/mail/u/${Number(index) || 0}/#inbox${/^[0-9a-f]{3,32}$/i.test(threadId ?? "") ? `/${threadId}` : ""}`;

/** { index } when the address is a Gmail page of this base, else null. */
export function isGmailUrl(url, base) {
  try {
    const u = new URL(url), b = new URL(base);
    if (u.origin !== b.origin) return null;
    const m = u.pathname.match(/^\/mail\/u\/(\d+)(\/|$)/);
    if (m) return { index: Number(m[1]) };
    return /^\/mail\/?$/.test(u.pathname) ? { index: 0 } : null;
  } catch { return null; }
}

/** After loading /mail/u/<index>/: "ok" (still there), "signed-out" (sent to Google's sign-in), "stop" (sent somewhere else, e.g. back to an earlier account). */
export function probeVerdict(base, index, finalUrl) {
  try {
    const u = new URL(finalUrl);
    if (/^accounts\.google\./.test(u.hostname)) return "signed-out";
    const g = isGmailUrl(finalUrl, base);
    return g && g.index === index && u.pathname.startsWith("/mail/u/") ? "ok" : "stop";
  } catch { return "stop"; }
}

// ---------- Showing ----------

export const badgeText = (n) => (Number.isFinite(n) && n > 0 ? (n > 99 ? "99+" : String(n)) : "");
export const totalUnread = (accounts) => (accounts ?? []).reduce((sum, a) => sum + (a.status === "ok" && Number.isFinite(a.count) ? a.count : 0), 0);

export const ago = (ms) => {
  const m = Math.round(ms / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

/** The plain-text answer for the agent's check_mail tool. Everything in it was written by the people who emailed. */
export function agentText(state, { now = Date.now(), perAccount = 5 } = {}) {
  const accounts = state?.accounts ?? [];
  if (!accounts.length) return "No mail account has been read yet. The user is not signed in to Gmail in this browser, or the first check has not run.";
  const last = Math.max(0, ...accounts.map((a) => a.checkedAt ?? 0));
  const out = [`Gmail, checked ${last ? ago(now - last) : "never"} (counts are Gmail's own):`];
  for (const a of accounts) {
    const name = a.email || `account ${a.index + 1}`;
    if (a.status === "signed-out") { out.push(`- ${name}: signed out (the user needs to open Gmail and sign in)`); continue; }
    if (a.status !== "ok") { out.push(`- ${name}: could not be read this time`); continue; }
    out.push(`- ${name}: ${a.count ?? 0} unread`);
    for (const r of (a.rows ?? []).slice(0, perAccount)) out.push(`    ${[r.sender, r.subject, r.snippet].filter(Boolean).join(" — ")}${r.timeText ? ` (${r.timeText})` : ""}`);
    if (a.count > (a.rows?.length ?? 0) && (a.rows?.length ?? 0) > 0) out.push(`    …and ${a.count - Math.min(perAccount, a.rows.length)} more unread`);
  }
  return out.join("\n");
}
