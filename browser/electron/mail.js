import { BrowserWindow, ipcMain, powerMonitor } from "electron";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { LazyView } from "./lazy-view.js";
import {
  cleanMail, readerScript, statusOf, normaliseRows, diffNew, mergeSeen, shouldCheck, shouldAlert, muteUntil, isMuted, inQuietHours,
  notificationText, islandLine, speechText, accountUrl, threadUrl, probeVerdict, isGmailUrl, mailBase, badgeText, totalUnread, agentText, parseTitle,
  nextDelayMs, MAX_ACCOUNTS,
} from "./mail-core.js";

// The built-in mail checker: unread Gmail mail on a toolbar button, a popup panel, a notification and an island
// moment for new mail. It reads Gmail's own page, in the browser's own session:
//   1. A Gmail tab or panel that is already open is read where it is (a few DOM lookups, every 30 s and when its
//      title changes). No hidden window is ever opened while one is.
//   2. Otherwise a hidden window (like watchers.js) loads /mail/u/0/, /mail/u/1/… in the tabs' session, reads,
//      and is destroyed. Every 10 minutes by default, 20 on battery, never locked or in gaming mode, never two at
//      once, backing off after failures.
// It never acts on mail: no archive, delete, mark read, reply or send. Nothing leaves this computer. The panel's
// state is `viewState()`; the logic that has no Electron in it is mail-core.js.

