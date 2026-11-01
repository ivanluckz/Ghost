import { BrowserWindow, session as electronSession } from "electron";
import fs from "node:fs";
import path from "node:path";
import { internalKit as K } from "./internal.js";
import { APP_CSP } from "./mini-apps.js";
import { siteHost } from "./boosts.js";
import { TYPES, TYPE_LABEL, parseFeed, exportFeed, checkCode, codeHash, codeType, cmpVersion, mergeDryRun, diffLines, compactDiff, linesOf, encodeItem } from "../src/market.js";

// ghost://market: browse, check, install and share skills, companions, boosts and apps.
// Catalogue: market feeds, static JSON indexes anyone can host (the starter feed is market/index.json;
// user-added feeds are https only). Every install first runs the local safety check (src/market.js
// scanners, plus a dry run of boosts and apps in a hidden window with the network blocked) and shows
// what the item will be able to do; Blocked items can't be installed. Ratings, reports, installs
// and feed URLs are kept in market.json in Ghost-Prime's folder. No accounts, no server.

const TTL = 10 * 60_000;
const MAX_FEEDS = 20;
const DRY_PARTITION = "gp-market-dryrun"; // in memory, never persisted
const wrapJs = (js) => `(() => { try {\n${js}\n} catch (e) { console.warn("[Ghost-Prime boost]", e); } })();`;
const localHttpOk = () => process.env.GP_MARKET_ALLOW_LOCAL_HTTP === "1";

/** A feed URL we'll fetch: https only (loopback http only when testing). */
export function feedUrlOk(s) {
  try {
    const u = new URL(String(s).trim());
    if (u.username || u.password) return null;
    if (u.protocol === "https:") return u.href;
    if (u.protocol === "http:" && localHttpOk() && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) return u.href;
  } catch {}
  return null;
}

// The dry run's in-page instrumentation: records network, cookie, storage, eval, key and navigation
// attempts in window.__gpDry. The window's session also cancels every outside request, so code that
// gets around these hooks is still caught (and stopped) there.
const HOOK = `(() => {
  const r = window.__gpDry = { network: [], cookies: false, storage: false, eval: false, keys: false, navigate: false };
  const net = (u) => { try { r.network.push(String((u && u.url) || u).slice(0, 300)); } catch { r.network.push("?"); } };
  window.fetch = function (u) { net(u); return Promise.reject(new TypeError("Blocked in the dry run")); };
  const X = XMLHttpRequest.prototype, open = X.open; X.open = function (m, u) { net(u); return open.apply(this, arguments); };
  window.WebSocket = function (u) { net(u); throw new Error("Blocked"); };
  window.EventSource = function (u) { net(u); throw new Error("Blocked"); };
  try { navigator.sendBeacon = function (u) { net(u); return false; }; } catch {}
  for (const P of [HTMLImageElement, HTMLScriptElement, HTMLIFrameElement, HTMLSourceElement, HTMLMediaElement, HTMLEmbedElement]) {
    const d = Object.getOwnPropertyDescriptor(P.prototype, "src");
    if (d && d.set) Object.defineProperty(P.prototype, "src", { ...d, set(v) { if (/^(https?:)?\\/\\//i.test(String(v))) net(v); return d.set.call(this, v); } });
  }
  const sa = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (k, v) { if (/^(src|href|srcset|action|data|poster)$/i.test(k) && /^(https?:)?\\/\\//i.test(String(v)) && this.tagName !== "A") net(v); return sa.apply(this, arguments); };
  Object.defineProperty(document, "cookie", { get() { r.cookies = true; return ""; }, set() { r.cookies = true; } });
  const fake = { getItem() { return null; }, setItem() {}, removeItem() {}, clear() {}, key() { return null; }, length: 0 };
  for (const k of ["localStorage", "sessionStorage"]) Object.defineProperty(window, k, { get() { r.storage = true; return fake; } });
  Object.defineProperty(window, "indexedDB", { get() { r.storage = true; return undefined; } });
  window.eval = function () { r.eval = true; };
  window.Function = new Proxy(Function, { construct() { r.eval = true; return function () {}; }, apply() { r.eval = true; return function () {}; } });
  for (const t of ["setTimeout", "setInterval"]) { const f = window[t]; window[t] = function (cb) { if (typeof cb === "string") { r.eval = true; return 0; } return f.apply(this, arguments); }; }
  const ael = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type) { if (/^(key|beforeinput$|input$)/.test(String(type))) r.keys = true; return ael.apply(this, arguments); };
  window.open = function () { r.navigate = true; return null; };
  window.alert = window.confirm = window.prompt = function () { return null; };
  document.addEventListener("securitypolicyviolation", (e) => { if (e.blockedURI === "eval") r.eval = true; else if (/^(https?|wss?):/.test(e.blockedURI)) net(e.blockedURI); });
  const no = () => Promise.reject(new Error("Not allowed: this is the marketplace's dry run."));
  window.ghostApp = { get: (k, f) => f, set: () => true, remove() {}, keys: () => [], // agentic apps' calls are refused, as for an app nobody allowed yet
    capabilities: () => ({ requested: [], granted: [], status: "pending", aiReady: false, agentReady: false }), can: () => false, untrusted: (t) => String(t),
    ai: no, agent: no, job: no, jobs: no, schedule: no, unschedule: no, schedules: no, notify: no, save: no, onJob: () => () => {}, onSchedule: () => () => {}, onCapabilities: () => () => {} };
})();`;

