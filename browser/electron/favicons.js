// Site icons, fetched by the main process through the tab's own session and handed to
// the UI as data: URLs. Loading the icon URL straight from the UI page fails for many big
// sites: their icons are served with Cross-Origin-Resource-Policy (only their own pages
// may show them) or need the site's cookies, so tabs, tiles and the palette showed letter
// tiles instead. A data: URL works everywhere and needs no further requests.
const MAX_BYTES = 200_000;
const MAX_CACHE = 400;
const FAIL_TTL_MS = 60_000;
const cache = new Map(); // icon URL -> Promise<data URL | null>

const TYPES = { ico: "image/x-icon", png: "image/png", svg: "image/svg+xml", gif: "image/gif", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
const typeFromUrl = (url) => TYPES[/\.([a-z]+)(?:[?#]|$)/i.exec(url)?.[1]?.toLowerCase()] ?? null;

function fetchIcon(ses, url) {
  return (async () => {
    try {
      const r = await ses.fetch(url, { credentials: "include", signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      let type = (r.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      // Trust the extension only when the server didn't say (or sent a generic binary type):
      // an HTML error page at /favicon.ico is not an icon.
      if (!type.startsWith("image/")) type = !type || type === "application/octet-stream" ? typeFromUrl(url) : null;
      if (!type) return null;
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length || buf.length > MAX_BYTES) return null;
      return `data:${type};base64,${buf.toString("base64")}`;
    } catch {
      return null;
    }
  })();
}

/** The icon as a data: URL, or null. Cached per URL (failures too, so a broken icon isn't refetched). */
export function loadFavicon(ses, url) {
  if (!url) return Promise.resolve(null);
  if (url.startsWith("data:image/")) return Promise.resolve(url.length <= MAX_BYTES * 1.4 ? url : null);
  if (!/^https?:/i.test(url)) return Promise.resolve(null);
  if (!cache.has(url)) {
    const p = fetchIcon(ses, url);
    cache.set(url, p);
    if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
    // A failure is only remembered for a minute (the page may not have set its cookie yet, or the network blipped).
    p.then((icon) => { if (!icon) setTimeout(() => { if (cache.get(url) === p) cache.delete(url); }, FAIL_TTL_MS).unref?.(); });
  }
  return cache.get(url);
}

/** The first of a page's icon candidates that loads (pages often list several). */
export async function firstFavicon(ses, urls) {
  for (const url of urls ?? []) {
    const icon = await loadFavicon(ses, url);
    if (icon) return icon;
  }
  return null;
}
