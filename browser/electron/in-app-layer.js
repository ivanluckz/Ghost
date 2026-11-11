// A see-through layer inside the browser window (a WebContentsView above the tabs) with the few
// BrowserWindow calls the ghost's parts use: the ghost buddy (electron/ghost-buddy.js), the companion
// ghosts (ghost-crew.js) and the ghost chat (ghost-chat.js). As layers they can never wander outside
// the app; on Wayland a separate window can't even be placed. Bounds are taken and given in screen
// DIP like a window's, and turned into the window's own coordinates here.
import { WebContentsView } from "electron";

export class InAppLayer {
  constructor(win, webPreferences) {
    this.win = win;
    this.view = new WebContentsView({ webPreferences: { transparent: true, ...webPreferences } });
    this.view.setBackgroundColor("#00000000");
    this.view.setVisible(false);
    this.visible = false;
    this.handlers = { closed: [], blur: [], focus: [] };
    this.box = { x: 0, y: 0, width: 1, height: 1 };
    win.contentView.addChildView(this.view);
    this.view.webContents.on("blur", () => { for (const fn of this.handlers.blur) fn(); });
    this.view.webContents.on("focus", () => { for (const fn of this.handlers.focus) fn(); });
    // The window resizes or moves: the same screen spot is a new place inside it.
    this.relayout = () => { if (this.visible) this.setBounds(this.box); };
    win.on("resize", this.relayout);
  }
  get webContents() { return this.view.webContents; }
  isDestroyed() { return this.view.webContents.isDestroyed(); }
  /** On top of the tabs and the other layers: views added last are drawn on top. */
  raise() {
    if (this.isDestroyed() || this.win.isDestroyed()) return;
    const kids = this.win.contentView.children;
    if (kids[kids.length - 1] !== this.view) this.win.contentView.addChildView(this.view);
  }
  setBounds(b) {
    if (this.isDestroyed() || this.win.isDestroyed()) return;
    this.box = { x: Math.round(b.x), y: Math.round(b.y), width: Math.max(1, Math.round(b.width)), height: Math.max(1, Math.round(b.height)) };
    const cb = this.win.getContentBounds();
    this.view.setBounds({ x: this.box.x - cb.x, y: this.box.y - cb.y, width: this.box.width, height: this.box.height });
  }
  getBounds() { return { ...this.box }; }
  isVisible() { return this.visible; }
  showInactive() { if (this.isDestroyed()) return; this.visible = true; this.raise(); this.view.setVisible(true); }
  show() { this.showInactive(); }
  hide() { if (this.isDestroyed()) return; this.visible = false; this.view.setVisible(false); }
  focus() { if (!this.isDestroyed()) this.view.webContents.focus(); }
  isFocused() { return !this.isDestroyed() && this.view.webContents.isFocused(); }
  loadFile(file, opts) { return this.view.webContents.loadFile(file, opts); }
  // A window let clicks through or floated over other apps; a layer is only as big as what it shows.
  setIgnoreMouseEvents() {}
  setAlwaysOnTop() {}
  setContentProtection() {}
  on(ev, fn) { (this.handlers[ev] ??= []).push(fn); return this; }
  destroy() {
    if (this.isDestroyed()) return;
    this.win.removeListener?.("resize", this.relayout);
    try { if (!this.win.isDestroyed()) this.win.contentView.removeChildView(this.view); } catch {}
    this.view.webContents.close();
    for (const fn of this.handlers.closed.splice(0)) fn();
  }
}
