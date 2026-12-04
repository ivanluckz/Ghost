import path from "node:path";
import { EventEmitter } from "node:events";

/**
 * The media island: when a tab plays music or video, the title bar shows a rounded pill
 * with what's playing (artwork, title, artist, progress) and its controls. The tab side
 * is electron/media-preload.cjs, a session preload that hooks the page's Media Session;
 * this reads it and presses its buttons via executeJavaScript.
 *
 * Which tab: the one that most recently started playing. A paused tab stays on the
 * island until another tab plays, the tab closes or navigates away, or the user
 * dismisses it (it comes back the next time something plays).
 *
 * Emits "state" (null, or { tabId, title, artist, artwork, playing, position, duration,
 * rate, canPrev, canNext, canSeek, hasVideo, inPip, host, favicon, at }).
 */
const POLL_MS = 1000;

export class MediaIsland extends EventEmitter {
  current = null; // tab id on the island
  dismissed = null; // tab id the user closed the island for
  extra = null; // more players than tabs: web panels (panels.js), a Map of id -> { wc, favicon, title }
  #timer = null;
  #last = "";

  constructor({ tabs, session, root }) {
    super();
    this.tabs = tabs;
    // Every frame, unfiltered: players often sit in about:blank / blob: frames a URL filter would skip.
    session.registerPreloadScript({ type: "frame", id: "gp-media", filePath: path.join(root, "electron/media-preload.cjs") });
    tabs.on("created", (wc) => this.#watch(wc));
    tabs.on("change", () => { if (this.current && !this.#entry(this.current)) this.#pick(); });
  }

  #idOf(wc) {
    for (const [id, t] of this.tabs.tabs) if (t.wc === wc) return id;
    for (const [id, t] of this.extra ?? []) if (t.wc === wc) return id;
    return null;
  }

  #entry(id) {
    return this.tabs.tabs.get(id) ?? this.extra?.get(id);
  }

  /** Puts a particular tab on the island (the island panel's "playing elsewhere" list). */
  follow(id) {
    if (!this.#entry(id)) return;
    this.current = id;
    this.dismissed = null;
    this.#start();
    this.refresh();
  }

  /** Follows a player that isn't a tab (a web panel). */
  watch(wc) {
    this.#watch(wc);
  }

  #watch(wc) {
    wc.on("media-started-playing", () => {
      const id = this.#idOf(wc);
      if (!id) return;
      this.current = id;
      this.dismissed = null;
      this.#start();
      this.refresh();
    });
    wc.on("media-paused", () => this.refresh());
    // A new page in the island's tab ends its media.
    wc.on("did-navigate", () => { if (this.#idOf(wc) === this.current) setTimeout(() => this.refresh(), 800); });
  }

  #start() {
    this.#timer ??= setInterval(() => this.refresh(), POLL_MS);
  }

  #stop() {
    clearInterval(this.#timer);
    this.#timer = null;
  }

  // Another playing tab, if any, takes over when the island's tab goes away.
  #pick() {
    this.current = [...this.tabs.tabs.values(), ...(this.extra?.values() ?? [])].find((t) => !t.wc.isDestroyed() && t.wc.isCurrentlyAudible())?.id ?? null;
    this.refresh();
  }

  #wc() {
    const t = this.#entry(this.current);
    return t && !t.wc.isDestroyed() ? t.wc : null;
  }

  async refresh() {
    const wc = this.#wc();
    let state = null;
    if (wc && this.current !== this.dismissed) {
      const s = await wc.executeJavaScript("window.__gpMediaHook ? window.__gpMediaHook.state() : null").catch(() => null);
      if (s?.hasMedia && (s.playing || s.title || s.position)) {
        const tab = this.#entry(this.current);
        let host = "";
        try { host = new URL(wc.getURL()).hostname.replace(/^www\./, ""); } catch {}
        state = { ...s, tabId: this.current, host, favicon: tab?.favicon ?? null, pageTitle: tab?.title ?? "", at: Date.now(),
          title: s.title || tab?.title || host };
      }
    }
    if (!state && !this.#entry(this.current)) this.#stop();
    // Only send real changes (position moves every poll, so it's left out of the comparison).
    const sig = JSON.stringify(state && { ...state, position: Math.round(state.position ?? 0), at: 0 });
    if (sig !== this.#last) {
      this.#last = sig;
      this.emit("state", state);
    }
    return state;
  }

  async act(action, arg) {
    const wc = this.#wc();
    if (!wc) return;
    if (action === "dismiss") {
      this.dismissed = this.current;
      return this.refresh();
    }
    if (action === "pip") {
      // A user gesture is needed for picture-in-picture: executeJavaScript can grant one.
      await wc.executeJavaScript("window.__gpMediaHook?.pip()", true).catch(() => null);
    } else if (["toggle", "play", "pause", "nexttrack", "previoustrack", "seekto"].includes(action)) {
      const a = JSON.stringify(action);
      const v = Number.isFinite(arg) ? arg : 0;
      await wc.executeJavaScript(`window.__gpMediaHook?.act(${a}, ${v})`, true).catch(() => null);
    }
    setTimeout(() => this.refresh(), 250);
  }
}
