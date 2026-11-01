/**
 * Per-tab volume and the mute-all helpers. Electron has no per-webContents volume, so the
 * level is applied inside the page by the media island's preload hook
 * (window.__gpMediaHook.setVolume in electron/media-preload.cjs), which scales every media
 * element and Web Audio graph. Levels last for the session only. Plugins and sound that
 * bypasses both (rare: e.g. a cross-origin frame the preload doesn't reach) stay at 100%.
 *
 * UI: "tab:volume" { id, volume 0..1 } in; "volume:state" { [tabId]: volume } out.
 */
export function setupTabVolume({ tabs, ipcMain, send }) {
  const volumes = new Map(); // tab id -> 0..1, only tabs that aren't at 100%

  const idOf = (wc) => {
    for (const [id, t] of tabs.tabs) if (t.wc === wc) return id;
    return null;
  };
  const apply = (wc, v) => {
    if (!wc || wc.isDestroyed()) return;
    const js = `window.__gpMediaHook?.setVolume(${v})`;
    for (const f of wc.mainFrame?.framesInSubtree ?? []) f.executeJavaScript(js).catch(() => {});
  };
  const publish = () => send("volume:state", Object.fromEntries(volumes));

  // A new document (or a new frame) starts at 100%: put the tab's level back.
  tabs.on("created", (wc) => {
    const again = () => { const v = volumes.get(idOf(wc)); if (v != null) apply(wc, v); };
    wc.on("dom-ready", again);
    wc.on("did-frame-finish-load", again);
    wc.on("media-started-playing", again);
  });
  tabs.on("change", () => {
    let gone = false;
    for (const id of volumes.keys()) if (!tabs.tabs.has(id)) { volumes.delete(id); gone = true; }
    if (gone) publish();
  });

  const setVolume = (id, volume) => {
    const t = tabs.tabs.get(id);
    const v = Math.min(1, Math.max(0, Number(volume)));
    if (!t || !Number.isFinite(v)) return;
    if (v >= 0.995) volumes.delete(id); else volumes.set(id, v);
    apply(t.wc, v);
    // Turning a muted tab up means "I want to hear it".
    if (v > 0 && t.wc.audioMuted) { t.wc.setAudioMuted(false); tabs.notify(); }
    publish();
  };
  ipcMain.on("tab:volume", (_e, { id, volume } = {}) => setVolume(id, volume));

  return {
    set: setVolume,
    get: (id) => volumes.get(id) ?? 1,
    muteOthers(id) {
      for (const [tid, t] of tabs.tabs) if (tid !== id) t.wc.setAudioMuted(true);
      tabs.notify();
    },
    unmuteAll() {
      for (const t of tabs.tabs.values()) t.wc.setAudioMuted(false);
      tabs.notify();
    },
    anyMuted: () => [...tabs.tabs.values()].some((t) => t.wc.audioMuted),
  };
}