const SAMPLE_PAGE = `<header id="top" class="masthead"><nav><a href="#home">Home</a> <a href="#explore">Explore</a></nav></header>
<main id="main"><h1>Sample page</h1><p class="text">A blank local page for the dry run.</p>
<form id="login"><input name="q" placeholder="Search"><input name="user" autocomplete="username"><input type="password" name="pw"><button type="submit">Sign in</button></form>
<section class="feed"><article><h2>Post</h2><p>Hello</p></article><article><h2>Post</h2><p>World</p></article></section></main>`;

/**
 * deps: { dir, root, skills, companions(), boosts(), miniApps(), tabs, store, copy(text), openInternal(name, query) }
 */
export function setupMarket({ dir, root, skills, companions, boosts, miniApps, tabs, store, copy, openInternal }) {
  const file = path.join(dir, "market.json");
  let state = { feeds: [], installed: {}, ratings: {}, reports: {}, checks: {} };
  try { state = { ...state, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch {}
  const save = () => { try { fs.writeFileSync(file, JSON.stringify(state, null, 1)); } catch {} };
  const STARTER = path.join(root, "market", "index.json");

  // ---------- Feeds ----------
  const cache = new Map(); // source -> { at, title, items, errors, error }
  const pasted = new Map(); // key -> entry, for codes pasted on the page
  async function loadSource(src, force) {
    const hit = cache.get(src);
    if (hit && !force && Date.now() - hit.at < TTL) return hit;
    let out;
    try {
      let text;
      if (src === "starter") text = fs.readFileSync(STARTER, "utf8");
      else {
        const res = await fetch(src, { signal: AbortSignal.timeout(10_000), redirect: "follow", headers: { accept: "application/json" } });
        if (res.url && !feedUrlOk(res.url)) throw new Error("It redirected to an address that isn't https.");
        if (!res.ok) throw new Error(`The server said ${res.status}.`);
        text = await res.text();
        if (text.length > 2_000_000) throw new Error("It's too big (over 2 MB).");
      }
      const f = parseFeed(text, src);
      out = { at: Date.now(), title: f.title || (src === "starter" ? "Ghost-Prime starter feed" : src), items: f.items, errors: f.errors, error: null };
    } catch (err) { out = { at: Date.now(), title: src, items: hit?.items ?? [], errors: [], error: err.message || String(err) }; }
    cache.set(src, out);
    return out;
  }
  const sources = () => ["starter", ...state.feeds];
  /** Every entry from every feed; the same key in two feeds keeps the newest version. */
  async function entries(force = false) {
    const all = new Map();
    for (const src of sources()) for (const e of (await loadSource(src, force)).items) {
      const had = all.get(e.key);
      if (!had || cmpVersion(e.version, had.version) > 0) all.set(e.key, e);
    }
    for (const [k, e] of pasted) if (!all.has(k)) all.set(k, e);
    return all;
  }

  // ---------- What's installed ----------
  const appsStore = () => miniApps()?.apps;
  function localExists(rec) {
    if (!rec) return false;
    if (rec.type === "skill") return skills.list().some((s) => s.id === rec.localId);
    if (rec.type === "companion") return !!companions()?.companions.get(rec.localId);
    if (rec.type === "boost") return !!boosts()?.boosts.get(rec.localId);
    return !!appsStore()?.get(rec.localId);
  }
  const installedRec = (key) => { const r = state.installed[key]; return localExists(r) ? r : null; };
  const reloadSite = (host) => { for (const t of tabs.tabs.values()) { const wc = t.wc; if (!wc.isDestroyed()) { const h = siteHost(wc.getURL()); if (h && (h === host || h.endsWith(`.${host}`))) wc.reload(); } } };

  function installLocal(type, item, rec = null) {
    const existing = rec && localExists(rec) ? rec.localId : null;
    if (type === "skill") {
      let name = item.name;
      const clash = skills.list().find((s) => s.name.toLowerCase() === name.toLowerCase() && s.id !== existing);
      if (clash) name = `${name} (market)`;
      if (existing) { const old = skills.list().find((s) => s.id === existing); if (old && old.name.toLowerCase() !== name.toLowerCase()) skills.remove(existing); }
      return skills.save({ ...item, name, source: "market" }).id;
    }
    if (type === "companion") {
      const cs = companions()?.companions;
      if (!cs) throw new Error("Companions aren't ready yet.");
      if (existing) { cs.update(existing, item); return existing; }
      return cs.add(item, { source: "market" }).id;
    }
    if (type === "boost") {
      const bs = boosts()?.boosts;
      if (!bs) throw new Error("Boosts aren't ready yet.");
      let id = existing;
      if (id) bs.update(id, { name: item.name, host: item.host, css: item.css, js: item.js });
      else id = bs.add({ host: item.host, name: item.name, css: item.css, js: item.js, prompt: item.description, source: "market" }).id;
      reloadSite(item.host);
      return id;
    }
    const apps = appsStore();
    if (!apps) throw new Error("Apps aren't ready yet.");
    const id = existing ?? apps.create(item.description || item.name).id;
    apps.setHtml(id, item.html);
    apps.update(id, { status: "ready", error: null, name: item.name, updated: Date.now() });
    for (const t of tabs.tabs.values()) if (!t.wc.isDestroyed() && t.wc.getURL().startsWith(`ghost://app-${id}/`)) t.wc.reload();
    return id;
  }
  function uninstall(key) {
    const rec = state.installed[key];
    if (!rec) return;
    if (localExists(rec)) {
      if (rec.type === "skill") skills.remove(rec.localId);
      else if (rec.type === "companion") companions()?.companions.remove(rec.localId);
      else if (rec.type === "boost") { const b = boosts()?.boosts.get(rec.localId); boosts()?.boosts.remove(rec.localId); if (b) reloadSite(b.host); }
      else appsStore()?.remove(rec.localId);
    }
    delete state.installed[key];
    save();
  }

  // ---------- The check: static scan, then a dry run for boosts and apps ----------
  const reports = new Map(); // code hash -> report
  let queue = Promise.resolve();
  function dryRun(type, item) {
    const run = queue.then(() => runSandbox(type, item));
    queue = run.catch(() => {});
    return run;
  }
  async function runSandbox(type, item) {
    const ses = electronSession.fromPartition(DRY_PARTITION);
    const seen = { network: [], navigate: false };
    if (!ses.__gpMarket) {
      ses.__gpMarket = true;
      ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
      ses.webRequest.onBeforeRequest((d, cb) => {
        if (/^(data|about|blob|devtools|chrome|chrome-extension):/i.test(d.url)) return cb({});
        ses.__gpSeen?.network.push(d.url.slice(0, 300));
        cb({ cancel: true });
      });
    }
    ses.__gpSeen = seen;
    const html = type === "app"
      ? (() => { const head = `<script>${HOOK}</script><meta http-equiv="Content-Security-Policy" content="${APP_CSP.replace(/; frame-ancestors 'none'/, "")}">`;
        return /<head[^>]*>/i.test(item.html) ? item.html.replace(/<head[^>]*>/i, (m) => m + head) : head + item.html; })()
      : `<!doctype html><html><head><meta charset="utf-8"><title>Dry run</title><script>${HOOK}</script></head><body>${SAMPLE_PAGE}</body></html>`;
    const win = new BrowserWindow({ show: false, width: 1100, height: 760, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false } });
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => { seen.navigate = true; return { action: "deny" }; });
    wc.on("will-navigate", (e) => { e.preventDefault(); seen.navigate = true; });
    wc.on("will-redirect", (e) => { e.preventDefault(); seen.navigate = true; });
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      await Promise.race([wc.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(html, "utf8").toString("base64")}`), sleep(6000)]);
      if (type === "boost") {
        if (item.css.trim()) await wc.insertCSS(item.css).catch(() => {});
        if (item.js.trim()) await Promise.race([wc.executeJavaScript(wrapJs(item.js)).catch(() => {}), sleep(3000)]);
      }
      // Act like a person for a moment: type in the fields, click, scroll.
      await Promise.race([wc.executeJavaScript(`(() => { for (const el of document.querySelectorAll("input")) { el.focus(); el.value = "test"; for (const t of ["keydown", "keypress", "input", "keyup", "change"]) el.dispatchEvent(new (t.startsWith("key") ? KeyboardEvent : Event)(t, { key: "t", bubbles: true })); }
        document.body.click(); window.scrollTo(0, 400); window.dispatchEvent(new Event("scroll")); })()`).catch(() => {}), sleep(2000)]);
      await sleep(1500);
      const r = await Promise.race([wc.executeJavaScript("window.__gpDry ? JSON.parse(JSON.stringify(window.__gpDry)) : null").catch(() => null), sleep(2000)]) ?? {};
      return { network: [...new Set([...(r.network ?? []), ...seen.network])].filter((u) => /^(https?|wss?|ftp):|^\/\//i.test(u)), cookies: !!r.cookies, storage: !!r.storage, eval: !!r.eval, keys: !!r.keys, navigate: !!(r.navigate || seen.navigate) };
    } finally {
      ses.__gpSeen = null;
      if (!win.isDestroyed()) win.destroy();
    }
  }

  /** The full check for a code (cached per code). dry: run the sandbox for boosts and apps. */
  async function check(entry, { dry = true } = {}) {
    const hash = codeHash(entry.code);
    let r = reports.get(hash);
    if (!r || (dry && !r.dryRun && (r.type === "boost" || r.type === "app"))) {
      r = checkCode(entry.code, { csp: APP_CSP });
      if (dry && r.item && (r.type === "boost" || r.type === "app")) {
        try { r = mergeDryRun(r, await dryRun(r.type, r.item), r.type); }
        catch (err) { r = { ...r, dryRun: { ran: false, error: err.message } }; }
      }
      if (r.type && r.type !== entry.type) r = { ...r, verdict: "blocked", reasons: [...r.reasons, { level: "block", text: `The feed calls it a ${entry.type}, but its code is a ${r.type}` }] };
      reports.set(hash, r);
    }
    state.checks[entry.key] = { hash, verdict: r.verdict, at: Date.now() };
    save();
    return r;
  }
  const lastCheck = (e) => { const c = state.checks[e.key]; return c && c.hash === codeHash(e.code) ? c.verdict : null; };

  // ---------- Pages ----------
  const { esc, token } = K;
  const T = `t=${token}`;
  const q = (k) => encodeURIComponent(k);
  const VERDICT = { safe: ["No problems found", "ok"], caution: ["Caution", "warn"], blocked: ["Blocked", "bad"] };
  const badge = (v) => (v ? `<span class="mk-badge ${VERDICT[v][1]}" data-verdict="${v}">${VERDICT[v][0]}</span>` : `<span class="mk-badge" data-verdict="none">Not checked</span>`);
  const stars = (n) => "★".repeat(Math.round(n)) + "☆".repeat(5 - Math.round(n));
  const STYLE = `
    .mk-tabs { display: flex; gap: 6px; flex-wrap: wrap; margin: 0 0 14px; }
    .mk-tabs a { text-decoration: none; }
    .mk-item { padding: 12px 14px; }
    .mk-item h3 { margin: 0; font: 600 14.5px/1.3 var(--gp-ui); display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .mk-item h3 a { color: var(--gp-text-1); text-decoration: none; } .mk-item h3 a:hover { color: var(--gp-accent-ink); }
    .mk-meta { margin: 4px 0 6px; font-size: 12px; color: var(--gp-text-3); display: flex; gap: 10px; flex-wrap: wrap; }
    .mk-desc { margin: 0 0 8px; font-size: 13px; color: var(--gp-text-2); }
    .mk-type, .mk-tag, .mk-badge { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 999px; font: 600 10.5px/1 var(--gp-ui); letter-spacing: .04em;
      background: var(--gp-hover); color: var(--gp-text-2); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
    .mk-tag { font-weight: 500; letter-spacing: 0; }
    .mk-badge.ok { background: rgba(70,167,88,.18); color: #6fd384; } .mk-badge.warn { background: rgba(255,197,61,.16); color: #ffcf5a; } .mk-badge.bad { background: rgba(229,72,77,.18); color: #ff7b80; }
    .mk-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .mk-report ul { margin: 6px 0 12px 18px; padding: 0; font-size: 13px; color: var(--gp-text-2); } .mk-report li { margin: 3px 0; }
    .mk-report li.block { color: #ff7b80; } .mk-report li.caution { color: #ffcf5a; } .mk-report code { font: 11.5px var(--gp-mono); color: var(--gp-text-3); }
    .mk-verdict { font: italic 600 26px/1.1 var(--gp-display); margin: 4px 0 8px; } .mk-verdict.ok { color: #6fd384; } .mk-verdict.warn { color: #ffcf5a; } .mk-verdict.bad { color: #ff7b80; }
    pre.mk-code, pre.mk-diff { max-height: 360px; overflow: auto; margin: 6px 0 12px; padding: 12px; border-radius: 12px; font: 12px/1.55 var(--gp-mono); white-space: pre-wrap; word-break: break-word;
      background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); color: var(--gp-text-2); }
    pre.mk-diff .add { color: #6fd384; background: rgba(70,167,88,.10); display: block; } pre.mk-diff .del { color: #ff7b80; background: rgba(229,72,77,.10); display: block; } pre.mk-diff .gap { color: var(--gp-text-3); display: block; }
    .mk-shots { display: flex; gap: 8px; overflow-x: auto; margin: 6px 0 10px; } .mk-shots img { height: 140px; border-radius: 10px; }
    .mk-form { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .mk-form select, .mk-form textarea { font: 13px var(--gp-ui); color: var(--gp-text-1); background: var(--gp-glass-1); border: 0; border-radius: 10px; padding: 8px 10px; box-shadow: inset 0 0 0 1px var(--gp-line-2); }
    .mk-form textarea { width: 100%; min-height: 60px; box-sizing: border-box; resize: vertical; }
    .mk-pub label { display: flex; gap: 8px; align-items: center; font-size: 13px; padding: 4px 6px; }
    .mk-note { margin: 0 0 14px; padding: 10px 14px; border-radius: 12px; font-size: 13px; background: var(--gp-accent-tint); }`;
  const notes = { installed: "Installed.", updated: "Updated to the feed's version.", removed: "Removed.", rated: "Thanks — your rating is saved on this computer.", reported: "Reported and hidden on this computer.",
    unreported: "Shown again.", "feed-added": "Feed added.", "feed-removed": "Feed removed.", refreshed: "Feeds refreshed.", copied: "Share code copied.", exported: "Feed JSON copied." };
  const noteOf = (n) => (n ? `<div class="mk-note"${n.startsWith("error:") ? ' style="background:var(--gp-danger-tint)"' : ""}>${esc(n.startsWith("error:") ? n.slice(6) : notes[n] ?? "")}</div>` : "");
  const wrap = (title, body) => K.html(K.page({ title, theme: store.theme, style: STYLE, body }));

  function itemCard(e) {
    const rec = installedRec(e.key);
    const mine = state.ratings[e.key];
    const newer = rec && cmpVersion(e.version, rec.version) > 0;
    return `<div class="card mk-item" data-key="${esc(e.key)}">
      <h3><span class="mk-type">${TYPE_LABEL[e.type]}</span><a class="mk-view" href="ghost://market/view?key=${q(e.key)}&${T}">${esc(e.name)}</a>${badge(lastCheck(e))}${rec ? `<span class="mk-badge ok mk-installed">Installed by you</span>` : ""}</h3>
      <div class="mk-meta"><span>by ${esc(e.author)}</span><span>v${esc(e.version)}</span>${e.rating ? `<span title="Feed rating">${stars(e.rating.average)} ${e.rating.average} (${e.rating.count})</span>` : ""}${mine ? `<span class="mk-yours">Your rating: ${stars(mine.stars)}</span>` : ""}${e.feed === "pasted" ? "<span>pasted code</span>" : ""}</div>
      <p class="mk-desc">${esc(e.description)}</p>
      <div class="mk-row">${e.tags.map((t) => `<a class="mk-tag" href="ghost://market?q=${q(t)}">${esc(t)}</a>`).join("")}<span style="flex:1"></span>
        ${newer ? `<a class="gp-btn gp-btn-primary sm mk-update" href="ghost://market/update?key=${q(e.key)}&${T}">Update to v${esc(e.version)}</a>` : ""}
        <a class="gp-btn ${rec ? "gp-btn-glass" : "gp-btn-primary"} sm mk-check" href="ghost://market/view?key=${q(e.key)}&${T}">${rec ? "Details" : "Check & install"}</a>
        <a class="gp-btn gp-btn-ghost sm mk-report-btn" href="ghost://market/report?key=${q(e.key)}&${T}" title="Mark it as bad and hide it on this computer">Report</a></div></div>`;
  }

  async function listPage(url) {
    const type = TYPES.includes(url.searchParams.get("type")) ? url.searchParams.get("type") : "";
    const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const showHidden = url.searchParams.has("hidden");
    const all = [...(await entries()).values()];
    const hiddenCount = all.filter((e) => state.reports[e.key]).length;
    const tag = (url.searchParams.get("tag") ?? "").trim().toLowerCase();
    const shown = all.filter((e) => (showHidden ? state.reports[e.key] : !state.reports[e.key]) && (!type || e.type === type) && (!tag || e.tags.includes(tag))
      && (!query || `${e.name} ${e.author} ${e.description} ${e.tags.join(" ")}`.toLowerCase().includes(query)));
    const tab = (t, label) => `<a class="gp-chip${type === t ? " is-selected" : ""}" href="ghost://market${t ? `?type=${t}` : ""}">${label}</a>`;
    // Audience filters: an exact tag (the starter feed tags items ib-myp, coding or gaming).
    const tagChip = (t, label) => `<a class="gp-chip mk-tagchip${tag === t ? " is-selected" : ""}" href="ghost://market${tag === t ? (type ? `?type=${type}` : "") : `?${type ? `type=${type}&` : ""}tag=${t}`}">${label}</a>`;
    const feeds = sources().map((s) => { const c = cache.get(s); return `<div class="row"><div class="main"><a>${esc(c?.title ?? s)}</a><small${c?.error ? ' class="err"' : ""}>${esc(s === "starter" ? "Built in (market/index.json)" : s)} · ${c?.error ? esc(`Couldn't load: ${c.error}`) : `${c?.items.length ?? 0} items${c?.errors.length ? ` · ${c.errors.length} skipped` : ""}`}</small></div>
      ${s === "starter" ? "" : `<div class="actions"><a class="gp-ibtn sm del mk-feed-del" title="Remove feed" aria-label="Remove feed" href="ghost://market/remove-feed?url=${q(s)}&${T}">${K.ICON.x}</a></div>`}</div>`; }).join("");
    return wrap("Marketplace", `
      <h1>Marketplace<span>.</span></h1><p class="lede">Skills, companions, boosts and apps other people made. Before anything is installed, Ghost-Prime checks it on this computer — what it says, what its code does, and (for boosts and apps) what it tries when it runs in a sealed-off sandbox — and shows you what it will be able to do.</p>
      ${noteOf(url.searchParams.get("n") ?? "")}
      <div class="mk-tabs">${tab("", "All")}${tab("skill", "Skills")}${tab("companion", "Companions")}${tab("boost", "Boosts")}${tab("app", "Apps")}
        <span style="width:8px"></span>${tagChip("ib-myp", "IB MYP")}${tagChip("coding", "Coding")}${tagChip("gaming", "Gaming")}
        <span style="flex:1"></span><a class="gp-chip" href="ghost://market/publish?${T}">Share yours</a><a class="gp-chip" href="ghost://market/refresh?${T}">Refresh</a></div>
      <form class="bar" method="get" action="ghost://market">${type ? `<input type="hidden" name="type" value="${type}">` : ""}<label class="search">${K.ICON.search}<input name="q" value="${esc(query)}" placeholder="Search the marketplace" autocomplete="off"></label></form>
      ${showHidden ? `<p class="lede">Reported items (hidden). <a href="ghost://market" style="color:var(--gp-accent-ink)">Back</a></p>` : ""}
      <div id="mk-list">${shown.map(itemCard).join("") || `<div class="card">${K.emptyState(showHidden ? "Nothing reported." : "Nothing here yet.", "Add a feed below, or paste a share code.")}</div>`}</div>
      ${!showHidden && hiddenCount ? `<p class="lede"><a class="mk-show-hidden" href="ghost://market?hidden=1" style="color:var(--gp-text-3)">${hiddenCount} reported item${hiddenCount === 1 ? "" : "s"} hidden</a></p>` : ""}
      <div class="card danger-zone"><h2>Install from a share code</h2><p>Paste a code someone shared (it starts with <code class="gp-code">ghostprime-skill:v1:</code>, <code class="gp-code">ghostprime-companion:v1:</code>, <code class="gp-code">ghostprime-boost:v1:</code> or <code class="gp-code">ghostprime-app:v1:</code>). It's checked before anything is added.</p>
        <form method="post" action="ghost://market/inspect" class="bar" style="margin:0"><input type="hidden" name="t" value="${token}"><label class="search"><input name="code" placeholder="ghostprime-…:v1:…" autocomplete="off" required></label><button class="gp-btn gp-btn-primary sm" type="submit">Check it</button></form></div>
      <div class="card"><p class="day">Feeds</p>${feeds}
        <form method="post" action="ghost://market/add-feed" class="bar" style="margin:8px"><input type="hidden" name="t" value="${token}"><label class="search"><input name="url" type="url" placeholder="https://… a market feed (index.json)" autocomplete="off" required spellcheck="false"></label><button class="gp-btn gp-btn-glass sm" type="submit">Add feed</button></form></div>`);
  }

  function contentPreview(type, item) {
    if (type === "skill") return `<p class="day">Steps</p><pre class="mk-code">${esc(item.steps.map((s, i) => `${i + 1}. ${s}`).join("\n"))}</pre>`;
    if (type === "companion") return `<p class="day">Instructions</p><pre class="mk-code">${esc(`${item.emoji} ${item.name} — ${item.role}\n\n${item.instructions}${item.task ? `\n\nDefault task: ${item.task}` : ""}`)}</pre>`;
    if (type === "boost") return `<p class="day">For ${esc(item.host)}</p>${item.css.trim() ? `<pre class="mk-code">${esc(item.css)}</pre>` : ""}${item.js.trim() ? `<p class="day">JavaScript</p><pre class="mk-code">${esc(item.js)}</pre>` : ""}`;
    return `<p class="day">HTML</p><pre class="mk-code">${esc(item.html.slice(0, 20000))}${item.html.length > 20000 ? "\n…" : ""}</pre>`;
  }
  function reportHtml(r) {
    const [label, cls] = VERDICT[r.verdict];
    const dry = r.dryRun ? (r.dryRun.ran ? `Dry run: ran in a hidden sandbox with the network blocked${r.dryRun.network?.length ? ` — it tried ${r.dryRun.network.length} request${r.dryRun.network.length === 1 ? "" : "s"}` : " — no network attempts"}.` : `Dry run: couldn't run (${esc(r.dryRun.error ?? "")}).`)
      : r.type === "boost" || r.type === "app" ? "Dry run: not run." : "Dry run: not needed (no code).";
    return `<div class="card danger-zone mk-report" id="report"><h2>Safety check</h2>
      <p class="mk-verdict ${cls}" id="verdict" data-verdict="${r.verdict}">${label}</p>
      ${r.capabilities?.caps?.length ? `<div class="mk-caps" id="capabilities" data-caps="${esc(r.capabilities.caps.join(","))}"><p><b>This app asks for: ${esc(r.capabilities.caps.join(", "))}</b>${r.capabilities.caps.includes("agent") ? ` · agent sites: ${esc(r.capabilities.sites.join(", ") || "any site")}` : ""}</p>
        <p style="font-size:13px">Installing grants none of it: the app asks you to allow these the first time it opens, and you can revoke them on ghost://apps.</p></div>` : ""}
      ${r.reasons.length ? `<ul class="mk-reasons">${r.reasons.map((x) => `<li class="${x.level}">${x.level === "block" ? "✕" : "!"} ${esc(x.text)}${x.sample ? ` <code>${esc(x.sample)}</code>` : ""}</li>`).join("")}</ul>` : `<p>Nothing risky found in its ${r.type === "boost" || r.type === "app" ? "code" : "instructions"}.</p>`}
      <p>${dry}</p>
      ${r.can?.length ? `<h2>What it will be able to do</h2><ul class="mk-can">${r.can.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}</div>`;
  }

  async function viewPage(url, key) {
    const e = (await entries()).get(key);
    if (!e) return K.back("ghost://market?n=" + q("error:That item isn't in any feed any more."));
    const r = await check(e);
    const rec = installedRec(key);
    const mine = state.ratings[key];
    const newer = rec && cmpVersion(e.version, rec.version) > 0;
    const hidden = !!state.reports[key];
    const installBtn = r.verdict === "blocked"
      ? `<p class="mk-blocked">This can't be installed: the check found something dangerous.</p>`
      : rec ? (newer ? `<a class="gp-btn gp-btn-primary sm mk-update" href="ghost://market/update?key=${q(key)}&${T}">Update to v${esc(e.version)}</a>` : `<span class="mk-badge ok mk-installed">Installed by you · v${esc(rec.version)}</span>`)
        : `<form method="post" action="ghost://market/install" style="margin:0"><input type="hidden" name="t" value="${token}"><input type="hidden" name="key" value="${esc(key)}"><button class="gp-btn gp-btn-primary sm" id="install" type="submit">${r.verdict === "caution" ? "Install anyway" : "Install"}</button></form>`;
    return wrap(e.name, `
      <p class="lede"><a href="ghost://market" style="color:var(--gp-accent-ink)">← Marketplace</a></p>
      <h1>${esc(e.name)}<span>.</span></h1>
      <div class="mk-meta"><span class="mk-type">${TYPE_LABEL[e.type]}</span><span>by ${esc(e.author)}</span><span>v${esc(e.version)}</span>${e.rating ? `<span>Feed rating ${stars(e.rating.average)} ${e.rating.average} (${e.rating.count})</span>` : ""}${mine ? `<span class="mk-yours">Your rating: ${stars(mine.stars)}</span>` : ""}${rec ? "<span>Installed by you</span>" : ""}</div>
      ${noteOf(url.searchParams.get("n") ?? "")}
      <p class="lede">${esc(e.description)}</p>
      ${e.screenshots.length ? `<div class="mk-shots">${e.screenshots.map((s) => `<img src="${esc(s)}" alt="" loading="lazy" referrerpolicy="no-referrer">`).join("")}</div>` : ""}
      ${reportHtml(r)}
      <div class="mk-row" style="margin-bottom:18px">${installBtn}
        <a class="gp-btn gp-btn-glass sm" href="ghost://market/copy?key=${q(key)}&${T}">Copy share code</a>
        ${rec ? `<a class="gp-btn gp-btn-ghost sm mk-uninstall" href="ghost://market/uninstall?key=${q(key)}&${T}">Remove</a>` : ""}
        <a class="gp-btn gp-btn-ghost sm mk-report-btn" href="ghost://market/${hidden ? "unreport" : "report"}?key=${q(key)}&${T}">${hidden ? "Unreport" : "Report"}</a></div>
      ${r.item ? `<div class="card danger-zone">${contentPreview(e.type, r.item)}</div>` : ""}
      <div class="card danger-zone"><h2>Your rating</h2><p>Kept on this computer only.</p>
        <form method="post" action="ghost://market/rate" class="mk-form"><input type="hidden" name="t" value="${token}"><input type="hidden" name="key" value="${esc(key)}">
          <select name="stars" aria-label="Stars">${[5, 4, 3, 2, 1].map((n) => `<option value="${n}"${(mine?.stars ?? 5) === n ? " selected" : ""}>${stars(n)} ${n}</option>`).join("")}</select>
          <textarea name="review" maxlength="280" placeholder="A short review (optional)">${esc(mine?.review ?? "")}</textarea>
          <button class="gp-btn gp-btn-glass sm" type="submit">Save rating</button></form></div>`);
  }

  async function updatePage(url, key) {
    const e = (await entries()).get(key);
    const rec = installedRec(key);
    if (!e || !rec) return K.back(`ghost://market/view?key=${q(key)}&${T}`);
    const r = await check(e);
    let before = [];
    try { before = linesOf(rec.type, checkCode(rec.code).item); } catch {}
    const diff = compactDiff(diffLines(before, linesOf(e.type, r.item)));
    const line = (d) => (d.op === "…" ? `<span class="gap">…</span>` : `<span class="${d.op === "+" ? "add" : d.op === "-" ? "del" : ""}">${d.op} ${esc(d.line)}</span>`);
    return wrap(`Update ${e.name}`, `
      <p class="lede"><a href="ghost://market/view?key=${q(key)}&${T}" style="color:var(--gp-accent-ink)">← ${esc(e.name)}</a></p>
      <h1>Update<span>.</span></h1><p class="lede">${esc(e.name)}: v${esc(rec.version)} → v${esc(e.version)}. Here's what changes, checked again.</p>
      <div class="card danger-zone"><h2>What changes</h2><pre class="mk-diff" id="diff">${diff.map(line).join("") || "No changes in the content."}</pre></div>
      ${reportHtml(r)}
      ${r.verdict === "blocked" ? `<p class="mk-blocked">This update can't be installed: the check found something dangerous. Your current version stays.</p>`
        : `<form method="post" action="ghost://market/apply-update"><input type="hidden" name="t" value="${token}"><input type="hidden" name="key" value="${esc(key)}"><button class="gp-btn gp-btn-primary sm" id="apply-update" type="submit">Apply update</button></form>`}`);
  }

  function localItems() {
    const out = [];
    for (const s of skills.list()) out.push({ type: "skill", id: s.id, name: s.name, item: s });
    for (const c of companions()?.companions.list() ?? []) out.push({ type: "companion", id: c.id, name: c.name, item: c });
    for (const b of boosts()?.boosts.list() ?? []) out.push({ type: "boost", id: b.id, name: `${b.name} (${b.host})`, item: { ...b, description: b.prompt } });
    for (const a of appsStore()?.list() ?? []) if (a.status === "ready" && appsStore().hasHtml(a.id)) out.push({ type: "app", id: a.id, name: a.name, item: { name: a.name, description: a.prompt, html: appsStore().html(a.id) } });
    return out;
  }
  function publishPage(url, exported = null) {
    const list = localItems();
    return wrap("Share to the marketplace", `
      <p class="lede"><a href="ghost://market" style="color:var(--gp-accent-ink)">← Marketplace</a></p>
      <h1>Share yours<span>.</span></h1><p class="lede">Copy a share code to send one thing, or tick several and export a feed: a JSON file you host anywhere (a GitHub gist works — use its "Raw" link). Anyone can add that link as a feed. There are no accounts and nothing is uploaded by Ghost-Prime.</p>
      ${noteOf(url.searchParams.get("n") ?? "")}
      ${exported ? `<div class="card danger-zone"><h2>Your feed JSON</h2><p>Copied. Save it as index.json and host it; add its https link as a feed.</p><pre class="mk-code" id="feed-json">${esc(exported)}</pre></div>` : ""}
      <form method="post" action="ghost://market/export" class="card danger-zone mk-pub"><input type="hidden" name="t" value="${token}">
        ${TYPES.map((t) => { const of = list.filter((x) => x.type === t); return of.length ? `<p class="day">${TYPE_LABEL[t]}s</p>${of.map((x) => `<label><input type="checkbox" name="pick" value="${t}:${esc(x.id)}"> <span style="flex:1">${esc(x.name)}</span>
          <a class="gp-btn gp-btn-ghost sm mk-copy" href="ghost://market/copy?type=${t}&id=${q(x.id)}&${T}">Copy share code</a></label>`).join("")}` : ""; }).join("") || K.emptyState("Nothing to share yet.", "Make a skill, companion, boost or app first.")}
        <div class="bar" style="margin:12px 0 0"><label class="search"><input name="author" placeholder="Your name as author (optional)" autocomplete="off"></label><button class="gp-btn gp-btn-primary sm" type="submit">Export to feed JSON</button></div></form>`);
  }

  async function page(url, { action, form }) {
    if (url.host !== "market") return null;
    const p = (k) => form?.get(k) ?? url.searchParams.get(k) ?? "";
    const key = p("key");
    const err = (m, to = "ghost://market") => K.back(`${to}${to.includes("?") ? "&" : "?"}n=${q(`error:${m}`)}`);
    try {
      switch (action) {
        case "": return await listPage(url);
        case "view": return await viewPage(url, key);
        case "update": return await updatePage(url, key);
        case "publish": return publishPage(url);
        case "refresh": await entries(true); return K.back("ghost://market?n=refreshed");
        case "install": case "apply-update": {
          const e = (await entries()).get(key);
          if (!e) return err("That item isn't in any feed any more.");
          const view = `ghost://market/view?key=${q(key)}&${T}`;
          const r = await check(e); // always checked again right before installing
          if (r.verdict === "blocked" || !r.item) return err("It didn't pass the safety check, so it wasn't installed.", view);
          const rec = state.installed[key];
          if (action === "install" && installedRec(key)) return K.back(view);
          const localId = installLocal(e.type, r.item, action === "apply-update" ? rec : null);
          state.installed[key] = { key, type: e.type, localId, name: e.name, version: e.version, code: e.code, feed: e.feed, at: Date.now() };
          save();
          return K.back(`${view}&n=${action === "install" ? "installed" : "updated"}`);
        }
        case "uninstall": uninstall(key); return K.back(`ghost://market/view?key=${q(key)}&${T}&n=removed`);
        case "rate": {
          const n = Math.round(Number(p("stars")));
          if (!(n >= 1 && n <= 5)) return err("Pick 1 to 5 stars.", `ghost://market/view?key=${q(key)}&${T}`);
          state.ratings[key] = { stars: n, review: String(p("review")).replace(/\s+/g, " ").trim().slice(0, 280), at: Date.now() };
          save();
          return K.back(`ghost://market/view?key=${q(key)}&${T}&n=rated`);
        }
        case "report": state.reports[key] = { at: Date.now() }; save(); return K.back("ghost://market?n=reported");
        case "unreport": delete state.reports[key]; save(); return K.back("ghost://market?n=unreported");
        case "add-feed": {
          const u = feedUrlOk(p("url"));
          if (!u) return err("A feed needs an https:// address.");
          if (!state.feeds.includes(u)) { if (state.feeds.length >= MAX_FEEDS) return err("That's enough feeds; remove one first."); state.feeds.push(u); save(); }
          const f = await loadSource(u, true);
          return f.error ? err(`Added, but it couldn't be loaded: ${f.error}`) : K.back("ghost://market?n=feed-added");
        }
        case "remove-feed": state.feeds = state.feeds.filter((f) => f !== p("url")); cache.delete(p("url")); save(); return K.back("ghost://market?n=feed-removed");
        case "inspect": {
          const code = String(p("code")).trim();
          const type = codeType(code);
          if (!type) return err("That isn't a Ghost-Prime share code.");
          const r = checkCode(code, { csp: APP_CSP });
          const k = `${type}:code-${codeHash(code)}`;
          pasted.set(k, { id: k.split(":")[1], key: k, type, name: r.item?.name || "Pasted code", author: "shared with you", description: r.item?.description ?? r.item?.role ?? "", version: "1.0.0", code, tags: [], screenshots: [], rating: null, feed: "pasted" });
          return K.back(`ghost://market/view?key=${q(k)}&${T}`);
        }
        case "copy": {
          let code = "";
          if (key) code = (await entries()).get(key)?.code ?? "";
          else { const x = localItems().find((i) => i.type === p("type") && i.id === p("id")); if (x) code = encodeItem(x.type, x.item); }
          if (!code) return err("Nothing to copy.");
          copy?.(code);
          return K.back(key ? `ghost://market/view?key=${q(key)}&${T}&n=copied` : `ghost://market/publish?${T}&n=copied`);
        }
        case "export": {
          const picks = new Set(form?.getAll("pick") ?? []);
          const chosen = localItems().filter((x) => picks.has(`${x.type}:${x.id}`));
          if (!chosen.length) return err("Tick at least one thing to export.", `ghost://market/publish?${T}`);
          const author = String(p("author")).trim().slice(0, 60);
          const json = JSON.stringify(exportFeed(chosen.map((x) => ({ type: x.type, item: x.item, author })), { author }), null, 2);
          copy?.(json);
          return publishPage(url, json);
        }
        default: return K.back("ghost://market");
      }
    } catch (e) { return err(e.message || String(e)); }
  }

  // ---------- The command palette ----------
  const commands = () => [
    { id: "market", title: "Open the marketplace", sub: "Browse, check and install skills, companions, boosts and apps", group: "Create", icon: "skill", run: () => openInternal("market"),
      keywords: "market marketplace store share install skills companions boosts apps feed gallery community" },
    { id: "market-share", title: "Share to the marketplace…", sub: "Copy share codes or export a feed", group: "Create", icon: "code", run: () => openInternal("market", `/publish?t=${token}`),
      keywords: "share publish export feed share code marketplace" },
  ];

  return { page, commands, check, entries, state: () => state };
}
