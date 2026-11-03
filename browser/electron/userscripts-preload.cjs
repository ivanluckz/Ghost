// Userscripts (electron/userscripts.js), a session preload for the tabs' pages. It asks the main
// process which scripts run here; with the feature off, or outside a tab, the answer is an empty
// list at once. Each script then runs at its @run-at time:
//  - @grant none (or no @grant): in the page itself, so it sees the page's own JavaScript, with no GM functions.
//  - anything else: in isolated world 1079, where the GM functions it granted come from a bridge
//    (__gpGM) that only that world can see; the page's scripts never can. There, unsafeWindow is
//    that world's window: it shares the page's DOM but not the page's JavaScript globals.
// Each sandboxed script claims its own GM functions once, with a random key written into its
// wrapper, so scripts sharing the world can't use each other's values or permissions. The main
// process checks every GM call again (electron/userscripts-page.js).
const { ipcRenderer, webFrame, contextBridge } = require("electron");

const WORLD = 1079;

function start(scripts) {
  const claims = new Map(); // key → that script's GM bridge, until it claims it
  if (scripts.some((s) => !s.page)) {
    contextBridge.exposeInIsolatedWorld(WORLD, "__gpGM", { claim: (key) => { const api = claims.get(key) ?? null; claims.delete(key); return api; } });
  }
  for (const s of scripts) {
    at(s.runAt, () => {
      if (s.page) return inPage(pageSource(s));
      const key = randomKey();
      claims.set(key, bridge(s));
      webFrame.executeJavaScriptInIsolatedWorld(WORLD, [{ code: sandboxSource(s, key), url: scriptUrl(s) }]).catch(() => {});
    });
  }
}

// document-start runs now, before the page's own scripts; document-end at DOMContentLoaded;
// document-idle once the page has loaded, or shortly after DOMContentLoaded if loading drags on.
function at(when, fn) {
  const go = () => { try { fn(); } catch {} };
  if (when === "document-start") return go();
  if (when === "document-end") return document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", go, { once: true }) : go();
  let done = false;
  const once = () => { if (!done) { done = true; go(); } };
  if (document.readyState === "complete") return once();
  window.addEventListener("load", once, { once: true });
  const soon = () => setTimeout(once, 400);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", soon, { once: true }); else soon();
}

// Runs code in the page's own world, now: the code goes over as a function, which contextBridge
// runs synchronously, so a document-start script is certainly in before the page's first script,
// and the page's CSP doesn't stop it. If this world can't compile it (a CSP without unsafe-eval
// applied here too), webFrame.executeJavaScript is the fallback.
function inPage(code) {
  let fn = null;
  try { fn = new Function(code); } catch (e) { if (e instanceof SyntaxError) return console.error("[Ghost-Prime userscript]", e); }
  if (fn) { try { contextBridge.executeInMainWorld({ func: fn }); return; } catch (e) { console.error("[Ghost-Prime userscript]", e); return; } }
  webFrame.executeJavaScript(code).catch(() => {});
}

// crypto.randomUUID needs a secure context, which plain http pages aren't.
const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
const scriptUrl = (s) => `userscript:///${encodeURIComponent(s.name)}.user.js`;

// The GM functions a script granted, as plain functions the main process answers.
function bridge(s) {
  const has = new Set(s.apis);
  const api = { info: s.info, values: s.values ?? {} };
  if (has.has("setValue") || has.has("deleteValue")) api.value = (key, value, del) => ipcRenderer.send("userscripts:value", { id: s.id, key: String(key), value, del: !!del });
  if (has.has("xmlhttpRequest")) api.xhr = (details) => ipcRenderer.invoke("userscripts:xhr", { id: s.id, details });
  if (has.has("openInTab")) api.openInTab = (url, background) => ipcRenderer.send("userscripts:open-tab", { id: s.id, url: String(url), background: !!background });
  if (has.has("notification")) api.notify = (title, text) => ipcRenderer.send("userscripts:notify", { id: s.id, title: String(title), text: String(text) });
  if (has.has("setClipboard")) api.clipboard = (data, type) => ipcRenderer.send("userscripts:clipboard", { id: s.id, data: String(data), type: String(type) });
  if (has.has("registerMenuCommand")) api.menu = (name, on) => ipcRenderer.send("userscripts:menu", { id: s.id, name: String(name), on: !!on });
  return api;
}

// The script with its @require files, in its own function scope, so an error in it can't stop the
// others and its top-level names don't land on window.
const body = (s) => `try {\n(function () {\n${s.code}\n}).call(window);\n} catch (e) { console.error(${JSON.stringify(`[Ghost-Prime userscript] ${s.name}:`)}, e); }`;

const pageSource = (s) => `(function () {\nconst GM_info = ${JSON.stringify(s.info)};\n${body(s)}\n})(); void 0;\n//# sourceURL=${scriptUrl(s)}`;

