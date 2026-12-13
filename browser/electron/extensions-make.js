// Extensions the agent writes ("make me an extension that…"). The agent gives the pieces (what runs
// on which sites, a toolbar popup, background code); this builds the folder with a Manifest V3
// manifest.json that only uses what Electron runs, and extensions.js loads it like any unpacked one.
// The agent never writes the manifest itself, so it can't ask for a permission the user wasn't shown.
//
// No Electron in here: test/extensions-make.js runs it in plain Node.
import fs from "node:fs";
import path from "node:path";

/** What Electron 44 gives an extension (electronjs.org/docs/latest/api/extensions). */
export const ALLOWED_PERMISSIONS = ["storage", "scripting", "tabs", "activeTab", "webRequest", "management"];

// Asked for often, and silently dead in Electron: say so instead of shipping an extension that does nothing.
const UNSUPPORTED = {
  alarms: "use setInterval in the background code, or ask for a scheduled task instead",
  notifications: "show the message in the page or the popup",
  contextMenus: "add a button to the page or the popup",
  cookies: "read document.cookie in a content script",
  downloads: "open the file's address in a tab",
  bookmarks: null, history: null, identity: null, sidePanel: null, declarativeNetRequest: "use webRequest", commands: null, tabGroups: null, windows: null,
};

