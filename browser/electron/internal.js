import { protocol } from "electron";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { skillToCode, skillFromCode } from "../src/skills.js";
import { chrome, CHROME_SCRIPT, handleHub, PAGES } from "./settings-hub.js";
import { RECOMMENDED_EXTENSIONS } from "./extensions.js";
import { cleanGlass } from "../src/glass.js";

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

/**
 * Keeps websites out of ghost://. Chromium checks no CORS headers on an app's own scheme, so any site could fetch()
 * a page here and read it, the token included. So a page is only given to the tab itself; whatever else is asked for,
 * by these pages' own scripts, has to bring the token. (Who asks can't be relied on: when a page has just opened, its
 * frame may still show the address before. The stylesheets are for everyone; the new tab's data has its own key.)
 */
function keepSitesOut(ses) {
  ses.webRequest.onBeforeRequest({ urls: ["ghost://*/*"] }, ({ url, resourceType, uploadData }, done) => done({
    cancel: resourceType !== "mainFrame" && !/^ghost:\/\/(assets|newtab)\//.test(url) && !url.includes(TOKEN) && !uploadData?.some((d) => d.bytes?.includes(TOKEN)),
  }));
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
// The look they share is ui/ghost-pages.css; style holds the rules of one page alone and comes after it.
function page({ title, theme, body, refresh, style = "", accent = pageAccent, host = requestHost.getStore() ?? pageHost, wrapClass = "" }) {
  const { side, crumb } = chrome(host);
  // A page that reloads itself every second or two would cut its lenses again each time.
  const plain = NO_SCRIPT_GLASS.has(host) || RELOADS_ITSELF.has(host) || !!refresh || body.includes('http-equiv="refresh"');
  return `<!doctype html><html lang="en"${plain ? glassAttr() : ""}><head><meta charset="utf-8"><title>${esc(title)}</title>
${refresh ? '<meta http-equiv="refresh" content="1">' : ""}
<link rel="stylesheet" href="ghost://assets/fonts/fonts.css">
<link rel="stylesheet" href="ghost://assets/ghost-prime.css">
<link rel="stylesheet" href="ghost://assets/fx-accent.css">
<link rel="stylesheet" href="ghost://assets/fx-motion.css">
<link rel="stylesheet" href="ghost://assets/liquid-glass.css">
<link rel="stylesheet" href="ghost://assets/ghost-pages.css">
<style>
${style}
</style></head>
<body class="gp${theme === "day" ? " theme-day" : ""}${accent && accent !== "crimson" ? ` accent-${esc(accent)}` : ""}${gradClass()}"${bodyStyle(accent, plain ? "--lg-calm: " : "")}>
<script>if (matchMedia("(prefers-reduced-motion: reduce)").matches) document.body.classList.add("gp-rm"); // the system's reduced motion (ui/fx-motion.css)</script>
${plain ? "" : glassScript()}
<div class="gp-aurora" aria-hidden="true"></div>
<div class="lg-wall" aria-hidden="true"><i class="w1"></i><i class="w2"></i></div>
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
// How much liquid glass it draws (electron/appearance.js glassNow).
let pageGlass = "auto";
// Pages about keys, passwords and what may run or reach where get no script they can do without: their
// glass is frosted by the stylesheet alone. (--lg-calm is a filter only the script provides.)
const NO_SCRIPT_GLASS = new Set(["memory", "vault", "permissions", "connectors", "userscripts", "discord", "lock", "extensions", "profiles"]);
// Pages that load themselves again every few seconds by script (the others say so with a refresh tag).
const RELOADS_ITSELF = new Set(["performance"]);
const glassAttr = () => ` data-glass="${pageGlass === "solid" ? "solid" : "frosted"}"`;
const glassScript = () => `<script src="ghost://assets/liquid-glass.js"></script><script>GpGlass.start({ quality: ${JSON.stringify(cleanGlass(pageGlass))}, drift: 0 })</script>`; // drift 0: a page to read keeps its wall still
// A colour from the wallpaper (accent "custom"): its --gpa-* tokens, inlined on <body> for fx-accent.css.
let pageAccentVars = null;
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
const bodyStyle = (accent, more = "") => { const st = [accent === "custom" ? accentStyle(pageAccentVars) : "", gradStyle(), more].filter(Boolean).join(";"); return st ? ` style="${esc(st)}"` : ""; };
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
  const askBtn = q ? `<a class="pg-chip" data-lg="bar" href="ghost://history/ask?q=${encodeURIComponent(q)}&t=${TOKEN}">Ask Ghost-Prime to find it</a>` : "";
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
    <form class="bar pg-float" action="ghost://history"><label class="search" data-lg="bar">${ICON.search}<input name="q" value="${esc(q)}" placeholder="Search history, including what pages said" autofocus></label>${askBtn}</form>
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
    <form class="bar pg-float" action="ghost://bookmarks"><label class="search" data-lg="bar">${ICON.search}<input name="q" value="${esc(q)}" placeholder="Search bookmarks" autofocus></label></form>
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
const AZURE_LIMITS = [0, 1, 2, 5, 10, 20, 50].map((n) => n * 1e6); // tokens a month; the PC app offers the same
function usageCard({ usage, fallback, providers, azureLimit }) {
  if (!usage) return "";
  const { month, rows, total } = usage.summary();
  const name = new Date(`${month}-01T12:00:00`).toLocaleDateString([], { month: "long", year: "numeric" });
  const max = Math.max(1, ...rows.map((r) => r.input + r.output));
  const list = rows.map((r) => `<div class="row use"><div class="main"><a>${esc(r.label)}</a>
      <div class="meter"><i style="width:${Math.max(2, Math.round(((r.input + r.output) / max) * 100))}%"></i></div></div>
      <span class="meta">${r.tasks} task${r.tasks === 1 ? "" : "s"}</span><span class="meta">${fmtTok(r.input)} in · ${fmtTok(r.output)} out</span>
      <span class="meta cost">${r.costKnown ? `$${r.cost.toFixed(2)}` : "—"}</span></div>`).join("");
  // The one AI that bills every answer and has no stop of its own.
  const limit = azureLimit?.get() ?? 0, used = usage.tokens("azure");
  const azure = !azureLimit || !(providers?.connected("azure") || used) ? "" : `<h2 style="margin-top:16px" id="azure-stop">Stop Azure for the month</h2>
      <p>${used.toLocaleString("en-GB")} tokens so far. Azure bills you for them, and its own budgets only send a warning. At the number you set here Ghost-Prime stops asking it until next month, also in the middle of a task. What a million tokens cost for your model is on Azure's price list.</p>
      ${limit ? `<div class="meter" role="meter" aria-label="Used of this month's limit" aria-valuemin="0" aria-valuemax="${limit}" aria-valuenow="${Math.min(used, limit)}"><i style="width:${Math.min(100, (100 * used) / limit)}%"></i></div>` : ""}
      <form method="post" action="ghost://memory/azure-limit" class="btns"><input type="hidden" name="t" value="${TOKEN}">
        <select name="limit" class="use-limit" aria-label="Stop Azure at">${[...new Set([...AZURE_LIMITS, limit])].sort((a, b) => a - b).map((n) => `<option value="${n}"${n === limit ? " selected" : ""}>${n ? `At ${n.toLocaleString("en-GB")} tokens` : "Never"}</option>`).join("")}</select>
        <button class="gp-btn gp-btn-glass sm" type="submit">Save</button></form>`;
  const on = fallback?.get();
  return `<div class="card danger-zone" id="usage">
      <h2>Usage · ${esc(name)}</h2>
      <p>Tokens each AI used for Ghost-Prime this month, and the cost where the provider reports it (Claude and OpenRouter do; for others, check the provider's own billing page).</p>
      ${rows.length ? `${list}<div class="row use total"><div class="main"><a>Total</a></div><span class="meta">${total.tasks} tasks</span><span class="meta">${fmtTok(total.tokens)} tokens</span><span class="meta cost">${total.cost ? `$${total.cost.toFixed(2)}` : "—"}</span></div>` : `<p style="color:var(--gp-text-3)">Nothing yet this month.</p>`}
      ${azure}
      <h2 style="margin-top:16px">If an AI fails</h2>
      <p>${on ? "<b>On:</b> when the AI you picked fails (a rejected key, no credit, a rate limit, an outage), the task continues on the next one you've connected, which is told what was already done. Stopping a task never falls back." : "<b>Off:</b> when the AI you picked fails, the task stops with the error."}</p>
      <div class="btns"><a class="gp-btn gp-btn-glass sm" href="ghost://memory/fallback?on=${on ? 0 : 1}&t=${TOKEN}">${on ? "Turn off fallback" : "Turn on fallback"}</a>
        ${rows.length ? `<a class="gp-btn gp-btn-ghost sm" href="ghost://memory/clear-usage?t=${TOKEN}">Reset the usage counts</a>` : ""}</div>
    </div>`;
}

// Every other AI provider (src/providers.js): one row each, opened to connect or change it.
function providersCard({ providers, getAuth }, tried) {
  if (!providers) return "";
  const auth = getAuth();
  const rows = providers.list().map((p) => {
    const using = auth === p.id;
    const again = tried?.id === p.id ? tried : null; // just refused: its form stays open with what was typed, except the key
    const status = p.connected ? `${using ? "In use" : "Connected"} · <code class="gp-code">${esc(p.model ?? "")}</code>` : "Not connected";
    const keyField = `<label class="search"><input name="key" type="password" autocomplete="off" placeholder="${esc(p.hasKey ? `Replace key (blank keeps it): ${p.keyHint}` : p.keyHint)}"${p.hasKey || p.optionalKey ? "" : " required"}></label>`;
    const baseField = p.editBase ? `<label class="search"><input name="base" value="${esc(again?.base ?? p.base)}" placeholder="${esc(p.baseHint)}" aria-label="Address" spellcheck="false"${p.needsBase ? " required" : ""}></label>` : "";
    const list = p.models.length ? `<datalist id="models-${p.id}">${p.models.map((m) => `<option value="${esc(m)}">`).join("")}</datalist>` : "";
    return `<details class="prov" id="prov-${p.id}"${using || again ? " open" : ""}><summary><b>${esc(p.label)}</b><span class="prov-st${p.connected ? " on" : ""}">${status}</span></summary>
      <p>${esc(p.note)}${p.keyUrl ? ` <a href="${esc(p.keyUrl)}" style="color:var(--gp-accent-ink)">Get a key</a>` : ""}</p>
      ${again ? `<div class="confirm" role="alert"><p>${esc(again.error)}</p></div>` : ""}
      <form method="post" action="ghost://memory/provider" class="bar" style="margin:0 0 8px">
        <input type="hidden" name="t" value="${TOKEN}"><input type="hidden" name="id" value="${p.id}">
        ${baseField}${keyField}
        <label class="search" style="max-width:260px"><input name="model" list="models-${p.id}" value="${esc(again?.model ?? (p.connected ? p.model ?? "" : ""))}" placeholder="${esc(p.modelHint ?? "Model (blank picks one)")}" spellcheck="false"></label>${list}
        ${again?.host ? `<label class="prov-trust"><input type="checkbox" name="trust" value="${esc(again.host)}"${again.trust === again.host ? " checked" : ""}> Use this address anyway</label>` : ""}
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
  .prov { border-radius: 16px; padding: 0 16px; margin: 0 0 8px; background: var(--lg-tile); box-shadow: var(--lg-lip), var(--lg-line); }
  .prov summary { min-height: 50px; font-size: 14px; }
  .prov-st { margin-left: auto; font-size: 12.5px; color: var(--gp-text-3); }
  .prov-st.on { color: var(--gp-text-2); }
  .prov p { margin: 0 0 12px; }
  .prov .confirm p { margin: 0; }
  .prov form { padding-bottom: 16px; }
  .prov form .search:has([name="base"]) { flex-basis: 100%; } /* an address gets a line of its own: it says who will see the key */
  .prov-trust { flex: 1 0 100%; display: flex; align-items: center; gap: 12px; min-height: 36px; font-size: 13.5px; color: var(--gp-text-1); cursor: pointer; }
  .prov-trust input { width: 16px; height: 16px; margin: 0; accent-color: var(--gp-accent); }
  .meter[role=meter] { margin: 0 0 12px; }
  .btns:has(.use-limit) { align-items: center; }
  .use-limit { height: 38px; padding: 0 12px; border-radius: 13px; font: 500 13px/1 var(--gp-ui); color: var(--gp-text-1); }
  .row.use { gap: 14px; padding-inline: 10px; margin-inline: -10px; }
  .row.use .main a { font-size: 13px; }
  .row.use .meta { min-width: 64px; text-align: right; }
  .row.use .cost { min-width: 54px; color: var(--gp-text-1); }
  .row.use.total { margin-top: 2px; border-radius: 0 0 16px 16px; background: linear-gradient(var(--pg-hair), var(--pg-hair)) 0 0 / 100% 1px no-repeat; font-weight: 600; }`;

function memoryPage(store, { memory, account, getAuth, providers, usage, fallback, azureLimit }, notice, tried) {
  const key = account.hasKey();
  const auth = getAuth();
  const storage = account.storage() === "keychain" ? "encrypted with your system keychain" : "stored in the app's data folder (no system keychain is available to encrypt it)";
  const notes = { saved: "Memory saved.", key: "API key saved. Ghost-Prime now uses it.", removed: "Removed.", login: "Ghost-Prime now uses your Claude Code login directly.",
    token: "Claude login token saved. Ghost-Prime now uses it, isolated from Claude Code.",
    provider: `Provider saved. ${tried?.note ?? "Ghost-Prime now uses it."}` };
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
    ${providersCard({ providers, getAuth }, notice === "refused" && tried?.error ? tried : null)}
    ${usageCard({ usage, fallback, providers, azureLimit })}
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
  .skill { margin: 0 -14px; padding: 0 14px; border-radius: 16px; transition: background var(--gp-d-2); }
  .skill:hover, .skill[open] { background: var(--pg-hover); }
  .skill summary { min-height: 56px; padding: 6px 0; }
  .skill .main { flex: 1; min-width: 0; }
  .skill .main b { font-size: 14px; font-weight: 500; }
  .skill .main p { margin: 3px 0 0; font-size: 12.5px; color: var(--gp-text-3); }
  .skill .actions { display: flex; gap: 6px; flex: none; }
  .skill ol { margin: 0 0 14px; padding: 12px 16px 12px 36px; border-radius: 16px; background: var(--lg-well); box-shadow: var(--lg-dent), var(--lg-line); font-size: 13px; line-height: 1.65; color: var(--gp-text-2); }
  .skill ol li.then { list-style: none; color: var(--gp-text-3); }
  .skill .desc { margin: 0 0 8px; font-size: 13px; color: var(--gp-text-2); }`;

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

const EXT_STYLE = `
  .ext { position: relative; display: flex; gap: 15px; align-items: flex-start; padding: 15px 14px; border-radius: 16px; transition: background var(--gp-d-2); }
  .ext:hover { background: var(--pg-hover); }
  .ext + .ext::before { content: ""; position: absolute; top: -.5px; left: 69px; right: 14px; height: 1px; background: var(--pg-hair); }
  .ext img, .ext .ph { flex: none; width: 40px; height: 40px; border-radius: 13px; object-fit: contain; }
  .ext .ph { display: grid; place-items: center; background: var(--lg-tile-hot); color: var(--gp-accent-ink); font: 700 16px/1 var(--gp-ui); box-shadow: var(--lg-lip), var(--lg-line); }
  .ext.off img, .ext.off .ph { filter: grayscale(1); opacity: .55; }
  .ext .main b { font-size: 14px; font-weight: 500; }
  .ext .main b small { margin-left: 8px; font: 400 11.5px/1 var(--gp-mono); color: var(--gp-text-3); }
  .ext .main p { margin: 2px 0 0; font-size: 13px; line-height: 1.45; color: var(--gp-text-2); }
  .ext .main .err { color: var(--gp-danger); }
  .ext .main .id { font: 400 11.5px/1.45 var(--gp-mono); color: var(--gp-text-3); word-break: break-all; }
  .ext .actions { flex-wrap: wrap; justify-content: flex-end; max-width: 370px; }
  .fx-ext-new { animation: fx-ext-in .7s var(--lg-spring) backwards; }
  @keyframes fx-ext-in { 0% { opacity: 0; transform: translateY(10px) scale(.96); } }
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
    ${(() => { const have = new Set(items.map((e) => e.id)); const recs = RECOMMENDED_EXTENSIONS.filter((r) => !have.has(r.id)); return recs.length ? `<h2 style="font-size:15px;margin:22px 0 8px">Recommended</h2>
    <div class="card">${recs.map((r) => `<div class="ext"><span class="ph">${esc(r.name[0])}</span><div class="main"><b>${esc(r.name)}</b><p>${esc(r.what)}</p></div>
      <div class="actions"><form method="post" action="ghost://extensions/store" style="margin:0"><input type="hidden" name="t" value="${TOKEN}"><input type="hidden" name="id" value="${r.id}">
      <button class="gp-btn gp-btn-glass sm" type="submit">Add</button></form></div></div>`).join("")}</div>` : ""; })()}
    <div class="card danger-zone">
      <h2>How it works</h2>
      <p>Extensions are loaded into the same session as your tabs, so they see the sites you visit, like in Chrome. Only add ones you trust. Extensions from the Web Store or a file are unpacked into <code class="gp-code">${esc(ext.dir)}</code>; a folder you load unpacked stays where it is, so after editing it press <b>Reload</b>. The toolbar's puzzle button opens each extension's popup.</p>
    </div>` });
}

