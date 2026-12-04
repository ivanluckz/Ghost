import { ipcMain, WebContentsView } from "electron";
import path from "node:path";
import { LazyView } from "./lazy-view.js";
import { applyIdentity, installSignInShim } from "./identity.js";

const MARGIN = 56; // around the card, inside the window
const MAX_W = 1120;
const RADIUS = 14;
const SUMMARY_SYSTEM = "You sum up web pages. Reply with 2 or 3 short plain sentences saying what the page is and its key point. No preamble, no markdown, no lists.";

/**
 * Link peek (like Arc Peek / Zen Glance): Shift+click or long-press a link in a tab
 * (electron/peek-preload.cjs) and it opens in a floating card over the page, a real view in the
 * tabs' session. The card's frame (backdrop, header, AI summary strip) is ui/peek.html, a
 * full-window view; the page sits on top of it, inside the card. Esc or the backdrop closes it;
 * Ctrl+Enter or "Open as tab" moves the same page into a tab.
 * deps: { win, tabs, root, partition, llm, aiReady(), look() }
 */
export function setupPeek({ win, tabs, root, partition, llm, aiReady, look }) {
  tabs.session.registerPreloadScript({ type: "frame", id: "gp-peek", matches: ["http://*/*", "https://*/*", "file:///*"], filePath: path.join(root, "electron/peek-preload.cjs") });
  const frame = new LazyView(win, { preload: path.join(root, "electron/peek-ui-preload.cjs"), file: path.join(root, "ui/peek.html") });
  let cur = null; // { view, wc, from, inset, summarized, onKey }
  let inset = 52; // header (+ summary strip) height, reported by the frame page

  const isTab = (wc) => [...tabs.tabs.values()].some((t) => t.wc === wc);
  const card = () => {
    const [w, h] = win.getContentSize();
    const width = Math.max(320, Math.min(MAX_W, w - MARGIN * 2));
    const height = Math.max(240, h - MARGIN * 2 + 16);
    return { x: Math.round((w - width) / 2), y: Math.round((h - height) / 2), width, height };
  };
  const place = () => {
    if (!cur) return;
    const [w, h] = win.getContentSize();
    frame.view.setBounds({ x: 0, y: 0, width: w, height: h });
    const c = card();
    cur.view.setBounds({ x: c.x, y: c.y + inset, width: c.width, height: Math.max(0, c.height - inset) });
  };
  const info = () => {
    const url = cur.wc.getURL() || cur.url;
    return { look: look(), card: card(), url, title: cur.wc.getTitle() || url, loading: cur.wc.isLoading() };
  };
  const state = () => { if (cur && !cur.wc.isDestroyed()) frame.send("peek:state", info()); };

  function open(url) {
    if (cur) { cur.url = url; cur.summarized = null; cur.wc.loadURL(url); frame.send("peek:summary", { state: aiReady() ? "wait" : "none" }); return; }
    const view = new WebContentsView({ webPreferences: { partition, preload: tabs.preload, sandbox: true, contextIsolation: true, spellcheck: true } });
    const wc = view.webContents;
    view.setBorderRadius(RADIUS);
    view.setBackgroundColor("#ffffffff");
    applyIdentity(wc, "chrome");
    installSignInShim(wc);
    tabs.hooks.dark?.(wc, url);
    cur = { view, wc, url, from: tabs.activeId, summarized: null };
    // Esc closes, Ctrl+Enter keeps it as a tab (also while the frame has focus: ui/peek.js).
    cur.onKey = (e, input) => {
      if (input.type !== "keyDown") return;
      if (input.key === "Escape") { e.preventDefault(); close(); }
      else if (input.key === "Enter" && (input.control || input.meta)) { e.preventDefault(); promote(); }
    };
    wc.on("before-input-event", cur.onKey);
    wc.on("dom-ready", () => tabs.hooks.ready?.(wc, wc.getURL()));
    wc.on("did-start-navigation", (d) => { if (d?.isMainFrame && !d.isSameDocument) tabs.hooks.dark?.(wc, d.url); });
    for (const ev of ["page-title-updated", "did-navigate", "did-start-loading", "did-stop-loading"]) wc.on(ev, state);
    wc.on("did-stop-loading", () => summarize(wc));
    // Links that open new windows go to tabs in the main window.
    wc.setWindowOpenHandler(({ url: u }) => { tabs.create(u); close(); return { action: "deny" }; });
    win.contentView.addChildView(frame.view); // above the pages
    win.contentView.addChildView(view); // and the page above its frame
    frame.view.setVisible(true);
    place();
    frame.send("peek:open", info());
    frame.send("peek:summary", { state: aiReady() ? "wait" : "none" });
    wc.loadURL(url);
    wc.focus();
  }

  // Leaves the page's view to the caller (promote) or closes it.
  function detach() {
    const c = cur;
    if (!c) return null;
    cur = null;
    c.wc.removeListener("before-input-event", c.onKey);
    if (!win.isDestroyed()) {
      win.contentView.removeChildView(c.view);
      frame.view.setVisible(false);
    }
    frame.send("peek:close");
    return c;
  }

  function close() {
    const c = detach();
    if (c && !c.wc.isDestroyed()) c.wc.close();
    tabs.active?.wc.focus();
  }

  /** Moves the peeked page into a tab, keeping its webContents (history, scroll, logins). */
  function promote({ split = false } = {}) {
    const c = detach();
    if (!c || c.wc.isDestroyed()) return null;
    const title = c.wc.getTitle();
    let id;
    try { id = tabs.create(null, { webContents: c.wc, view: c.view, activate: !split }); }
    catch (err) {
      console.warn("[peek] couldn't adopt the page, reopening it:", err?.message ?? err);
      const url = c.wc.getURL() || c.url;
      c.wc.close();
      id = tabs.create(url, { activate: !split });
    }
    const t = tabs.tabs.get(id);
    if (t) {
      if (title) t.title = title;
      t.wc.executeJavaScript(`window.__claudeTabId = ${JSON.stringify(id)}`).catch(() => {});
    }
    if (split) tabs.splitWith(id);
    tabs.notify();
    tabs.tabs.get(id)?.wc.focus();
    return id;
  }

  // A 2–3 line AI summary of the page, once it has loaded; quiet when no AI is set up or it fails.
  async function summarize(wc) {
    if (!cur || cur.wc !== wc || !aiReady()) return;
    const url = wc.getURL();
    if (cur.summarized === url || !/^https?:/.test(url)) return;
    cur.summarized = url;
    frame.send("peek:summary", { state: "wait" });
    try {
      const text = await wc.executeJavaScript("(document.body?.innerText || '').replace(/\\s+/g, ' ').slice(0, 6000)");
      if (!text || text.length < 40) throw new Error("too little text");
      const out = await llm({ system: SUMMARY_SYSTEM, prompt: `${wc.getTitle()}\n${url}\n\n${text}`, maxTokens: 300 });
      if (cur?.wc === wc && wc.getURL() === url) frame.send("peek:summary", { state: "done", text: String(out).trim().slice(0, 600) });
    } catch (err) {
      if (cur?.wc === wc) frame.send("peek:summary", { state: "none" });
      console.warn("[peek] summary:", err?.message ?? err);
    }
  }

  ipcMain.on("peek:can", (e) => { e.returnValue = isTab(e.sender) || (!!cur && e.sender === cur.wc); });
  ipcMain.on("peek:open", (e, { url } = {}) => {
    if (!/^https?:/i.test(String(url ?? ""))) return;
    if (cur && e.sender === cur.wc) return cur.wc.loadURL(url); // Shift+click inside the peek
    if (isTab(e.sender)) open(String(url));
  });
  ipcMain.on("peek:key", (e, key) => {
    if (!cur || e.sender !== cur.wc) return;
    if (key === "escape") close();
    else if (key === "promote") promote();
  });
  const fromFrame = (e) => frame.owns(e.sender);
  ipcMain.on("peek:close", (e) => { if (fromFrame(e)) close(); });
  ipcMain.on("peek:promote", (e, how) => { if (fromFrame(e)) promote({ split: how === "split" }); });
  ipcMain.on("peek:inset", (e, h) => { if (fromFrame(e) && Number.isFinite(h)) { inset = Math.max(40, Math.min(240, Math.round(h))); place(); } });
  win.on("resize", place);
  // Switching tabs (or one closing) leaves the peek behind.
  tabs.on("change", () => { if (cur && tabs.activeId !== cur.from) close(); });

  return { open, close, promote, get isOpen() { return !!cur; }, get webContents() { return cur?.wc ?? null; } };
}
