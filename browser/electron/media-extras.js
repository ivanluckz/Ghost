import { globalShortcut } from "electron";

/**
 * Media island extras: global media keys, and the artwork bytes the UI samples for the
 * island's colours (ui/fx-artcolor.js).
 *
 * Media keys are registered only while the island has a tab, so other players keep them
 * when nothing plays here. Where global shortcuts aren't available (Wayland, some
 * desktops that already grab the keys) registering fails and we stay quiet.
 */
const KEYS = { MediaPlayPause: "toggle", MediaNextTrack: "nexttrack", MediaPreviousTrack: "previoustrack", MediaStop: "pause" };
const MAX_ART_BYTES = 4_000_000;

// act: where a key press goes (the now-playing player's source: a tab or the Spotify app); media.act by default.
export function setupMediaExtras({ app, media, tabs, ipcMain, act = (a) => media.act(a) }) {
  let held = false;
  const grab = () => {
    if (held) return;
    held = true;
    for (const [key, action] of Object.entries(KEYS)) {
      try { globalShortcut.register(key, () => act(action)); } catch {}
    }
  };
  const release = () => {
    if (!held) return;
    held = false;
    for (const key of Object.keys(KEYS)) {
      try { globalShortcut.unregister(key); } catch {}
    }
  };
  media.on("state", (s) => (s ? grab() : release()));
  app.on("will-quit", release);

  // Artwork as a data: URL, fetched through the playing tab's session (its cookies), so a
  // canvas in the UI can read its pixels: a cross-origin image would taint the canvas.
  const art = new Map(); // url -> Promise<data URL | null>
  ipcMain.handle("island:art", (_e, { url, tabId } = {}) => {
    if (typeof url !== "string" || !/^https?:/i.test(url)) return null;
    if (!art.has(url)) {
      const ses = tabs.tabs.get(tabId)?.wc.session ?? tabs.session;
      art.set(url, (async () => {
        try {
          const r = await ses.fetch(url, { credentials: "include", signal: AbortSignal.timeout(8000) });
          const type = (r.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
          if (!r.ok || !type.startsWith("image/")) return null;
          const buf = Buffer.from(await r.arrayBuffer());
          return buf.length && buf.length <= MAX_ART_BYTES ? `data:${type};base64,${buf.toString("base64")}` : null;
        } catch {
          return null;
        }
      })());
      if (art.size > 12) art.delete(art.keys().next().value);
    }
    return art.get(url);
  });
}
