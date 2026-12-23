import { LazyView, passThrough } from "./lazy-view.js";

const ROW_H = 40;
const PAD = 6;
// Empty room around the list, inside the view: the list's shadow needs it. ui/suggest.html has the same numbers.
const ABOVE = 6, BESIDE = 24, BELOW = 40;
const CLOSING = 190; // ms: the list going back into the address bar (.ov-shut in ui/overlay-glass.css) and a frame
const FLOWING = 360; // ms: the glass on its way to a smaller size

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
    this.box = { width: 0, height: 0 }; // the list itself
    this.lazy = new LazyView(win, { preload, file, setup: () => {
      passThrough(win, this.view, (x, y) => this.visible && x >= BESIDE && y >= ABOVE && x < BESIDE + this.box.width && y < ABOVE + this.box.height);
    } });
  }

  get view() { return this.lazy.view; }

  // look: main.js overlayLook() (theme, accent, browser colours, how much glass)
  show({ rect, items, selected = -1, look = null, typed = "" }) {
    if (!items.length) return this.hide();
    const box = { width: Math.round(rect.width), height: PAD * 2 + items.length * ROW_H };
    const fit = () => this.view.setBounds({ x: Math.round(rect.x) - BESIDE, y: Math.round(rect.y + rect.height), width: box.width + BESIDE * 2, height: ABOVE + box.height + BELOW });
    clearTimeout(this.timer);
    // A list that gets shorter keeps its room until the glass has flowed there, or it would be cut off on the way.
    if (this.visible && box.width === this.box.width && box.height < this.box.height) this.timer = setTimeout(() => { if (this.visible && !this.win.isDestroyed()) fit(); }, FLOWING);
    else fit();
    this.box = box;
    this.reduced = !!look?.reduced;
    // Re-adding moves it above tabs created since.
    this.win.contentView.addChildView(this.view);
    this.visible = true;
    this.lazy.send("suggest:items", { items, selected, look, typed });
    // The first time, show it once its page can draw the rows.
    this.lazy.ready().then(() => { if (this.visible) this.view.setVisible(true); });
  }

  select(index) {
    if (this.visible) this.lazy.send("suggest:select", index);
  }

  hide() {
    if (!this.visible) return;
    this.visible = false;
    this.lazy.send("suggest:items", { items: [], selected: -1 });
    clearTimeout(this.timer);
    if (this.reduced) return this.view.setVisible(false);
    this.timer = setTimeout(() => { if (!this.visible && !this.win.isDestroyed()) this.view.setVisible(false); }, CLOSING);
  }
}
