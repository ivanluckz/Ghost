import { WebContentsView, Menu, app, clipboard, session } from "electron";
import { EventEmitter } from "node:events";
import { firstFavicon } from "./favicons.js";
import { applyIdentity, isSignInUrl, installSignInShim } from "./identity.js";

const PAGE_RADIUS = 10; // matches the UI kit's page radius
const SPLIT_GAP = 16; // between split views: the UI draws the draggable divider there
const OWN = /^ghost:(?!\/\/app-)/i; // Ghost-Prime's own pages; a mini app (ghost://app-…) counts as a site

/**
 * Owns the browser tabs: one WebContentsView per tab, laid out in the content
 * area the UI reports. Emits:
 *   "change" (list)            tab state changed
 *   "created" (wc)             a tab's webContents exists (wire shortcuts etc.)
 *   "navigated" (url, title)   a main-frame navigation finished, for history
 *   "title" (url, title)       a page's title changed
 *   "found" (id, result)       find-in-page result
 *   "popup" (id, openerId)     a page opened a new tab
 *   "event" (text)             something the agent should hear about
 * hooks: { menu(tab, params) → extra context-menu items, dark(wc, url) → apply website dark mode,
 *          ready(wc, url) → a page's DOM is ready (page restyling) }
 */
export class TabManager extends EventEmitter {
  #n = 0;
  tabs = new Map();
  activeId = null;
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  closed = []; // recently closed tabs, newest last: { url, title }
  fullscreenId = null; // tab showing HTML5 fullscreen (e.g. a video)
  // Split view: two tabs side by side. The pair stays paired while another tab is
  // shown and reappears when either is activated; activeId is the focused side.
  split = null; // { left, right } tab ids
  splitRatio = 0.5;
  #prevActive = null;
  #splitKey = "";
  // Spaces (electron/spaces.js): each tab has a .space; only the current space's tabs show.
  space = "home";
  // Tab groups: named, coloured, foldable runs of tabs. A tab's `group` is a key here.
  groups = new Map(); // id -> { id, name, color, collapsed }
  #g = 0;