const MAX_FILE = 400_000; // per file
const MAX_NAME = 60;
const RUN_AT = ["document_start", "document_end", "document_idle"];
const PATTERN = /^(\*|https?|file):\/\/(\*|(\*\.)?[^/*\s]+)?\/\S*$/;

export class ExtensionSpecError extends Error {}
const fail = (msg) => { throw new ExtensionSpecError(msg); };

/** "Hide Shorts!" → "hide-shorts": the folder name, and how an update finds the one it replaces. */
export function slugOf(name) {
  const s = String(name ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return s || "extension";
}

/** "youtube.com", "https://www.youtube.com/watch?v=1" or a real match pattern → a match pattern. */
export function toMatchPattern(input) {
  const s = String(input ?? "").trim();
  if (!s) fail("A site to run on is empty.");
  if (s === "<all_urls>" || s === "*") return "<all_urls>";
  if (s.includes("*") && PATTERN.test(s)) return s; // a real pattern; a pasted page address (no *) becomes its whole site
  let host = s;
  if (/^[a-z]+:\/\//i.test(s)) { try { host = new URL(s).hostname; } catch { fail(`"${s}" isn't a site or a match pattern.`); } }
  host = host.replace(/^www\./, "").replace(/\/.*$/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) && host !== "localhost") fail(`"${s}" isn't a site or a match pattern (examples: youtube.com, https://*.example.org/app/*).`);
  return host === "localhost" ? "*://localhost/*" : `*://*.${host}/*`;
}

function checkCode(label, text) {
  if (text == null || text === "") return null;
  const s = String(text);
  if (Buffer.byteLength(s) > MAX_FILE) fail(`${label} is too big (over ${MAX_FILE / 1000} kB).`);
  return s;
}

// Manifest V3 pages can't run inline scripts or load remote ones: the popup would open blank.
function checkPopupHtml(html) {
  if (/<script\b(?![^>]*\bsrc\s*=)[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/i.test(html)) fail("The popup's HTML has an inline <script>. Extension pages can't run those: put the code in popup_js (it is loaded as popup.js).");
  if (/<script\b[^>]*\bsrc\s*=\s*["']?(https?:)?\/\//i.test(html)) fail("The popup loads a script from the web. Extension pages can't do that: put the code in popup_js.");
  if (/\son[a-z]+\s*=\s*["']/i.test(html)) fail("The popup's HTML has an inline event handler (onclick=…). Extension pages ignore those: add the listener in popup_js.");
  return html;
}

function popupPage(name, html, hasJs) {
  const full = /<html[\s>]/i.test(html);
  const tag = hasJs && !/<script\b[^>]*\bsrc\s*=\s*["']?popup\.js/i.test(html) ? '<script src="popup.js"></script>' : "";
  if (full) return tag ? (/<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${tag}\n</body>`) : html + tag) : html;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${name.replace(/[<>&]/g, "")}</title>
<link rel="stylesheet" href="popup.css">
</head>
<body>
${html}
${tag}
</body>
</html>
`;
}

// A plain look for a popup the agent gave as a fragment: follows the system's light or dark setting.
const POPUP_CSS = `:root { color-scheme: light dark; }
body { margin: 0; padding: 12px 14px; min-width: 240px; font: 13px/1.45 system-ui, sans-serif; }
h1, h2 { font-size: 14px; margin: 0 0 8px; }
button, input, select, textarea { font: inherit; }
button { padding: 5px 10px; border-radius: 6px; border: 1px solid color-mix(in srgb, currentColor 25%, transparent); background: transparent; color: inherit; cursor: pointer; }
button:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
button:focus-visible, input:focus-visible { outline: 2px solid Highlight; outline-offset: 1px; }
`;

/** "1.0.3" → "1.0.4": an update must have a higher version or its service worker isn't replaced. */
export function bumpVersion(v) {
  const p = String(v ?? "").split(".").map((n) => parseInt(n, 10));
  if (p.length < 1 || p.some((n) => !Number.isInteger(n) || n < 0)) return "1.0.0";
  while (p.length < 3) p.push(0);
  p[p.length - 1] = Math.min(p[p.length - 1] + 1, 65535);
  return p.join(".");
}

/**
 * The files of an extension, from what the agent gave. Throws ExtensionSpecError with a message the
 * agent can act on. Nothing is written here.
 *   spec: { name, description?, sites?: [], content_js?, content_css?, run_at?, popup_html?, popup_js?,
 *           popup_css?, background_js?, permissions?: [], previousVersion? }
 *   → { slug, name, manifest, files: { "manifest.json": "…", … }, sites, permissions, parts: ["runs on pages", …] }
 */
export function buildExtension(spec = {}) {
  const name = String(spec.name ?? "").replace(/\s+/g, " ").trim();
  if (!name) fail("The extension needs a name.");
  if (name.length > MAX_NAME) fail(`The name is too long (keep it under ${MAX_NAME} characters).`);
  const slug = slugOf(name);

  const contentJs = checkCode("content_js", spec.content_js), contentCss = checkCode("content_css", spec.content_css);
  const popupJs = checkCode("popup_js", spec.popup_js), popupCss = checkCode("popup_css", spec.popup_css);
  const backgroundJs = checkCode("background_js", spec.background_js);
  let popupHtml = checkCode("popup_html", spec.popup_html);
  if (popupJs && !popupHtml) popupHtml = `<h1>${name.replace(/[<>&]/g, "")}</h1>\n<div id="app"></div>`;
  if (!contentJs && !contentCss && !popupHtml && !backgroundJs) fail("The extension has nothing in it. Give at least one of content_js, content_css, popup_html or background_js.");

  const hasContent = !!(contentJs || contentCss);
  const sites = [...new Set((Array.isArray(spec.sites) ? spec.sites : spec.sites ? [spec.sites] : []).map(toMatchPattern))];
  if (hasContent && !sites.length) fail("Say which sites the page code runs on (sites: [\"youtube.com\"]), or \"<all_urls>\" for every site.");

  const permissions = [];
  for (const raw of Array.isArray(spec.permissions) ? spec.permissions : []) {
    const p = String(raw).trim();
    if (!p) continue;
    if (p === "<all_urls>" || PATTERN.test(p)) { if (!sites.includes(p)) sites.push(p); continue; } // a host permission in the wrong list
    if (p in UNSUPPORTED) fail(`"${p}" doesn't work in Ghost-Prime (Electron doesn't have it)${UNSUPPORTED[p] ? `: ${UNSUPPORTED[p]}` : ""}.`);
    if (!ALLOWED_PERMISSIONS.includes(p)) fail(`"${p}" isn't a permission extensions can use here. Available: ${ALLOWED_PERMISSIONS.join(", ")}.`);
    if (!permissions.includes(p)) permissions.push(p);
  }
  const runAt = spec.run_at ?? "document_idle";
  if (!RUN_AT.includes(runAt)) fail(`run_at must be one of ${RUN_AT.join(", ")}.`);

  const files = {}, parts = [];
  const manifest = {
    manifest_version: 3,
    name,
    version: spec.previousVersion ? bumpVersion(spec.previousVersion) : "1.0.0",
    description: String(spec.description ?? "").replace(/\s+/g, " ").trim().slice(0, 130) || `Made by Ghost-Prime: ${name}`,
  };
  if (permissions.length) manifest.permissions = permissions;
  if (sites.length && (hasContent || backgroundJs || permissions.includes("scripting") || permissions.includes("webRequest"))) manifest.host_permissions = sites;
  if (hasContent) {
    const cs = { matches: sites, run_at: runAt };
    if (contentJs) { cs.js = ["content.js"]; files["content.js"] = contentJs; }
    if (contentCss) { cs.css = ["content.css"]; files["content.css"] = contentCss; }
    manifest.content_scripts = [cs];
    parts.push("runs on pages");
  }
  if (popupHtml) {
    checkPopupHtml(popupHtml);
    files["popup.html"] = popupPage(name, popupHtml, !!popupJs);
    if (popupJs) files["popup.js"] = popupJs;
    if (!/<html[\s>]/i.test(popupHtml)) files["popup.css"] = POPUP_CSS + (popupCss ? `\n${popupCss}` : "");
    else if (popupCss) files["popup.css"] = popupCss;
    manifest.action = { default_title: name, default_popup: "popup.html" };
    parts.push("toolbar popup");
  }
  if (backgroundJs) {
    files["background.js"] = backgroundJs;
    manifest.background = { service_worker: "background.js" };
    parts.push("background code");
  }
  files["manifest.json"] = JSON.stringify(manifest, null, 2) + "\n";
  return { slug, name, manifest, files, sites, permissions, parts };
}

/** One line for the approval card: what it is, where it runs, what it may use. */
export function describeExtension(built) {
  const where = !built.sites.length ? "no sites (popup only)"
    : built.sites.includes("<all_urls>") ? "every site"
    : built.sites.map((s) => s.replace(/^\*:\/\/(\*\.)?/, "").replace(/\/\*$/, "")).join(", ");
  return `${built.parts.join(" + ")} · runs on: ${where}${built.permissions.length ? ` · may use: ${built.permissions.join(", ")}` : ""}`;
}

/** Writes the built files into `dir`, replacing what an earlier version left there. */
export function writeExtension(dir, built) {
  const tmp = `${dir}.new-${process.pid}-${Date.now()}`;
  fs.mkdirSync(tmp, { recursive: true });
  try {
    for (const [name, content] of Object.entries(built.files)) {
      const to = path.join(tmp, name);
      if (path.dirname(to) !== tmp) throw new ExtensionSpecError(`"${name}" isn't a file name.`);
      fs.writeFileSync(to, content);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  return dir;
}

/** The version of the extension already in `dir`, if there is one (so an update gets a higher one). */
export function versionIn(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).version ?? null; } catch { return null; }
}
