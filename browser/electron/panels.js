import { WebContentsView, Menu, clipboard, ipcMain, session, webContents as allWebContents } from "electron";
import { LazyView, keepKeys, passThrough } from "./lazy-view.js";
import { EventEmitter } from "node:events";
import path from "node:path";
import { firstFavicon } from "./favicons.js";
import { applyIdentity, isSignInUrl, installSignInShim, userAgentMetadata } from "./identity.js";

export const PANEL_MIN = 300;
export const PANEL_MAX = 640;
export const PANEL_DEFAULT = 380;
const MAX_PANELS = 24;
const PAGE_RADIUS = 10;
const CLOSE_MS = 420; // how long a closing panel follows the UI's slide-out before it hides
const ADD_CLOSING = 190; // ms: the "Add web panel" sheet going back into the address bar (.ov-shut in ui/overlay-glass.css) and a frame

// Sites that refuse mobile browsers outright (WhatsApp Web sends phones to the app
// download page), so they start on the desktop site even in a narrow panel.
const DESKTOP_ONLY = new Set(["web.whatsapp.com", "open.spotify.com"]);

export const SUGGESTIONS = [
  { title: "WhatsApp", url: "https://web.whatsapp.com/" },
  { title: "ChatGPT", url: "https://chatgpt.com/" },
  { title: "Spotify", url: "https://open.spotify.com/" },
  { title: "YouTube Music", url: "https://music.youtube.com/" },
  { title: "Gmail", url: "https://mail.google.com/" },
  { title: "Google Calendar", url: "https://calendar.google.com/" },
  { title: "Translate", url: "https://translate.google.com/" },
];

const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ""; } };
const clampWidth = (w) => Math.min(PANEL_MAX, Math.max(PANEL_MIN, Math.round(Number(w) || PANEL_DEFAULT)));
const defaultMobile = (url, width = PANEL_DEFAULT) => width <= 480 && !DESKTOP_ONLY.has(hostOf(url));

/** Chrome on Android, in Chrome's reduced user-agent format, for the panel's mobile mode. */
function mobileUserAgent() {
  const major = process.versions.chrome.split(".")[0];
  return `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`;
}

function applyMobileIdentity(wc) {
  // CDP commands sent before the first navigation can wait for it, so the plain user
  // agent is set directly too: the very first request already looks mobile.
  wc.setUserAgent(mobileUserAgent());
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    wc.debugger.sendCommand("Emulation.setUserAgentOverride", {
      userAgent: mobileUserAgent(), platform: "Linux armv8l",
      userAgentMetadata: { ...userAgentMetadata(), platform: "Android", platformVersion: "10.0.0", architecture: "", model: "K", mobile: true },
    }).catch(() => {});
  } catch {
    // Another debugger owns this view; the user agent set above still applies.
  }
}

/** A URL the user typed: a scheme, or something that looks like a host. */
export function panelUrl(input) {
  const v = String(input ?? "").trim();
  if (!v || v.length > 2000) return null;
  if (/^https?:\/\//i.test(v)) { try { return new URL(v).href; } catch { return null; } }
  if (/^(localhost|[\w-]+(\.[\w-]+)+|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/\S*)?$/i.test(v)) return `https://${v}`;
  return null;
}

/** Cleans what settings.json holds, so a hand-edited file can't break the strip. */
function cleanList(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).filter((p) => p && typeof p.id === "string" && /^wp-[\w-]{1,40}$/.test(p.id) && panelUrl(p.url) && !seen.has(p.id) && seen.add(p.id))
    .slice(0, MAX_PANELS)
    .map((p) => ({ id: p.id, url: panelUrl(p.url), title: String(p.title ?? "").slice(0, 120) || hostOf(p.url), mobile: !!p.mobile, width: clampWidth(p.width) }));
}

/**
 * Web panels: sites pinned to a slim strip beside the page (WhatsApp, ChatGPT, music…)
 * that open in a panel next to the current tab. Each panel is its own WebContentsView
 * in the tabs' session (logins are shared), created on first open and kept alive while
 * hidden so chats and music keep running. The UI reports where the panel's page goes
 * ("panels:rect", like "layout" for tabs) and draws the strip and the panel's header.
 *
 * ctx: { win, tabs, settings, saveSettings, send, root, preload, look(), hooks: { shortcuts(wc), dark(wc, url), ready(wc, url), media } }
 */
