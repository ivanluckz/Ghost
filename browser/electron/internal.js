import { protocol } from "electron";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { skillToCode, skillFromCode } from "../src/skills.js";
import { APPS } from "../src/message-filter.js";
import { chrome, CHROME_STYLE, CHROME_SCRIPT, handleHub, PAGES } from "./settings-hub.js";

// Built-in pages served on ghost:// : history, bookmarks, downloads, vault, extensions, memory. They are
// rendered here in the main process with the data baked in, and every action is
// a plain link (ghost://history/delete?ts=…) that this handler performs before
// redirecting back, so the pages need no preload or special access.

// Every ghost:// page the settings hub lists (electron/settings-hub.js PAGES is the one source of truth).
export const INTERNAL_PAGES = ["settings", ...Object.keys(PAGES)];

// Action links carry this per-launch token, so a website can't trigger them by
// linking to or embedding ghost://… URLs (e.g. to clear data or open a download).
const TOKEN = crypto.randomUUID();

/** Call before app is ready. */
export function registerInternalScheme() {
  protocol.registerSchemesAsPrivileged([
    // corsEnabled: the file:// new-tab page fetches ghost://newtab; only that route sends
    // CORS headers, and it needs a per-launch key (electron/newtab-data.js).
    { scheme: "ghost", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    // Video wallpapers (electron/video-wallpaper.js): stream lets <video> play and seek it; key-gated per launch.
    { scheme: "gp-wall", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  ]);
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const hostOf = (url) => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return url; } };
const fmtBytes = (n) => (n == null || n <= 0 ? "" : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const fmtDay = (ts) => {
  const d = new Date(ts); const today = new Date(); const y = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
};

const ICON = {
  x: '<svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
  search: '<svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.3-4.3"/></svg>',
};

// Every page sits in the Settings chrome (electron/settings-hub.js): the grouped sidebar with search,
// and a breadcrumb back to ghost://settings. host: the ghost:// host it belongs to (default: the request's).
function page({ title, theme, body, refresh, style = "", accent = pageAccent, host = requestHost.getStore() ?? pageHost, wrapClass = "" }) {
  const { side, crumb } = chrome(host);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
${refresh ? '<meta http-equiv="refresh" content="1">' : ""}
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bodoni+Moda:ital,opsz,wght@0,6..96,400..900;1,6..96,400..900&amp;family=Geist:wght@300..700&amp;family=Geist+Mono:wght@400..600&amp;display=swap">
<link rel="stylesheet" href="ghost://assets/ghost-prime.css">
<link rel="stylesheet" href="ghost://assets/fx-accent.css">
<link rel="stylesheet" href="ghost://assets/fx-motion.css">
<style>
  html, body { margin: 0; min-height: 100%; }
  body.gp { background: var(--gp-au-base); }
  .gp-aurora, .gp-smoke { position: fixed; }
  .wrap { position: relative; z-index: 1; width: 100%; max-width: 860px; box-sizing: border-box; margin: 0 auto; padding: 30px 36px 64px; }
  @media (max-width: 880px) { .wrap { padding: 22px 18px 48px; } }
  h1 { margin: 0 0 6px; font: italic 600 40px/1.05 var(--gp-display); letter-spacing: -.01em; }
  h1 span { font-style: normal; color: var(--gp-accent-ink); }
  .lede { margin: 0 0 24px; color: var(--gp-text-2); font-size: 13.5px; }
  .bar { display: flex; gap: 10px; align-items: center; margin-bottom: 22px; flex-wrap: wrap; }
  .search { flex: 1; min-width: 220px; height: 42px; display: flex; align-items: center; gap: 10px; padding: 0 14px; border-radius: 14px;
    color: var(--gp-text-3); background: var(--gp-sheen), var(--gp-glass-2); backdrop-filter: blur(var(--gp-blur-2)) saturate(var(--gp-sat));
    box-shadow: inset 0 1px 0 var(--gp-spec), inset 0 0 0 1px var(--gp-line-2), var(--gp-shadow-1); }
  .search:focus-within { box-shadow: inset 0 1px 0 var(--gp-spec), inset 0 0 0 1px var(--gp-line-accent), 0 0 0 4px var(--gp-accent-tint); }
  .search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--gp-text-1); font: 400 14px var(--gp-ui); }
  .search input::placeholder { color: var(--gp-text-3); }
  .card { position: relative; isolation: isolate; border-radius: 18px; padding: 6px; margin-bottom: 18px;
    background: var(--gp-sheen), var(--gp-glass-2); backdrop-filter: blur(var(--gp-blur-2)) saturate(var(--gp-sat));
    box-shadow: inset 0 1px 0 var(--gp-spec), var(--gp-inner-glow), var(--gp-shadow-2); }
  .day { margin: 0; padding: 12px 14px 6px; font: 600 11px/1 var(--gp-ui); letter-spacing: .1em; text-transform: uppercase; color: var(--gp-text-3); }
  .row { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 6px 8px 6px 12px; border-radius: 12px; }
  .row:hover { background: var(--gp-hover); }
  .row time, .row .meta { flex: none; font: 400 11px/1 var(--gp-mono); color: var(--gp-text-3); }
  .row time { width: 64px; }
  .fav { flex: none; width: 18px; height: 18px; display: grid; place-items: center; border-radius: 5px; font: 700 10px/1 var(--gp-ui);
    background: var(--gp-hover); color: var(--gp-text-2); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  .main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .main a { color: var(--gp-text-1); text-decoration: none; font-size: 13.5px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .main a:hover { color: var(--gp-accent-ink); }
  .main small { color: var(--gp-text-3); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .main small.err { color: var(--gp-danger); }
  .del { flex: none; opacity: 0; }
  .row:hover .del, .del:focus-visible { opacity: 1; }
  .gp-btn { text-decoration: none; }
  .actions { display: flex; gap: 6px; flex: none; }
  .meter { height: 4px; border-radius: 4px; background: var(--gp-hover); overflow: hidden; margin-top: 4px; }
  .meter i { display: block; height: 100%; background: var(--gp-ember-grad); box-shadow: 0 0 8px var(--gp-accent); }
  .empty { padding: 48px 20px; text-align: center; color: var(--gp-text-3); }
  .danger-zone { padding: 16px 18px; }
  .danger-zone h2 { margin: 0 0 4px; font: 600 14px/1.3 var(--gp-ui); }
  .danger-zone p { margin: 0 0 12px; font-size: 12.5px; color: var(--gp-text-2); }
  .danger-zone .btns { display: flex; gap: 8px; flex-wrap: wrap; }
  .confirm { margin: 0 0 18px; padding: 14px 16px; border-radius: 14px; background: var(--gp-danger-tint);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--gp-danger) 40%, transparent); display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .confirm p { flex: 1; margin: 0; min-width: 200px; }
${CHROME_STYLE}
${style}
</style></head>
<body class="gp${theme === "day" ? " theme-day" : ""}${accent && accent !== "crimson" ? ` accent-${esc(accent)}` : ""}${pageMotion ? " gp-rm" : ""}${gradClass()}"${bodyStyle(accent)}>
<div class="gp-aurora" aria-hidden="true"><i class="b1"></i><i class="b2"></i><i class="b3"></i><i class="b4"></i></div>
<div class="gp-smoke" aria-hidden="true"></div>
${pageBackdrop(host)}
<div class="gp-shell">
${side}
<main class="wrap${wrapClass ? ` ${esc(wrapClass)}` : ""}">
${crumb}
${body}
</main></div>
${CHROME_SCRIPT}${GRAD_SCRIPT}</body></html>`;
}

const letter = (url) => esc((hostOf(url)[0] || "·").toUpperCase());
// A letter tile tinted by a hue hashed from the hostname (same as the tab strip, ui/app.js).
const favTile = (url) => {
  const h = hostOf(url);
  let hue = 0;
  for (const c of h) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  return h ? `<span class="fav fav-letter" style="--fav-h:${hue}">${letter(url)}</span>` : `<span class="fav">·</span>`;
};
// The accent of the page being rendered (set per request from the store; main.js setAccent).
let pageAccent = "crimson";
// A colour from the wallpaper (accent "custom"): its --gpa-* tokens, inlined on <body> for fx-accent.css.
let pageAccentVars = null;
let pageMotion = false; // the app's "Reduce motion" setting
// Extra HTML behind every page: the video wallpaper (electron/video-wallpaper.js pageBackdrop), set by main.js.
let pageBackdrop = () => "";
export function setPageBackdrop(fn) { pageBackdrop = (host) => { try { return fn(host) ?? ""; } catch { return ""; } }; }
// The ghost:// host being served, for the Settings chrome (settings-hub.js chrome). Kept per request
// (AsyncLocalStorage), so a page rendered after an await still knows which host it belongs to.
const requestHost = new AsyncLocalStorage();
let pageHost = "";
// The browser gradient (electron/browser-colours.js): classes and --gpg-*/--gpf-* tokens on <body> for
// fx-accent.css, and window.__gpGrad to change them in place (an edit, or the tab's colour in "everything").
let pageGrad = null;
const gradClass = () => (pageGrad?.cls ?? []).filter((c) => /^(gp-grad|gp-follow|gpf-[a-z]+)$/.test(c)).map((c) => ` ${c}`).join("");
const gradStyle = () => Object.entries(pageGrad?.vars ?? {}).filter(([k, v]) => /^--gp[gf]-[a-z0-9-]+$/.test(k) && /^[\w#%.,() -]+$/.test(v)).map(([k, v]) => `${k}:${v}`).join(";");
const bodyStyle = (accent) => { const st = [accent === "custom" ? accentStyle(pageAccentVars) : "", gradStyle()].filter(Boolean).join(";"); return st ? ` style="${esc(st)}"` : ""; };
const GRAD_SCRIPT = `<script>window.__gpGrad = (m) => {
  const b = document.body, g = m && m.grad;
  b.classList.toggle("gp-grad-anim", !!(m && m.anim));
  if (g) {
    for (const k of [...b.style]) if (k.startsWith("--gpg-") || k.startsWith("--gpf-")) b.style.removeProperty(k);
    for (const c of [...b.classList]) if (c === "gp-grad" || c === "gp-follow" || c.startsWith("gpf-")) b.classList.remove(c);
    for (const [k, v] of Object.entries(g.vars || {})) if (/^--gp[gf]-/.test(k)) b.style.setProperty(k, v);
    for (const c of g.cls || []) b.classList.add(c);
  }
  const a = m && m.accent;
  if (a && !b.classList.contains("gp-vw-live")) {
    for (const k of [...b.style]) if (k.startsWith("--gpa-")) b.style.removeProperty(k);
    for (const [k, v] of Object.entries(a.vars || {})) if (/^--gpa-/.test(k)) b.style.setProperty(k, v);
    for (const c of [...b.classList]) if (c.startsWith("accent-")) b.classList.remove(c);
    if (a.name && a.name !== "crimson") b.classList.add("accent-" + a.name);
  }
};</script>`;
const accentStyle = (vars) => Object.entries(vars ?? {}).filter(([k, v]) => /^--gpa-[a-z0-9-]+$/.test(k) && /^#[0-9a-f]{6}$/i.test(v)).map(([k, v]) => `${k}:${v}`).join(";");

// An empty list: the ghost floats above a friendly line.
const GHOST = '<svg class="gp-mark hot" viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="gpEmptyBody" x1="0" y1="0" x2="0" y2="1"><stop class="s1" offset="0"/><stop class="s2" offset=".38"/><stop class="s3" offset=".78"/><stop class="s4" offset="1"/></linearGradient></defs><path d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z" fill="url(#gpEmptyBody)"/><path class="gp-mark-spec" d="M9.2 9.6C10.5 6.7 13 5 16 5"/><path class="gp-mark-eyes" d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"/></svg>';
const emptyState = (line, sub = "") => `<div class="empty fx-empty"><span class="fx-empty-ghost">${GHOST}<i class="fx-empty-shadow"></i></span>
  <p class="fx-empty-line">${line}</p>${sub ? `<p class="fx-empty-sub">${sub}</p>` : ""}</div>`;

function historyPage(store, q, confirm, historyIndex) {
  const items = store.searchHistory(q);
  // Pages whose text matches (history-index.js), beyond titles and addresses.
  const shown = new Set(items.map((h) => h.url));
  const deep = q && historyIndex ? historyIndex.search(q, { limit: 12 }).filter((h) => !shown.has(h.url)) : [];
  const deepCard = deep.length ? `<div class="card"><p class="day">Found in page text</p>${deep.map((h) => `<div class="row"><time>${fmtTime(h.at)}</time>${favTile(h.url)}
      <div class="main"><a href="${esc(h.url)}">${esc(h.title || h.url)}</a><small>${esc(hostOf(h.url))} · ${esc(fmtDay(h.at))} · ${esc(h.snippet.slice(0, 160))}</small></div></div>`).join("")}</div>` : "";
  const askBtn = q ? `<a class="gp-btn gp-btn-glass sm" href="ghost://history/ask?q=${encodeURIComponent(q)}&t=${TOKEN}">Ask Ghost-Prime to find it</a>` : "";
  let lastDay = "";
  const rows = items.map((h) => {
    const day = fmtDay(h.ts);
    const head = day !== lastDay ? `${lastDay ? "</div>" : ""}<div class="card"><p class="day">${esc(day)}</p>` : "";
    lastDay = day;
    return `${head}<div class="row"><time>${fmtTime(h.ts)}</time>${favTile(h.url)}
      <div class="main"><a href="${esc(h.url)}">${esc(h.title || h.url)}</a><small>${esc(hostOf(h.url))}</small></div>
      <a class="gp-ibtn sm del" title="Remove from history" aria-label="Remove from history" href="ghost://history/delete?ts=${h.ts}&q=${encodeURIComponent(q)}&t=${TOKEN}">${ICON.x}</a></div>`;
  }).join("") + (items.length ? "</div>" : "");

  const what = { history: "your browsing history", cookies: "cookies and site data (you'll be signed out of most sites)", cache: "cached images and files", permissions: "site permission decisions" };
  const confirmBox = what[confirm] ? `<div class="confirm" role="alert"><p>Clear ${what[confirm]}? This can't be undone.</p>
    <a class="gp-btn gp-btn-glass sm" href="ghost://history">Cancel</a><a class="gp-btn gp-btn-primary sm" href="ghost://history/clear?what=${confirm}&t=${TOKEN}">Clear</a></div>` : "";

  return page({ title: "History", theme: store.theme, body: `
    <h1>History<span>.</span></h1><p class="lede">${store.history.length} pages remembered on this device.</p>
    ${confirmBox}
    <form class="bar" action="ghost://history"><label class="search">${ICON.search}<input name="q" value="${esc(q)}" placeholder="Search history, including what pages said" autofocus></label>${askBtn}</form>
    ${deepCard}
    ${rows || deepCard ? rows : `<div class="card">${q ? emptyState("Nothing matches that search.") : emptyState("No history yet. Quiet as a ghost.", "Pages you visit will show up here.")}</div>`}
    <div class="card danger-zone"><h2>Clear browsing data</h2><p>Choose what to remove from this browser.</p><div class="btns">
      <a class="gp-btn gp-btn-glass sm" href="ghost://history?confirm=history">Clear history</a>
      <a class="gp-btn gp-btn-glass sm" href="ghost://history?confirm=cookies">Clear cookies &amp; site data</a>
      <a class="gp-btn gp-btn-glass sm" href="ghost://history?confirm=cache">Clear cache</a>
      <a class="gp-btn gp-btn-glass sm" href="ghost://history?confirm=permissions">Reset site permissions</a>
    </div></div>` });
}

function bookmarksPage(store, q) {
  const needle = q.trim().toLowerCase();
  const items = store.bookmarks.filter((b) => !needle || b.url.toLowerCase().includes(needle) || b.title.toLowerCase().includes(needle));
  const rows = items.map((b) => `<div class="row">${favTile(b.url)}
      <div class="main"><a href="${esc(b.url)}">${esc(b.title)}</a><small>${esc(b.url)}</small></div>
      <a class="gp-ibtn sm del" title="Remove bookmark" aria-label="Remove bookmark" href="ghost://bookmarks/remove?url=${encodeURIComponent(b.url)}&q=${encodeURIComponent(q)}&t=${TOKEN}">${ICON.x}</a></div>`).join("");
  return page({ title: "Bookmarks", theme: store.theme, body: `
    <h1>Bookmarks<span>.</span></h1><p class="lede">Press <kbd class="gp-kbd">Ctrl</kbd> <kbd class="gp-kbd">D</kbd> or click the star in the address bar to save a page.</p>
    <form class="bar" action="ghost://bookmarks"><label class="search">${ICON.search}<input name="q" value="${esc(q)}" placeholder="Search bookmarks" autofocus></label></form>
    <div class="card">${rows || (q ? emptyState("Nothing matches that search.") : emptyState("No bookmarks yet.", "Press Ctrl+D on a page you'd like to keep."))}</div>` });
}

function downloadsPage(store, downloads) {
  const items = downloads.list();
  const active = items.some((d) => d.state === "progressing");
  const rows = items.map((d) => {
    const pct = d.total ? Math.round((d.received / d.total) * 100) : null;
    const status = d.state === "progressing"
      ? `${d.paused ? "Paused · " : ""}${fmtBytes(d.received)}${d.total ? ` of ${fmtBytes(d.total)}` : ""}`
      : d.state === "completed" ? (d.exists ? `${fmtBytes(d.total || d.received)} · ${esc(hostOf(d.url))}` : "Deleted from disk")
      : d.state === "cancelled" ? "Cancelled" : "Failed";
    const act = (a, label, cls = "gp-btn-glass") => `<a class="gp-btn ${cls} sm" href="ghost://downloads/${a}?id=${d.id}&t=${TOKEN}">${label}</a>`;
    const actions = d.state === "progressing"
      ? (d.paused ? act("resume", "Resume") : act("pause", "Pause")) + act("cancel", "Cancel", "gp-btn-ghost")
      : (d.state === "completed" && d.exists ? act("open", "Open", "gp-btn-primary") + act("show", "Show in folder") : "")
        + `<a class="gp-ibtn sm" title="Remove from list" aria-label="Remove from list" href="ghost://downloads/remove?id=${d.id}&t=${TOKEN}">${ICON.x}</a>`;
    return `<div class="row"><div class="main"><a href="${esc(d.url)}">${esc(d.name)}</a>
      <small class="${d.state === "interrupted" ? "err" : ""}">${status}</small>
      ${d.state === "progressing" && pct != null ? `<div class="meter"><i style="width:${pct}%"></i></div>` : ""}</div>
      <div class="actions">${actions}</div></div>`;
  }).join("");
  return page({ title: "Downloads", theme: store.theme, refresh: active, body: `
    <h1>Downloads<span>.</span></h1><p class="lede">Files are saved to ${esc(downloads.dir)}.</p>
    ${items.length ? `<div class="bar"><a class="gp-btn gp-btn-ghost sm" href="ghost://downloads/clear?t=${TOKEN}">Clear finished</a></div>` : ""}
    <div class="card">${rows || emptyState("Nothing downloaded yet.", "Files you download will show up here.")}</div>` });
}

// This month's AI use per provider, and the fallback switch (electron/usage.js, main.js fallbackChain).
const fmtTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n));
function usageCard({ usage, fallback }) {
  if (!usage) return "";
  const { month, rows, total } = usage.summary();
  const name = new Date(`${month}-01T12:00:00`).toLocaleDateString([], { month: "long", year: "numeric" });
  const max = Math.max(1, ...rows.map((r) => r.input + r.output));
  const list = rows.map((r) => `<div class="row use"><div class="main"><a>${esc(r.label)}</a>
      <div class="meter"><i style="width:${Math.max(2, Math.round(((r.input + r.output) / max) * 100))}%"></i></div></div>
      <span class="meta">${r.tasks} task${r.tasks === 1 ? "" : "s"}</span><span class="meta">${fmtTok(r.input)} in · ${fmtTok(r.output)} out</span>
      <span class="meta cost">${r.costKnown ? `$${r.cost.toFixed(2)}` : "—"}</span></div>`).join("");
  const on = fallback?.get();
  return `<div class="card danger-zone">
      <h2>Usage · ${esc(name)}</h2>
      <p>Tokens each AI used for Ghost-Prime this month, and the cost where the provider reports it (Claude and OpenRouter do; for others, check the provider's own billing page).</p>
      ${rows.length ? `${list}<div class="row use total"><div class="main"><a>Total</a></div><span class="meta">${total.tasks} tasks</span><span class="meta">${fmtTok(total.tokens)} tokens</span><span class="meta cost">${total.cost ? `$${total.cost.toFixed(2)}` : "—"}</span></div>` : `<p style="color:var(--gp-text-3)">Nothing yet this month.</p>`}
      <h2 style="margin-top:16px">If an AI fails</h2>
      <p>${on ? "<b>On:</b> when the AI you picked fails (a rejected key, no credit, a rate limit, an outage), the task continues on the next one you've connected, which is told what was already done. Stopping a task never falls back." : "<b>Off:</b> when the AI you picked fails, the task stops with the error."}</p>
      <div class="btns"><a class="gp-btn gp-btn-glass sm" href="ghost://memory/fallback?on=${on ? 0 : 1}&t=${TOKEN}">${on ? "Turn off fallback" : "Turn on fallback"}</a>
        ${rows.length ? `<a class="gp-btn gp-btn-ghost sm" href="ghost://memory/clear-usage?t=${TOKEN}">Reset the usage counts</a>` : ""}</div>
    </div>`;
}

// Every other AI provider (src/providers.js): one row each, opened to connect or change it.
function providersCard({ providers, getAuth }) {
  if (!providers) return "";
  const auth = getAuth();
  const rows = providers.list().map((p) => {
    const using = auth === p.id;
    const status = p.connected ? `${using ? "In use" : "Connected"} · <code class="gp-code">${esc(p.model ?? "")}</code>` : "Not connected";
    const keyField = p.noKey ? "" : `<label class="search"><input name="key" type="password" autocomplete="off" placeholder="${esc(p.hasKey ? `Replace key (blank keeps it): ${p.keyHint}` : p.keyHint)}"${p.hasKey || p.optionalKey ? "" : " required"}></label>`;
    const baseField = p.editBase ? `<label class="search"><input name="base" value="${esc(p.base)}" placeholder="http://localhost:1234/v1" spellcheck="false"${p.needsBase ? " required" : ""}></label>` : "";
    const list = p.models.length ? `<datalist id="models-${p.id}">${p.models.map((m) => `<option value="${esc(m)}">`).join("")}</datalist>` : "";
    return `<details class="prov"${using ? " open" : ""}><summary><b>${esc(p.label)}</b><span class="prov-st${p.connected ? " on" : ""}">${status}</span></summary>
      <p>${esc(p.note)}${p.keyUrl ? ` <a href="${esc(p.keyUrl)}" style="color:var(--gp-accent-ink)">${p.noKey ? "Get it" : "Get a key"}</a>` : ""}${p.id === "ollama" ? ` · <a href="ghost://local-ai" style="color:var(--gp-accent-ink)">Local AI settings &amp; privacy</a>` : ""}</p>
      <form method="post" action="ghost://memory/provider" class="bar" style="margin:0 0 8px">
        <input type="hidden" name="t" value="${TOKEN}"><input type="hidden" name="id" value="${p.id}">
        ${baseField}${keyField}
        <label class="search" style="max-width:260px"><input name="model" list="models-${p.id}" value="${esc(p.connected ? p.model ?? "" : "")}" placeholder="Model (blank picks one)" spellcheck="false"></label>${list}
        <button class="gp-btn gp-btn-primary sm" type="submit">${p.connected ? "Save" : "Connect"}</button>
        ${p.connected && !using ? `<a class="gp-btn gp-btn-glass sm" href="ghost://memory/use-provider?id=${p.id}&t=${TOKEN}">Use ${esc(p.short)}</a>` : ""}
        ${p.connected ? `<a class="gp-btn gp-btn-ghost sm" href="ghost://memory/remove-provider?id=${p.id}&t=${TOKEN}">Remove</a>` : ""}
      </form></details>`;
  }).join("");
  return `<div class="card danger-zone">
      <h2>Other AI providers</h2>
      <p>Run Ghost-Prime on another model instead of Claude. Keys are checked with the provider, then ${providers.account.storage() === "keychain" ? "encrypted with your system keychain" : "stored in the app's data folder"}. Switch any time from the model chip in the sidebar. Every provider gets the same browser tools and the same approvals; smaller models are less reliable at long tasks.</p>
      ${rows}
    </div>`;
}

const PROVIDER_STYLE = `
  .prov { border-radius: 12px; padding: 0 12px; margin: 0 0 6px; background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  .prov[open] { padding-bottom: 6px; }
  .prov summary { display: flex; align-items: center; gap: 10px; min-height: 42px; cursor: pointer; list-style: none; font-size: 13.5px; }
  .prov summary::-webkit-details-marker { display: none; }
  .prov-st { margin-left: auto; font-size: 12px; color: var(--gp-text-3); }
  .prov-st.on { color: var(--gp-text-2); }
  .prov p { margin: 0 0 10px; }
  .row.use { gap: 14px; }
  .row.use .main a { font-size: 13px; }
  .row.use .meta { min-width: 64px; text-align: right; }
  .row.use .cost { min-width: 54px; color: var(--gp-text-1); }
  .row.use.total { box-shadow: inset 0 1px 0 var(--gp-line-2); border-radius: 0; font-weight: 600; }`;

function memoryPage(store, { memory, account, getAuth, providers, usage, fallback }, notice) {
  const key = account.hasKey();
  const auth = getAuth();
  const storage = account.storage() === "keychain" ? "encrypted with your system keychain" : "stored in the app's data folder (no system keychain is available to encrypt it)";
  const notes = { saved: "Memory saved.", key: "API key saved. Ghost-Prime now uses it.", removed: "Removed.", login: "Ghost-Prime now uses your Claude Code login directly.",
    token: "Claude login token saved. Ghost-Prime now uses it, isolated from Claude Code.",
    provider: "Provider saved. Ghost-Prime now uses it." };
  const err = notice?.startsWith("error:") ? notice.slice(6) : null;
  const using = providers?.list().find((p) => p.id === auth);
  return page({ title: "Memory", theme: store.theme, style: PROVIDER_STYLE, body: `
    <h1>Ghost-Prime<span>.</span></h1>
    <p class="lede">Ghost-Prime runs on its own account and memory, separate from Claude Code and your claude.ai login.</p>
    ${notes[notice] ? `<div class="card" style="padding:12px 16px">${esc(notes[notice])}</div>` : ""}
    ${err ? `<div class="confirm" role="alert"><p>${esc(err)}</p></div>` : ""}
    <div class="card danger-zone">
      <h2>Account</h2>
      <p>${{
        token: `Using <b>your Claude login token</b>: requests run on your Claude plan, but isolated from Claude Code. Ghost-Prime's own home is <code class="gp-code">${esc(account.configDir)}</code>; it never reads <code class="gp-code">~/.claude</code>, so your Claude Code settings, CLAUDE.md, history and projects stay out of it.`,
        key: `Using <b>its own Anthropic API key</b>, ${storage}. Fully separate from Claude Code and your claude.ai account; its home is <code class="gp-code">${esc(account.configDir)}</code>.`,
        login: "Using <b>your Claude Code login directly</b> (shares Claude Code's config folder). Ghost-Prime still keeps its own memory below and ignores your Claude Code settings and CLAUDE.md.",
      }[auth] ?? (using ? `Using <b>${esc(using.label)}</b> (<code class="gp-code">${esc(using.model ?? "")}</code>), set up under Other AI providers below. Claude stays set up here for when you switch back.` : "Not connected yet. Pick one below.")}</p>
      <div class="btns" style="margin-bottom:14px">
        ${auth !== "token" && account.hasToken() ? `<a class="gp-btn gp-btn-glass sm" href="ghost://memory/use-token?t=${TOKEN}">Use my Claude login token</a>` : ""}
        ${auth !== "key" && key ? `<a class="gp-btn gp-btn-glass sm" href="ghost://memory/use-key?t=${TOKEN}">Use the API key</a>` : ""}
        ${auth !== "login" ? `<a class="gp-btn gp-btn-ghost sm" href="ghost://memory/use-login?t=${TOKEN}">Use my Claude Code login directly</a>` : ""}
      </div>
      <h2 style="font-size:13px;margin-top:6px">Claude login token <span style="color:var(--gp-text-3);font-weight:400">· your plan, isolated</span></h2>
      <p>In a terminal run <code class="gp-code">claude setup-token</code>, sign in, and paste the token it prints.</p>
      <form method="post" action="ghost://memory/token" class="bar" style="margin:0 0 14px">
        <input type="hidden" name="t" value="${TOKEN}">
        <label class="search"><input name="token" type="password" placeholder="${account.hasToken() ? "Replace token: sk-ant-oat…" : "sk-ant-oat…"}" autocomplete="off" required></label>
        <button class="gp-btn gp-btn-primary sm" type="submit">${account.hasToken() ? "Replace token" : "Save token"}</button>
        ${account.hasToken() ? `<a class="gp-btn gp-btn-glass sm" href="ghost://memory/remove-token?t=${TOKEN}">Remove token</a>` : ""}
      </form>
      <h2 style="font-size:13px">API key <span style="color:var(--gp-text-3);font-weight:400">· billed to the key, fully separate</span></h2>
      <form method="post" action="ghost://memory/key" class="bar" style="margin:0">
        <input type="hidden" name="t" value="${TOKEN}">
        <label class="search"><input name="key" type="password" placeholder="${key ? "Replace key: sk-ant-api…" : "sk-ant-api…"}" autocomplete="off" required></label>
        <button class="gp-btn gp-btn-primary sm" type="submit">${key ? "Replace key" : "Save key"}</button>
        ${key ? `<a class="gp-btn gp-btn-glass sm" href="ghost://memory/remove-key?t=${TOKEN}">Remove key</a>` : ""}
      </form>
      <p style="margin:10px 0 0">Get a key at <a href="https://console.anthropic.com/settings/keys" style="color:var(--gp-accent-ink)">console.anthropic.com</a>.</p>
    </div>
    ${providersCard({ providers, getAuth })}
    ${usageCard({ usage, fallback })}
    <div class="card danger-zone">
      <h2>Memory · GHOST.md</h2>
      <p>Read at the start of every task. Ghost-Prime adds notes here when you tell it things worth remembering; it never stores passwords, codes, or card numbers. Edit anything.</p>
      <form method="post" action="ghost://memory/save">
        <input type="hidden" name="t" value="${TOKEN}">
        <textarea name="content" spellcheck="false" style="width:100%;min-height:340px;box-sizing:border-box;padding:14px;border:0;border-radius:12px;resize:vertical;
          font:400 12.5px/1.6 var(--gp-mono);color:var(--gp-text-1);background:var(--gp-glass-1);box-shadow:inset 0 0 0 1px var(--gp-line-2);outline:0">${esc(memory.read())}</textarea>
        <div class="btns" style="margin-top:10px"><button class="gp-btn gp-btn-primary sm" type="submit">Save memory</button></div>
      </form>
      <p style="margin:10px 0 0">File: <code class="gp-code">${esc(memory.file)}</code></p>
      <p style="margin:6px 0 0">Notes on how individual sites work, and the skills you've taught Ghost-Prime, are on <a href="ghost://skills" style="color:var(--gp-accent-ink)">Skills</a>.</p>
    </div>` });
}

const SKILL_STYLE = `
  .skill + .skill { box-shadow: inset 0 1px 0 var(--gp-line-2); }
  .skill summary { display: flex; align-items: center; gap: 10px; min-height: 46px; padding: 6px 2px; cursor: pointer; list-style: none; }
  .skill summary::-webkit-details-marker { display: none; }
  .skill .main { flex: 1; min-width: 0; }
  .skill .main b { font-size: 14px; font-weight: 600; }
  .skill .main p { margin: 2px 0 0; font-size: 12px; color: var(--gp-text-3); }
  .skill .actions { display: flex; gap: 6px; flex: none; }
  .skill ol { margin: 0 0 14px; padding: 10px 14px 10px 34px; border-radius: 12px; background: var(--gp-glass-1); font-size: 12.5px; line-height: 1.6; color: var(--gp-text-2); }
  .skill ol li.then { list-style: none; color: var(--gp-text-3); }
  .skill .desc { margin: 0 0 8px; font-size: 12.5px; color: var(--gp-text-2); }`;

function skillsPage(store, { skills, siteNotes }, notice, confirmId, preview = null) {
  const list = skills.list();
  const notes = { running: "Ghost-Prime is on it: see the sidebar.", deleted: "Skill deleted.", saved: "Site notes saved.",
    copied: "Skill code copied. Paste it to anyone who uses Ghost-Prime.", exported: "Skill saved as a file.", imported: "Skill added.",
    recording: "Recording. Do the task in any tab; a bar at the top lets you name and save it when you're done." };
  const doomed = confirmId && list.find((s) => s.id === confirmId);
  const date = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  // Lines starting with spaces ("   → that opens …") belong to the step above, as in get_skill.
  const steps = (s) => s.steps.map((l) => (/^\s/.test(l) ? `<li class="then">${esc(l.trim())}</li>` : `<li>${esc(l)}</li>`)).join("");
  const row = (s) => `<details class="skill"><summary>
      <div class="main"><b>${esc(s.name)}</b><p>${s.steps.filter((l) => !/^\s/.test(l)).length} steps · ${{ shown: "taught by showing", shared: "shared with you" }[s.source] ?? "saved by Ghost-Prime"} · ${esc(date(s.updated ?? s.created))}</p></div>
      <span class="actions">
        <a class="gp-btn gp-btn-primary sm" href="ghost://skills/run?id=${encodeURIComponent(s.id)}&t=${TOKEN}">Run</a>
        <a class="gp-btn gp-btn-glass sm" href="ghost://skills/share?id=${encodeURIComponent(s.id)}&t=${TOKEN}" title="Copy a code anyone can import">Share</a>
        <a class="gp-btn gp-btn-glass sm" href="ghost://skills/export?id=${encodeURIComponent(s.id)}&t=${TOKEN}" title="Save as a .ghostskill file">Save file</a>
        <a class="gp-btn gp-btn-ghost sm" href="ghost://skills?confirm=${encodeURIComponent(s.id)}">Delete</a>
      </span></summary>
      ${s.description && s.description !== s.name ? `<p class="desc">${esc(s.description)}</p>` : ""}
      ${s.params?.length ? `<p class="desc">Asks for: ${s.params.map((p) => `<b>${esc(p.question)}</b>${p.example ? ` (last time: ${esc(p.example)})` : ""}`).join(" · ")}</p>` : ""}
      ${s.source === "shared" ? '<p class="desc">Shared by someone else.</p>' : ""}
      <ol>${steps(s)}</ol></details>`;
  return page({ title: "Skills", theme: store.theme, style: SKILL_STYLE, body: `
    <h1>Skills<span>.</span></h1>
    <p class="lede">Tasks Ghost-Prime knows how to do. Teach one by showing it once, or tell Ghost-Prime “save that as a skill” after it does something. Run one here, from the command palette (Ctrl+K), or just ask for it by name.</p>
    ${notes[notice] ? `<div class="card" style="padding:12px 16px">${esc(notes[notice])}</div>` : ""}
    ${notice?.startsWith("error:") ? `<div class="confirm" role="alert"><p>${esc(notice.slice(6))}</p></div>` : ""}
    ${preview ? `<div class="card danger-zone"><h2>Add this shared skill?</h2>
      <p>Skills are instructions Ghost-Prime follows. Read the steps before adding one from someone else: it still asks before anything irreversible, but only add skills you'd be happy to run.</p>
      <p><b>${esc(preview.name)}</b>${preview.description ? ` · ${esc(preview.description)}` : ""}</p>
      ${preview.params.length ? `<p>Asks for: ${preview.params.map((p) => esc(p.question)).join(" · ")}</p>` : ""}
      <ol style="margin:0 0 14px;padding:10px 14px 10px 34px;border-radius:12px;background:var(--gp-glass-1);font-size:12.5px;line-height:1.6">${preview.steps.map((l) => `<li>${esc(l)}</li>`).join("")}</ol>
      <form method="post" action="ghost://skills/import-confirm" class="btns"><input type="hidden" name="t" value="${TOKEN}"><input type="hidden" name="code" value="${esc(preview.code)}">
        <button class="gp-btn gp-btn-primary sm" type="submit">Add skill</button><a class="gp-btn gp-btn-glass sm" href="ghost://skills">Cancel</a></form></div>` : ""}
    ${doomed ? `<div class="confirm" role="alert"><p>Delete the skill <b>${esc(doomed.name)}</b>? This can't be undone.</p>
      <a class="gp-btn gp-btn-glass sm" href="ghost://skills">Cancel</a><a class="gp-btn gp-btn-primary sm" href="ghost://skills/delete?id=${encodeURIComponent(doomed.id)}&t=${TOKEN}">Delete</a></div>` : ""}
    <div class="card danger-zone">
      <h2>Your skills</h2>
      <p>Ghost-Prime follows the steps with its usual tools, so it copes when a page has changed, uses what you ask for instead of what was typed last time, and still asks before anything irreversible.</p>
      <div class="btns" style="margin-bottom:${list.length ? 10 : 0}px"><a class="gp-btn gp-btn-primary sm" href="ghost://skills/record?t=${TOKEN}">Teach a new skill</a></div>
      ${list.map(row).join("")}
      ${list.length ? "" : '<p style="margin:12px 0 0">No skills yet.</p>'}
    </div>
    <div class="card danger-zone">
      <h2>Import a skill</h2>
      <p>Paste a skill code someone shared with you (it starts with <code class="gp-code">ghostprime-skill:v1:</code>), or open a .ghostskill file. You'll see its steps before it's added.</p>
      <form method="post" action="ghost://skills/import" class="bar" style="margin:0">
        <input type="hidden" name="t" value="${TOKEN}">
        <label class="search"><input name="code" placeholder="ghostprime-skill:v1:…" autocomplete="off" required></label>
        <button class="gp-btn gp-btn-primary sm" type="submit">Preview</button>
        <a class="gp-btn gp-btn-glass sm" href="ghost://skills/import-file?t=${TOKEN}">Open a file…</a>
      </form>
    </div>
    <div class="card danger-zone">
      <h2>Site notes · SITES.md</h2>
      <p>How individual sites work, learned while doing tasks: where things live, quirks, what to avoid. Ghost-Prime gets a site's notes the first time a task reaches that site. One “## site” heading per site; edit anything.</p>
      <form method="post" action="ghost://skills/save-sites">
        <input type="hidden" name="t" value="${TOKEN}">
        <textarea name="content" spellcheck="false" style="width:100%;min-height:280px;box-sizing:border-box;padding:14px;border:0;border-radius:12px;resize:vertical;
          font:400 12.5px/1.6 var(--gp-mono);color:var(--gp-text-1);background:var(--gp-glass-1);box-shadow:inset 0 0 0 1px var(--gp-line-2);outline:0">${esc(siteNotes.read())}</textarea>
        <div class="btns" style="margin-top:10px"><button class="gp-btn gp-btn-primary sm" type="submit">Save site notes</button></div>
      </form>
      <p style="margin:10px 0 0">Files: <code class="gp-code">${esc(siteNotes.file)}</code>, <code class="gp-code">${esc(skills.file)}</code></p>
    </div>` });
}

// ghost://messages: what the island shows from Discord, Gmail and Instagram, and how.
function messagesPage(store, messages, notice) {
  const p = messages.prefs;
  const box = (name, on, label, hint = "") => `<label class="msg-opt"><input type="checkbox" name="${name}"${on ? " checked" : ""}><span><b>${label}</b>${hint ? `<small>${hint}</small>` : ""}</span></label>`;
  const sel = (name, value, opts) => `<select name="${esc(name)}" class="msg-sel">${opts.map(([v, l]) => `<option value="${v}"${v === value ? " selected" : ""}>${l}</option>`).join("")}</select>`;
  const apps = Object.entries(APPS).map(([id, a]) => `<div class="row" style="align-items:center">
      <label class="msg-opt" style="flex:1"><input type="checkbox" name="app:${id}"${p.apps[id] !== false ? " checked" : ""}><span><b>${a.label}</b><small>${id === "instagram" ? "Direct messages; the tab's unread count when it doesn't notify" : id === "gmail" ? "New email: sender, subject and the first line" : "DMs, group chats and server channels"}</small></span></label>
      <a class="gp-btn gp-btn-glass sm" href="ghost://messages/connect?app=${id}&t=${TOKEN}" title="Allow its notifications and keep it open as a web panel">Connect</a></div>`).join("");
  const servers = messages.servers();
  const recent = messages.list().slice(0, 6);
  return page({ title: "Messages", theme: store.theme, style: `
    .msg-opt { display: flex; gap: 10px; align-items: flex-start; padding: 8px 0; cursor: pointer; }
    .msg-opt input { margin-top: 3px; accent-color: var(--gp-accent); }
    .msg-opt b { display: block; font-weight: 600; font-size: 13.5px; } .msg-opt small { display: block; font-size: 12px; color: var(--gp-text-3); margin-top: 2px; }
    .msg-sel { height: 32px; padding: 0 10px; border-radius: 9px; border: 0; color: var(--gp-text-1); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: inherit; }
    .msg-field { width: 100%; box-sizing: border-box; height: 34px; padding: 0 12px; border-radius: 10px; border: 0; color: var(--gp-text-1); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: inherit; outline: 0; }
    .msg-grid { display: grid; grid-template-columns: 1fr auto; gap: 8px 14px; align-items: center; }`, body: `
    <h1>Messages<span>.</span></h1>
    <p class="lede">New messages from the Discord, Gmail and Instagram you keep open in a tab or web panel show in the media island, where you can read and reply without leaving what you're doing, or ask Ghost-Prime to reply. Nothing reads your accounts directly: the island catches the sites' own notifications. Messages stay in memory until you close the browser.</p>
    ${notice === "saved" ? '<div class="card" style="padding:12px 16px">Saved.</div>' : notice === "connected" ? '<div class="card" style="padding:12px 16px">Connected: it\'s open as a web panel. Sign in there if you need to, and keep it in the panel strip.</div>' : ""}
    <form method="post" action="ghost://messages/save"><input type="hidden" name="t" value="${TOKEN}">
    <div class="card danger-zone"><h2>The island</h2>
      ${box("enabled", p.enabled, "Show messages in the island")}
      ${box("pop", p.pop, "Pop the island open for a new message", "It shows who and what for a few seconds, then goes back to what was there.")}
      ${box("dnd", p.dnd, "Do not disturb", "Collect messages quietly: no pop, no Windows notification. Keywords below still get through.")}
      ${box("windows", p.windows, "Also show a Windows notification")}
      <p style="margin:10px 0 6px">Always show, even when muted (comma-separated: names, words)</p>
      <input class="msg-field" name="keywords" value="${esc(p.keywords.join(", "))}" placeholder="e.g. Mum, urgent, deploy">
    </div>
    <div class="card danger-zone"><h2>Apps</h2><p>Connect opens the app as a web panel (so it stays loaded) and allows its notifications.</p>${apps}</div>
    <div class="card danger-zone"><h2>Discord</h2>
      <div class="msg-grid">
        <span>Your Discord name, for “only when I'm mentioned”</span><input class="msg-field" style="width:220px" name="myName" value="${esc(p.discord.myName)}" placeholder="your username">
        <span>Direct messages and group chats</span>${sel("dms", p.discord.dms, [["all", "Show"], ["muted", "Mute"]])}
      </div>
      <h2 style="font-size:13px;margin:16px 0 6px">Servers</h2>
      ${servers.length ? `<div class="msg-grid">${servers.map((v) => `<span>${esc(v.name)}</span>${sel(`server:${v.name}`, v.rule, [["all", "All messages"], ["mentions", "Only when I'm mentioned"], ["muted", "Muted"]])}`).join("")}</div>`
        : "<p>Servers show up here after their first message reaches the island.</p>"}
    </div>
    <div class="card danger-zone"><h2>Gmail</h2>
      <p>Leave out email from these senders (names or parts of addresses, comma-separated)</p>
      <input class="msg-field" name="gmailMuted" value="${esc(p.gmail.muted.join(", "))}" placeholder="e.g. newsletter, noreply@">
    </div>
    <div class="btns" style="margin:0 0 18px"><button class="gp-btn gp-btn-primary sm" type="submit">Save</button></div>
    </form>
    ${recent.length ? `<div class="card"><p class="day">Recent</p>${recent.map((m) => `<div class="row"><time>${fmtTime(m.at)}</time>
      <div class="main"><b style="font-weight:600">${esc(m.sender)}</b><small>${esc(m.label)}${m.server ? ` · ${esc(m.channel)} · ${esc(m.server)}` : ""} · ${esc((m.subject || m.body).slice(0, 90))}</small></div></div>`).join("")}</div>` : ""}` });
}

// ghost://notes: highlights and notes from every page, by site.
function notesPage(store, highlights, q) {
  const items = highlights.search(q);
  const bySite = new Map();
  for (const h of items) { const k = hostOf(h.page) || h.page; if (!bySite.has(k)) bySite.set(k, []); bySite.get(k).push(h); }
  const COLOR = { yellow: "#ffe066", green: "#8ce99a", pink: "#ffa8c5", blue: "#a5d8ff" };
  // A link that scrolls to the highlight (text fragment).
  const jump = (h) => `${h.page}#:~:text=${encodeURIComponent(h.text.slice(0, 80))}`;
  const cards = [...bySite].map(([site, list]) => `<div class="card"><p class="day">${esc(site)}</p>${list.map((h) => `<div class="row" style="align-items:flex-start">
      <span style="flex:none;width:4px;align-self:stretch;border-radius:4px;background:${COLOR[h.color] ?? COLOR.yellow}"></span>
      <div class="main"><a href="${esc(jump(h))}" style="white-space:normal">“${esc(h.text.slice(0, 400))}”</a>
        ${h.note ? `<small style="white-space:normal;color:var(--gp-text-1)">${esc(h.note)}</small>` : ""}
        <small>${esc(h.title || h.page)} · ${esc(fmtDay(h.at))}</small></div>
      <a class="gp-ibtn sm del" title="Delete" aria-label="Delete" href="ghost://notes/delete?id=${h.id}&q=${encodeURIComponent(q)}&t=${TOKEN}">${ICON.x}</a></div>`).join("")}</div>`).join("");
  return page({ title: "Notes", theme: store.theme, body: `
    <h1>Notes<span>.</span></h1><p class="lede">Text you highlighted on web pages, and your notes. Select text on any page to highlight it or add a note; it shows again when you come back.</p>
    <form class="bar" action="ghost://notes"><label class="search">${ICON.search}<input name="q" value="${esc(q)}" placeholder="Search highlights and notes" autofocus></label></form>
    ${cards || `<div class="card">${q ? emptyState("Nothing matches that search.") : emptyState("No highlights yet.", "Select text on any page and pick a colour, or Note.")}</div>`}` });
}

// ghost://archive: tabs closed by "clean up my tabs", by task, with their summaries.
function archivePage(store, archive, q) {
  const items = q ? archive.search(q) : archive.items;
  const groups = new Map();
  for (const i of items) { const k = i.batch; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
  const cards = [...groups].map(([batch, list]) => `<div class="card"><p class="day" style="display:flex;align-items:center;gap:10px">${esc(list[0].group || "Archived tabs")} · ${esc(fmtDay(list[0].at))}
      <a class="gp-btn gp-btn-glass sm" style="margin-left:auto" href="ghost://archive/restore-group?batch=${batch}&t=${TOKEN}">Reopen all</a></p>${list.map((i) => `<div class="row" style="align-items:flex-start">${favTile(i.url)}
      <div class="main"><a href="${esc(i.url)}">${esc(i.title || i.url)}</a><small style="white-space:normal">${esc(i.summary)}</small><small>${esc(hostOf(i.url))}</small></div>
      <a class="gp-btn gp-btn-glass sm" href="ghost://archive/restore?id=${i.id}&t=${TOKEN}">Reopen</a>
      <a class="gp-ibtn sm del" title="Forget" aria-label="Forget" href="ghost://archive/delete?id=${i.id}&t=${TOKEN}">${ICON.x}</a></div>`).join("")}</div>`).join("");
  return page({ title: "Archive", theme: store.theme, body: `
    <h1>Archive<span>.</span></h1><p class="lede">Tabs Ghost-Prime closed when you asked it to clean up, each with a note on what it was. Reopen them here, or just ask ("bring back my Lisbon tabs").</p>
    <form class="bar" action="ghost://archive"><label class="search">${ICON.search}<input name="q" value="${esc(q)}" placeholder="Search archived tabs" autofocus></label></form>
    ${cards || `<div class="card">${q ? emptyState("Nothing matches that search.") : emptyState("Nothing archived.", "Ask Ghost-Prime to clean up your tabs, or use Ctrl+K → Clean up my tabs.")}</div>`}` });
}

const EXT_STYLE = `
  .ext { display: flex; gap: 14px; align-items: flex-start; padding: 14px; border-radius: 14px; }
  .ext + .ext { box-shadow: inset 0 1px 0 var(--gp-line-2); border-radius: 0; }
  .ext img, .ext .ph { flex: none; width: 40px; height: 40px; border-radius: 10px; object-fit: contain; }
  .ext .ph { display: grid; place-items: center; background: var(--gp-accent-tint); color: var(--gp-accent-ink); font: 700 16px/1 var(--gp-ui); box-shadow: inset 0 0 0 1px var(--gp-line-accent); }
  .ext.off img, .ext.off .ph { filter: grayscale(1); opacity: .55; }
  .ext .main b { font-size: 14px; font-weight: 600; }
  .ext .main b small { margin-left: 6px; font: 400 11px/1 var(--gp-mono); color: var(--gp-text-3); }
  .ext .main p { margin: 2px 0 0; font-size: 12.5px; color: var(--gp-text-2); }
  .ext .main .err { color: var(--gp-danger); }
  .ext .main .id { font: 400 11px/1.4 var(--gp-mono); color: var(--gp-text-3); word-break: break-all; }
  .ext .actions { flex-wrap: wrap; justify-content: flex-end; max-width: 300px; }
  .fx-ext-new { animation: fx-ext-in .7s cubic-bezier(.2,.9,.25,1.25) both; }
  @keyframes fx-ext-in { 0% { opacity: 0; transform: translateY(10px) scale(.96); filter: blur(4px); } 60% { opacity: 1; filter: none; } 100% { transform: none; } }
  .gp-rm .fx-ext-new { animation: none; }
  @media (prefers-reduced-motion: reduce) { .fx-ext-new { animation: none; } }`;

function extensionsPage(store, ext, n) {
  const items = ext.list();
  const err = n?.startsWith("error:") ? n.slice(6) : null;
  const added = n?.startsWith("added:") ? n.slice(6) : null;
  const notes = { removed: "Extension removed.", reloaded: "Reloaded." };
  const label = { unpacked: "Loaded unpacked", file: "From a file", store: "Chrome Web Store" };
  const rows = items.map((e) => {
    const a = (act, text, cls = "gp-btn-glass") => `<a class="gp-btn ${cls} sm" href="ghost://extensions/${act}?id=${encodeURIComponent(e.id)}&t=${TOKEN}">${text}</a>`;
    const img = e.icon ? `<img src="ghost://extensions/icon?id=${encodeURIComponent(e.id)}&t=${TOKEN}" alt="">` : `<span class="ph">${esc((e.name[0] || "?").toUpperCase())}</span>`;
    const problem = e.missing ? "Its folder is gone. Remove it, or put the folder back and reload." : e.error;
    return `<div class="ext${e.enabled ? "" : " off"}${added === e.id ? " fx-ext-new" : ""}">${img}
      <div class="main"><b>${esc(e.name)}<small>${esc(e.version)}</small></b>
        ${e.description ? `<p>${esc(e.description)}</p>` : ""}
        <p class="id">${esc(label[e.source] ?? "")} · ${esc(e.id)}${e.mv === 2 ? " · Manifest V2" : ""}</p>
        ${problem ? `<p class="err">${esc(problem)}</p>` : ""}</div>
      <div class="actions">
        ${e.enabled && e.loaded && e.popup ? a("popup", "Open") : ""}
        ${e.enabled && e.loaded && e.options ? a("options", "Options") : ""}
        ${a("reload", "Reload")}
        ${a("toggle", e.enabled ? "Turn off" : "Turn on")}
        ${a("remove", "Remove", "gp-btn-ghost")}
      </div></div>`;
  }).join("");
  return page({ title: "Extensions", theme: store.theme, style: EXT_STYLE, body: `
    <h1>Extensions<span>.</span></h1>
    <p class="lede">Chrome extensions, running in your tabs. Ghost-Prime runs on Electron, which supports most of what content-script extensions need (ad and tracker tools, dark readers, translators, writing helpers), but not every Chrome API, so some extensions only partly work.</p>
    ${err ? `<div class="confirm" role="alert"><p>${esc(err)}</p></div>` : ""}
    ${added ? `<div class="card fx-ext-new" style="padding:12px 16px">Added <b>${esc(items.find((e) => e.id === added)?.name ?? "the extension")}</b>. Reload open tabs to use it there.</div>` : ""}
    ${notes[n] ? `<div class="card" style="padding:12px 16px">${esc(notes[n])}</div>` : ""}
    <form method="post" action="ghost://extensions/store" class="bar">
      <input type="hidden" name="t" value="${TOKEN}">
      <label class="search">${ICON.search}<input name="id" placeholder="Paste a Chrome Web Store link or extension id" spellcheck="false" required></label>
      <button class="gp-btn gp-btn-primary sm" type="submit">Add from Web Store</button>
    </form>
    <div class="bar">
      <a class="gp-btn gp-btn-glass sm" href="ghost://extensions/add-unpacked?t=${TOKEN}">Load unpacked…</a>
      <a class="gp-btn gp-btn-glass sm" href="ghost://extensions/add-file?t=${TOKEN}">Install .crx or .zip…</a>
      <a class="gp-btn gp-btn-ghost sm" href="https://chromewebstore.google.com/">Browse the Chrome Web Store</a>
    </div>
    <div class="card">${rows || emptyState("No extensions yet.", "Find one on the Chrome Web Store, then right-click its page → Add this extension to Ghost-Prime, or paste its link above.")}</div>
    <div class="card danger-zone">
      <h2>How it works</h2>
      <p>Extensions are loaded into the same session as your tabs, so they see the sites you visit, like in Chrome. Only add ones you trust. Extensions from the Web Store or a file are unpacked into <code class="gp-code">${esc(ext.dir)}</code>; a folder you load unpacked stays where it is, so after editing it press <b>Reload</b>. The toolbar's puzzle button opens each extension's popup.</p>
    </div>` });
}

const PROFILE_HEX = { sage: "#86c5a4", crimson: "#ff3b5c", cyan: "#22c3ee", mint: "#2bd6a0", amber: "#f5a524", violet: "#9b6bff", rose: "#ff5fa8" };
const PROFILE_STYLE = `
  .pf { display: flex; align-items: center; gap: 14px; padding: 12px 14px; }
  .pf + .pf { box-shadow: inset 0 1px 0 var(--gp-line-2); }
  .pf .av { flex: none; width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; font: 700 17px var(--gp-ui); color: #fff;
    background: radial-gradient(circle at 35% 30%, color-mix(in srgb, var(--c) 70%, #fff), var(--c) 70%); box-shadow: 0 2px 14px color-mix(in srgb, var(--c) 45%, transparent); }
  .pf .main b { font-size: 14px; }
  .pf .main small { color: var(--gp-text-3); }
  .pf form { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
  .pf input[name=name], .add input[name=name] { height: 30px; width: 150px; padding: 0 10px; border: 0; border-radius: 9px; outline: 0; color: var(--gp-text-1); font: 400 13px var(--gp-ui);
    background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  .swatches { display: inline-flex; gap: 4px; }
  .swatches label { width: 18px; height: 18px; border-radius: 50%; background: var(--c); cursor: pointer; box-shadow: inset 0 0 0 2px rgba(0,0,0,.2); }
  .swatches input { display: none; }
  .swatches input:checked + label { box-shadow: 0 0 0 2px var(--gp-text-1); }
  .add { padding: 16px 18px; }
  .add form { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }`;

function profilesPage(store, ctx, q) {
  const { list, current, colors } = ctx;
  const n = q.get("n");
  const swatches = (name, checked) => `<span class="swatches">${colors.map((c) => `<input type="radio" id="${name}-${c}" name="color" value="${c}"${c === checked ? " checked" : ""}><label for="${name}-${c}" style="--c:${PROFILE_HEX[c]}" title="${c}"></label>`).join("")}</span>`;
  const confirm = q.get("confirm");
  const rows = list().map((p) => {
    const here = p.id === current();
    return `<div class="pf"><span class="av" style="--c:${PROFILE_HEX[p.color]}">${esc((p.name[0] || "P").toUpperCase())}</span>
      <div class="main"><b>${esc(p.name)}</b><small>${here ? "This window" : p.id === "default" ? "The first profile" : "Its own logins, history and settings"}</small></div>
      <form method="post" action="ghost://profiles/update">
        <input type="hidden" name="t" value="${TOKEN}"><input type="hidden" name="id" value="${esc(p.id)}">
        <input name="name" value="${esc(p.name)}" maxlength="30" aria-label="Name">${swatches(`c-${p.id}`, p.color)}
        <button class="gp-btn gp-btn-glass sm" type="submit">Save</button>
        ${here ? "" : `<a class="gp-btn gp-btn-primary sm" href="ghost://profiles/open?id=${encodeURIComponent(p.id)}&t=${TOKEN}">Open</a>`}
        ${here || p.id === "default" ? "" : `<a class="gp-btn gp-btn-ghost sm" href="ghost://profiles?confirm=${encodeURIComponent(p.id)}">Delete</a>`}
      </form></div>`;
  }).join("");
  const doomed = confirm && list().find((p) => p.id === confirm);
  const notes = { added: "Profile added. It opens in its own window.", saved: "Saved.", deleted: "Profile deleted." };
  return page({ title: "Profiles", theme: store.theme, style: PROFILE_STYLE, body: `
    <h1>Profiles<span>.</span></h1>
    <p class="lede">Each profile has its own logins and cookies, history, bookmarks, saved passwords, extensions, tabs, wallpaper and web panels, so you can stay signed into a school and a personal Google account at once. Each opens in its own window. Ghost-Prime itself (its AI account, memory and chats) is shared by all of them.</p>
    ${notes[n] ? `<div class="card" style="padding:12px 16px">${esc(notes[n])}</div>` : ""}
    ${doomed ? `<div class="confirm"><p>Delete <b>${esc(doomed.name)}</b> and everything in it (logins, history, passwords, extensions)? This can't be undone. Close its window first.</p>
      <a class="gp-btn gp-btn-glass sm" href="ghost://profiles">Cancel</a><a class="gp-btn gp-btn-primary sm" href="ghost://profiles/remove?id=${encodeURIComponent(doomed.id)}&t=${TOKEN}">Delete</a></div>` : ""}
    <div class="card">${rows}</div>
    <div class="card add danger-zone"${q.has("add") ? ' id="add"' : ""}>
      <h2>Add a profile</h2>
      <form method="post" action="ghost://profiles/add">
        <input type="hidden" name="t" value="${TOKEN}">
        <input name="name" placeholder="School, Work, Family…" maxlength="30" required${q.has("add") ? " autofocus" : ""} aria-label="Name">
        ${swatches("new", null)}
        <button class="gp-btn gp-btn-primary sm" type="submit">Add and open</button>
      </form>
    </div>` });
}

const VAULT_STYLE = `
  .note { padding: 12px 16px; }
  .pw { flex: none; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 400 12px/1 var(--gp-mono); color: var(--gp-text-2); user-select: all; }
  .vform { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .vform label { display: flex; flex-direction: column; gap: 6px; font: 500 12px var(--gp-ui); color: var(--gp-text-2); }
  .vform .wide { grid-column: 1 / -1; }
  .vform input, .vform textarea { height: 38px; box-sizing: border-box; padding: 0 12px; border: 0; border-radius: 10px; outline: 0; color: var(--gp-text-1);
    font: 400 13.5px var(--gp-ui); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  .vform textarea { height: 64px; padding: 10px 12px; resize: vertical; }
  .vform input:focus, .vform textarea:focus { box-shadow: inset 0 0 0 1px var(--gp-line-accent), 0 0 0 3px var(--gp-accent-tint); }
`;

function vaultPage(store, vault, { q = "", n, confirm, reveal, edit, add }) {
  const keep = q ? `&q=${encodeURIComponent(q)}` : "";
  const items = vault.list(q);
  const storage = vault.storage() === "keychain" ? "encrypted with your system keychain"
    : "stored in the app's data folder without encryption, because no system keychain is available";
  const [kind, detail = ""] = (n ?? "").split(/:(.*)/s);
  const notes = { saved: "Password saved.", deleted: "Password deleted.", "deleted-all": "All saved passwords were deleted.", copied: "Password copied to the clipboard.",
    unnever: "Ghost-Prime will offer to save passwords on that site again.", exported: `Exported to ${detail}. Anyone who can open that file can read the passwords in it.` };
  if (kind === "imported") {
    const [added, updated, skipped] = detail.split(",").map(Number);
    notes.imported = `Imported ${added} password${added === 1 ? "" : "s"}${updated ? `, updated ${updated}` : ""}${skipped ? `, skipped ${skipped} (already saved, or missing a site or password)` : ""}.`;
  }
  const notice = kind === "error" ? `<div class="confirm" role="alert"><p>${esc(detail)}</p></div>`
    : notes[kind] ? `<div class="card note">${esc(notes[kind])}</div>` : "";

  const target = confirm && confirm !== "all" && confirm !== "export" ? vault.get(confirm) : null;
  const ask = (text, href, label) => `<div class="confirm" role="alert"><p>${text}</p>
    <a class="gp-btn gp-btn-glass sm" href="ghost://vault${keep.replace("&", "?")}">Cancel</a><a class="gp-btn gp-btn-primary sm" href="${href}">${label}</a></div>`;
  const confirmBox = confirm === "export" ? ask(`Export ${vault.size} password${vault.size === 1 ? "" : "s"}? The file is plain text in Google Password Manager's format: anyone who can open it can read every password.`, `ghost://vault/export?t=${TOKEN}`, "Export")
    : confirm === "all" ? ask(`Delete all ${vault.size} saved passwords? This can't be undone.`, `ghost://vault/delete-all?t=${TOKEN}`, "Delete all")
    : target ? ask(`Delete the password for <b>${esc(target.username || "(no username)")}</b> on ${esc(target.name)}?`, `ghost://vault/delete?id=${target.id}${keep}&t=${TOKEN}`, "Delete") : "";

  const editing = edit ? vault.get(edit) : null;
  const formCard = vault.locked || !(editing || add) ? "" : `<div class="card danger-zone">
    <h2>${editing ? "Edit password" : "Add a password"}</h2><p>${editing ? `Saved ${esc(fmtDay(editing.created))}, last changed ${esc(fmtDay(editing.updated))}.` : "Ghost-Prime fills it in when you click a sign-in field on that site."}</p>
    <form method="post" action="ghost://vault/save" class="vform">
      <input type="hidden" name="t" value="${TOKEN}">${editing ? `<input type="hidden" name="id" value="${esc(editing.id)}">` : ""}
      <label class="wide">Site<input name="url" value="${esc(editing?.url ?? "")}" placeholder="https://example.com" required spellcheck="false" autocomplete="off" ${editing ? "" : "autofocus"}></label>
      <label>Username<input name="username" value="${esc(editing?.username ?? "")}" spellcheck="false" autocomplete="off"></label>
      <label>Password<input name="password" value="${esc(editing?.password ?? "")}" required spellcheck="false" autocomplete="off"></label>
      <label class="wide">Note<textarea name="note" spellcheck="false">${esc(editing?.note ?? "")}</textarea></label>
      <div class="btns wide"><button class="gp-btn gp-btn-primary sm" type="submit">Save</button><a class="gp-btn gp-btn-glass sm" href="ghost://vault${keep.replace("&", "?")}">Cancel</a></div>
    </form></div>`;

  const rows = items.map((e) => {
    const shown = e.id === reveal;
    return `<div class="row">${favTile(e.url)}
      <div class="main"><a href="${esc(/^https?:/.test(e.url) ? e.url : "#")}">${esc(e.name)}</a><small>${esc(e.username || "(no username)")}</small></div>
      <span class="pw" title="${shown ? "Password" : "Hidden"}">${shown ? esc(e.password) : "••••••••"}</span>
      <div class="actions">
        <a class="gp-btn gp-btn-glass sm" href="${shown ? `ghost://vault${keep.replace("&", "?")}` : `ghost://vault/reveal?id=${e.id}${keep}&t=${TOKEN}`}">${shown ? "Hide" : "Show"}</a>
        <a class="gp-btn gp-btn-glass sm" href="ghost://vault/copy?id=${e.id}${keep}&t=${TOKEN}">Copy</a>
        <a class="gp-btn gp-btn-glass sm" href="ghost://vault/edit?id=${e.id}${keep}&t=${TOKEN}">Edit</a>
        <a class="gp-ibtn sm" title="Delete" aria-label="Delete" href="ghost://vault?confirm=${e.id}${keep}">${ICON.x}</a>
      </div></div>`;
  }).join("");

  const never = vault.data.never.map((o) => `<div class="row">${favTile(o)}<div class="main"><small>${esc(o.replace(/^https?:\/\//, ""))}</small></div>
    <a class="gp-btn gp-btn-glass sm" href="ghost://vault/unnever?origin=${encodeURIComponent(o)}&t=${TOKEN}">Remove</a></div>`).join("");

  return page({ title: "Vault", theme: store.theme, style: VAULT_STYLE, body: `
    <h1>Vault<span>.</span></h1>
    <p class="lede">${vault.size} password${vault.size === 1 ? "" : "s"} saved on this device, ${storage}. After you sign in to a site, Ghost-Prime offers to save the password, and fills it in when you click the sign-in field.</p>
    ${vault.locked ? `<div class="confirm" role="alert"><p>The Vault couldn't be unlocked: it was encrypted with a system keychain that isn't available right now. Nothing will be changed until it can be unlocked. File: <code class="gp-code">${esc(vault.file)}</code></p></div>` : ""}
    ${notice}${confirmBox}${formCard}
    <div class="bar">
      <form action="ghost://vault" class="search">${ICON.search}<input name="q" value="${esc(q)}" placeholder="Search passwords" ${editing || add ? "" : "autofocus"}></form>
      ${vault.locked ? "" : `<a class="gp-btn gp-btn-primary sm" href="ghost://vault?add=1">Add</a>
      <a class="gp-btn gp-btn-glass sm" href="ghost://vault/import?t=${TOKEN}">Import</a>
      ${vault.size ? '<a class="gp-btn gp-btn-glass sm" href="ghost://vault?confirm=export">Export</a>' : ""}`}
    </div>
    <div class="card">${rows || (q ? emptyState("Nothing matches that search.") : emptyState("No saved passwords yet. Your secrets are safe with me.", "Sign in to a site, or import them from Google Password Manager."))}</div>
    ${never ? `<div class="card"><p class="day">Never saved</p>${never}</div>` : ""}
    <div class="card danger-zone">
      <h2>Import and export</h2>
      <p>The Vault uses Google Password Manager's CSV format (<code class="gp-code">name,url,username,password,note</code>). To move your Google passwords here, open <a href="https://passwords.google.com/options" style="color:var(--gp-accent-ink)">passwords.google.com</a> → Settings → <b>Export passwords</b>, then choose <b>Import</b> above. A file exported from here imports back into Google Password Manager the same way (Settings → <b>Import passwords</b>). Exports from Chrome, Firefox, Bitwarden and 1Password import too.</p>
      ${vault.size && !vault.locked ? `<div class="btns"><a class="gp-btn gp-btn-glass sm" href="ghost://vault?confirm=all">Delete all passwords</a></div>` : ""}
    </div>` });
}

const html = (s) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8" } });
const back = (to) => new Response(null, { status: 302, headers: { location: to } });
// For modules that draw their own ghost:// pages in the same look (electron/boosts.js, mini-apps.js).
export const internalKit = { page: (o) => page(o), esc, html, back, emptyState, ICON, token: TOKEN };

/**
 * Serves ghost:// on a session.
 * ctx: { store, downloads, uiDir, clearData(what) }
 */
export function serveInternalPages(ses, ctx) {
  ses.protocol.handle("ghost", (req) => {
    let host = "";
    try { host = new URL(req.url).host; } catch {}
    return requestHost.run(host, () => serve(req));
  });
  async function serve(req) {
    const url = new URL(req.url);
    const [, action = ""] = url.pathname.split("/");
    const q = url.searchParams.get("q") ?? "";
    const { store, downloads } = ctx;
    pageAccent = store.accent ?? "crimson";
    pageAccentVars = store.accentVars ?? null;
    pageGrad = store.gradient ?? null;
    pageMotion = !!store.reduceMotion;
    pageHost = url.host;
    // ghost://hub is another name for ghost://settings (one origin, so its switches can fetch).
    if (url.host === "hub") return back(`ghost://settings${url.search}`);
    const form = req.method === "POST" ? new URLSearchParams(await req.text()) : null;
    const token = form ? form.get("t") : url.searchParams.get("t");
    // The new-tab page's data routes check their own key (electron/newtab-data.js).
    if (url.host === "newtab") return ctx.newtab ? ctx.newtab.handle(url) : new Response("Not found", { status: 404 });
    // ghost://research/<id> is a report, not an action; its actions check the token themselves (electron/research.js).
    // ghost://meetings/m-… is a meeting's notes, a page to read; its actions carry the token (electron/meetings.js).
    const meetingView = url.host === "meetings" && /^m-[a-z0-9-]+$/.test(action) && !form;
    const runView = url.host === "runs" && /^r-[a-z0-9-]+$/.test(action) && !form; // ghost://runs/<id>, a run's timeline (electron/rewind.js)
    const studioAsset = url.host === "studio" && ["ui", "vs", "xterm"].includes(action) && !form; // ghost://studio's own scripts and styles, read-only (electron/studio.js)
    const wardrobeModule = (url.host === "wardrobe" || url.host === "concepts" || url.host === "palace") && action === "m" && !form; // ghost://wardrobe/m/…, ghost://concepts/m/…, ghost://palace/m/…: read-only modules (electron/ghost-wardrobe.js, electron/knowledge.js)
    if (action && url.host !== "assets" && url.host !== "research" && url.host !== "duels" /* ghost://duels/<id>: checks its own token (electron/duels.js) */ && !meetingView && !runView && !wardrobeModule && !studioAsset && token !== TOKEN) return back(`ghost://${url.host}`);
    // Pages served by other modules (ghost://boosts, ghost://apps and the apps themselves).
    const extra = await ctx.extraPage?.(url, { action, form, q, req });
    if (extra) return extra;
    switch (url.host) {
      case "settings": // the Settings hub (electron/settings-hub.js)
        return handleHub({ action, url, ctx, kit: { page, html, back, token: TOKEN, theme: store.theme } });
      case "assets": {
        // The kit's stylesheets only.
        const m = /^\/([\w.-]+\.css)$/.exec(url.pathname);
        const file = m ? path.join(ctx.uiDir, m[1]) : "";
        if (!m || !fs.existsSync(file)) return new Response("Not found", { status: 404 });
        return new Response(fs.readFileSync(file), { headers: { "content-type": "text/css" } });
      }
      case "history":
        if (action === "delete") { store.deleteVisit(Number(url.searchParams.get("ts"))); return back(`ghost://history${q ? `?q=${encodeURIComponent(q)}` : ""}`); }
        if (action === "clear") { await ctx.clearData(url.searchParams.get("what")); return back("ghost://history"); }
        if (action === "ask" && q) { ctx.ask({ run: true, text: `Find a page in my history: ${q}. Use search_history with a few different phrasings, then tell me which page it was (with the link) and offer to open it.` }); return back(`ghost://history?q=${encodeURIComponent(q)}`); }
        return html(historyPage(store, q, url.searchParams.get("confirm"), ctx.historyIndex));
      case "bookmarks":
        if (action === "remove") { store.removeBookmark(url.searchParams.get("url")); return back(`ghost://bookmarks${q ? `?q=${encodeURIComponent(q)}` : ""}`); }
        return html(bookmarksPage(store, q));
      case "downloads": {
        const id = url.searchParams.get("id");
        if (["open", "show", "cancel", "pause", "resume", "remove"].includes(action)) { downloads[action](id); return back("ghost://downloads"); }
        if (action === "clear") { downloads.clear(); return back("ghost://downloads"); }
        return html(downloadsPage(store, downloads));
      }
      case "skills": {
        if (!ctx.skills) return new Response("Not found", { status: 404 });
        const id = url.searchParams.get("id");
        if (action === "run" && ctx.skills.find(id)) { ctx.runSkill(ctx.skills.find(id)); return back("ghost://skills?n=running"); }
        if (action === "delete" && id) { ctx.skills.remove(id); return back("ghost://skills?n=deleted"); }
        if (action === "record") { ctx.startRecording(); return back("ghost://skills?n=recording"); }
        if (action === "save-sites" && form) { ctx.siteNotes.write(form.get("content") ?? ""); return back("ghost://skills?n=saved"); }
        const skill = id ? ctx.skills.find(id) : null;
        if (action === "share" && skill) { ctx.copy(skillToCode(skill)); return back("ghost://skills?n=copied"); }
        if (action === "export" && skill) return back(`ghost://skills?n=${(await ctx.exportSkillFile(skill.name, skillToCode(skill))) ? "exported" : ""}`);
        const previewOf = (code) => { try { return html(skillsPage(store, ctx, null, null, { ...skillFromCode(code), code: String(code).trim() })); } catch (e) { return back(`ghost://skills?n=${encodeURIComponent(`error:${e.message}`)}`); } };
        if (action === "import" && form) return previewOf(form.get("code"));
        if (action === "import-file") { const text = await ctx.importSkillFile(); return text ? previewOf(text) : back("ghost://skills"); }
        if (action === "import-confirm" && form) {
          try { ctx.skills.save({ ...skillFromCode(form.get("code")), source: "shared" }); return back("ghost://skills?n=imported"); }
          catch (e) { return back(`ghost://skills?n=${encodeURIComponent(`error:${e.message}`)}`); }
        }
        return html(skillsPage(store, ctx, url.searchParams.get("n"), url.searchParams.get("confirm")));
      }
      case "messages": {
        const m = ctx.messages?.();
        if (!m) return new Response("Not found", { status: 404 });
        if (action === "connect") { m.connect(url.searchParams.get("app")); return back("ghost://messages?n=connected"); }
        if (action === "save" && form) {
          const list = (k) => String(form.get(k) ?? "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 50);
          const servers = {};
          for (const [k, v] of form) if (k.startsWith("server:") && ["all", "mentions", "muted"].includes(v)) servers[k.slice(7)] = v;
          m.setPrefs({
            enabled: form.has("enabled"), pop: form.has("pop"), windows: form.has("windows"), dnd: form.has("dnd"), keywords: list("keywords"),
            apps: Object.fromEntries(Object.keys(APPS).map((a) => [a, form.has(`app:${a}`)])),
            discord: { myName: String(form.get("myName") ?? "").trim().slice(0, 60), dms: form.get("dms") === "muted" ? "muted" : "all", servers },
            gmail: { muted: list("gmailMuted") },
          });
          return back("ghost://messages?n=saved");
        }
        return html(messagesPage(store, m, url.searchParams.get("n")));
      }
      case "notes": {
        const id = url.searchParams.get("id");
        if (action === "delete" && id) { ctx.highlights.remove(id); ctx.highlightsChanged?.(); return back(`ghost://notes${q ? `?q=${encodeURIComponent(q)}` : ""}`); }
        return html(notesPage(store, ctx.highlights, q));
      }
      case "performance": { // hot tabs and resource limits (electron/resource-limits.js)
        const p = ctx.performance?.();
        if (!p) return new Response("Not found", { status: 404 });
        return p({ action, url, form }, { html, back, page, token: TOKEN, theme: store.theme });
      }
      case "archive": {
        const id = url.searchParams.get("id"), batch = url.searchParams.get("batch");
        if (action === "restore" && id) { ctx.restoreArchived([id]); return back("ghost://archive"); }
        if (action === "restore-group" && batch) { ctx.restoreArchived(ctx.tabArchive.batch(batch).map((i) => i.id)); return back("ghost://archive"); }
        if (action === "delete" && id) { ctx.tabArchive.remove([id]); return back("ghost://archive"); }
        return html(archivePage(store, ctx.tabArchive, q));
      }
      case "memory": {
        if (action === "save" && form) { ctx.memory.write(form.get("content") ?? ""); return back("ghost://memory?n=saved"); }
        if (action === "key" && form) {
          try { await ctx.account.setKey(form.get("key")); ctx.setAuth("key"); ctx.onKeyChange?.(); return back("ghost://memory?n=key"); }
          catch (e) { return back(`ghost://memory?n=${encodeURIComponent(`error:${e.message}`)}`); }
        }
        if (action === "remove-key") { ctx.account.clearKey(); if (ctx.getAuth() === "key") ctx.setAuth(null); ctx.onKeyChange?.(); return back("ghost://memory?n=removed"); }
        if (action === "use-login") { ctx.setAuth("login"); return back("ghost://memory?n=login"); }
        if (action === "use-key" && ctx.account.hasKey()) { ctx.setAuth("key"); return back("ghost://memory?n=key"); }
        if (action === "use-token" && ctx.account.hasToken()) { ctx.setAuth("token"); return back("ghost://memory?n=token"); }
        if (action === "token" && form) {
          try { ctx.account.setToken(form.get("token")); ctx.setAuth("token"); ctx.onKeyChange?.(); return back("ghost://memory?n=token"); }
          catch (e) { return back(`ghost://memory?n=${encodeURIComponent(`error:${e.message}`)}`); }
        }
        if (action === "provider" && form && ctx.providers) {
          const id = form.get("id");
          try {
            await ctx.providers.connect(id, { key: form.get("key"), base: form.get("base"), model: form.get("model") });
            ctx.setAuth(id); ctx.onKeyChange?.();
            return back("ghost://memory?n=provider");
          } catch (e) { return back(`ghost://memory?n=${encodeURIComponent(`error:${e.message}`)}`); }
        }
        if (action === "use-provider" && ctx.providers?.connected(url.searchParams.get("id"))) { ctx.setAuth(url.searchParams.get("id")); return back("ghost://memory?n=provider"); }
        if (action === "remove-provider" && ctx.providers) {
          const id = url.searchParams.get("id");
          ctx.providers.remove(id);
          if (ctx.getAuth() === id) ctx.setAuth(null);
          ctx.onKeyChange?.();
          return back("ghost://memory?n=removed");
        }
        if (action === "fallback") { ctx.fallback?.set(url.searchParams.get("on") === "1"); return back("ghost://memory#usage"); }
        if (action === "clear-usage") { ctx.usage?.clear(); return back("ghost://memory"); }
        if (action === "remove-token") { ctx.account.clearToken(); if (ctx.getAuth() === "token") ctx.setAuth(null); ctx.onKeyChange?.(); return back("ghost://memory?n=removed"); }
        return html(memoryPage(store, ctx, url.searchParams.get("n")));
      }
      case "extensions": {
        const ext = ctx.extensions;
        if (!ext) return new Response("Not found", { status: 404 });
        const id = url.searchParams.get("id");
        const done = (n) => back(`ghost://extensions${n ? `?n=${encodeURIComponent(n)}` : ""}`);
        try {
          if (action === "icon") {
            const file = ext.list().find((e) => e.id === id)?.icon;
            if (!file) return new Response("Not found", { status: 404 });
            const type = { ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" }[path.extname(file).toLowerCase()] ?? "image/png";
            return new Response(fs.readFileSync(file), { headers: { "content-type": type } });
          }
          if (action === "store" && form) { const r = await ext.addFromStore(form.get("id")); ctx.onExtensionAdded?.(r); return done(`added:${r.id}`); }
          if (action === "add-unpacked") { const r = await ctx.pickExtension("folder"); if (r) ctx.onExtensionAdded?.(r); return done(r ? `added:${r.id}` : ""); }
          if (action === "add-file") { const r = await ctx.pickExtension("file"); if (r) ctx.onExtensionAdded?.(r); return done(r ? `added:${r.id}` : ""); }
          if (action === "toggle") { const e = ext.list().find((x) => x.id === id); if (e) await ext.setEnabled(id, !e.enabled); return done(); }
          if (action === "reload") { await ext.reload(id); return done("reloaded"); }
          if (action === "remove") { ext.remove(id); return done("removed"); }
          if (action === "popup") { ctx.openExtensionPage(id, "popup"); return done(); }
          if (action === "options") { ctx.openExtensionPage(id, "options"); return done(); }
        } catch (e) { return done(`error:${e.message}`); }
        return html(extensionsPage(store, ext, url.searchParams.get("n")));
      }
      case "profiles": {
        const pr = ctx.profiles;
        if (!pr) return new Response("Not found", { status: 404 });
        if (action === "open") { pr.open(url.searchParams.get("id")); return back("ghost://profiles"); }
        if (action === "add" && form) { const p = pr.add(form.get("name"), form.get("color")); pr.open(p.id); return back("ghost://profiles?n=added"); }
        if (action === "update" && form) { pr.update(form.get("id"), { name: form.get("name") ?? "", color: form.get("color") }); return back("ghost://profiles?n=saved"); }
        if (action === "remove") { pr.remove(url.searchParams.get("id")); return back("ghost://profiles?n=deleted"); }
        return html(profilesPage(store, pr, url.searchParams));
      }
      case "reader": // reader mode's article view (electron/reader.js); its key is in the address
        return ctx.reader ? ctx.reader.response(url, { theme: store.theme, accent: store.accent }) : new Response("Not found", { status: 404 });
      case "vault": {
        const v = ctx.vault;
        const id = url.searchParams.get("id");
        const keep = q ? `&q=${encodeURIComponent(q)}` : "";
        const done = (n) => back(`ghost://vault?n=${encodeURIComponent(n)}${keep}`);
        const changed = () => ctx.onVaultChange?.();
        try {
          if (action === "reveal") return html(vaultPage(store, v, { q, reveal: id }));
          if (action === "edit") return html(vaultPage(store, v, { q, edit: id }));
          if (action === "copy") { const e = v.get(id); if (e) ctx.copy(e.password); return done("copied"); }
          if (action === "save" && form) {
            v.save({ id: form.get("id") || undefined, url: form.get("url"), username: form.get("username") ?? "", password: form.get("password"), note: form.get("note") ?? "" });
            changed();
            return done("saved");
          }
          if (action === "delete") { v.remove(id); changed(); return done("deleted"); }
          if (action === "delete-all") { v.removeAll(); changed(); return done("deleted-all"); }
          if (action === "unnever") { v.removeNever(url.searchParams.get("origin")); return done("unnever"); }
          if (action === "import") { const r = await ctx.vaultImport(); return r ? done(`imported:${r.added},${r.updated},${r.skipped}`) : back("ghost://vault"); }
          if (action === "export") { const file = await ctx.vaultExport(); return file ? done(`exported:${file}`) : back("ghost://vault"); }
        } catch (e) { return done(`error:${e.message}`); }
        return html(vaultPage(store, v, { q, n: url.searchParams.get("n"), confirm: url.searchParams.get("confirm"), add: url.searchParams.has("add") }));
      }
      // Spaces and link routing rules render themselves (electron/spaces.js, routing.js).
      case "spaces":
      case "routing": {
        const owner = url.host === "spaces" ? ctx.spaces?.() : ctx.routing?.();
        if (!owner) return new Response("Not found", { status: 404 });
        return owner.handle({ action, url, form, token: TOKEN, esc, back,
          render: (title, body, style) => html(page({ title, theme: store.theme, body, style })) });
      }
      default:
        return new Response("Not found", { status: 404 });
    }
  }
}
