import { app, BrowserWindow, WebContentsView, ipcMain, screen } from "electron";
import path from "node:path";
import { applyIdentity, installSignInShim } from "./identity.js";

const W = 520, H = 640;
const BAR = 40; // the toolbar (ui/mini.html)

/** The live MiniWindows (set by setupMiniWindows), for the palette (electron/overlays.js). */
export let mini = null;

/** The URL a launch was given (Ghost-Prime as the default browser, or `ghost-prime <url>`), if any. */
export function urlFromArgv(argv = []) {
  return [...argv].slice(1).reverse().find((a) => /^(https?|file):\/\//i.test(String(a))) ?? null;
}

/**
 * One app per profile: a second launch (a link from another app) hands its arguments to the
 * running one ("second-instance", handled below) and quits. A restart into a new build
 * (updater.js) can start just before the old process has let go, so a launch without a link
 * tries once more.
 */
export function claimInstance() {
  let got = app.requestSingleInstanceLock();
  // A restart into a new build (electron/updater.js passes --gp-relaunch) waits up to 6 s for the
  // old one to let go; a plain launch without a link waits 1.5 s.
  const relaunch = process.argv.includes("--gp-relaunch");
  for (let i = 0; !got && (relaunch ? i < 12 : i < 3 && !urlFromArgv(process.argv)); i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    got = app.requestSingleInstanceLock();
  }
  if (!got) process.exit(0);
}

/**
 * Mini windows (like Little Arc): a link opened from another app shows in a small window near
 * the pointer, in the tabs' session (logins, ad blocking, dark mode), with a compact toolbar:
 * the address, pin on top, "Open in Ghost-Prime" (moves the page into a tab) and close.
 * settings.miniWindows === false turns it off: such links then open as tabs.
 * deps: { win() → the main window, tabs, root, partition, settings, saveSettings, look() }
 */
export class MiniWindows {
  windows = new Set();

  constructor(deps) {
    Object.assign(this, deps);
    mini = this;
    const own = (e) => [...this.windows].find((m) => m.win.webContents === e.sender);
    ipcMain.on("mini:act", (e, { action, value } = {}) => {
      const m = own(e);
      if (m) this.#act(m, String(action), value);
    });
    // A link from another app while we run; no link just brings the window forward.
    app.on("second-instance", (_e, argv) => {
      const url = urlFromArgv(argv);
      // Locked (electron/lock.js): nothing opens over the lock screen; the link waits for the unlock.
      if (url && this.locked?.()) { this.#queue(url); return this.#raise(); }
      if (url) return this.openExternal(url);
      const main = this.win();
      if (main && !main.isDestroyed()) { if (main.isMinimized()) main.restore(); main.focus(); }
    });
    app.on("open-url", (e, url) => { e.preventDefault(); if (!/^(https?|file):/i.test(url)) return; if (this.locked?.()) this.#queue(url); else this.openExternal(url); }); // macOS
    // Launched with a link: the window is opening anyway, so it's a tab (after the restored ones).
    const first = urlFromArgv(process.argv);
    const main = this.win();
    main?.on("closed", () => { for (const m of this.windows) if (!m.win.isDestroyed()) m.win.close(); }); // they go with the app
    if (first && main) {
      main.webContents.once("dom-ready", () => setTimeout(() => {
        const t = this.tabs.active;
        if (t && t.wc.getURL().startsWith(this.tabs.newTabUrl.split("?")[0])) t.wc.loadURL(first);
        else this.tabs.create(first);
      }, 0));
    }
  }

  // Links that arrived while Ghost-Prime was locked, opened (in order) once it's unlocked.
  #held = [];
  #queue(url) {
    if (this.#held.length >= 20) return;
    this.#held.push(url);
    if (this.#held.length === 1) (this.whenUnlocked ?? ((fn) => fn()))(() => { const urls = this.#held.splice(0); for (const u of urls) this.openExternal(u); });
  }
  #raise() {
    const main = this.win();
    if (main && !main.isDestroyed()) { if (main.isMinimized()) main.restore(); main.focus(); }
  }

  get enabled() { return this.settings.miniWindows !== false; }

  setEnabled(on) {
    this.settings.miniWindows = !!on;
    this.saveSettings();
  }

  /** A link from another app: a mini window, or a tab when they're turned off. */
  openExternal(url) {
    if (this.enabled) return this.open(url);
    const main = this.win();
    if (!main || main.isDestroyed()) return null;
    this.tabs.create(url);
    if (main.isMinimized()) main.restore();
    main.focus();
    return null;
  }

  open(url = this.tabs.newTabUrl) {
    const pt = screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint(pt).workArea;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const x = Math.round(clamp(pt.x - W / 2, area.x + 8, area.x + area.width - W - 8));
    const y = Math.round(clamp(pt.y - 60, area.y + 8, area.y + area.height - H - 8));
    const look = this.look();
    const win = new BrowserWindow({
      width: W, height: H, x, y, minWidth: 340, minHeight: 300, frame: false, show: false,
      title: "Ghost-Prime mini window", backgroundColor: look.theme === "day" ? "#f3eef0" : "#0b0708",
      webPreferences: { preload: path.join(this.root, "electron/peek-ui-preload.cjs"), sandbox: true, contextIsolation: true },
    });
    const view = new WebContentsView({ webPreferences: { partition: this.partition, preload: this.tabs.preload, sandbox: true, contextIsolation: true, spellcheck: true } });
    const wc = view.webContents;
    const m = { win, view, wc, pinned: false, promoted: false };
    this.windows.add(m);
    applyIdentity(wc, "chrome");
    installSignInShim(wc);
    this.tabs.hooks.dark?.(wc, url);
    wc.on("did-start-navigation", (d) => { if (d?.isMainFrame && !d.isSameDocument) this.tabs.hooks.dark?.(wc, d.url); });
    wc.on("dom-ready", () => this.tabs.hooks.ready?.(wc, wc.getURL()));
    for (const ev of ["page-title-updated", "did-navigate", "did-navigate-in-page", "did-start-loading", "did-stop-loading"]) wc.on(ev, () => this.#state(m));
    // Links that want a new window open as tabs in the main window.
    wc.setWindowOpenHandler(({ url: u }) => { if (this.tabs.mayOpen(wc.getURL(), u)) this.tabs.create(u); return { action: "deny" }; });
    m.onKey = (e, input) => {
      if (input.type !== "keyDown") return;
      const ctrl = input.control || input.meta;
      const act = ctrl && input.key === "Enter" ? "promote" : ctrl && input.key.toLowerCase() === "w" ? "close"
        : ctrl && input.key.toLowerCase() === "l" ? "address" : input.alt && input.key === "ArrowLeft" ? "back"
        : (ctrl && input.key.toLowerCase() === "r") || input.key === "F5" ? "reload" : null;
      if (act) { e.preventDefault(); this.#act(m, act); }
    };
    wc.on("before-input-event", m.onKey);
    win.webContents.on("before-input-event", (e, input) => { if (input.type === "keyDown" && (input.control || input.meta) && input.key === "Enter") { e.preventDefault(); this.#act(m, "promote"); } });
    win.contentView.addChildView(view);
    const layout = () => { const [w, h] = win.getContentSize(); view.setBounds({ x: 0, y: BAR, width: w, height: Math.max(0, h - BAR) }); };
    layout();
    win.on("resize", layout);
    win.on("closed", () => { this.windows.delete(m); if (!m.promoted && !wc.isDestroyed()) wc.close(); });
    win.loadFile(path.join(this.root, "ui/mini.html"));
    win.webContents.once("did-finish-load", () => { this.#state(m); win.show(); wc.focus(); });
    wc.loadURL(url);
    return m;
  }

  #state(m) {
    if (m.win.isDestroyed() || m.wc.isDestroyed()) return;
    const url = m.wc.getURL();
    const newTab = url.startsWith(this.tabs.newTabUrl.split("#")[0].split("?")[0]);
    m.win.setTitle(`${m.wc.getTitle() || url} · Ghost-Prime`);
    m.win.webContents.send("mini:state", { look: this.look(), url: newTab ? "" : url, title: newTab ? "New tab" : m.wc.getTitle(),
      loading: m.wc.isLoading(), canBack: m.wc.navigationHistory.canGoBack(), pinned: m.pinned });
  }

  #act(m, action, value) {
    const wc = m.wc;
    if (wc.isDestroyed()) return;
    if (action === "close") m.win.close();
    else if (action === "back") { if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); }
    else if (action === "reload") wc.reload();
    else if (action === "address") { m.win.webContents.focus(); m.win.webContents.send("mini:state", { focusAddress: true }); }
    else if (action === "pin") { m.pinned = !m.pinned; m.win.setAlwaysOnTop(m.pinned); this.#state(m); }
    else if (action === "go") {
      const text = String(value ?? "").trim();
      if (!text) return;
      const url = /^(https?|file|ghost):/i.test(text) ? text
        : /^[^\s]+\.[a-z]{2,}(\/|$)/i.test(text) ? `https://${text}` : `https://www.google.com/search?q=${encodeURIComponent(text)}`;
      wc.loadURL(url);
      wc.focus();
    }
    else if (action === "promote") this.promote(m);
  }

  /** Moves the page into a tab of the main window (same webContents: history, logins, scroll) and closes the mini window. */
  promote(m) {
    const main = this.win();
    if (!main || main.isDestroyed() || m.wc.isDestroyed()) return null;
    m.promoted = true;
    m.wc.removeListener("before-input-event", m.onKey);
    m.win.contentView.removeChildView(m.view);
    const title = m.wc.getTitle();
    let id;
    try { id = this.tabs.create(null, { webContents: m.wc, view: m.view }); }
    catch (err) {
      console.warn("[mini] couldn't adopt the page, reopening it:", err?.message ?? err);
      const url = m.wc.getURL();
      m.wc.close();
      id = this.tabs.create(url || undefined);
    }
    const t = this.tabs.tabs.get(id);
    if (t) {
      if (title) t.title = title;
      t.wc.executeJavaScript(`window.__claudeTabId = ${JSON.stringify(id)}`).catch(() => {});
      this.tabs.notify();
    }
    m.win.close();
    if (main.isMinimized()) main.restore();
    main.focus();
    t?.wc.focus();
    return id;
  }
}