  constructor(win, { partition, newTabUrl, preload, hooks = {} }) {
    super();
    this.win = win;
    this.partition = partition;
    this.preload = preload; // runs in every tab's isolated world (the Vault's form filling)
    this.newTabUrl = newTabUrl;
    this.hooks = hooks;
    this.session = session.fromPartition(partition);
    win.on("resize", () => this.#layout());
    // Every page, also in a panel, a peek card or a mini window: see mayOpen().
    app.on("web-contents-created", (_e, wc) => {
      let going = ""; // where it's on its way to: a redirect goes on from there, not from the page that's still showing
      wc.on("did-start-navigation", (d) => { if (d.isMainFrame) going = d.url; });
      wc.on("will-navigate", (e) => { if (!this.mayOpen(wc.getURL(), e.url)) e.preventDefault(); });
      wc.on("will-redirect", (e) => { if (e.isMainFrame && !/^ghost:/i.test(going) && !this.mayOpen(going, e.url)) e.preventDefault(); else if (e.isMainFrame) going = e.url; });
    });
  }

  /**
   * May the page at `from` send a tab to `to`? Ghost-Prime's own pages have buttons like "Remove all passwords", and a site
   * that could open one would put it under the click that's on its way: only these pages and the new-tab page link to them.
   */
  mayOpen(from, to) { return !OWN.test(to) || OWN.test(from) || String(from).split(/[?#]/)[0] === this.newTabUrl.split(/[?#]/)[0]; }

  // A tab's page: its own view and webContents, wired up. A tab gets a new one when it wakes
  // from sleep (Electron restores history only into a page that hasn't loaded anything).
  // A page shown elsewhere first (link peek, a mini window) moves in with its own view.
  #mount(tab, { url, webContents, view: given } = {}) {
    const { id } = tab;
    const view = webContents && given?.webContents === webContents ? given : new WebContentsView(webContents
      ? { webContents }
      : { webPreferences: { partition: this.partition, preload: this.preload, sandbox: true, contextIsolation: true, spellcheck: true } });
    const wc = view.webContents;
    view.setBorderRadius(PAGE_RADIUS);
    tab.view = view;
    tab.wc = wc;
    applyIdentity(wc, tab.identity);
    installSignInShim(wc);
    this.hooks.dark?.(wc, url ?? "");
    // Switch identity when a navigation crosses into or out of Google sign-in.
    wc.on("did-start-navigation", (details, legacyUrl, _inPlace, legacyMain) => {
      const navUrl = details?.url ?? legacyUrl;
      const isMainFrame = details?.isMainFrame ?? legacyMain;
      if (!isMainFrame || details?.isSameDocument) return;
      const want = isSignInUrl(navUrl) ? "firefox" : "chrome";
      if (want !== tab.identity) { tab.identity = want; applyIdentity(wc, want); }
      this.hooks.dark?.(wc, navUrl); // site exceptions and internal pages differ per URL
    });
    this.emit("created", wc);

    // Lets the agent's Playwright connection find which page is which tab.
    const mark = () => wc.executeJavaScript(`window.__claudeTabId = ${JSON.stringify(id)}`).catch(() => {});
    wc.on("dom-ready", mark);
    wc.on("dom-ready", () => this.hooks.ready?.(wc, wc.getURL()));
    wc.on("did-navigate-in-page", mark);

    wc.on("page-title-updated", (_e, title) => {
      if (tab.asleep) return; // the blank page a sleeping tab holds
      tab.title = title;
      this.emit("title", wc.getURL(), title);
      this.notify();
    });
    // The icon is fetched through the tab's session and kept as a data: URL (favicons.js);
    // a newer page's icons win over a slower earlier fetch.
    wc.on("page-favicon-updated", async (_e, icons) => {
      const seq = (tab.faviconSeq = (tab.faviconSeq ?? 0) + 1);
      const icon = await firstFavicon(wc.session, icons);
      if (tab.faviconSeq !== seq || wc.isDestroyed()) return;
      tab.favicon = icon;
      this.notify();
    });
    // Some sites (YouTube, for one) never fire page-favicon-updated: once the page has
    // loaded without an icon, read its <link rel=icon> tags, then try /favicon.ico.
    wc.on("did-stop-loading", async () => {
      const url = wc.getURL();
      if (tab.favicon || !/^https?:/i.test(url)) return;
      const seq = tab.faviconSeq ?? 0;
      const links = await wc.executeJavaScript(
        `[...document.querySelectorAll('link[rel~="icon" i], link[rel="shortcut icon" i], link[rel="apple-touch-icon" i]')].map((l) => l.href).filter(Boolean)`,
      ).catch(() => []);
      let origin = "";
      try { origin = new URL(url).origin; } catch {}
      const icon = await firstFavicon(wc.session, [...(Array.isArray(links) ? links : []), `${origin}/favicon.ico`]);
      if (!icon || tab.favicon || tab.faviconSeq !== seq || wc.isDestroyed() || wc.getURL() !== url) return;
      tab.favicon = icon;
      this.notify();
    });
    wc.on("did-start-loading", () => { tab.loading = true; this.notify(); });
    // Read the title here too: restored pages don't always fire page-title-updated.
    wc.on("did-stop-loading", () => { tab.loading = false; if (!tab.asleep) tab.title = wc.getTitle() || tab.title; this.notify(); });
    wc.on("did-navigate", (_e, navUrl) => {
      if (tab.asleep) return;
      tab.favicon = null;
      this.emit("navigated", navUrl, wc.getTitle());
      this.notify();
    });
    wc.on("did-navigate-in-page", (_e, navUrl, isMainFrame) => {
      if (isMainFrame) this.emit("navigated", navUrl, wc.getTitle());
      this.notify();
    });
    wc.on("found-in-page", (_e, result) => this.emit("found", id, result));
    wc.on("zoom-changed", () => this.notify());
    wc.on("audio-state-changed", () => this.notify());
    wc.on("enter-html-full-screen", () => this.#setFullscreen(id, true));
    wc.on("leave-html-full-screen", () => this.#setFullscreen(id, false));
    wc.on("destroyed", () => { if (tab.wc === wc) this.#remove(id); }); // not the page a woken tab let go of
    wc.on("context-menu", (_e, params) => this.#contextMenu(tab, params));
    // Clicking into one side of a split makes it the side the toolbar acts on.
    wc.on("focus", () => { if (this.#splitPair()?.includes(tab) && this.activeId !== id) this.activate(id); });

    // Popups and target=_blank become tabs; adopting the webContents keeps
    // window.opener working (OAuth sign-in popups depend on it).
    wc.setWindowOpenHandler(({ url: openUrl, disposition }) => {
      if (!this.mayOpen(wc.getURL(), openUrl)) return { action: "deny" };
      return {
        action: "allow",
        createWindow: (options) => {
          const background = disposition === "background-tab";
          const newId = this.create(null, { webContents: options.webContents, activate: !background, space: tab.space });
          if (tab.group && this.groups.has(tab.group)) this.groupAdd(newId, tab.group); // links from a group open in it
          this.emit("event", `New tab opened${background ? " in the background" : ""}: ${openUrl}`);
          this.emit("popup", newId, id);
          return this.tabs.get(newId).wc;
        },
      };
    });

    // A new page goes under whatever lies over the pages (the ghost, its chat, an open card): those go back on top, in their order.
    const pages = new Set([...this.tabs.values()].map((t) => t.view));
    const over = this.win.contentView.children.filter((v) => !pages.has(v));
    this.win.contentView.addChildView(view);
    view.setVisible(false);
    for (const v of over) this.win.contentView.addChildView(v);
    return wc;
  }

  create(url = this.newTabUrl, { webContents, view, activate = true, restore, space, pinned } = {}) {
    const id = `t${++this.#n}`;
    const tab = { id, view: null, wc: null, title: "New Tab", favicon: null, loading: false, identity: isSignInUrl(url ?? "") ? "firefox" : "chrome",
      space: space ?? restore?.space ?? this.space, pinned: !!(pinned ?? restore?.pinned),
      group: restore?.group && this.groups.has(restore.group) ? restore.group : null,
      asleep: null, lastActive: Date.now() };
    this.tabs.set(id, tab);
    const wc = this.#mount(tab, { url, webContents, view });
    // restore: { entries, index } from snapshot(): back/forward history, scroll and form state.
    if (restore?.entries?.length && restore.asleep && !activate) {
      // It was asleep when the app closed: keep it that way until it's shown.
      const last = restore.entries[restore.index] ?? restore.entries.at(-1);
      tab.asleep = { entries: restore.entries, index: restore.index, url: last?.url ?? "", title: last?.title || tab.title, favicon: restore.favicon ?? null };
      tab.title = tab.asleep.title; // its page stays empty (nothing loaded) until it wakes
    } else if (restore?.entries?.length) {
      wc.navigationHistory.restore(restore)
        .then(() => { tab.title = wc.getTitle() || tab.title; this.notify(); })
        .catch((err) => console.warn("[restore] failed:", err?.message ?? err));
    }
    else if (url) wc.loadURL(url);
    if (activate) this.activate(id);
    else this.notify();
    return id;
  }

  activate(id) {
    if (!this.tabs.has(id)) return;
    if (this.activeId && this.activeId !== id) {
      const prev = this.tabs.get(this.activeId);
      prev?.wc.stopFindInPage("clearSelection");
      if (prev) prev.lastUsed = Date.now(); // seen until now: tab cleanup goes by this
      this.#prevActive = this.activeId;
    }
    this.activeId = id;
    const tab = this.tabs.get(id);
    tab.lastUsed = tab.lastActive = Date.now(); // tab cleanup reads lastUsed, idle sleep lastActive
    // A tab in another space (from the palette, the agent, a routed link) brings its space along.
    if (tab.space !== this.space) { this.space = tab.space; this.emit("space", tab.space); }
    // Showing a tab in a folded group unfolds it, as in Chrome.
    const g = tab.group && this.groups.get(tab.group);
    if (g?.collapsed) g.collapsed = false;
    this.#layout(); // also decides which views are visible (and wakes sleeping ones)
    this.notify();
  }

  /** The current space's tab ids in strip order: pinned tabs first. */
  spaceIds(space = this.space) {
    const all = [...this.tabs.values()].filter((t) => t.space === space);
    return [...all.filter((t) => t.pinned), ...all.filter((t) => !t.pinned)].map((t) => t.id);
  }

  activateIndex(i) {
    const ids = this.spaceIds();
    const id = i < 0 ? ids.at(-1) : ids[i];
    if (id) this.activate(id);
  }

  cycle(dir) {
    const ids = this.spaceIds();
    const i = ids.indexOf(this.activeId);
    if (ids.length) this.activate(ids[(i + dir + ids.length) % ids.length]);
  }

  close(id) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const url = tab.asleep?.url ?? tab.wc.getURL(); // a sleeping tab's own page is empty
    if (url && !url.startsWith(this.newTabUrl.split("#")[0])) {
      this.closed.push({ url, title: tab.title });
      if (this.closed.length > 25) this.closed.shift();
    }
    // Pick the neighbour before removal so closing feels like a normal browser.
    // Within its space; closing a space's last tab leaves a new tab there.
    if (this.activeId === id) {
      const ids = this.spaceIds(tab.space);
      const i = ids.indexOf(id);
      this.activeId = ids[i + 1] ?? ids[i - 1] ?? (this.tabs.size > 1 ? this.create(undefined, { activate: false, space: tab.space }) : null);
    }
    this.#remove(id);
    tab.wc.close();
  }

  closeOthers(id) {
    for (const other of this.spaceIds(this.tabs.get(id)?.space)) if (other !== id) this.close(other);
  }

  closeToRight(id) {
    const ids = this.spaceIds(this.tabs.get(id)?.space);
    for (const other of ids.slice(ids.indexOf(id) + 1)) this.close(other);
  }

  reopenClosed() {
    const last = this.closed.pop();
    if (last) this.create(last.url);
  }

  #remove(id) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    this.tabs.delete(id);
    this.#pruneGroups();
    if (this.split && (this.split.left === id || this.split.right === id)) this.split = null;
    if (this.fullscreenId === id) this.#setFullscreen(id, false);
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(tab.view);
    if (this.activeId === id || !this.tabs.has(this.activeId)) this.activeId = this.spaceIds().at(-1) ?? [...this.tabs.keys()].at(-1) ?? null;
    if (this.tabs.size === 0 && !this.win.isDestroyed()) this.create();
    else if (this.activeId) this.activate(this.activeId);
  }

  get active() {
    return this.tabs.get(this.activeId);
  }

  setBounds(bounds) {
    this.bounds = bounds;
    this.#layout();
  }

  // HTML5 fullscreen (videos, games): the tab covers the whole window.
  #setFullscreen(id, on) {
    this.fullscreenId = on ? id : null;
    if (on && this.activeId !== id) this.activate(id);
    if (!this.win.isDestroyed()) this.win.setFullScreen(on);
    this.#layout();
  }

  #layout() {
    if (this.win.isDestroyed()) return;
    const tab = this.active;
    const full = this.fullscreenId && this.fullscreenId === tab?.id ? tab : null;
    const pair = full ? null : this.#splitPair();
    const shown = full ? [full] : pair ?? (tab ? [tab] : []);
    for (const t of shown) if (t.asleep) this.wake(t.id);
    for (const t of this.tabs.values()) {
      const visible = shown.includes(t) && (!this.peeking || !!full);
      if (t.visible !== visible) { t.visible = visible; t.view.setVisible(visible); }
    }
    this.#emitSplit(pair);
    if (!tab) return;
    if (full) {
      const [width, height] = this.win.getContentSize();
      tab.view.setBorderRadius(0);
      tab.view.setBounds({ x: 0, y: 0, width, height });
      return;
    }
    const rects = pair ? this.#splitRects() : [this.#pageRect()];
    for (const [i, t] of (pair ?? [tab]).entries()) {
      t.view.setBorderRadius(PAGE_RADIUS);
      t.view.setBounds(rects[i]);
    }
  }

  // ---------- Tab peek ----------
  // Hovering the collapsed vertical tabs opens them over the page. Pages are native views drawn
  // above the window's UI, so for that moment the UI shows stills of them and the views hide
  // (ui/fx-peek.js); the page itself never changes size.

  /** Stills of the pages on screen, with where they are. */
  async peekShots() {
    const shown = [...this.tabs.values()].filter((t) => t.visible && !t.wc.isDestroyed());
    return Promise.all(shown.map(async (t) => {
      const rect = t.view.getBounds();
      const img = await t.wc.capturePage().catch(() => null);
      return { rect, src: img && !img.isEmpty() ? `data:image/jpeg;base64,${img.toJPEG(85).toString("base64")}` : null };
    }));
  }

  setPeek(on) {
    if (!!this.peeking === !!on) return;
    this.peeking = !!on;
    this.#layout();
  }

  #pageRect() {
    const { x, y, width, height } = this.bounds;
    return { x: Math.round(x), y: Math.round(y), width: Math.max(0, Math.round(width)), height: Math.max(0, Math.round(height)) };
  }

  // ---------- Split view ----------

  /** [left, right] tabs when a split pair exists and one of its tabs is active. */
  #splitPair() {
    if (!this.split) return null;
    const left = this.tabs.get(this.split.left);
    const right = this.tabs.get(this.split.right);
    if (!left || !right) return null;
    return this.activeId === left.id || this.activeId === right.id ? [left, right] : null;
  }

  get splitVisible() {
    return !!this.#splitPair() && !this.fullscreenId;
  }

  #splitRects() {
    const r = this.#pageRect();
    const w1 = Math.round((r.width - SPLIT_GAP) * this.splitRatio);
    return [
      { ...r, width: Math.max(0, w1) },
      { ...r, x: r.x + w1 + SPLIT_GAP, width: Math.max(0, r.width - w1 - SPLIT_GAP) },
    ];
  }

  /** What the UI needs to draw the divider and the focused side's outline. */
  splitState() {
    const pair = this.fullscreenId ? null : this.#splitPair();
    return pair
      ? { on: true, ratio: this.splitRatio, rects: this.#splitRects(), focused: pair.findIndex((t) => t.id === this.activeId), gap: SPLIT_GAP }
      : { on: false };
  }

  #emitSplit() {
    const state = this.splitState();
    const key = JSON.stringify(state);
    if (key === this.#splitKey) return;
    this.#splitKey = key;
    this.emit("split", state);
  }

  /**
   * Shows tab `id` beside another one: the active tab when `id` isn't it, else the
   * previously active tab, a neighbour, or a new tab. `id` keeps the focus.
   */
  splitWith(id) {
    if (!this.tabs.has(id)) return;
    let other = id !== this.activeId ? this.activeId : null;
    if (!other) {
      const ids = [...this.tabs.keys()];
      const i = ids.indexOf(id);
      other = [this.#prevActive, ids[i + 1], ids[i - 1]].find((x) => x && x !== id && this.tabs.has(x))
        ?? this.create(this.newTabUrl, { activate: false });
    }
    // Keep the strip's left-to-right order on screen.
    const ids = [...this.tabs.keys()];
    const [left, right] = ids.indexOf(other) < ids.indexOf(id) ? [other, id] : [id, other];
    this.split = { left, right };
    this.activate(id);
    this.notify();
  }

  unsplit() {
    if (!this.split) return;
    this.split = null;
    this.#layout();
    this.notify();
  }

  toggleSplit() {
    if (this.splitVisible) this.unsplit();
    else if (this.activeId) this.splitWith(this.activeId);
  }

  setSplitRatio(r) {
    if (!Number.isFinite(r)) return;
    this.splitRatio = Math.min(0.75, Math.max(0.25, r));
    this.#layout();
  }

  list() {
    return [...this.tabs.values()].map((t) => ({
      id: t.id,
      title: t.title || t.wc.getURL(),
      url: t.wc.getURL(),
      favicon: t.favicon,
      loading: t.loading,
      active: t.id === this.activeId,
      canGoBack: t.wc.navigationHistory.canGoBack(),
      canGoForward: t.wc.navigationHistory.canGoForward(),
      zoom: Math.round(t.wc.getZoomFactor() * 100),
      audible: t.wc.isCurrentlyAudible(),
      muted: t.wc.audioMuted,
      split: this.split?.left === t.id ? "left" : this.split?.right === t.id ? "right" : null,
      lastUsed: t.lastUsed ?? null,
      space: t.space,
      pinned: !!t.pinned,
      group: t.group,
      asleep: !!t.asleep,
      ...(t.asleep ? { url: t.asleep.url, title: t.asleep.title || t.asleep.url, favicon: t.asleep.favicon, loading: false, canGoBack: false, canGoForward: false } : {}),
    }));
  }

  groupList() {
    return [...this.groups.values()].map((g) => ({ ...g, count: [...this.tabs.values()].filter((t) => t.group === g.id).length }));
  }

  /** The address a tab is on (for a sleeping tab, the one it will wake to). */
  urlOf(id) {
    const t = this.tabs.get(id);
    return t ? t.asleep?.url ?? t.wc.getURL() : "";
  }

  // ---------- Order: pinned tabs first, each group's tabs together ----------

  #reorder() {
    const all = [...this.tabs.values()];
    const out = [...all.filter((t) => t.pinned)];
    const done = new Set();
    for (const t of all) {
      if (t.pinned) continue;
      if (!t.group) { out.push(t); continue; }
      if (done.has(t.group)) continue;
      done.add(t.group);
      out.push(...all.filter((x) => !x.pinned && x.group === t.group));
    }
    this.tabs = new Map(out.map((t) => [t.id, t]));
  }

  /** Moves a tab to sit just after another (or first, with null), then restores the rules. */
  #moveAfter(id, afterId) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const rest = [...this.tabs.values()].filter((t) => t.id !== id);
    const i = afterId ? rest.findIndex((t) => t.id === afterId) + 1 : 0;
    rest.splice(i, 0, tab);
    this.tabs = new Map(rest.map((t) => [t.id, t]));
    this.#reorder();
  }

  // ---------- Pinned tabs ----------

  pin(id, on = true) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.pinned = !!on;
    if (on) tab.group = null;
    // Pinning goes to the end of the pinned tabs; unpinning to just after them.
    const lastPinned = [...this.tabs.values()].filter((t) => t.pinned && t.id !== id).at(-1)?.id ?? null;
    this.#moveAfter(id, lastPinned);
    this.#pruneGroups();
    this.notify();
  }

  // ---------- Groups ----------

  static GROUP_COLORS = ["crimson", "amber", "mint", "cyan", "violet", "rose", "grey"];

  /** A new group holding these tabs, placed where the first of them is. */
  groupNew(ids, { name = "", color } = {}) {
    const tabs = ids.map((id) => this.tabs.get(id)).filter(Boolean);
    if (!tabs.length) return null;
    const id = `g${++this.#g}`;
    const used = new Set([...this.groups.values()].map((g) => g.color));
    const pick = color ?? TabManager.GROUP_COLORS.find((c) => !used.has(c)) ?? TabManager.GROUP_COLORS[this.#g % TabManager.GROUP_COLORS.length];
    this.groups.set(id, { id, name: String(name).slice(0, 40), color: pick, collapsed: false });
    // The group starts where its first tab was: just after the tab before that one.
    const order = [...this.tabs.values()];
    let after = order.slice(0, order.indexOf(tabs[0])).reverse().find((t) => !tabs.includes(t))?.id ?? null;
    for (const t of tabs) { t.pinned = false; t.group = id; this.#moveAfter(t.id, after); after = t.id; }
    this.#pruneGroups();
    this.notify();
    return id;
  }

  /** Adds a tab to a group, at the group's end; null takes it out (it lands just after the group). */
  groupAdd(id, gid) {
    const tab = this.tabs.get(id);
    if (!tab || (gid && !this.groups.has(gid))) return;
    const old = tab.group;
    const members = (g) => [...this.tabs.values()].filter((t) => t.group === g && t.id !== id);
    if (gid) {
      tab.pinned = false;
      tab.group = gid;
      this.#moveAfter(id, members(gid).at(-1)?.id ?? null);
    } else if (old) {
      tab.group = null;
      this.#moveAfter(id, members(old).at(-1)?.id ?? null);
    }
    this.#pruneGroups();
    this.notify();
  }

  groupSet(gid, changes) {
    const g = this.groups.get(gid);
    if (!g) return;
    if (typeof changes.name === "string") g.name = changes.name.trim().slice(0, 40);
    if (TabManager.GROUP_COLORS.includes(changes.color)) g.color = changes.color;
    if (typeof changes.collapsed === "boolean") {
      g.collapsed = changes.collapsed;
      // Folding the group with the shown tab in it moves you to the nearest tab outside it.
      if (g.collapsed && this.active?.group === gid) {
        const outside = [...this.tabs.values()].filter((t) => t.group !== gid);
        const ids = [...this.tabs.keys()];
        const here = ids.indexOf(this.activeId);
        const next = outside.find((t) => ids.indexOf(t.id) > here) ?? outside.at(-1);
        if (next) this.activate(next.id);
        else g.collapsed = false; // nothing else to show
      }
    }
    this.notify();
  }

  ungroup(gid) {
    for (const t of this.tabs.values()) if (t.group === gid) t.group = null;
    this.groups.delete(gid);
    this.notify();
  }

  closeGroup(gid) {
    for (const t of [...this.tabs.values()]) if (t.group === gid) this.close(t.id);
    this.groups.delete(gid);
    this.notify();
  }

  #pruneGroups() {
    for (const gid of this.groups.keys()) if (![...this.tabs.values()].some((t) => t.group === gid)) this.groups.delete(gid);
  }

  /** Groups from a saved session, before its tabs are created. */
  restoreGroups(groups = []) {
    for (const g of groups) {
      if (!g?.id || this.groups.has(g.id)) continue;
      this.groups.set(g.id, { id: g.id, name: String(g.name ?? "").slice(0, 40), color: TabManager.GROUP_COLORS.includes(g.color) ? g.color : "grey", collapsed: !!g.collapsed });
      const n = Number(String(g.id).slice(1));
      if (n > this.#g) this.#g = n;
    }
  }

  // ---------- Sleeping tabs ----------
  // A tab you haven't looked at for a while lets go of its page: its history (with scroll and
  // form state) is kept, and the page is swapped for a blank one, which frees the site's memory.
  // Showing it again restores the history, so it reloads where it was.

  sleep(id) {
    const t = this.tabs.get(id);
    if (this.win.isDestroyed()) return false; // the window closed (the app can outlive it): nothing to swap into
    if (!t || t.asleep || t.wc.isDestroyed() || id === this.activeId) return false;
    const url = t.wc.getURL();
    if (!/^https?:/i.test(url)) return false;
    const entries = t.wc.navigationHistory.getAllEntries();
    const index = t.wc.navigationHistory.getActiveIndex();
    if (!entries.length) return false;
    t.asleep = { entries: entries.map((e) => (e.pageState?.length > 200_000 ? { url: e.url, title: e.title } : e)), index, url, title: t.title, favicon: t.favicon };
    // Swap in a page that hasn't loaded anything (no renderer, almost no memory), and let the old one go.
    const old = { view: t.view, wc: t.wc };
    this.#mount(t, {});
    t.visible = false;
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(old.view);
    old.wc.close();
    t.loading = false;
    this.notify();
    return true;
  }

  wake(id) {
    const t = this.tabs.get(id);
    if (!t?.asleep) return;
    const { entries, index, title, favicon } = t.asleep;
    t.asleep = null;
    t.title = title;
    t.favicon = favicon;
    t.lastActive = Date.now();
    t.wc.navigationHistory.restore({ entries, index })
      .then(() => { t.title = t.wc.getTitle() || t.title; this.notify(); })
      .catch((err) => console.warn("[wake] failed:", err?.message ?? err));
    this.notify();
  }

  /** Puts tabs to sleep that haven't been shown for `minutes`, unless keep(tab) says otherwise. */
  sleepIdle(minutes, keep = () => false) {
    if (!(minutes > 0) || this.win.isDestroyed()) return;
    const cutoff = Date.now() - minutes * 60_000;
    const shown = new Set([this.activeId, ...(this.#splitPair() ?? []).map((t) => t.id)]);
    for (const t of this.tabs.values()) {
      if (t.asleep || shown.has(t.id) || t.lastActive > cutoff || t.loading || t.wc.isDestroyed() || t.wc.isCurrentlyAudible() || keep(t)) continue;
      this.sleep(t.id);
    }
  }

  notify() {
    this.emit("change", this.list());
  }

  /** Every tab's history (with Chromium's page state: scroll, form values), for restoring later. */
  snapshot() {
    const ids = [...this.tabs.keys()];
    return {
      active: Math.max(0, ids.indexOf(this.activeId)),
      groups: [...this.groups.values()],
      tabs: [...this.tabs.values()].map((t) => {
        const entries = t.asleep?.entries ?? t.wc.navigationHistory.getAllEntries();
        const index = t.asleep?.index ?? t.wc.navigationHistory.getActiveIndex();
        // Keep the last 25 entries around the current one; drop huge page states.
        const start = Math.max(0, Math.min(index - 12, entries.length - 25));
        return {
          entries: entries.slice(start, start + 25).map((e) => (e.pageState?.length > 200_000 ? { url: e.url, title: e.title } : e)),
          index: index - start,
          space: t.space, // its space and pin come back too (electron/spaces.js)
          ...(t.pinned ? { pinned: true } : {}),
          ...(t.group ? { group: t.group } : {}),
          ...(t.asleep ? { asleep: true, favicon: t.asleep.favicon } : {}),
        };
      }).filter((t) => t.entries.length),
    };
  }

  #contextMenu(tab, p) {
    const wc = tab.wc;
    const items = [];
    const sep = { type: "separator" };
    if (p.isEditable && p.misspelledWord) {
      for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
      if (!p.dictionarySuggestions.length) items.push({ label: "No spelling suggestions", enabled: false });
      items.push({ label: "Add to dictionary", click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, sep);
    }
    if (p.linkURL) {
      items.push(
        { label: "Open link in new tab", click: () => this.create(p.linkURL, { activate: false }) },
        { label: "Save link as…", click: () => wc.downloadURL(p.linkURL) },
        { label: "Copy link address", click: () => clipboard.writeText(p.linkURL) },
        sep,
      );
    }
    if (p.mediaType === "image") {
      items.push(
        { label: "Open image in new tab", click: () => this.create(p.srcURL, { activate: false }) },
        { label: "Save image as…", click: () => wc.downloadURL(p.srcURL) },
        { label: "Copy image", click: () => wc.copyImageAt(p.x, p.y) },
        { label: "Copy image address", click: () => clipboard.writeText(p.srcURL) },
        sep,
      );
    }
    if (p.isEditable) {
      items.push({ role: "undo" }, { role: "redo" }, sep, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "pasteAndMatchStyle" }, { role: "selectAll" }, sep);
    } else if (p.selectionText) {
      const text = p.selectionText.trim().replace(/\s+/g, " ");
      const short = text.length > 28 ? `${text.slice(0, 28)}…` : text;
      items.push(
        { role: "copy" },
        { label: `Search Google for “${short}”`, click: () => this.create(`https://www.google.com/search?q=${encodeURIComponent(text)}`) },
        sep,
      );
    }
    items.push(...(this.hooks.menu?.(tab, p) ?? []));
    if (!p.isEditable && !p.linkURL && !p.selectionText && p.mediaType !== "image") {
      items.push(
        { label: "Back", enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
        { label: "Forward", enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
        { label: "Reload", click: () => wc.reload() },
        sep,
      );
    }
    items.push({ label: "Inspect", click: () => wc.inspectElement(p.x, p.y) });
    Menu.buildFromTemplate(items.filter((it, i, a) => !(it.type === "separator" && (i === 0 || i === a.length - 1 || a[i - 1].type === "separator"))))
      .popup({ window: this.win });
  }
}