const PROFILE_HEX = { sage: "#86c5a4", crimson: "#ff3b5c", cyan: "#22c3ee", mint: "#2bd6a0", amber: "#f5a524", violet: "#9b6bff", rose: "#ff5fa8" };
const PROFILE_STYLE = `
  .pf { position: relative; display: flex; align-items: center; gap: 15px; padding: 13px 14px; border-radius: 16px; transition: background var(--gp-d-2); }
  .pf:hover { background: var(--pg-hover); }
  .pf + .pf::before { content: ""; position: absolute; top: -.5px; left: 73px; right: 14px; height: 1px; background: var(--pg-hair); }
  /* (The letter is a dark shade of the profile's own colour: white disappears on sage, mint, cyan and amber.) */
  .pf .av { flex: none; width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; font: 700 18px var(--gp-ui); color: color-mix(in srgb, var(--c) 20%, #0d0508);
    background: linear-gradient(180deg, rgba(255, 255, 255, .38), rgba(255, 255, 255, 0) 54%), var(--c); box-shadow: inset 0 1.5px 1.5px -.5px rgba(255, 255, 255, .75), inset 0 -2px 4px -1px rgba(255, 255, 255, .28), 0 4px 14px -4px color-mix(in srgb, var(--c) 70%, transparent); }
  a.av { text-decoration: none; cursor: pointer; transition: transform var(--lg-d-spring) var(--lg-spring); } a.av:hover { transform: scale(1.07); } a.av:active { transform: scale(.94); transition-duration: var(--lg-d-press); }
  .pf .av.has-img { background: var(--lg-tile-hot); box-shadow: 0 0 0 2px var(--gp-line-2), 0 2px 14px rgba(0,0,0,.25); overflow: hidden; }
  .pf .av img { width: 100%; height: 100%; object-fit: cover; border-radius: 50%; display: block; }
  .pf .main { display: grid; gap: 2px; }
  .pf .main b { overflow: hidden; font-size: 14px; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
  .pf .main small { color: var(--gp-text-3); }
  .pf .pic { font-size: 12px; color: var(--gp-text-3); } .pf .pic a { color: var(--gp-accent-ink, var(--gp-accent)); text-decoration: none; } .pf .pic a:hover { text-decoration: underline; }
  .pf form { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
  /* No room for one line: the name keeps its own, what changes it moves below. (The card's width counts, not the window's.) */
  .card:has(> .pf) { container-type: inline-size; }
  .pf input[name=name], .add input[name=name] { height: 34px; width: 150px; box-sizing: border-box; padding: 0 13px; border: 0; border-radius: 12px; outline: 0; color: var(--gp-text-1); font: 400 13px var(--gp-ui);
    background: var(--lg-well); box-shadow: var(--lg-dent), var(--lg-line); }
  @container (max-width: 690px) {
    .pf { flex-wrap: wrap; } .pf .main { flex: 1; } .pf form { flex: 0 0 100%; box-sizing: border-box; gap: 6px; padding-left: 59px; justify-content: flex-start; }
    .pf input[name=name] { flex: 1 1 104px; width: 0; min-width: 104px; max-width: 220px; }
  }
  .pf input[name=name]:focus, .add input[name=name]:focus { box-shadow: var(--lg-dent), inset 0 0 0 1px var(--gp-line-accent), 0 0 0 3px var(--gp-accent-tint); }
  .add input[name=name] { height: 38px; width: 220px; border-radius: 13px; }
  .swatches { position: relative; display: inline-flex; gap: 7px; padding: 0 4px; }
  .swatches label { width: 20px; height: 20px; border-radius: 50%; cursor: pointer; background: linear-gradient(180deg, rgba(255, 255, 255, .38), rgba(255, 255, 255, 0) 54%), var(--c); box-shadow: inset 0 1px 1px -.5px rgba(255, 255, 255, .7), 0 1px 3px rgba(0, 0, 0, .3); transition: transform var(--lg-d-spring) var(--lg-spring), outline-color var(--gp-d-2); outline: 2px solid transparent; outline-offset: 2px; }
  .swatches label:hover { transform: scale(1.14); }
  .swatches input { position: absolute; width: 1px; height: 1px; margin: 0; opacity: 0; pointer-events: none; } /* (out of sight, but the keyboard finds it) */
  .swatches input:checked + label { outline-color: var(--gp-text-1); }
  .swatches input:focus-visible + label { outline-color: var(--gp-accent-ink); transform: scale(1.14); }
  .add form { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }`;

