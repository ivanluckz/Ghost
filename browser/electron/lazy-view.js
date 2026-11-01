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
