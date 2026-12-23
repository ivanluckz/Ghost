import path from "node:path";
import { net, clipboard, ClipboardItem, Notification } from "electron";
import { internalKit as K } from "./internal.js";
import { UserScripts, LIMITS, TEMPLATE, parseMeta, matches, grantedApis, pageWorld, unsupportedGrants, connectAllowed, compareVersions } from "./userscripts.js";

// Userscripts, like Tampermonkey (electron/userscripts.js): the main process's side. Off until
// settings.userscripts is on; then tabs' pages get their scripts from electron/userscripts-preload.cjs,
// opening a .user.js address shows the install card instead of the file, and GM calls that need
// the main process (values, GM_xmlhttpRequest, tabs, notifications, the clipboard) come here.
// Every one is checked again: the sender must be a tab, the script on, granted that function and
// matching the frame's real address (not one the page claims).
// ghost://userscripts, like the other ghost:// pages, has no script: every action is a
// token-carrying link or form performed here before redirecting back. Nothing is installed or
// changed in what a script may do without the confirmation card, which lists where it runs, what
// it grants, which sites it can reach (@connect) and the files it loads (@require). The agent has
// no tool for any of this.
//
// setupUserscripts({ session, root, ipcMain, tabs, dir, settings, saveSettings, theme(), openInternal,
//   isAppPage(url) → true for the browser's own file:// pages (the new tab), which scripts never touch })
//   → { store, page(url, { action, form }) → Response | Promise | null, commands() }

const USER_JS = /\.user\.js$/i;
const RUN_AT_LABEL = { "document-start": "before the page's own scripts", "document-end": "when the page's HTML is ready", "document-idle": "after the page has loaded" };