const LOAD_MS = 25_000;
const SETTLE_MAX_MS = 9_000;
const SETTLE_STEP_MS = 500;
const READ_MS = 5_000;
const STALE_BADGE_MS = 6 * 3_600_000; // a failed read keeps the last count on the badge for this long
const timeout = (ms) => new Promise((r) => setTimeout(() => r(null), ms));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class MailChecker extends EventEmitter {
  #busy = null;
  #timer = null;
  #titleTimer = null;
  #checks = 0;
  #asked = 0; // the agent's last refresh, so a chatty task cannot hammer Gmail

  /**
   * ctx: { dir, partition, settings, saveSettings, base, pages() → [{ wc, asleep? }] (tabs and panels),
   *   locked(), gaming(), onBattery(), tickMs, firstMs }
   */
  constructor(ctx) {
    super();
    this.ctx = ctx;
    this.base = ctx.base ?? mailBase();
    this.file = path.join(ctx.dir, "mail.json");
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch {}
    this.state = { accounts: Array.isArray(saved.accounts) ? saved.accounts.filter((a) => Number.isInteger(a?.index)).slice(0, MAX_ACCOUNTS) : [],
      lastAt: Number(saved.lastAt) || 0, failures: 0, checking: false, lastSource: null };
    this.ctx.settings.mail = cleanMail(this.ctx.settings.mail);
    this.#timer = setInterval(() => this.tick(), ctx.tickMs ?? 30_000);
    this.#timer.unref?.();
    setTimeout(() => this.tick(), ctx.firstMs ?? 15_000).unref?.();
  }

  get settings() { return this.ctx.settings.mail; }
  get accounts() { return this.state.accounts; }
  get muted() { return isMuted(this.settings); }

  dispose() { clearInterval(this.#timer); clearTimeout(this.#titleTimer); }

  // ---------- Settings, mute ----------

  setSettings(patch) {
    this.ctx.settings.mail = cleanMail({ ...this.settings, ...patch, quiet: { ...this.settings.quiet, ...(patch.quiet ?? {}) } });
    this.ctx.saveSettings();
    this.emit("change");
  }

  /** kind: "hour" | "tomorrow" | "off" | "none". */
  mute(kind) { this.setSettings({ mutedUntil: muteUntil(kind, Date.now()) }); }

  // ---------- Deciding ----------

  /** The open Gmail pages (tabs and panels), as { wc, index }. */
  gmailPages() {
    const out = [];
    for (const p of this.ctx.pages()) {
      try {
        if (!p.wc || p.wc.isDestroyed() || p.asleep) continue;
        const g = isGmailUrl(p.wc.getURL(), this.base);
        if (g) out.push({ wc: p.wc, index: g.index });
      } catch {}
    }
    return out;
  }

  /** Every 30 s: reads an open Gmail page, or runs the hidden check when it is due. */
  tick() { return this.check({ force: false }); }

  /** The refresh button, the agent, a changed title. force skips the wait, never the locks. */
  refresh() { return this.check({ force: true }); }

  check({ force = false } = {}) {
    if (this.#busy) return this.#busy;
    const pages = this.gmailPages();
    const d = shouldCheck({ now: Date.now(), lastAt: this.state.lastAt, settings: this.settings, onBattery: this.ctx.onBattery?.() ?? false,
      failures: this.state.failures, locked: !!this.ctx.locked?.(), gaming: !!this.ctx.gaming?.(), busy: false, tabs: pages.length, force });
    if (!d.run) return Promise.resolve(null);
    this.state.checking = true;
    this.emit("change");
    this.#busy = (async () => {
      try {
        const got = d.source === "tab" ? await this.#readPages(pages) : await this.#hiddenCheck();
        this.#apply(got.readings, d.source, got.complete);
      } catch (err) {
        console.warn("[mail] check failed:", err?.message ?? err);
        this.state.failures++;
        this.state.lastAt = Date.now();
      } finally {
        this.state.checking = false;
        this.#busy = null;
        this.#checks++;
        this.emit("change");
      }
      return this.viewState();
    })();
    return this.#busy;
  }

  // ---------- Source 1: a Gmail page that is open ----------

  async #readPages(pages) {
    const readings = new Map();
    for (const p of pages) {
      let r = null;
      try { r = await Promise.race([p.wc.executeJavaScript(readerScript(), true), timeout(READ_MS)]); } catch {}
      if (!r) continue;
      if (!readings.has(p.index) || (statusOf(readings.get(p.index)) !== "ok" && statusOf(r) === "ok")) readings.set(p.index, r);
    }
    return { readings, complete: false };
  }

  /** A Gmail tab's title changed: if its count moved, read it soon. Cheap: it only parses the title. */
  onTitle(title, url) {
    const g = isGmailUrl(url, this.base), t = parseTitle(title);
    if (!g || !t.gmail) return;
    const known = this.state.accounts.find((a) => a.index === g.index);
    if (known && known.count === t.count && known.status === "ok") return;
    clearTimeout(this.#titleTimer);
    this.#titleTimer = setTimeout(() => this.refresh(), 1500);
    this.#titleTimer.unref?.();
  }

  // ---------- Source 2: a hidden window ----------

  async #hiddenCheck() {
    const readings = new Map();
    const known = this.settings.accounts.map((a) => a.index);
    // Known accounts, then on the first check and every sixth after it a look past the last one, to find an added account (stops at the first redirect).
    const discover = known.length === 0 || this.#checks % 6 === 0;
    const last = Math.max(-1, ...known);
    const win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { partition: this.ctx.partition, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    win.webContents.setAudioMuted(true);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    let complete = true;
    try {
      for (let i = 0; i < MAX_ACCOUNTS; i++) {
        if (i > last && !discover) break;
        const landed = await this.#load(win, `${this.base}/mail/u/${i}/`);
        if (landed == null) { if (i === 0) complete = false; break; }
        const verdict = probeVerdict(this.base, i, landed);
        if (i > 0 && verdict !== "ok") break; // no such account: Google sent us back, or to sign-in
        if (i === 0 && verdict === "signed-out") { readings.set(0, { kind: "signed-out", confidence: 1, rows: [] }); break; }
        const reading = await this.#settle(win);
        readings.set(i, reading);
        if (statusOf(reading) === "signed-out") break;
      }
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
    return { readings, complete };
  }

  /** Loads a page; resolves with where it ended up ("" is never returned: null means it did not load). A redirect aborts the first load, yet leaves a page. */
  async #load(win, url) {
    const wc = win.webContents;
    try { await Promise.race([wc.loadURL(url), timeout(LOAD_MS).then(() => { throw new Error("The page took too long to load."); })]); } catch (err) {
      if (win.isDestroyed()) return null;
      if (!wc.getURL()) return null;
      if (wc.isLoading()) await Promise.race([new Promise((r) => wc.once("did-stop-loading", r)), timeout(8000)]);
      if (/took too long/.test(String(err?.message))) return null;
    }
    const at = win.isDestroyed() ? "" : wc.getURL();
    return at || null;
  }

  /** Gmail draws after load: read again until the picture agrees or the time is up. */
  async #settle(win) {
    const end = Date.now() + SETTLE_MAX_MS;
    let r = null;
    await sleep(700);
    while (!win.isDestroyed()) {
      try { r = await win.webContents.executeJavaScript(readerScript(), true); } catch {}
      if (r && (r.kind === "signed-out" || (statusOf(r) === "ok" && r.confidence >= 0.8))) return r;
      if (Date.now() >= end) break;
      await sleep(SETTLE_STEP_MS);
    }
    return r ?? { kind: "unknown", confidence: 0, rows: [], notes: ["no reading"] };
  }

  // ---------- Putting a reading in the state ----------

  #apply(readings, source, complete) {
    const now = Date.now();
    const fresh = [];
    let ok = 0, bad = 0;
    const accounts = [...this.state.accounts];
    for (const [index, reading] of readings) {
      const status = statusOf(reading);
      if (status === "other") continue; // a mail is open in that tab: nothing to learn, the last list stays
      const at = accounts.findIndex((a) => a.index === index);
      const prev = at >= 0 ? accounts[at] : null;
      const email = reading.account ?? prev?.email ?? this.settings.accounts.find((a) => a.index === index)?.email ?? "";
      const next = { index, email, status, checkedAt: now, source, confidence: reading.confidence ?? 0,
        count: prev?.count ?? null, rows: prev?.rows ?? [], seen: prev?.seen ?? null, goodAt: prev?.goodAt ?? 0 };
      if (status === "ok") {
        const rows = normaliseRows(reading.rows).slice(0, 25);
        next.count = reading.count ?? rows.length;
        next.rows = rows;
        next.goodAt = now;
        for (const r of diffNew(prev?.seen ?? null, rows, index)) fresh.push({ ...r, index, email });
        next.seen = [...mergeSeen(prev?.seen, rows, index)];
        ok++;
      } else {
        if (status === "signed-out") { next.count = null; next.rows = []; }
        bad++;
      }
      if (at >= 0) accounts[at] = next; else accounts.push(next);
    }
    // A full sweep that stopped early means the accounts after the stop are gone (signed out of Google, or removed).
    if (source === "hidden" && complete && readings.size) {
      const top = Math.max(...readings.keys());
      for (let i = accounts.length - 1; i >= 0; i--) if (accounts[i].index > top) accounts.splice(i, 1);
    }
    accounts.sort((a, b) => a.index - b.index);
    this.state.accounts = accounts;
    this.state.lastAt = now;
    this.state.lastSource = source;
    this.state.failures = ok > 0 && bad === 0 ? 0 : this.state.failures + 1; // signed out counts too: it slows the checks down instead of loading Gmail every 10 minutes for nothing
    const known = accounts.filter((a) => a.email).map((a) => ({ index: a.index, email: a.email }));
    if (JSON.stringify(known) !== JSON.stringify(this.settings.accounts)) { this.ctx.settings.mail = cleanMail({ ...this.settings, accounts: known }); this.ctx.saveSettings(); }
    this.#persist();
    if (fresh.length) this.emit("new", fresh);
  }

  #persist() {
    try { fs.writeFileSync(this.file, JSON.stringify({ lastAt: this.state.lastAt, accounts: this.state.accounts }), { mode: 0o600 }); } catch {}
  }

  // ---------- What the UI and the agent get ----------

  /** The badge: the total, kept for a while when a read fails so the number never flickers to nothing. */
  badge() {
    const now = Date.now();
    const counted = this.state.accounts.map((a) => (a.status === "unreadable" && a.count != null && now - a.goodAt < STALE_BADGE_MS ? { ...a, status: "ok" } : a));
    const n = totalUnread(counted);
    return { n, text: badgeText(n), muted: this.muted, stale: this.state.accounts.some((a) => a.status === "unreadable"),
      signedOut: this.state.accounts.length > 0 && this.state.accounts.every((a) => a.status === "signed-out"), checking: this.state.checking };
  }

  viewState() {
    const s = this.settings, now = Date.now();
    return {
      now, base: this.base, checking: this.state.checking, lastAt: this.state.lastAt, muted: this.muted, mutedUntil: s.mutedUntil, quiet: inQuietHours(new Date(now), s.quiet),
      nextMs: nextDelayMs(s, { onBattery: this.ctx.onBattery?.() ?? false, failures: this.state.failures }),
      settings: { notify: s.notify, readAloud: s.readAloud, everyMinutes: s.everyMinutes, quiet: s.quiet, whenClosed: s.whenClosed },
      badge: this.badge(),
      accounts: this.state.accounts.map((a) => ({ index: a.index, email: a.email, status: a.status, count: a.count, checkedAt: a.checkedAt, goodAt: a.goodAt, source: a.source,
        rows: (a.rows ?? []).slice(0, 25).map((r) => ({ ...r })), url: accountUrl(this.base, a.index) })),
    };
  }

  /** For the agent's check_mail. */
  async forAgent({ refresh = false } = {}) {
    const now = Date.now();
    if ((refresh || !this.state.lastAt) && now - this.#asked > 60_000) {
      this.#asked = now;
      await Promise.race([this.refresh(), timeout(40_000)]);
    }
    return agentText(this.state, { now: Date.now() });
  }
}

