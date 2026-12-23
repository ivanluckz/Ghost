import { LazyView } from "./lazy-view.js";
import { overlayLook } from "./main.js";

/**
 * Ghost mode's mini-map: a small card of the agent's last steps floating in the
 * page's corner while the sidebar is closed. Pages are native layers drawn above
 * the app UI, so (like the suggestion dropdown) it is a transparent view of its
 * own, raised above the tabs, and made the first time it shows (electron/lazy-view.js).
 * The UI decides what it shows and where (ui/fx-agent.js).
 */
export class MiniMap {
  constructor(win, { preload, file }) {
    this.win = win;
    this.visible = false;
    this.hideTimer = null;
    this.lazy = new LazyView(win, { preload, file });
  }

  get view() { return this.lazy.view; }

  /** Whether an IPC message came from the card. */
  owns(sender) { return this.lazy.owns(sender); }

  update(data) {
    if (this.win.isDestroyed()) return;
    if (!data?.visible || !data.rect) {
      if (!this.visible) return;
      this.visible = false;
      this.lazy.send("fx:minimap-data", { ...data, visible: false });
      // Let the card fade out before the view goes.
      clearTimeout(this.hideTimer);
      this.hideTimer = setTimeout(() => { if (!this.visible && !this.win.isDestroyed()) this.view.setVisible(false); }, 260);
      return;
    }
    clearTimeout(this.hideTimer);
    const { x, y, width, height } = data.rect;
    this.view.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
    if (!this.visible) {
      this.visible = true;
      this.raise();
      this.lazy.ready().then(() => { if (this.visible) this.view.setVisible(true); });
    }
    this.lazy.send("fx:minimap-data", { ...data, look: overlayLook() }); // (the window sends its theme only: here come the accent and the browser's colours)
  }

  // Re-adding moves it above tabs created since.
  raise() {
    if (this.visible && !this.win.isDestroyed()) this.win.contentView.addChildView(this.view);
  }
}