export class WebPanels extends EventEmitter {
  views = new Map(); // id -> { id, view, wc, title, favicon, loading, identity }
  icons = new Map(); // id -> data: URL for panels that haven't loaded yet
  openId = null;
  #closingId = null;
  #closingTimer = null;
  #rect = { x: 0, y: 0, width: 0, height: 0 };
  #hold = false; // startup animation: the page views are held back too

  constructor(ctx) {
    super();
    Object.assign(this, { win: ctx.win, tabs: ctx.tabs, settings: ctx.settings, ctx });
    this.session = ctx.tabs.session;
    if (ctx.hooks.media) ctx.hooks.media.extra = this.views; // the island picks up music playing in a panel
    this.settings.webPanels = cleanList(this.settings.webPanels);
    this.#wireIpc();
    this.addDialog = new PanelAddDialog(this, ctx);
    // HTML5 fullscreen in a tab covers the window: panels must not draw over it.
    this.tabs.on("created", (wc) => {
      for (const ev of ["enter-html-full-screen", "leave-html-full-screen"]) wc.on(ev, () => setImmediate(() => this.#layout()));
    });
    this.win.on("resize", () => this.#layout());
    for (const p of this.list) this.#prefetchIcon(p);
  }

  get list() { return this.settings.webPanels; }
  item(id) { return this.list.find((p) => p.id === id); }
  has(id) { return !!this.item(id); }
  all() { return [...this.views.values()]; }
  forWc(wc) { return this.all().find((p) => p.wc === wc) ?? null; }

  // ---------- State the UI draws ----------

  state() {
    return {
      list: this.list.map((p) => {
        const v = this.views.get(p.id);
        return { id: p.id, url: p.url, title: p.title, mobile: p.mobile, width: p.width,
          favicon: v?.favicon ?? this.icons.get(p.id) ?? null, live: !!v, loading: !!v?.loading,
          pageTitle: v?.title ?? "", audible: !!v && !v.wc.isDestroyed() && v.wc.isCurrentlyAudible() };
      }),
      open: this.openId, last: this.settings.webPanelLast ?? null, strip: this.settings.webPanelsStrip !== false,
      min: PANEL_MIN, max: PANEL_MAX,
    };
  }

  notify() {
    this.ctx.send("panels:state", this.state());
  }

  #save() {
    this.settings.webPanelOpen = !!this.openId;
    this.ctx.saveSettings();
  }

  // ---------- Opening and closing ----------

  open(id) {
    const p = this.item(id);
    if (!p) return;
    if (this.openId === id) return this.#focus();
    if (this.#closingId === id) this.#endClosing();
    this.openId = id;
    this.settings.webPanelLast = id;
    this.#ensure(p);
    this.#save();
    this.notify();
    this.#layout();
    this.#focus();
  }

  close() {
    if (!this.openId) return;
    // The UI slides the panel out; its view follows the shrinking rect, then hides.
    this.#endClosing();
    this.#closingId = this.openId;
    this.#closingTimer = setTimeout(() => { this.#endClosing(); this.#layout(); }, CLOSE_MS);
    this.openId = null;
    this.#save();
    this.notify();
    this.#layout();
    const wc = this.tabs.active?.wc;
    if (wc && !wc.isDestroyed()) wc.focus();
  }

  toggle(id = this.openId ?? this.settings.webPanelLast) {
    if (!this.list.length) return this.addDialog.open();
    if (!this.has(id)) id = this.list[0].id;
    if (this.openId === id) this.close();
    else this.open(id);
  }

  /** Reopens the panel that was open when the app last closed. */
  restore() {
    if (this.settings.webPanelOpen && this.has(this.settings.webPanelLast)) this.open(this.settings.webPanelLast);
  }

  #focus() {
    const v = this.views.get(this.openId);
    if (v && !v.wc.isDestroyed()) v.wc.focus();
  }

  #endClosing() {
    clearTimeout(this.#closingTimer);
    this.#closingTimer = null;
    this.#closingId = null;
  }

  // ---------- The list ----------

  add({ url, title, mobile } = {}) {
    const clean = panelUrl(url);
    if (!clean) return null;
    const existing = this.list.find((p) => p.url === clean);
    if (existing) { this.open(existing.id); return existing.id; }
    if (this.list.length >= MAX_PANELS) return null;
    const id = `wp-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const item = { id, url: clean, title: String(title ?? "").trim().slice(0, 120) || hostOf(clean).replace(/^www\./, ""),
      mobile: typeof mobile === "boolean" ? mobile : defaultMobile(clean), width: PANEL_DEFAULT };
    this.settings.webPanels = [...this.list, item];
    this.ctx.saveSettings();
    this.#prefetchIcon(item);
    this.open(id);
    return id;
  }

  /** "Add this site to web panels": the tab's site, starting from its own address. */
  addFromTab(tab) {
    const url = tab?.wc.getURL() ?? "";
    if (!/^https?:/i.test(url)) return null;
    return this.add({ url, title: tab.title });
  }

  remove(id) {
    if (!this.has(id)) return;
    if (this.openId === id) { this.openId = null; this.#endClosing(); }
    if (this.#closingId === id) this.#endClosing();
    const v = this.views.get(id);
    if (v) {
      this.views.delete(id);
      if (!this.win.isDestroyed()) this.win.contentView.removeChildView(v.view);
      if (!v.wc.isDestroyed()) v.wc.close();
    }
    this.icons.delete(id);
    this.settings.webPanels = this.list.filter((p) => p.id !== id);
    if (this.settings.webPanelLast === id) this.settings.webPanelLast = this.list[0]?.id ?? null;
    this.#save();
    this.notify();
    this.#layout();
    this.emit("removed", id);
  }

  move(id, dir) {
    const list = [...this.list];
    const i = list.findIndex((p) => p.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    this.settings.webPanels = list;
    this.ctx.saveSettings();
    this.notify();
  }

  setMobile(id, mobile) {
    const p = this.item(id);
    if (!p) return;
    p.mobile = !!mobile;
    this.ctx.saveSettings();
    const v = this.views.get(id);
    if (v && !v.wc.isDestroyed()) {
      v.identity = null;
      // Sites pick their layout from the user agent on load: start again from the panel's site.
      this.#identity(v, p, p.url);
      v.wc.loadURL(p.url);
    }
    this.notify();
  }

  #widthTimer = null;
  setWidth(id, width) {
    const p = this.item(id);
    if (!p) return;
    p.width = clampWidth(width);
    clearTimeout(this.#widthTimer);
    this.#widthTimer = setTimeout(() => this.ctx.saveSettings(), 400);
  }

  act(id, action) {
    const v = this.views.get(id);
    const p = this.item(id);
    if (!p) return;
    if (action === "reload") v ? v.wc.reload() : this.open(id);
    if (action === "home" && v) v.wc.loadURL(p.url);
    if (action === "back" && v?.wc.navigationHistory.canGoBack()) v.wc.navigationHistory.goBack();
    if (action === "newtab") this.tabs.create(v?.wc.getURL() || p.url);
    if (action === "ua") this.setMobile(id, !p.mobile);
    if (action === "close") this.close();
  }

  // ---------- Layout ----------

  setRect(rect) {
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return;
    this.#rect = rect;
    this.#layout();
  }

  setHold(on) {
    this.#hold = !!on;
    this.#layout();
  }

  #layout() {
    if (this.win.isDestroyed()) return;
    const shownId = this.openId ?? this.#closingId;
    const r = this.#rect;
    const blocked = this.#hold || !!this.tabs.fullscreenId || r.width < 2 || r.height < 2;
    for (const [id, v] of this.views) {
      const visible = id === shownId && !blocked;
      if (v.visible !== visible) { v.visible = visible; v.view.setVisible(visible); }
      if (visible) v.view.setBounds({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
    }
  }

  // ---------- The panel's page ----------

  #ensure(p) {
    if (this.views.has(p.id)) return this.views.get(p.id);
    const view = new WebContentsView({ webPreferences: { partition: this.tabs.partition, preload: this.ctx.preload, sandbox: true, contextIsolation: true, spellcheck: true } });
    const wc = view.webContents;
    view.setBorderRadius(PAGE_RADIUS);
    const v = { id: p.id, view, wc, title: p.title, favicon: this.icons.get(p.id) ?? null, loading: false, identity: null, visible: false, panel: true };
    this.views.set(p.id, v);
    this.#identity(v, p, p.url);
    installSignInShim(wc);
    const { hooks } = this.ctx;
    hooks.dark?.(wc, p.url);
    hooks.shortcuts?.(wc);
    hooks.media?.watch?.(wc);
    wc.on("did-start-navigation", (details, legacyUrl, _inPlace, legacyMain) => {
      const navUrl = details?.url ?? legacyUrl;
      if (!(details?.isMainFrame ?? legacyMain) || details?.isSameDocument) return;
      this.#identity(v, this.item(p.id) ?? p, navUrl);
      hooks.dark?.(wc, navUrl);
    });
    wc.on("dom-ready", () => hooks.ready?.(wc, wc.getURL()));
    wc.on("page-title-updated", (_e, title) => { v.title = title; this.notify(); });
    wc.on("page-favicon-updated", async (_e, icons) => {
      const seq = (v.faviconSeq = (v.faviconSeq ?? 0) + 1);
      const icon = await firstFavicon(wc.session, icons);
      if (v.faviconSeq !== seq || wc.isDestroyed() || !icon) return;
      v.favicon = icon;
      this.notify();
    });
    wc.on("did-start-loading", () => { v.loading = true; this.notify(); });
    wc.on("did-stop-loading", () => {
      v.loading = false;
      v.title = wc.getTitle() || v.title;
      // A panel added by address alone is named after its host until the site gives a title.
      const it = this.item(p.id);
      if (it && v.title && it.title === hostOf(it.url).replace(/^www\./, "") && !/^https?:/i.test(v.title)) {
        it.title = v.title.slice(0, 120);
        this.ctx.saveSettings();
      }
      this.notify();
    });
    wc.on("audio-state-changed", () => this.notify());
    wc.on("context-menu", (_e, params) => this.#contextMenu(v, params));
    // Popups (OAuth sign-in, target=_blank) open as tabs; adopting the webContents keeps window.opener.
    wc.setWindowOpenHandler(({ url: u }) => !this.tabs.mayOpen(wc.getURL(), u) ? { action: "deny" } : ({
      action: "allow",
      createWindow: (options) => this.tabs.tabs.get(this.tabs.create(null, { webContents: options.webContents }))?.wc,
    }));
    // A crashed or closed page leaves the panel; the next open starts it again.
    wc.on("destroyed", () => {
      if (this.views.get(p.id) !== v) return;
      this.views.delete(p.id);
      if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view);
      this.notify();
    });
    this.win.contentView.addChildView(view);
    view.setVisible(false);
    wc.loadURL(p.url);
    return v;
  }

  // Google's sign-in needs the Firefox identity (identity.js); elsewhere mobile or desktop Chrome.
  #identity(v, p, url) {
    const want = isSignInUrl(url ?? "") ? "firefox" : p.mobile ? "mobile" : "chrome";
    if (want === v.identity) return;
    v.identity = want;
    if (want === "mobile") return applyMobileIdentity(v.wc);
    v.wc.setUserAgent(""); // back to the session's (Chrome) user agent under the CDP override
    applyIdentity(v.wc, want);
  }

  // Before a panel has ever been opened its strip icon still wants the site's own icon.
  async #prefetchIcon(p) {
    let origin = "";
    try { origin = new URL(p.url).origin; } catch { return; }
    const icon = await firstFavicon(this.session, [`${origin}/favicon.ico`]);
    if (icon && this.has(p.id)) { this.icons.set(p.id, icon); this.notify(); }
  }

  #contextMenu(v, p) {
    const wc = v.wc;
    const sep = { type: "separator" };
    const items = [];
    if (p.isEditable && p.misspelledWord) {
      for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
      items.push(sep);
    }
    if (p.linkURL) {
      items.push({ label: "Open link in new tab", click: () => this.tabs.create(p.linkURL, { activate: false }) },
        { label: "Copy link address", click: () => clipboard.writeText(p.linkURL) }, sep);
    }
    if (p.mediaType === "image") {
      items.push({ label: "Open image in new tab", click: () => this.tabs.create(p.srcURL, { activate: false }) },
        { label: "Copy image", click: () => wc.copyImageAt(p.x, p.y) }, sep);
    }
    if (p.isEditable) items.push({ role: "undo" }, { role: "redo" }, sep, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }, sep);
    else if (p.selectionText) items.push({ role: "copy" }, sep);
    items.push(...(this.ctx.hooks.menu?.(v, p) ?? []));
    if (!p.isEditable && !p.linkURL && !p.selectionText && p.mediaType !== "image") {
      items.push(
        { label: "Back", enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
        { label: "Reload", click: () => wc.reload() },
        { label: "Open in new tab", click: () => this.act(v.id, "newtab") },
        sep,
      );
    }
    items.push({ label: "Inspect", click: () => wc.inspectElement(p.x, p.y) });
    Menu.buildFromTemplate(items.filter((it, i, a) => !(it.type === "separator" && (i === 0 || i === a.length - 1 || a[i - 1].type === "separator"))))
      .popup({ window: this.win });
  }

  // ---------- Menus ----------

  /** Right-click on a strip icon. */
  showItemMenu(id) {
    const p = this.item(id);
    if (!p) return;
    const i = this.list.indexOf(p);
    Menu.buildFromTemplate([
      { label: this.openId === id ? "Close panel" : "Open panel", click: () => this.toggle(id) },
      { label: "Open in new tab", click: () => this.act(id, "newtab") },
      { label: "Reload", enabled: this.views.has(id), click: () => this.act(id, "reload") },
      { label: "Mobile site", type: "checkbox", checked: p.mobile, click: () => this.setMobile(id, !p.mobile) },
      { type: "separator" },
      { label: "Move up", enabled: i > 0, click: () => this.move(id, -1) },
      { label: "Move down", enabled: i < this.list.length - 1, click: () => this.move(id, 1) },
      { type: "separator" },
      { label: `Remove ${p.title}`, click: () => this.remove(id) },
    ]).popup({ window: this.win });
  }

  /** The app menu's "Web panels" submenu. */
  menuItems() {
    const url = this.tabs.active?.wc.getURL() ?? "";
    return [
      ...this.list.map((p) => ({ label: p.title, type: "checkbox", checked: this.openId === p.id, click: () => this.toggle(p.id) })),
      ...(this.list.length ? [{ type: "separator" }] : []),
      { label: "Toggle last panel", accelerator: "Ctrl+Shift+P", enabled: this.list.length > 0, click: () => this.toggle() },
      { label: "Add web panel…", click: () => this.addDialog.open() },
      { label: "Add this site to web panels", enabled: /^https?:/i.test(url), click: () => this.addFromTab(this.tabs.active) },
      { type: "separator" },
      { label: "Show web panels strip", type: "checkbox", checked: this.settings.webPanelsStrip !== false,
        click: () => this.setStrip(this.settings.webPanelsStrip === false) },
    ];
  }

  setStrip(on) {
    this.settings.webPanelsStrip = !!on;
    if (!on) this.close();
    this.ctx.saveSettings();
    this.notify();
  }

  // ---------- IPC from the main UI ----------

  #wireIpc() {
    const fromUi = (e) => e.sender === this.win.webContents;
    const on = (ch, fn) => ipcMain.on(ch, (e, data) => { if (fromUi(e)) fn(data ?? {}); });
    on("panels:toggle", ({ id }) => this.toggle(String(id)));
    on("panels:close", () => this.close());
    on("panels:add", () => this.addDialog.open());
    on("panels:menu", ({ id }) => this.showItemMenu(String(id)));
    on("panels:act", ({ id, action }) => this.act(String(id), String(action)));
    on("panels:width", ({ id, width }) => this.setWidth(String(id), width));
    on("panels:rect", (rect) => this.setRect(rect));
    this.win.webContents.on("did-finish-load", () => this.notify());
  }
}

/**
 * "Add web panel": a full-window view of its own above the page (like the command
 * palette), since the page and panels are native layers an HTML popover can't cover.
 */
class PanelAddDialog {
  constructor(panels, ctx) {
    this.panels = panels;
    this.ctx = ctx;
    this.win = ctx.win;
    this.visible = false;
    // Made the first time it opens (electron/lazy-view.js).
    this.lazy = new LazyView(this.win, { preload: path.join(ctx.root, "electron/panels-preload.cjs"), file: path.join(ctx.root, "ui/panel-add.html"),
      setup: (wc) => {
        wc.on("before-input-event", (event, input) => {
          if (input.type === "keyDown" && input.key === "Escape" && this.visible) { event.preventDefault(); this.close(); }
        });
        passThrough(this.win, this.view, () => this.visible); // while the sheet leaves, the page has the pointer again
      } });
    this.win.on("resize", () => this.visible && this.#fit());
    const mine = (e) => this.lazy.owns(e.sender);
    ipcMain.on("panelAdd:pick", (e, data) => {
      if (!mine(e) || !this.visible) return;
      const ok = this.panels.add({ url: data?.url, title: typeof data?.title === "string" ? data.title : "" });
      if (ok) this.close({ refocus: false });
      else this.lazy.send("panelAdd:error", "That doesn't look like a web address.");
    });
    ipcMain.on("panelAdd:close", (e) => { if (mine(e)) this.close(); });
  }

  get view() { return this.lazy.view; }

  #fit() {
    const [width, height] = this.win.getContentSize();
    this.view.setBounds({ x: 0, y: 0, width, height });
  }

  async open() {
    if (this.visible) return;
    this.returnFocus = allWebContents.getFocusedWebContents?.() ?? null;
    this.#fit();
    this.win.contentView.addChildView(this.view); // re-adding raises it above every page
    clearTimeout(this.hideTimer);
    this.view.setVisible(true);
    this.visible = true;
    const tab = this.panels.tabs.active;
    const url = tab?.wc.getURL() ?? "";
    const current = /^https?:/i.test(url) ? { url, title: tab.title, favicon: tab.favicon } : null;
    const pinned = new Set(this.panels.list.map((p) => p.url));
    const suggestions = SUGGESTIONS.map((s) => ({ ...s, pinned: pinned.has(s.url) }));
    const wc = this.view.webContents;
    this.lazy.send("panelAdd:open", { look: this.ctx.look(), suggestions, current });
    this.lazy.ready().then(() => { if (this.visible) wc.focus(); });
    keepKeys(this.win, wc, [...this.panels.tabs.tabs.values()].map((t) => t.wc), () => this.visible);
    // Icons for the suggestions, through the tabs' session; they arrive as they load.
    const ses = session.fromPartition(this.panels.tabs.partition);
    for (const s of suggestions) {
      firstFavicon(ses, [`${new URL(s.url).origin}/favicon.ico`]).then((icon) => {
        if (icon && this.visible) this.lazy.send("panelAdd:icon", { url: s.url, icon });
      });
    }
  }

  close({ refocus = true } = {}) {
    if (!this.visible) return;
    this.visible = false;
    // The view goes once the sheet is back in the address bar, like the command palette's (electron/palette.js).
    clearTimeout(this.hideTimer);
    this.lazy.send("panelAdd:hide");
    if (this.ctx.look().reduced) this.view.setVisible(false);
    else this.hideTimer = setTimeout(() => { if (!this.visible && !this.win.isDestroyed()) this.view.setVisible(false); }, ADD_CLOSING);
    const back = this.returnFocus;
    this.returnFocus = null;
    if (refocus && back && !back.isDestroyed()) back.focus();
  }
}