// ---------- The panel under the toolbar button ----------

const PANEL_W = 392;

/**
 * The popup: a transparent view of its own (web pages are native views drawn above the window's UI, so a panel
 * in the page would be hidden), dropped under the mail button with its right edge near the button. It closes when
 * it loses focus, on Escape, or when the button is pressed again. Same mechanism as the island panel.
 */
export class MailPanel {
  visible = false;
  #hiddenAt = 0;
  #height = 320;

  constructor(win, { preload, file, onAct, onToggle }) {
    this.win = win;
    this.onToggle = onToggle;
    this.lazy = new LazyView(win, { preload, file, setup: (wc) => wc.on("blur", () => this.hide()) });
    const mine = (e) => this.lazy.owns(e.sender);
    ipcMain.on("mail:act", (e, a) => { if (mine(e)) onAct(a ?? {}); });
    ipcMain.on("mail:close", (e) => { if (mine(e)) this.hide(true); });
    ipcMain.on("mail:size", (e, h) => {
      if (!mine(e) || !Number.isFinite(h)) return;
      this.#height = Math.max(120, Math.min(640, Math.round(h)));
      if (this.visible) this.#place();
    });
    win.on("resize", () => { if (this.visible) this.hide(); });
  }

  get view() { return this.lazy.view; }

