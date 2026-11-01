// Messages in the island (electron/messages.js): which site is which app, what a notification
// says (Discord puts the server and channel in its title), and whether to show it, quietly or
// popping the island open. Kept free of Electron so it can be tested on its own.

export const APPS = {
  discord: { label: "Discord", hosts: /(^|\.)discord\.com$/, url: "https://discord.com/channels/@me", reply: true },
  gmail: { label: "Gmail", hosts: /^mail\.google\.com$/, url: "https://mail.google.com/mail/u/0/#inbox", reply: true },
  instagram: { label: "Instagram", hosts: /(^|\.)instagram\.com$/, url: "https://www.instagram.com/direct/inbox/", reply: true },
};

/** "discord" for a discord.com page, …; null for other sites. testHosts: { host: app } for tests. */
export function appOf(url, testHosts = {}) {
  let host;
  try { host = new URL(url).host; } catch { return null; }
  if (testHosts[host]) return testHosts[host];
  const name = host.replace(/:\d+$/, "");
  for (const [id, a] of Object.entries(APPS)) if (a.hosts.test(name)) return id;
  return null;
}

/**
 * Who and where, from a notification's title.
 * Discord: "Sam (#general, Gamers Hub)" → server message; "Sam (Weekend plans)" → group DM; "Sam" → DM.
 * Others: the title is the sender (Gmail: "New email from …" is trimmed).
 */
export function parseMessage(app, title, body) {
  const t = String(title ?? "").trim();
  if (app === "discord") {
    const m = t.match(/^(.*?) \((#[^,]+), (.+)\)$/);
    if (m) return { sender: m[1], channel: m[2], server: m[3], kind: "server" };
    const g = t.match(/^(.*?) \((.+)\)$/);
    if (g) return { sender: g[1], channel: g[2], server: null, kind: "group" };
    return { sender: t, channel: null, server: null, kind: "dm" };
  }
  if (app === "gmail") {
    const sender = t.replace(/^(new (e-?mail|message) from|nouveau message de)\s+/i, "");
    const [subject, ...rest] = String(body ?? "").split("\n");
    return { sender, channel: null, server: null, kind: "email", subject: subject.trim(), snippet: rest.join(" ").trim() };
  }
  return { sender: t, channel: null, server: null, kind: "dm" };
}

export const DEFAULT_PREFS = {
  enabled: true, // messages in the island at all
  pop: true, // a new message opens the pill for a few seconds
  windows: false, // also a Windows notification
  dnd: false, // do not disturb: collect quietly, no pop, no sound
  keywords: [], // always pop, even in muted places or Do Not Disturb
  apps: { discord: true, gmail: true, instagram: true },
  discord: { myName: "", dms: "all", servers: {} }, // servers: { name: "all" | "mentions" | "muted" }
  gmail: { muted: [] }, // senders (or parts of addresses) to leave out
};

export const prefsOf = (saved = {}) => ({
  ...DEFAULT_PREFS, ...saved,
  apps: { ...DEFAULT_PREFS.apps, ...(saved.apps ?? {}) },
  discord: { ...DEFAULT_PREFS.discord, ...(saved.discord ?? {}), servers: { ...(saved.discord?.servers ?? {}) } },
  gmail: { ...DEFAULT_PREFS.gmail, ...(saved.gmail ?? {}) },
  keywords: [...(saved.keywords ?? [])],
});

/**
 * What to do with a message: { show, pop, why }.
 * msg: { app, sender, server, channel, kind, body, subject }
 */
export function classify(msg, prefs) {
  const p = prefsOf(prefs);
  const text = `${msg.sender ?? ""} ${msg.subject ?? ""} ${msg.body ?? ""}`.toLowerCase();
  const keyword = p.keywords.find((k) => k && text.includes(String(k).toLowerCase()));
  if (!p.enabled) return { show: false, pop: false, why: "off" };
  if (keyword) return { show: true, pop: true, why: `keyword “${keyword}”` };
  if (p.apps[msg.app] === false) return { show: false, pop: false, why: "app off" };
  if (msg.app === "discord") {
    const name = p.discord.myName.trim().toLowerCase();
    const mentioned = /@(everyone|here)\b/i.test(msg.body ?? "") || (name && (msg.body ?? "").toLowerCase().includes(`@${name}`));
    if (msg.kind === "server") {
      const rule = p.discord.servers[msg.server] ?? "all";
      if (rule === "muted") return { show: false, pop: false, why: "server muted" };
      if (rule === "mentions" && !mentioned) return { show: false, pop: false, why: "not a mention" };
    } else if (p.discord.dms === "muted") return { show: false, pop: false, why: "DMs muted" };
  }
  if (msg.app === "gmail" && p.gmail.muted.some((m) => m && String(msg.sender ?? "").toLowerCase().includes(String(m).toLowerCase()))) {
    return { show: false, pop: false, why: "sender muted" };
  }
  return { show: true, pop: p.pop && !p.dnd, why: "" };
}

/** An unread count in a page title: "(3) Inbox", "Inbox (12) - me@gmail.com", "Instagram • (2) Chats". */
export function titleCount(title) {
  const m = String(title ?? "").match(/\((\d{1,4})\+?\)/);
  return m ? Number(m[1]) : 0;
}
