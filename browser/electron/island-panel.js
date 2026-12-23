import { ipcMain } from "electron";
import { LazyView, keepKeys } from "./lazy-view.js";

const WIDTH = 432;

/**
 * The expanded media island: a transparent view of its own (web pages are native views drawn
 * above the window's UI, so a panel there would be hidden), dropped just under the pill in the
 * title bar. It closes when it loses focus, on Escape, or when the pill is clicked again.
 * onAct({ action, arg }): what the panel's buttons ask for. onToggle(open): to mark the pill.
 * pages: () → the tabs' webContents: one that arrives while the panel is open takes the keyboard, and that doesn't close it.
 */
export class IslandPanel {
  visible = false;
  #hiddenAt = 0;
  #height = 420;
  #state = null;
  #arriving = () => false;

  constructor(win, { preload, file, onAct, onToggle, pages = () => [] }) {
    this.win = win;
    this.pages = pages;
    this.onToggle = onToggle;
    // Made the first time the pill is clicked (electron/lazy-view.js).
    this.lazy = new LazyView(win, { preload, file, setup: (wc) => wc.on("blur", () => {
      if (!this.#arriving()) return this.hide();
      setTimeout(() => { if (!wc.isDestroyed() && !wc.isFocused()) this.hide(); }, 120);
    }) });
    const mine = (e) => this.lazy.owns(e.sender);
    ipcMain.on("island:act", (e, a) => { if (mine(e)) onAct(a ?? {}); });
    ipcMain.on("island:close", (e) => { if (mine(e)) this.hide(); });
    ipcMain.on("island:size", (e, h) => {
      if (!mine(e) || !Number.isFinite(h)) return;
      this.#height = Math.max(90, Math.min(720, Math.round(h)));
      if (this.visible) this.#place();
    });
    win.on("resize", () => { if (this.visible) this.hide(); });
  }

  get view() { return this.lazy.view; }

  /** rect: the pill, in window coordinates. */
  toggle(rect) {
    if (this.visible) return this.hide();
    if (Date.now() - this.#hiddenAt < 300) return; // the click on the pill that just closed it
    this.show(rect);
  }

  show(rect) {
    this.rect = rect;
    this.visible = true;
    this.#place();
    this.win.contentView.addChildView(this.view); // on top of everything
    this.lazy.send("island:enter");
    if (this.#state) this.lazy.send("island:state", this.#state);
    this.lazy.ready().then(() => { if (!this.visible) return; this.view.setVisible(true); this.view.webContents.focus(); });
    this.#arriving = keepKeys(this.win, this.view.webContents, this.pages(), () => this.visible);
    this.onToggle?.(true);
  }

  hide() {
    if (!this.visible) return;
    this.visible = false;
    this.#hiddenAt = Date.now();
    this.lazy.send("island:leave");
    setTimeout(() => { if (!this.visible && !this.win.isDestroyed()) this.view.setVisible(false); }, 190);
    this.onToggle?.(false);
  }

  /** A message for the panel page (a reply's result, a drafted reply). */
  send(channel, data) { if (this.lazy.exists) this.lazy.send(channel, data); }

  update(state) {
    this.#state = state;
    if (this.visible) this.lazy.send("island:state", state);
  }

  #place() {
    const [winW, winH] = this.win.getContentSize();
    // With nothing playing and no timer there is no pill to come out of (its box is empty): then it's the middle of the title bar.
    const r = this.rect?.width ? this.rect : { x: winW / 2, y: 0, width: 0, height: 40 };
    const x = Math.round(Math.max(4, Math.min(winW - WIDTH - 4, r.x + r.width / 2 - WIDTH / 2)));
    const y = Math.round(r.y + r.height - 2);
    // Never taller than the window below the pill; the card scrolls inside past that (island-panel.css).
    this.view.setBounds({ x, y, width: WIDTH, height: Math.max(90, Math.min(this.#height, winH - y - 4)) });
  }
}
