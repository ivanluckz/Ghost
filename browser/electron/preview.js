import { LazyView, passThrough } from "./lazy-view.js";

const CARD_W = 272;
const CARD_H = 232; // header + a 16:10 thumbnail, plus room for the shadow
const FRESH_MS = 4000; // reuse a capture this young instead of capturing again
const STALE_MS = 5 * 60_000; // a tab that can't be captured now may show an older capture
const CLOSING = 190; // ms: the card going back into its tab (.ov-shut in ui/overlay-glass.css) and a frame

/**
 * The card shown while hovering a tab: title, host and a live thumbnail. Like the
 * suggestion popup it is a small transparent view of its own, raised above the
 * page while it shows (the page would cover anything drawn in the app UI).
 */
export class TabPreview {
  constructor(win, { preload, file, tabs, look }) {
    this.win = win;
    this.tabs = tabs;
    this.look = look;
    this.visible = false;
    this.shownId = null;
    this.shots = new Map(); // tab id -> { url, at }
    // Made on the first hover (electron/lazy-view.js). The card is only there to look at: the mouse belongs to the page below it.
    this.lazy = new LazyView(win, { preload, file, setup: () => passThrough(win, this.view, () => false) });
    tabs.on("change", () => { for (const id of this.shots.keys()) if (!tabs.tabs.has(id)) this.shots.delete(id); });
  }

  get view() { return this.lazy.view; }

  /** rect: the hovered tab in window coordinates; vertical: the tab list is the side panel. */
  show(id, rect, vertical) {
    const tab = this.tabs.tabs.get(id);
    if (!tab || !rect) return this.hide();
    const [winW, winH] = this.win.getContentSize();
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const bounds = vertical
      ? { x: Math.round(rect.x + rect.width + 6), y: Math.round(clamp(rect.y - 10, 4, winH - CARD_H - 4)) }
      : { x: Math.round(clamp(rect.x - 4, 4, winW - CARD_W - 4)), y: Math.round(rect.y + rect.height + 2) };
    clearTimeout(this.timer);
    this.view.setBounds({ ...bounds, width: CARD_W, height: CARD_H });
    this.win.contentView.addChildView(this.view);
    this.visible = true;
    this.shownId = id;
    this.lazy.ready().then(() => { if (this.visible && this.shownId === id) this.view.setVisible(true); });
    const url = tab.wc.getURL();
    const cached = this.shots.get(id);
    this.lazy.send("preview:card", {
      id, look: this.look(), title: tab.title || url, url, favicon: tab.favicon, newTab: url.startsWith(this.tabs.newTabUrl.split("#")[0]),
      thumb: cached && Date.now() - cached.at < STALE_MS ? cached.url : null,
      side: vertical ? "right" : "below",
    });
    this.#thumb(tab).then((thumb) => {
      if (this.visible && this.shownId === id && thumb) this.lazy.send("preview:thumb", { id, thumb });
    });
  }

  hide() {
    if (!this.visible) return;
    this.visible = false;
    this.shownId = null;
    this.lazy.send("preview:card", null);
    clearTimeout(this.timer);
    if (this.look().reduced) return this.view.setVisible(false);
    this.timer = setTimeout(() => { if (!this.visible && !this.win.isDestroyed()) this.view.setVisible(false); }, CLOSING);
  }

  async #thumb(tab) {
    const cached = this.shots.get(tab.id);
    if (tab.asleep) return cached?.url ?? null; // a sleeping tab holds a blank page: keep its last picture
    if (cached && Date.now() - cached.at < FRESH_MS) return cached.url;
    try {
      // Chromium briefly wakes a hidden tab to paint it; a tab that never painted comes back empty.
      const img = await tab.wc.capturePage();
      if (img.isEmpty()) return cached?.url ?? null;
      const url = img.resize({ width: 512, quality: "good" }).toDataURL();
      this.shots.set(tab.id, { url, at: Date.now() });
      return url;
    } catch { return cached?.url ?? null; }
  }
}