function profilesPage(store, ctx, q) {
  const { list, current, colors } = ctx;
  const n = q.get("n");
  const swatches = (name, checked) => `<span class="swatches">${colors.map((c) => `<input type="radio" id="${name}-${c}" name="color" value="${c}"${c === checked ? " checked" : ""}><label for="${name}-${c}" style="--c:${PROFILE_HEX[c]}" title="${c}"></label>`).join("")}</span>`;
  const confirm = q.get("confirm");
  const rows = list().map((p) => {
    const here = p.id === current();
    const img = ctx.image?.(p.id);
    const pic = `ghost://profiles/picture?id=${encodeURIComponent(p.id)}&t=${TOKEN}`;
    return `<div class="pf"><a class="av${img ? " has-img" : ""}" href="${pic}" title="${img ? "Change the picture" : "Upload a picture"}" style="--c:${PROFILE_HEX[p.color]}">${img ? `<img src="${img}" alt="">` : esc((p.name[0] || "P").toUpperCase())}</a>
      <div class="main"><b>${esc(p.name)}</b><small>${here ? "This window" : p.id === "default" ? "The first profile" : "Its own logins, history and settings"}</small>
        <span class="pic"><a href="${pic}">${img ? "Change picture" : "Upload picture"}</a>${img ? ` · <a href="ghost://profiles/unpicture?id=${encodeURIComponent(p.id)}&t=${TOKEN}">Remove picture</a>` : ""}</span></div>
      <form method="post" action="ghost://profiles/update">
        <input type="hidden" name="t" value="${TOKEN}"><input type="hidden" name="id" value="${esc(p.id)}">
        <input name="name" value="${esc(p.name)}" maxlength="30" aria-label="Name">${swatches(`c-${p.id}`, p.color)}
        <button class="gp-btn gp-btn-glass sm" type="submit">Save</button>
        ${here ? "" : `<a class="gp-btn gp-btn-primary sm" href="ghost://profiles/open?id=${encodeURIComponent(p.id)}&t=${TOKEN}">Open</a>`}
        ${here || p.id === "default" ? "" : `<a class="gp-btn gp-btn-ghost sm" href="ghost://profiles?confirm=${encodeURIComponent(p.id)}">Delete</a>`}
      </form></div>`;
  }).join("");
  const doomed = confirm && list().find((p) => p.id === confirm);
  const notes = { added: "Profile added. It opens in its own window.", saved: "Saved.", deleted: "Profile deleted.", picture: "Picture saved.",
    unpicture: "Picture removed: the coloured letter is back.", unreadable: "That file couldn't be read as a picture. Try a PNG or JPG." };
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
  .pw { flex: none; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 400 12.5px/1 var(--gp-mono); color: var(--gp-text-2); user-select: all; }
  .vform { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  .vform label { display: flex; flex-direction: column; gap: 7px; font: 500 12.5px var(--gp-ui); color: var(--gp-text-2); }
  .vform .wide { grid-column: 1 / -1; }
  .vform input { height: 42px; box-sizing: border-box; padding: 0 15px; border: 0; border-radius: 15px; outline: 0; color: var(--gp-text-1); font: 400 14px var(--gp-ui); background: var(--lg-well); box-shadow: var(--lg-dent), var(--lg-line); }
  .vform textarea { height: 72px; font: 400 14px/1.45 var(--gp-ui); }
  .vform input:focus { box-shadow: var(--lg-dent), inset 0 0 0 1px var(--gp-line-accent), 0 0 0 4px var(--gp-accent-tint); }`;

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

// No website may frame a ghost:// page: its buttons (delete all passwords, clear cookies, install a
// userscript) would be one invisible click away. Pages built with the kit all go through html().
export const NO_FRAMES = { "content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY" };
const html = (s) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8", ...NO_FRAMES } });
const back = (to) => new Response(null, { status: 302, headers: { location: to } });
// For modules that draw their own ghost:// pages in the same look (electron/boosts.js, mini-apps.js).
export const internalKit = { page: (o) => page(o), esc, html, back, emptyState, ICON, token: TOKEN };

/**
 * Serves ghost:// on a session.
 * ctx: { store, downloads, uiDir, clearData(what) }
 */
export function serveInternalPages(ses, ctx) {
  // What came of the last provider form on ghost://memory. It waits here for the page that follows: an address would
  // be kept in the history, and answering the form directly would put it, key and all, in the saved tabs.
  let tried = null;
  keepSitesOut(ses);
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
    pageGlass = store.glass ?? "auto";
    pageHost = url.host;
    // ghost://hub is another name for ghost://settings (one origin, so its switches can fetch).
    if (url.host === "hub") return back(`ghost://settings${url.search}`);
    const form = req.method === "POST" ? new URLSearchParams(await req.text()) : null;
    const token = form?.get("t") ?? url.searchParams.get("t"); // (ghost://voice posts with it in the address)
    // The new-tab page's data routes check their own key (electron/newtab-data.js).
    if (url.host === "newtab") return ctx.newtab ? ctx.newtab.handle(url) : new Response("Not found", { status: 404 });
    // ghost://research/<id> is a report, not an action; its actions check the token themselves (electron/research.js).
    // ghost://meetings/m-… is a meeting's notes, a page to read; its actions carry the token (electron/meetings.js).
    const meetingView = url.host === "meetings" && /^m-[a-z0-9-]+$/.test(action) && !form;
    if (action && url.host !== "assets" && url.host !== "research" && !meetingView && token !== TOKEN) return back(`ghost://${url.host}`);
    // Pages served by other modules (ghost://boosts, ghost://apps and the apps themselves).
    const extra = await ctx.extraPage?.(url, { action, form, q, req });
    if (extra) return extra;
    switch (url.host) {
      case "settings": // the Settings hub (electron/settings-hub.js)
        return handleHub({ action, url, ctx, kit: { page, html, back, token: TOKEN, theme: store.theme } });
      case "assets": {
        // The kit's stylesheets and fonts, and the script that draws its glass. Nothing in them is anyone's data.
        const m = /^\/((?:fonts\/)?[\w-][\w.-]*\.(css|woff2)|liquid-glass\.(js))$/.exec(url.pathname);
        const file = m ? path.join(ctx.uiDir, m[1]) : "";
        if (!m || !fs.existsSync(file)) return new Response("Not found", { status: 404 });
        // A font is always asked for across origins (ghost://settings asks ghost://assets), so it has to be allowed.
        return new Response(fs.readFileSync(file), { headers: { "content-type": { css: "text/css", woff2: "font/woff2", js: "text/javascript" }[m[2] ?? m[3]], ...(m[2] === "woff2" ? { "access-control-allow-origin": "*" } : {}) } });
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
      case "performance": { // hot tabs and resource limits (electron/resource-limits.js)
        const p = ctx.performance?.();
        if (!p) return new Response("Not found", { status: 404 });
        return p({ action, url, form }, { html, back, page, token: TOKEN, theme: store.theme });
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
            const { note } = await ctx.providers.connect(id, { key: form.get("key"), base: form.get("base"), model: form.get("model"), trust: form.get("trust") });
            ctx.setAuth(id); ctx.onKeyChange?.();
            tried = { id, note };
            return back("ghost://memory?n=provider");
          } catch (e) {
            tried = { id, error: e.message, base: form.get("base"), model: form.get("model"), trust: form.get("trust"), host: e.host ?? form.get("trust") }; // host: one the user has to agree to
            return back(`ghost://memory?n=refused#prov-${encodeURIComponent(id)}`);
          }
        }
        if (action === "use-provider" && ctx.providers?.connected(url.searchParams.get("id"))) { tried = null; ctx.setAuth(url.searchParams.get("id")); return back("ghost://memory?n=provider"); }
        if (action === "remove-provider" && ctx.providers) {
          const id = url.searchParams.get("id");
          ctx.providers.remove(id);
          if (ctx.getAuth() === id) ctx.setAuth(null);
          ctx.onKeyChange?.();
          return back("ghost://memory?n=removed");
        }
        if (action === "fallback") { ctx.fallback?.set(url.searchParams.get("on") === "1"); return back("ghost://memory#usage"); }
        if (action === "azure-limit" && form) { ctx.azureLimit?.set(Math.max(0, Math.round(Number(form.get("limit")) || 0))); return back("ghost://memory#azure-stop"); }
        if (action === "clear-usage") { ctx.usage?.clear(); return back("ghost://memory"); }
        if (action === "remove-token") { ctx.account.clearToken(); if (ctx.getAuth() === "token") ctx.setAuth(null); ctx.onKeyChange?.(); return back("ghost://memory?n=removed"); }
        return html(memoryPage(store, ctx, url.searchParams.get("n"), tried));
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
        // A picture: a file chooser in the main process (only the file picked is read), then cropped and scaled there.
        if (action === "picture") { const r = await pr.pickImage?.(url.searchParams.get("id")); return back(r === "saved" ? "ghost://profiles?n=picture" : r === "unreadable" ? "ghost://profiles?n=unreadable" : "ghost://profiles"); }
        if (action === "unpicture") { pr.clearImage?.(url.searchParams.get("id")); return back("ghost://profiles?n=unpicture"); }
        return html(profilesPage(store, pr, url.searchParams));
      }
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
      // Spaces render themselves (electron/spaces.js).
      case "spaces": {
        const owner = ctx.spaces?.();
        if (!owner) return new Response("Not found", { status: 404 });
        return owner.handle({ action, url, form, token: TOKEN, esc, back,
          render: (title, body, style) => html(page({ title, theme: store.theme, body, style })) });
      }
      default: { // An address that leads nowhere is still one of our pages, not a white sheet.
        const body = `<h1>Not found<span>.</span></h1><p class="lede">There is no page at this address.</p>
          <div class="card">${emptyState("Not even a ghost here.", `Everything Ghost-Prime has is listed in <a href="ghost://settings" style="color:var(--gp-accent-ink)">Settings</a>.`)}</div>`;
        return new Response(page({ title: "Not found", theme: store.theme, body }), { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
      }
    }
  }
}
