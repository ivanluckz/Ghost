import path from "node:path";
import { baseTitle } from "./tab-names.js";

// Descriptive download names: a download called "download", "file.pdf", "document(3).pdf", a UUID or
// "IMG_2931" is saved under a name taken from the page it came from (its title or address) and its
// content type. The extension is kept and collisions are left to downloads.js (" (1)" and so on).
// With tidy names on and an AI set up, the AI suggests the name once the download has finished
// (the file is renamed then); otherwise the heuristic name stays.

const MEANINGLESS = [
  /^(download|downloads|file|files|document|doc|untitled|unnamed|attachment|image|img|photo|picture|pic|video|audio|export|exported|report|output|data|blob|index|view|get|default|temp|tmp|new|scan|print|invoice|content|media|asset|resource|generated|unknown|noname)?[\s_.-]*(\(\d+\)|\[\d+\]|\d{0,6})$/i,
  /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i, // UUIDs
  /^[0-9a-f_-]{16,}$/i, // hashes and ids
  /^(?=.*\d)(?=.*[a-z])[a-z0-9]{20,}$/i, // random tokens: letters and digits run together
  /^(img|dsc|dscn|dcim|pxl|mvimg|vid|mov|screenshot|scan|photo|image|wp|p)[_-]?\d{3,}([_-]\d+)*$/i, // camera-style names
  /^[\d_. -]+$/, // only digits and dates
];

const MIME_EXT = {
  "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif", "image/webp": ".webp", "image/svg+xml": ".svg",
  "text/csv": ".csv", "text/plain": ".txt", "text/html": ".html", "application/json": ".json", "application/zip": ".zip",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx", "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx", "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx", "audio/mpeg": ".mp3", "video/mp4": ".mp4",
};

/** Whether a file name says nothing about the file. */
export function isMeaningless(name) {
  const ext = path.extname(String(name ?? ""));
  const base = path.basename(String(name ?? ""), ext).trim();
  if (base.length <= 2) return true;
  if (/\s/.test(base) && base.length > 6 && !MEANINGLESS[0].test(base)) return false;
  return MEANINGLESS.some((re) => re.test(base));
}

/** A name safe on every system: no reserved characters, not too long. */
export function cleanFileName(s, max = 80) {
  let n = String(s ?? "").replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/[…]/g, "").replace(/\s+/g, " ").trim().replace(/^[.\s]+|[.\s]+$/g, "");
  if (n.length > max) n = n.slice(0, max).replace(/\s+\S*$/, "") || n.slice(0, max);
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n)) n = `${n} file`;
  return n;
}

// The meaningful end of an address: "/reports/q3-sales-summary" → "q3 sales summary".
function fromUrl(url) {
  try {
    const u = new URL(url);
    const segs = u.pathname.split("/").map((s) => { try { return decodeURIComponent(s); } catch { return s; } })
      .map((s) => s.replace(/\.[a-z0-9]{1,5}$/i, "")).filter((s) => s && !isMeaningless(s) && !/^(api|v\d+|files?|downloads?|attachments?|get|view|raw|export|static|assets|media|uc|d)$/i.test(s));
    const seg = segs.at(-1);
    return seg ? seg.replace(/[-_+]+/g, " ") : null;
  } catch { return null; }
}

const siteOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };

/**
 * suggestName({ name, url, mime, pageTitle, pageUrl }) → a better name (with the extension), or
 * null when the name is fine as it is or nothing better is known.
 */
export function suggestName({ name, url, mime, pageTitle, pageUrl }) {
  if (!isMeaningless(name)) return null;
  const ext = (path.extname(String(name ?? "")) || MIME_EXT[String(mime ?? "").split(";")[0].trim().toLowerCase()] || "").toLowerCase();
  // The page's title first (without its site suffix), then the file's address, then the page's.
  const title = baseTitle(pageTitle ?? "").split(/\s+[-|–—·•»]\s+/)[0];
  const usable = title && !/^https?:|^new tab$|^untitled$/i.test(title) && !isMeaningless(title) ? title : null;
  const stem = cleanFileName(usable ?? fromUrl(url) ?? fromUrl(pageUrl) ?? "");
  if (!stem) {
    const site = siteOf(pageUrl || url);
    return site ? `${site} ${new Date().toISOString().slice(0, 10)}${ext}` : null;
  }
  return `${stem}${ext}`;
}

const SYSTEM = `You name downloaded files. Given where a file came from, answer with a short, descriptive file name (3 to 7 words, no extension, no dates unless they matter, no site boilerplate), e.g. "Q3 sales summary" or "Lisbon hotel booking confirmation". Answer with only the name.`;

/**
 * The namer downloads.js calls for each new download (as its `namer`):
 * (item, webContents) → { name, refine? } or null to keep the name.
 * deps: { enabled() → rename at all, ai() → the AI may be asked, llm }
 */
export function downloadNamer({ enabled = () => true, ai = () => false, llm }) {
  return (item, wc) => {
    if (!enabled()) return null;
    const name = item.getFilename();
    let pageTitle = "", pageUrl = "";
    try { if (wc && !wc.isDestroyed()) { pageTitle = wc.getTitle(); pageUrl = wc.getURL(); } } catch {}
    const info = { name, url: item.getURL(), mime: item.getMimeType(), pageTitle, pageUrl };
    const better = suggestName(info);
    if (!better) return null;
    const ext = path.extname(better);
    const refine = ai() && llm ? llm({ system: SYSTEM, maxTokens: 60,
      prompt: JSON.stringify({ originalName: name, fileUrl: info.url.slice(0, 300), contentType: info.mime, pageTitle: pageTitle.slice(0, 200), pageUrl: pageUrl.slice(0, 300) }) })
      .then((text) => { const n = cleanFileName(String(text).split("\n")[0].replace(/^["'`]+|["'`]+$/g, "").replace(/\.[a-z0-9]{1,5}$/i, ""), 70); return n && n.split(" ").length <= 10 ? `${n}${ext}` : null; })
      .catch(() => null) : null;
    return { name: better, refine };
  };
}