export function setupUserscripts({ session: ses, root, ipcMain, tabs, dir, settings, saveSettings, theme = () => "night", openInternal, isAppPage = () => false }) {
  const store = new UserScripts(dir);
  ses.registerPreloadScript({ type: "frame", id: "gp-userscripts", matches: ["http://*/*", "https://*/*", "file:///*"], filePath: path.join(root, "electron/userscripts-preload.cjs") });
  const on = () => !!settings.userscripts;
  const isTab = (wc) => { for (const t of tabs.tabs.values()) if (t.wc === wc) return true; return false; };
  const runsOn = (url) => /^(https?|file):/i.test(url) && !isAppPage(url);

  // ---------- Putting scripts into pages ----------

  const info = (s) => ({ script: { name: s.meta.name, namespace: s.meta.namespace, version: s.meta.version, description: s.meta.description, author: s.meta.author,
    matches: s.meta.match, includes: s.meta.include, excludes: s.meta.exclude, grant: s.meta.grant, "run-at": s.meta.runAt, connects: s.meta.connect },
    scriptMetaStr: s.meta.raw, scriptHandler: "Ghost-Prime", version: "1.0" });
  const runnable = (s) => {
    const apis = grantedApis(s.meta);
    return { id: s.id, name: s.meta.name, runAt: s.meta.runAt, page: pageWorld(s.meta), apis, info: info(s),
      code: [...s.requires.map((r) => `${r.code}\n;`), s.code].join("\n"),
      values: apis.includes("getValue") || apis.includes("listValues") ? store.values(s.id) : {} };
  };
  // Asked synchronously by every tab frame as it starts, so with the feature off it's answered at once.
  ipcMain.on("userscripts:for", (e) => {
    let out = [];
    try {
      const url = on() && isTab(e.sender) ? e.senderFrame?.url ?? "" : "";
      if (url && runsOn(url)) out = store.forUrl(url, { top: !e.senderFrame.parent }).map(runnable);
    } catch (err) { console.warn("[userscripts]", err?.message ?? err); }
    e.returnValue = out;
  });

  /** The script behind a GM call, when it may make it from the frame that sent it. */
  function caller(e, id, ...apis) {
    if (!on() || !isTab(e.sender)) return null;
    const s = store.get(id), url = e.senderFrame?.url ?? "";
    if (!s?.enabled || !runsOn(url) || !matches(s.meta, url)) return null;
    const granted = grantedApis(s.meta);
    return apis.some((a) => granted.includes(a)) ? { s, url, wc: e.sender } : null;
  }

  ipcMain.on("userscripts:value", (e, { id, key, value, del } = {}) => {
    const c = caller(e, id, "setValue", "deleteValue");
    if (!c) return;
    if (del) store.deleteValue(id, String(key));
    else if (!store.setValue(id, String(key), value)) console.warn(`[userscripts] ${c.s.meta.name}: a value wasn't saved (over ${LIMITS.values / 1000} KB, or not JSON)`);
  });

  ipcMain.handle("userscripts:xhr", (e, { id, details } = {}) => {
    const c = caller(e, id, "xmlhttpRequest");
    if (!c) return { error: "GM_xmlhttpRequest isn't allowed here.", status: 0 };
    return request(c.s, c.url, details ?? {}, c.wc.session);
  });

  // A script may open a few tabs, not a flood of them.
  const opened = new WeakMap();
  ipcMain.on("userscripts:open-tab", (e, { id, url, background } = {}) => {
    const c = caller(e, id, "openInTab");
    if (!c || !/^https?:\/\//i.test(String(url))) return;
    const now = Date.now(), recent = (opened.get(c.wc) ?? []).filter((t) => now - t < 10_000);
    if (recent.length >= 5) return;
    opened.set(c.wc, [...recent, now]);
    tabs.create(String(url), { activate: !background });
  });
  ipcMain.on("userscripts:notify", (e, { id, title, text } = {}) => {
    const c = caller(e, id, "notification");
    if (c && Notification.isSupported()) new Notification({ title: String(title || c.s.meta.name).slice(0, 120), body: String(text ?? "").slice(0, 500) }).show();
  });
  ipcMain.on("userscripts:clipboard", (e, { id, data, type } = {}) => {
    if (!caller(e, id, "setClipboard")) return;
    const s = String(data ?? "").slice(0, LIMITS.response);
    // HTML goes on as one item with a plain copy beside it, so fields that only take text can paste it too
    // (Electron's clipboard is async and web-like, as in src/tools.js).
    const put = /html/i.test(type)
      ? clipboard.write([new ClipboardItem({ "text/html": new Blob([s], { type: "text/html" }), "text/plain": new Blob([s], { type: "text/plain" }) })])
      : clipboard.writeText(s);
    put.catch((err) => console.warn("[userscripts] clipboard:", err?.message ?? err));
  });
  // GM_registerMenuCommand: kept per tab page, for a menu a later version can show.
  const menus = new WeakMap();
  ipcMain.on("userscripts:menu", (e, { id, name, on: add } = {}) => {
    const c = caller(e, id, "registerMenuCommand");
    if (!c) return;
    const list = (menus.get(c.wc) ?? []).filter((m) => !(m.id === id && m.name === name));
    menus.set(c.wc, add ? [...list, { id, name: String(name).slice(0, 100) }].slice(-50) : list);
  });

  // GM_xmlhttpRequest, with the tab's cookies: the target, and every redirect on the way, must be
  // the page's own host or in the script's @connect list.
  function request(s, pageUrl, d, session) {
    return new Promise((resolve) => {
      const method = /^[a-z]{3,10}$/i.test(String(d.method ?? "GET")) ? String(d.method ?? "GET").toUpperCase() : "GET";
      let target = String(d.url ?? ""), req = null, hops = 0, done = false;
      const refused = (u) => ({ error: `Refused: ${hostOf(u) || u} isn't in this script's @connect list.`, status: 0, finalUrl: u });
      const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
      const timer = setTimeout(() => { try { req?.abort(); } catch {} finish({ error: "Timed out.", timeout: true, status: 0, finalUrl: target }); },
        Math.min(Math.max(Number(d.timeout) || 30_000, 1000), 120_000));
      if (!connectAllowed(s.meta, pageUrl, target)) return finish(refused(target));
      try { req = net.request({ method, url: target, session, redirect: "manual", useSessionCookies: !d.anonymous }); }
      catch (err) { return finish({ error: String(err?.message ?? err), status: 0 }); }
      for (const [k, v] of Object.entries(d.headers ?? {}).slice(0, 50)) { try { req.setHeader(String(k), String(v)); } catch {} }
      req.on("redirect", (_status, _method, next) => {
        if (++hops > 5 || !connectAllowed(s.meta, pageUrl, next)) { req.abort(); return finish(hops > 5 ? { error: "Too many redirects.", status: 0 } : refused(next)); }
        target = next;
        req.followRedirect();
      });
      req.on("response", (res) => {
        const chunks = [];
        let n = 0;
        res.on("data", (c) => { n += c.length; if (n > LIMITS.response) { req.abort(); finish({ error: "The response is too big.", status: 0 }); } else chunks.push(c); });
        res.on("end", () => finish({ status: res.statusCode, statusText: res.statusMessage, responseText: Buffer.concat(chunks).toString("utf8"), finalUrl: target,
          responseHeaders: Object.entries(res.headers).map(([k, v]) => `${k}: ${[v].flat().join(", ")}`).join("\r\n") }));
        res.on("error", (err) => finish({ error: String(err?.message ?? err), status: 0 }));
      });
      req.on("error", (err) => finish({ error: String(err?.message ?? err), status: 0, finalUrl: target }));
      if (d.data != null && !/^(GET|HEAD)$/.test(method)) req.write(String(d.data).slice(0, LIMITS.response));
      req.end();
    });
  }

  // ---------- Opening a .user.js ----------
  // With the feature on, a tab going to a .user.js file gets the install card instead of the raw
  // file. This sees every main-frame navigation (typed, clicked or opened), and the newer load
  // replaces the one to the file. With it off, nothing changes.
  tabs.on("created", (wc) => wc.on("did-start-navigation", (details, legacyUrl, _inPlace, legacyMain) => {
    const url = details?.url ?? legacyUrl;
    if (!on() || !(details?.isMainFrame ?? legacyMain) || details?.isSameDocument || !isUserJs(url)) return;
    setImmediate(() => { if (!wc.isDestroyed()) wc.loadURL(`ghost://userscripts?install=${encodeURIComponent(url)}`).catch(() => {}); });
  }));

  // ---------- Fetching scripts ----------

  async function fetchText(url, base) {
    let u;
    try { u = new URL(url, base); } catch { throw new Error("That isn't a web address."); }
    if (!/^(https?|file):$/.test(u.protocol)) throw new Error("Userscripts come from http, https or file addresses.");
    const res = await ses.fetch(u.href, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`${u.host || "The file"} answered ${res.status} for ${u.href}.`);
    const reader = res.body?.getReader();
    const chunks = [];
    let n = 0;
    for (;;) {
      const { done, value } = reader ? await reader.read() : { done: true };
      if (done) break;
      n += value.length;
      if (n > LIMITS.code) { reader.cancel().catch(() => {}); throw new Error(`${u.href} is too big for a userscript.`); }
      chunks.push(value);
    }
    return { url: u.href, text: Buffer.concat(chunks).toString("utf8") };
  }

  // Scripts waiting on the confirmation card, by a random id: what's installed is exactly what was shown.
  const pending = new Map();
  function hold(item) {
    const id = Math.random().toString(36).slice(2, 12);
    pending.set(id, item);
    while (pending.size > 20) pending.delete(pending.keys().next().value);
    return id;
  }

  // ---------- ghost://userscripts ----------

  const { esc, token } = K;
  const go = (q = "") => K.back(`ghost://userscripts${q}`);
  const note = (n) => go(`?n=${encodeURIComponent(n)}`);
  // Synchronously null for other pages, so it can sit in main.js's chain of page handlers.
  const page = (url, o) => (url.host === "userscripts" ? handle(url, o) : null);

  async function handle(url, { action, form }) {
    const p = (k) => form?.get(k) ?? url.searchParams.get(k);
    const id = p("id");
    const s = id ? store.get(id) : null;
    try {
      if (action === "switch") { settings.userscripts = p("on") === "1"; saveSettings(); return go(); }
      if (action === "toggle" && s) { store.setEnabled(id, !s.enabled); return go(`?n=toggled#s-${id}`); }
      if (action === "remove" && s) { store.remove(id); return note("removed"); }
      if (action === "install") {
        const item = pending.get(p("p") ?? "");
        if (!item) return note("error:That install card expired. Open the script again.");
        // @require files are fetched now, after the user confirmed, and kept with the script: never at run time.
        const requires = [];
        for (const r of item.meta.require.slice(0, LIMITS.requires)) requires.push({ url: r, code: (await fetchText(r, item.source || undefined)).text });
        const saved = item.target ? store.update(item.target, item.code, { requires, source: item.source || undefined }) : store.install(item.code, { source: item.source, requires });
        pending.delete(p("p"));
        return go(`?n=${item.target ? "updated" : "installed"}#s-${saved.id}`);
      }
      if (action === "save" && form) {
        const code = form.get("code") ?? "";
        const meta = parseMeta(code);
        if (!meta?.name) return K.html(render(url, { draft: { id, code, error: "It needs a // ==UserScript== header with an @name." } }));
        // An edit that keeps what the script may do saves straight away; a new script, or one that
        // now runs elsewhere, grants more, reaches other sites or loads other files, is confirmed first.
        if (s && samePowers(s.meta, meta)) { store.update(id, code); return go(`?n=saved#s-${id}`); }
        return go(`?confirm=${hold({ code, meta, source: s?.source ?? "", target: s?.id ?? store.same(meta)?.id ?? null, edit: true })}`);
      }
      if (action === "check" && s) {
        const where = s.meta.updateURL || s.meta.downloadURL || (/^https?:/i.test(s.source) ? s.source : "");
        if (!where) return note(`error:${s.meta.name} doesn't say where its updates are (no @updateURL or @downloadURL).`);
        const first = await fetchText(where);
        const latest = parseMeta(first.text);
        if (!latest?.version || compareVersions(latest.version, s.meta.version) <= 0) return go(`?n=uptodate#s-${id}`);
        // @updateURL is often a .meta.js with just the header; the script itself is at @downloadURL.
        const codeUrl = s.meta.downloadURL || where;
        const fresh = codeUrl === where ? first : await fetchText(codeUrl);
        const meta = parseMeta(fresh.text);
        if (!meta?.name) return note(`error:${codeUrl} isn't a userscript.`);
        return go(`?confirm=${hold({ code: fresh.text, meta, source: fresh.url, target: s.id, from: s.meta.version })}`);
      }
    } catch (err) {
      return note(`error:${err.message}`);
    }
    if (action) return go();
    // Opened from a link (or a .user.js tab): fetch it and show the card. Nothing is saved yet.
    const from = url.searchParams.get("install");
    if (from) {
      try {
        const got = await fetchText(from.trim());
        const meta = parseMeta(got.text);
        if (!meta?.name) return K.html(render(url, { error: `${got.url} isn't a userscript: it has no // ==UserScript== header with an @name.` }));
        const same = store.same(meta);
        return K.html(render(url, { card: { id: hold({ code: got.text, meta, source: got.url, target: same?.id ?? null, from: same?.meta.version }) } }));
      } catch (err) { return K.html(render(url, { error: err.message })); }
    }
    return K.html(render(url));
  }

  // ---------- Rendering ----------

  const list = (items, empty) => (items.length ? `<ul class="us-list">${items.map((x) => `<li><code class="gp-code">${esc(x)}</code></li>`).join("")}</ul>` : `<p class="hint">${empty}</p>`);
  const where = (m) => [...m.match, ...m.include];

  function confirmCard(cid) {
    const item = pending.get(cid);
    if (!item) return '<div class="confirm" role="alert"><p>That install card expired. Open the script again.</p></div>';
    const m = item.meta, old = item.target ? store.get(item.target) : null;
    const apis = pageWorld(m) ? [] : m.grant.filter((g) => g !== "none");
    const odd = unsupportedGrants(m);
    const head = item.edit ? (old ? `Save your changes to <b>${esc(m.name)}</b>?` : `Add the script <b>${esc(m.name)}</b>?`)
      : old ? `Update <b>${esc(m.name)}</b>${item.from ? ` from ${esc(item.from)}` : ""} to ${esc(m.version || "this version")}?` : `Install the userscript <b>${esc(m.name)}</b>?`;
    const anyHost = m.connect.some((c) => c.trim() === "*");
    const lines = item.code.split("\n").length;
    return `<div class="confirm install" data-pending="${cid}"><p>${head} Read what it may do before you say yes: it runs on the pages below with your logins.</p>
      <dl class="us-facts">
        <dt>Name</dt><dd class="name">${esc(m.name)}${m.version ? ` <i class="ver">${esc(m.version)}</i>` : ""}</dd>
        ${m.description ? `<dt>Description</dt><dd>${esc(m.description)}</dd>` : ""}${m.author ? `<dt>Author</dt><dd>${esc(m.author)}</dd>` : ""}
        <dt>From</dt><dd class="src">${item.source ? `<code class="gp-code">${esc(item.source)}</code>` : "Written here"}</dd>
        <dt>Runs on</dt><dd class="where">${list(where(m), "<b>No @match or @include</b>, so it won't run anywhere.")}${m.exclude.length || m.excludeMatch.length ? `<small>Not on:</small>${list([...m.exclude, ...m.excludeMatch], "")}` : ""}</dd>
        <dt>When</dt><dd>${esc(RUN_AT_LABEL[m.runAt])} (${esc(m.runAt)})${m.noframes ? ", top page only" : ""}</dd>
        <dt>Permissions</dt><dd class="grants">${apis.length ? `${list(apis, "")}<small>It runs in its own sandbox next to the page, sharing the page's DOM but not its JavaScript.</small>`
          : "None: <code class=\"gp-code\">@grant none</code>. It runs inside the page itself, like the page's own code."}${odd.length ? `<small>Ghost-Prime doesn't provide ${odd.map(esc).join(", ")}; the script may not work fully.</small>` : ""}</dd>
        ${grantedApis(m).includes("xmlhttpRequest") ? `<dt>Can reach</dt><dd class="connect">${m.connect.length ? `<ul class="us-list">${m.connect.map((c) => c.trim() === "*"
          ? '<li class="danger" data-any="1"><b>* — any website</b>, with your logins there</li>' : `<li><code class="gp-code">${esc(c)}</code></li>`).join("")}</ul>` : ""}
          <small>${anyHost ? "<b>This script can send and read requests to every site.</b> Only install it if you trust its author." : "And the site of the page it's on. Other sites are refused."}</small></dd>` : ""}
        ${m.require.length ? `<dt>Also loads</dt><dd class="requires">${list(m.require, "")}<small>Downloaded once now and kept with the script; never fetched as pages load.</small></dd>` : ""}
      </dl>
      <details class="code"><summary>Show the code (${lines} line${lines === 1 ? "" : "s"})</summary><pre class="gp-code">${esc(item.code)}</pre></details>
      ${on() ? "" : "<p class=\"hint\">Userscripts are off, so it won't run until you turn them on.</p>"}
      <div class="btns"><a class="gp-btn gp-btn-glass sm cancel" href="ghost://userscripts">Cancel</a>
        <a class="gp-btn gp-btn-primary sm allow" href="ghost://userscripts/install?p=${cid}&t=${token}">${item.edit ? (old ? "Save" : "Add it") : old ? "Update" : "Install"}</a></div></div>`;
  }

  function editor(url, draft) {
    const editId = draft?.id ?? url.searchParams.get("edit");
    const s = editId ? store.get(editId) : null;
    if (!s && !url.searchParams.has("new") && !draft) return "";
    const code = draft?.code ?? s?.code ?? TEMPLATE;
    return `<div class="card danger-zone editor"><h2>${s ? `Edit ${esc(s.meta.name)}` : "New script"}</h2>
      ${draft?.error ? `<div class="confirm" role="alert"><p>${esc(draft.error)}</p></div>` : ""}
      <form method="post" action="ghost://userscripts/save"><input type="hidden" name="t" value="${token}">${s ? `<input type="hidden" name="id" value="${s.id}">` : ""}
        <textarea name="code" rows="22" spellcheck="false" autofocus>${esc(code)}</textarea>
        <p class="hint">The header is read again when you save. ${s ? "If the script would then run on other pages, get more permissions, reach other sites or load other files, you'll confirm that first." : "You'll see what it may do and confirm before it's added."}</p>
        <div class="btns"><button class="gp-btn gp-btn-primary sm" type="submit">Save</button><a class="gp-btn gp-btn-glass sm" href="ghost://userscripts">Cancel</a></div></form></div>`;
  }

  function scriptRow(s) {
    const m = s.meta, w = where(m);
    const canUpdate = !!(m.updateURL || m.downloadURL || /^https?:/i.test(s.source));
    const powers = pageWorld(m) ? "in the page" : `${grantedApis(m).length} GM function${grantedApis(m).length === 1 ? "" : "s"}`;
    return `<div class="row us${s.enabled ? "" : " off"}" id="s-${s.id}" data-id="${s.id}" data-name="${esc(m.name)}">
      <div class="main"><span class="sn">${esc(m.name)}${m.version ? ` <i class="ver">${esc(m.version)}</i>` : ""}</span>
        <small>${m.description ? `${esc(m.description)} · ` : ""}${powers}${m.connect.includes("*") ? " · <b>reaches any site</b>" : ""}</small>
        <small class="mono">${w.length ? esc(w.slice(0, 3).join("  ")) + (w.length > 3 ? ` +${w.length - 3}` : "") : "Runs nowhere (no @match)"}</small></div>
      <div class="actions">
        <a class="gp-btn ${s.enabled ? "gp-btn-primary" : "gp-btn-glass"} sm toggle" href="ghost://userscripts/toggle?id=${s.id}&t=${token}" title="Turn ${s.enabled ? "off" : "on"}">${s.enabled ? "On" : "Off"}</a>
        <a class="gp-btn gp-btn-glass sm edit" href="ghost://userscripts?edit=${s.id}">Edit</a>
        ${canUpdate ? `<a class="gp-btn gp-btn-glass sm check" href="ghost://userscripts/check?id=${s.id}&t=${token}">Check for updates</a>` : ""}
        <a class="gp-ibtn sm del" title="Remove" aria-label="Remove" href="ghost://userscripts?remove=${s.id}">${K.ICON.x}</a></div></div>`;
  }

  function render(url, { card, error, draft } = {}) {
    const n = url.searchParams.get("n") ?? "";
    const doomed = store.get(url.searchParams.get("remove") ?? "");
    const cid = card?.id ?? url.searchParams.get("confirm");
    const ed = cid ? "" : editor(url, draft);
    const notes = { installed: "Installed. It runs from the next time one of its pages loads.", updated: "Updated. Pages pick up the new version when they next load.",
      saved: "Saved. Pages pick it up when they next load.", toggled: "Changed. It takes effect when its pages next load; pages already open keep what ran.",
      removed: "Removed, with its saved values.", uptodate: "That script is up to date." };
    const master = on()
      ? `<div class="card master" data-on="1"><div class="row"><div class="main"><b>Userscripts are on</b><small>Turning them off stops every script from the next page load; pages already open keep what ran until they reload.</small></div>
          <div class="actions"><a class="gp-btn gp-btn-glass sm switch" href="ghost://userscripts/switch?on=0&t=${token}">Turn off</a></div></div></div>`
      : `<div class="confirm master" data-on="0"><p><b>Userscripts are off.</b> They're off until you turn them on: then the scripts below run on their pages, and opening a <code class="gp-code">.user.js</code> link offers to install it. Only install scripts you trust.</p>
          <a class="gp-btn gp-btn-primary sm switch" href="ghost://userscripts/switch?on=1&t=${token}">Turn on userscripts</a></div>`;
    const removeCard = doomed ? `<div class="confirm"><p>Remove the userscript <b>${esc(doomed.meta.name)}</b> and its saved values?</p>
      <a class="gp-btn gp-btn-glass sm" href="ghost://userscripts">Cancel</a><a class="gp-btn gp-btn-primary sm remove" href="ghost://userscripts/remove?id=${doomed.id}&t=${token}">Remove</a></div>` : "";
    const banner = error || n.startsWith("error:") ? `<div class="confirm" role="alert" data-note="error"><p>${esc(error ?? n.slice(6))}</p></div>`
      : notes[n] ? `<div class="card note" data-note="${n}"><p>${notes[n]}</p></div>` : "";
    const scripts = store.list();
    return K.page({ title: "Userscripts", theme: theme(), style: STYLE, body: `
      <h1>Userscripts<span>.</span></h1><p class="lede">Scripts that change how sites look and work, like Tampermonkey: install one from a link (Greasy Fork, OpenUserJS, GitHub), or write your own. Each says which pages it runs on and what it may use, and you see that before anything is installed.</p>
      ${master}${banner}${cid ? confirmCard(cid) : ""}${removeCard}${ed}
      ${cid || ed ? "" : `<div class="bar"><a class="gp-btn gp-btn-glass sm new" href="ghost://userscripts?new=1">New script</a>
        <form class="install-form" action="ghost://userscripts"><label class="search"><input name="install" placeholder="Install from a link: https://…/script.user.js" spellcheck="false" required></label>
        <button class="gp-btn gp-btn-primary sm" type="submit">Install</button></form></div>`}
      ${scripts.length ? `<div class="card">${scripts.map(scriptRow).join("")}</div>` : `<div class="card">${K.emptyState("No userscripts yet.", "Open a .user.js link, or start a new script.")}</div>`}` });
  }

  const commands = () => [{ id: "userscripts", title: "Manage userscripts", sub: on() ? "Tampermonkey-style scripts for sites" : "Tampermonkey-style scripts for sites · off", group: "Create", icon: "code",
    run: () => openInternal("userscripts"), keywords: "userscripts user scripts tampermonkey greasemonkey violentmonkey greasy fork user.js gm" }];

  return { store, page, commands };
}

const hostOf = (u) => { try { return new URL(u).host; } catch { return ""; } };
const isUserJs = (url) => { try { const u = new URL(url); return /^(https?|file):$/.test(u.protocol) && USER_JS.test(u.pathname); } catch { return false; } };
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
// Whether an edit leaves what the script may do as it was (the confirmation card is skipped only then).
const samePowers = (a, b) => ["match", "include", "exclude", "excludeMatch", "grant", "connect", "require"].every((k) => same(a[k], b[k])) && a.name === b.name && a.namespace === b.namespace;

const STYLE = `
  .us.row { padding-block: 9px; }
  .us.off .main { opacity: .55; }
  .us .sn, .us-facts .name { font-size: 14px; font-weight: 500; color: var(--gp-text-1); }
  .us-facts .name { font-weight: 600; }
  .ver { font: 500 11.5px/1 var(--gp-mono); font-style: normal; color: var(--gp-text-3); margin-left: 6px; }
  .mono { font-family: var(--gp-mono) !important; font-size: 12px !important; }
  .install-form { display: flex; gap: 10px; flex: 1; min-width: 280px; align-items: center; }
  .install-form .search { flex: 1; }
  .note p { margin: 0; color: var(--gp-text-2); }
  .master.card { padding: 10px; } .master .row:hover { background: none; }
  .master .main b { font-size: 14px; font-weight: 600; } .master .main small { white-space: normal; color: var(--gp-text-2); font-size: 12.5px; line-height: 1.5; }
  .confirm.install { display: block; padding: 20px 22px; background: var(--pg-card); box-shadow: var(--lg-lip), var(--lg-line); }
  .us-facts { display: grid; grid-template-columns: 110px 1fr; gap: 10px 16px; margin: 16px 0; font-size: 13.5px; line-height: 1.5; }
  .us-facts dt { font: 500 12.5px/1.65 var(--gp-ui); color: var(--gp-text-3); }
  .us-facts dd { margin: 0; min-width: 0; word-break: break-word; }
  .us-facts small { display: block; margin-top: 5px; color: var(--gp-text-2); font-size: 12.5px; }
  .us-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 5px; }
  .us-list code { word-break: break-all; }
  .us-list .danger, .us-facts .danger b { color: var(--gp-danger); }
  .code summary { color: var(--gp-text-2); font-size: 13px; min-height: 34px; }
  .code pre { max-height: 360px; overflow: auto; margin: 0; padding: 14px 16px; border-radius: 16px; white-space: pre; font-size: 12px; background: var(--lg-well); box-shadow: var(--lg-dent), var(--lg-line); }
  .confirm .btns { display: flex; gap: 8px; margin-top: 14px; }
  .hint { margin: 8px 0 0 2px; font-size: 12.5px; color: var(--gp-text-3); }
  .editor textarea { tab-size: 2; }
  .editor .btns { margin-top: 14px; }
`;