// Only the GM functions the script granted are defined: using any other is a ReferenceError, as in Tampermonkey.
function sandboxSource(s, key) {
  const has = new Set(s.apis);
  const parts = [];
  const add = (api, src) => { if (has.has(api)) parts.push(src); };
  add("getValue", `const GM_getValue = (k, d) => (Object.prototype.hasOwnProperty.call(__vals, k) ? __clone(__vals[k]) : d); GM.getValue = async (k, d) => GM_getValue(k, d);`);
  add("listValues", `const GM_listValues = () => Object.keys(__vals); GM.listValues = async () => GM_listValues();`);
  add("setValue", `const GM_setValue = (k, v) => { k = String(k); if (v === undefined) { delete __vals[k]; __gp.value(k, null, true); return; } v = __clone(v); __vals[k] = v; __gp.value(k, v, false); }; GM.setValue = async (k, v) => GM_setValue(k, v);`);
  add("deleteValue", `const GM_deleteValue = (k) => { k = String(k); delete __vals[k]; __gp.value(k, null, true); }; GM.deleteValue = async (k) => GM_deleteValue(k);`);
  add("addStyle", `const GM_addStyle = (css) => {
    const st = document.createElement("style"); st.textContent = String(css);
    const put = () => (document.head || document.documentElement).appendChild(st);
    if (document.documentElement) put(); else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); put(); } }).observe(document, { childList: true });
    return st; }; GM.addStyle = async (css) => GM_addStyle(css);`);
  add("xmlhttpRequest", `const GM_xmlhttpRequest = (d) => {
    d = d || {}; let aborted = false;
    const call = (fn, arg) => { try { if (typeof fn === "function") fn.call(d, arg); } catch (e) { console.error(e); } };
    let url = ""; try { url = String(new URL(d.url, location.href)); } catch {}
    const data = d.data == null ? undefined : typeof d.data === "string" ? d.data : (typeof d.data === "object" && !(d.data instanceof Blob) ? JSON.stringify(d.data) : String(d.data));
    __gp.xhr({ method: d.method, url, headers: d.headers, data, timeout: d.timeout, anonymous: !!d.anonymous }).then((r) => {
      if (aborted) return;
      const base = { readyState: 4, finalUrl: r.finalUrl || url, status: r.status || 0, statusText: r.statusText || "", responseHeaders: r.responseHeaders || "", responseText: r.responseText || "", context: d.context };
      if (r.error) { base.error = r.error; call(r.timeout ? d.ontimeout : d.onerror, base); call(d.onloadend, base); return; }
      let response = base.responseText;
      if (d.responseType === "json") { try { response = JSON.parse(response); } catch { response = null; } }
      else if (d.responseType === "document") { try { response = new DOMParser().parseFromString(response, /xml/.test(base.responseHeaders) ? "text/xml" : "text/html"); } catch { response = null; } }
      const res = Object.assign(base, { response });
      call(d.onreadystatechange, res); call(d.onload, res); call(d.onloadend, res);
    }, (e) => { if (!aborted) call(d.onerror, { error: String(e && e.message || e), status: 0, readyState: 4 }); });
    return { abort() { if (!aborted) { aborted = true; call(d.onabort, { status: 0, readyState: 4 }); } } };
  };
  GM.xmlHttpRequest = (d) => { d = d || {}; let req; const p = new Promise((resolve, reject) => {
    req = GM_xmlhttpRequest(Object.assign({}, d, { onload: (r) => { if (d.onload) d.onload(r); resolve(r); }, onerror: (r) => { if (d.onerror) d.onerror(r); reject(r); },
      ontimeout: (r) => { if (d.ontimeout) d.ontimeout(r); reject(r); }, onabort: (r) => { if (d.onabort) d.onabort(r); reject(r); } })); });
    p.abort = () => req.abort(); return p; };`);
  add("setClipboard", `const GM_setClipboard = (data, info) => __gp.clipboard(String(data), typeof info === "string" ? info : (info && info.type) || "text"); GM.setClipboard = async (data, info) => GM_setClipboard(data, info);`);
  add("openInTab", `const GM_openInTab = (url, opts) => {
    const background = typeof opts === "boolean" ? opts : !!(opts && (opts.active === false || opts.loadInBackground));
    __gp.openInTab(String(new URL(url, location.href)), background);
    return { closed: false, close() {}, onclose: null }; }; GM.openInTab = async (url, opts) => GM_openInTab(url, opts);`);
  add("notification", `const GM_notification = (d, title) => { const o = typeof d === "string" ? { text: d, title } : (d || {}); __gp.notify(String(o.title || GM_info.script.name), String(o.text || "")); };
    GM.notification = async (d, title) => GM_notification(d, title);`);
  // Recorded only, for now: a later version can list them in a menu.
  add("registerMenuCommand", `const __menu = new Map(); let __menuSeq = 0;
    const GM_registerMenuCommand = (name, fn) => { const id = ++__menuSeq; __menu.set(id, { name: String(name), fn }); __gp.menu(String(name), true); return id; };
    const GM_unregisterMenuCommand = (id) => { const m = __menu.get(id); if (m) { __menu.delete(id); __gp.menu(m.name, false); } };
    GM.registerMenuCommand = async (name, fn) => GM_registerMenuCommand(name, fn); GM.unregisterMenuCommand = async (id) => GM_unregisterMenuCommand(id);`);
  return `(function () {
const __gp = window.__gpGM && window.__gpGM.claim(${JSON.stringify(key)});
if (!__gp) return;
const __vals = Object.assign({}, __gp.values);
const __clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const GM_info = __gp.info;
const GM = { info: GM_info };
const unsafeWindow = window;
${parts.join("\n")}
${body(s)}
})(); void 0;`;
}

// Last, so the helpers above exist when a document-start script runs straight away.
if (/^(https?|file):$/.test(location.protocol)) {
  let scripts = [];
  try { scripts = ipcRenderer.sendSync("userscripts:for", location.href) || []; } catch {}
  if (scripts.length) start(scripts);
}
