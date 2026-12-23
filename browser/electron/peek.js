import { ipcMain, screen, WebContentsView } from "electron";
import path from "node:path";
import { LazyView, passThrough } from "./lazy-view.js";
import { applyIdentity, installSignInShim } from "./identity.js";

const MARGIN = 56; // around the card, inside the window
const MAX_W = 1120;
const FRAME = 8; // the glass left around the page inside the card (ui/peek.css)
const RADIUS = 16; // the page's corners, concentric with the card's 24
const OPENING = 220; // ms until the card has opened and the page can lie in it
const CLOSING = 190; // ms the card needs to go back (ui/overlay-glass.css)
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
  // Esc closes, Ctrl+Enter keeps it as a tab: in the page, and in its frame (which has the keyboard while the card opens).
  const onKey = (e, input) => {
    if (!cur || input.type !== "keyDown") return;
    if (input.key === "Escape") { e.preventDefault(); close(); }
    else if (input.key === "Enter" && (input.control || input.meta)) { e.preventDefault(); promote(); }
  };
  const frame = new LazyView(win, { preload: path.join(root, "electron/peek-ui-preload.cjs"), file: path.join(root, "ui/peek.html"), setup: (wc) => {
    passThrough(win, frame.view, () => !!cur); // on its way out the card doesn't eat clicks
    wc.on("before-input-event", onKey);
  } });
  let cur = null; // { view, wc, url, from, summarized }
  let inset = 54; // header (+ summary strip) height, reported by the frame page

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
    cur.view.setBounds({ x: c.x + FRAME, y: c.y + inset, width: c.width - FRAME * 2, height: Math.max(0, c.height - inset - FRAME) });
  };
  const info = () => {
    const url = cur.wc.getURL() || cur.url;
    return { look: look(), card: card(), url, title: cur.wc.getTitle() || url, loading: cur.wc.isLoading() };
  };
  // Where the card comes from: the link under the pointer, in the window. Nowhere in it (a key, or a desktop that
  // doesn't tell): the page's own default.
  const pointer = () => {
    const p = screen.getCursorScreenPoint(), b = win.getContentBounds(), x = p.x - b.x, y = p.y - b.y;
    return x > 0 && y > 0 && x < b.width && y < b.height ? { x, y } : null;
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
    wc.on("before-input-event", onKey);
    wc.on("dom-ready", () => tabs.hooks.ready?.(wc, wc.getURL()));
    wc.on("did-start-navigation", (d) => { if (d?.isMainFrame && !d.isSameDocument) tabs.hooks.dark?.(wc, d.url); });
    for (const ev of ["page-title-updated", "did-navigate", "did-start-loading", "did-stop-loading"]) wc.on(ev, state);
    wc.on("did-stop-loading", () => summarize(wc));
    // Links that open new windows go to tabs in the main window.
    wc.setWindowOpenHandler(({ url: u }) => { if (tabs.mayOpen(wc.getURL(), u)) { tabs.create(u); close(); } return { action: "deny" }; });
    const shown = look();
    view.setVisible(false);
    win.contentView.addChildView(frame.view); // above the pages
    win.contentView.addChildView(view); // and the page above its frame, once the card has opened
    frame.view.setVisible(true);
    place();
    frame.send("peek:open", { ...info(), from: pointer() });
    frame.ready().then(() => setTimeout(() => {
      if (cur?.view !== view) return;
      view.setVisible(true);
      if (frame.webContents.isFocused()) wc.focus(); // (a hidden page would lose the keys)
    }, shown.reduced ? 0 : OPENING));
    frame.send("peek:summary", { state: aiReady() ? "wait" : "none" });
    wc.loadURL(url);
    frame.webContents.focus();
  }

  // Leaves the page's view to the caller. now: the card is simply gone (its page has become a tab), else it
  // goes back to where it came from.
  function detach(now = false) {
    const c = cur;
    if (!c) return null;
    cur = null;
    c.wc.removeListener("before-input-event", onKey);
    if (!win.isDestroyed()) {
      win.contentView.removeChildView(c.view);
      c.view.setVisible(true); // (it may become a tab before it was ever shown here)
      if (now) frame.view.setVisible(false);
      else setTimeout(() => { if (!cur && !win.isDestroyed()) frame.view.setVisible(false); }, CLOSING);
    }
    frame.send("peek:close", { now });
    return c;
  }

  function close() {
    const c = detach();
    if (c && !c.wc.isDestroyed()) c.wc.close();
    tabs.active?.wc.focus();
  }

  /** Moves the peeked page into a tab, keeping its webContents (history, scroll, logins). */
  function promote({ split = false } = {}) {
    const c = detach(true);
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
