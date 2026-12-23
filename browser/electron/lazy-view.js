import { WebContentsView } from "electron";

/**
 * A transparent view drawn above the page (command palette, tab preview, suggestions, the island
 * panel…), made the first time it's needed instead of at startup: each is a page of its own
 * (~80 MB and a process), and most sessions never open some of them. Messages sent before its
 * page has loaded wait for it.
 * setup(webContents): wiring that needs the page (input handlers), run once when it's made.
 */
export class LazyView {
  #view = null;
  #ready = null;

  constructor(win, { preload, file, setup }) {
    Object.assign(this, { win, preload, file, setup });
  }

  get exists() { return !!this.#view; }

  get view() {
    if (!this.#view) {
      this.#view = new WebContentsView({ webPreferences: { preload: this.preload, sandbox: true, contextIsolation: true } });
      this.#view.setBackgroundColor("#00000000");
      this.#view.setVisible(false);
      const wc = this.#view.webContents;
      this.#ready = new Promise((resolve) => wc.once("did-finish-load", resolve));
      wc.loadFile(this.file);
      this.win.contentView.addChildView(this.#view);
      this.setup?.(wc);
    }
    return this.#view;
  }

  get webContents() { return this.view.webContents; }

  /** Whether an IPC message came from this view's page. */
  owns(sender) { return !!this.#view && this.#view.webContents === sender; }

  /** Sends once the page is ready (creating it if needed). */
  send(channel, data) {
    const wc = this.view.webContents;
    this.#ready.then(() => { if (!wc.isDestroyed()) wc.send(channel, data); });
  }

  /** Resolves when the page has loaded (creating it if needed). */
  ready() { this.view; return this.#ready; }
}

/**
 * A page takes the keyboard when it arrives (Electron's habit, even in a tab behind), also from a view that was opened
 * over it while it was loading. Called as the view opens: a page that was on its way then gives the keyboard straight back.
 * wc: the view's; pages: the tabs' webContents; open(): whether the view is still up.
 * Returns () → whether one is still on its way: a view that closes when it loses the keyboard waits a moment then.
 */
export function keepKeys(win, wc, pages, open) {
  const due = new Set([...pages].filter((p) => !p.isDestroyed() && p.isLoadingMainFrame()));
  for (const p of due) {
    const done = () => { due.delete(p); p.off("did-navigate", came); p.off("did-stop-loading", done); };
    const came = () => { done(); if (open() && !win.isDestroyed() && win.isFocused() && p.isFocused() && !wc.isDestroyed()) wc.focus(); };
    p.on("did-navigate", came); // (a few ms after it took the keyboard)
    p.on("did-stop-loading", done);
  }
  return () => due.size > 0;
}

/**
 * A see-through view is larger than the piece of glass in it: the shadow needs room, and a closing
 * piece may still be on its way out. The empty part would swallow the mouse, so what happens there
 * is handed to whatever lies below: the next view under the pointer, or the window's own page.
 * solid(x, y) says whether the view itself wants the pointer at that spot (its own coordinates).
 */
export function passThrough(win, view, solid) {
  const wc = view.webContents;
  let held = false; // a drag that began on the piece stays with it, wherever it goes
  let under = null; // what the pointer is over, to say when it has left

  const below = (x, y) => {
    const all = win.contentView.children;
    for (let i = all.length - 1; i >= 0; i--) {
      const v = all[i], b = v.getBounds();
      if (v !== view && v.webContents && v.getVisible() && x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height) return { wc: v.webContents, x: b.x, y: b.y };
    }
    return { wc: win.webContents, x: 0, y: 0 };
  };
  const leave = (next = null) => {
    if (under && under !== next && !under.isDestroyed()) under.sendInputEvent({ type: "mouseLeave", x: -1, y: -1 });
    under = next;
  };

  wc.on("before-mouse-event", (event, m) => {
    if (win.isDestroyed()) return;
    const own = held || solid(m.x, m.y);
    if (m.type === "mouseDown") held = own;
    else if (m.type === "mouseUp") held = false;
    if (own || m.type === "mouseLeave") return leave();
    event.preventDefault();
    const at = view.getBounds(), x = at.x + m.x, y = at.y + m.y, to = below(x, y);
    leave(to.wc);
    if (m.type === "mouseDown") to.wc.focus();
    to.wc.sendInputEvent({ ...m, x: x - to.x, y: y - to.y });
  });
}
