import { LazyView } from "./lazy-view.js";

const ROW_H = 40;
const PAD = 6;

/**
 * The address bar's suggestion dropdown. Web pages are native layers drawn above
 * the app UI, so a dropdown inside the UI would be hidden behind the page. This is
 * a small transparent view of its own, raised above everything while it shows,
 * and made the first time there's something to suggest (electron/lazy-view.js).
 * The address bar keeps keyboard focus; the UI tells main which row is selected.
 */
export class SuggestPopup {
  constructor(win, { preload, file }) {
    this.win = win;
    this.visible = false;
    this.lazy = new LazyView(win, { preload, file });
  }

  get view() { return this.lazy.view; }

  show({ rect, items, selected = -1, theme, accent, accentVars = null, glass = "auto", reduced = false, typed = "" }) {
    if (!items.length) return this.hide();
    this.view.setBounds({
      x: Math.round(rect.x),
      y: Math.round(rect.y + rect.height + 6),
      width: Math.round(rect.width),
      height: PAD * 2 + items.length * ROW_H + 2,
    });
    // Re-adding moves it above tabs created since.
    this.win.contentView.addChildView(this.view);
    this.visible = true;
    this.lazy.send("suggest:items", { items, selected, theme, accent, accentVars, glass, reduced, typed });
    // The first time, show it once its page can draw the rows.
    this.lazy.ready().then(() => { if (this.visible) this.view.setVisible(true); });
  }

  select(index) {
    if (this.visible) this.lazy.send("suggest:select", index);
  }

  hide() {
    if (!this.visible) return;
    this.visible = false;
    this.view.setVisible(false);
    // Clear the rows so stale suggestions never flash when it reopens.
    this.lazy.send("suggest:items", { items: [], selected: -1 });
  }
}