  /** rect: the button, in window coordinates. keyboard: opened from the keyboard (no entrance motion). */
  toggle(rect, keyboard = false) {
    if (this.visible) return this.hide();
    if (Date.now() - this.#hiddenAt < 300) return; // the click on the button that just closed it
    this.show(rect, keyboard);
  }

  show(rect, keyboard = false) {
    this.rect = rect;
    this.visible = true;
    this.#place();
    this.win.contentView.addChildView(this.view); // on top of everything
    this.lazy.send("mail:enter", { origin: this.#origin(), keyboard });
    this.lazy.ready().then(() => { if (!this.visible) return; this.view.setVisible(true); this.view.webContents.focus(); });
    this.onToggle?.(true);
  }

  /** focus: give the keyboard back to the window (Escape), so the button can take it. */
  hide(focus = false) {
    if (!this.visible) return;
    this.visible = false;
    this.#hiddenAt = Date.now();
    this.lazy.send("mail:leave");
    setTimeout(() => { if (!this.visible) this.view.setVisible(false); }, 170);
    if (focus) this.win.webContents.focus();
    this.onToggle?.(false, focus);
  }

  update(state) { this.lazy.send("mail:state", state); }

  // Where the button's centre sits inside the panel: the open animation grows from there.
  #origin() { const [w] = this.win.getContentSize(); const r = this.rect ?? { x: w - 60, width: 30 }; return Math.round(r.x + r.width / 2 - this.#x(w)); }
  #x(winW) { const r = this.rect ?? { x: winW - 60, width: 30 }; return Math.round(Math.max(6, Math.min(winW - PANEL_W - 6, r.x + r.width - PANEL_W + 8))); }

  #place() {
    const [winW, winH] = this.win.getContentSize();
    const r = this.rect ?? { x: winW - 60, y: 0, width: 30, height: 40 };
    const y = Math.round(r.y + r.height + 2);
    this.view.setBounds({ x: this.#x(winW), y, width: PANEL_W, height: Math.max(120, Math.min(this.#height, winH - y - 6)) });
  }
}

// ---------- Wiring ----------

/**
 * Sets the checker up and wires it to the window. ctx: { win, root, dir, partition, settings, saveSettings, send, tabs, panels,
 * look(), locked(), gaming(), notify(title, body, onClick), openTab(url), openInternal(name, query) }.
 */
export function setupMail(ctx) {
  const { win, send, tabs, panels, look } = ctx;
  const env = process.env;
  const fixedPower = env.GP_TEST_ON_BATTERY; // tests: "1" on battery, "0" plugged in, whatever the laptop says
  let onBattery = false;
  try { onBattery = powerMonitor.isOnBatteryPower(); } catch {}
  const onB = () => { onBattery = true; }, onA = () => { onBattery = false; };
  try { powerMonitor.on("on-battery", onB); powerMonitor.on("on-ac", onA); } catch {}

  const checker = new MailChecker({
    dir: ctx.dir, partition: ctx.partition, settings: ctx.settings, saveSettings: ctx.saveSettings, base: mailBase(env),
    pages: () => [...tabs.tabs.values()].map((t) => ({ wc: t.wc, asleep: !!t.asleep })).concat(panels?.views ? [...panels.views.values()].map((v) => ({ wc: v.wc })) : []),
    locked: ctx.locked, gaming: ctx.gaming, onBattery: () => (fixedPower ? fixedPower === "1" : onBattery),
    tickMs: Number(env.GP_MAIL_TICK_MS) || undefined, firstMs: Number(env.GP_MAIL_FIRST_MS) || undefined,
  });

  const open = (url) => { panel.hide(); ctx.openTab(url); };
  const pushPanel = () => panel.update({ ...checker.viewState(), look: look() });
  const panel = new MailPanel(win, { preload: path.join(ctx.root, "electron/overlay-preload.cjs"), file: path.join(ctx.root, "ui/mail-panel.html"),
    onToggle: (isOpen, focus) => send("mail:open", { open: isOpen, focus: !!focus }),
    onAct: ({ action, arg } = {}) => {
      switch (action) {
        case "refresh": checker.refresh(); break;
        case "mute": if (["hour", "tomorrow", "off", "none"].includes(arg)) checker.mute(arg); break;
        case "open-thread": {
          const a = checker.accounts.find((x) => x.index === arg?.index);
          const row = a?.rows.find((r) => arg?.threadId ? r.threadId === arg.threadId : r.subject === arg?.subject);
          open(threadUrl(checker.base, a?.index ?? 0, row?.threadId ?? "")); break;
        }
        case "open-inbox": open(accountUrl(checker.base, Number.isInteger(arg?.index) ? arg.index : 0)); break;
        case "signin": open(accountUrl(checker.base, 0)); break;
        case "settings": panel.hide(); ctx.openInternal("settings", "?q=mail"); break;
        case "close": panel.hide(true); break;
      }
    } });

  const pushBadge = () => send("mail:badge", checker.badge());
  checker.on("change", () => { pushBadge(); if (panel.visible) pushPanel(); });

  // The button (ui/fx-mail.js).
  ipcMain.on("mail:toggle", (e, m) => {
    if (e.sender !== win.webContents) return;
    const r = m?.rect ?? {};
    const rect = { x: Math.round(r.x ?? 0), y: Math.round(r.y ?? 0), width: Math.round(r.width ?? 30), height: Math.round(r.height ?? 30) };
    if (!panel.visible) pushPanel(); // before it shows, so it never opens on old rows
    panel.toggle(rect, !!m?.keyboard);
    if (panel.visible && !checker.state.lastAt) checker.refresh(); // never looked yet: look now
  });
  win.webContents.on("did-finish-load", pushBadge);

  // Gmail tabs say when their count moves.
  const watch = (wc) => { if (wc.__gpMail) return; wc.__gpMail = true; wc.on("page-title-updated", (_e, title) => checker.onTitle(title, wc.getURL())); };
  for (const t of tabs.tabs.values()) watch(t.wc);
  tabs.on("created", watch);

  const viewing = () => {
    if (win.isDestroyed() || win.isMinimized() || !win.isFocused()) return false;
    if (panel.visible) return true;
    const t = tabs.active;
    return !!t && !t.asleep && !!isGmailUrl(t.wc.getURL(), checker.base);
  };
  const openPanelFromUi = () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); send("mail:open-request"); };

  // New mail: one notification, one island moment, read-aloud if on; each honours mute, quiet hours and the switch.
  checker.on("new", (rows) => {
    const a = shouldAlert({ settings: checker.settings, now: Date.now(), viewing: viewing() });
    if (a.notify) {
      const n = notificationText(rows);
      ctx.notify(n.title, n.body, () => (rows.length === 1 ? open(threadUrl(checker.base, rows[0].index, rows[0].threadId)) : openPanelFromUi()));
    }
    if (a.island) { const l = islandLine(rows); send("island:message", { id: "mail:new", done: true, label: "Mail", sender: l.sender, where: l.where, preview: l.preview, icon: "" }); }
    if (a.speak) send("mail:speak", { text: speechText(rows) });
    send("mail:arrived", { n: rows.length });
  });

  return {
    checker, panel, openPanelFromUi,
    forAgent: (o) => checker.forAgent(o),
    refreshLook: () => { if (panel.visible) pushPanel(); }, // the motion level changed: the open panel takes it
    hubControls: () => hubControls(checker), // electron/settings-hub.js spreads these into its switches and choices
    commands: () => [{ id: "mail-check", group: "Navigate", title: "Check mail now", sub: "Unread Gmail, per account", icon: "reload", keywords: "mail gmail email inbox unread check refresh",
      run: () => { checker.refresh(); openPanelFromUi(); } }],
    dispose: () => { checker.dispose(); try { powerMonitor.off("on-battery", onB); powerMonitor.off("on-ac", onA); } catch {} },
  };
}

const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

function hubControls(c) {
  const k = "mail gmail email inbox unread notifications checker";
  const quiet = (which) => ({
    title: which === "from" ? "Quiet hours start" : "Quiet hours end",
    desc: "No notification, island moment or read-aloud inside the window; the badge still counts. Pick Off for the start to clear it.",
    k: `${k} quiet hours do not disturb night sleep`, options: [["", "Off"], ...HOURS.map((h) => [h, h])],
    get: () => c.settings.quiet[which] ?? "",
    set: (v) => {
      if (which === "from" && v === "") return c.setSettings({ quiet: { from: null, to: null } });
      const other = which === "from" ? "to" : "from";
      c.setSettings({ quiet: { [which]: v || null, [other]: c.settings.quiet[other] ?? (which === "from" ? "07:00" : "22:00") } });
    } });
  return {
    mailNotify: { title: "Notify me of new mail", desc: "A desktop notification and a moment in the island (one for a whole batch). Off, and the badge still counts. Never while you are looking at Gmail.", k,
      get: () => c.settings.notify, set: (v) => c.setSettings({ notify: !!v }) },
    mailEvery: { title: "Check for mail every", desc: "How often the browser looks when no Gmail tab is open (at least 20 minutes on battery). With Gmail open it reads that tab instead.", k: `${k} interval minutes`,
      options: [["5", "5 minutes"], ["10", "10 minutes"], ["15", "15 minutes"], ["30", "30 minutes"], ["60", "Hour"]], get: () => String(c.settings.everyMinutes), set: (v) => c.setSettings({ everyMinutes: Number(v) }) },
    mailQuietFrom: quiet("from"),
    mailQuietTo: quiet("to"),
    mailReadAloud: { title: "Read new mail aloud", desc: "Says the sender and the subject of new mail in the browser's voice, never the text. Off by default.", k: `${k} speak voice tts read aloud`,
      get: () => c.settings.readAloud, set: (v) => c.setSettings({ readAloud: !!v }) },
    mailWhenClosed: { title: "Check when Gmail is closed", desc: "Off: only an open Gmail tab or panel is read. On: a hidden window checks every few minutes, in your own session, then closes.", k: `${k} background hidden closed`,
      get: () => c.settings.whenClosed, set: (v) => c.setSettings({ whenClosed: !!v }) },
  };
}
