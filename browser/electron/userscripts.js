import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// Userscripts, like Tampermonkey: scripts with a // ==UserScript== header that say which pages
// they run on (@match, @include) and what they may use (@grant). This file is the part with no
// Electron in it, so it can be tested on its own: the header parser, match patterns and globs,
// the @connect check for GM_xmlhttpRequest, version comparison for updates, and the store
// (userscripts.json, with each script's GM values in userscripts-values.json).
// The page (ghost://userscripts), the IPC and the navigation hook are in electron/userscripts-page.js;
// putting scripts into pages is electron/userscripts-preload.cjs. The whole feature is off until
// the user turns on settings.userscripts.

// Limits, so one script can't fill the disk or make every page load slow.
export const LIMITS = { code: 1_000_000, requires: 20, requiresTotal: 3_000_000, scripts: 200, values: 512_000, valuesTotal: 16_000_000, response: 5_000_000 };

const RUN_AT = new Set(["document-start", "document-end", "document-idle"]);
const MULTI = { match: "match", include: "include", exclude: "exclude", "exclude-match": "excludeMatch", grant: "grant", connect: "connect", require: "require", resource: "resource" };
const SINGLE = { name: "name", namespace: "namespace", version: "version", description: "description", author: "author", icon: "icon", iconurl: "icon", "run-at": "runAt",
  updateurl: "updateURL", downloadurl: "downloadURL", homepage: "homepage", homepageurl: "homepage" };

/** The // ==UserScript== header of a script, or null when it has none. */
export function parseMeta(code) {
  const text = String(code ?? "").replace(/\r\n?/g, "\n");
  const m = /^[ \t]*\/\/[ \t]*==UserScript==[ \t]*$([\s\S]*?)^[ \t]*\/\/[ \t]*==\/UserScript==[ \t]*$/m.exec(text);
  if (!m) return null;
  const meta = { name: "", namespace: "", version: "", description: "", author: "", icon: "", homepage: "", runAt: "document-idle", noframes: false, updateURL: "", downloadURL: "",
    match: [], include: [], exclude: [], excludeMatch: [], grant: [], connect: [], require: [], resource: [], raw: m[0] };
  for (const line of m[1].split("\n")) {
    const l = /^[ \t]*\/\/[ \t]*@([\w-]+)(:[\w-]+)?(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
    // Localised keys (@name:fr) are skipped: the unlocalised value is the one shown.
    if (!l || l[2]) continue;
    const key = l[1].toLowerCase(), value = (l[3] ?? "").trim();
    if (key === "noframes") meta.noframes = true;
    else if (key === "run-at") meta.runAt = value;
    else if (MULTI[key]) { if (value) meta[MULTI[key]].push(value); }
    else if (SINGLE[key] && value && !meta[SINGLE[key]]) meta[SINGLE[key]] = value;
  }
  // Tampermonkey's document-body comes after the body exists, which document-end covers; anything
  // else unknown runs at the default time.
  if (meta.runAt === "document-body") meta.runAt = "document-end";
  if (!RUN_AT.has(meta.runAt)) meta.runAt = "document-idle";
  return meta;
}

// ---------- Where a script runs ----------

const escapeRe = (s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
const asUrl = (u) => { if (u instanceof URL) return u; try { return new URL(u); } catch { return null; } };

/** A Chrome match pattern (https://*.example.com/path*, <all_urls>) against a URL. A pattern without a port matches any port. */
export function matchPattern(pattern, url) {
  const u = asUrl(url);
  if (!u) return false;
  const p = String(pattern).trim();
  if (p === "<all_urls>") return /^(https?|file):$/.test(u.protocol);
  const m = /^(\*|https?|file):\/\/([^/]*)(\/.*)?$/i.exec(p);
  if (!m) return false;
  const scheme = m[1].toLowerCase();
  if (scheme === "*" ? !/^https?:$/.test(u.protocol) : u.protocol !== `${scheme}:`) return false;
  if (scheme !== "file") {
    const hm = /^(\*|(?:\*\.)?[^:*]+)(?::(\*|\d+))?$/.exec(m[2].toLowerCase());
    if (!hm) return false;
    const [, host, port] = hm, h = u.hostname.toLowerCase();
    if (host !== "*" && (host.startsWith("*.") ? !(h === host.slice(2) || h.endsWith(host.slice(1))) : h !== host)) return false;
    if (port && port !== "*" && port !== (u.port || (u.protocol === "https:" ? "443" : "80"))) return false;
  }
  // A pattern with no path (which Chrome refuses) is read as every path on the host.
  const pathGlob = m[3] ?? "/*";
  return new RegExp(`^${pathGlob.split("*").map(escapeRe).join(".*")}$`).test(u.pathname + u.search);
}

// An @include or @exclude: a /regular expression/, or a glob over the whole address where * is
// anything and .tld is any top-level domain (Tampermonkey's extension).
const globCache = new Map();
function globRe(glob) {
  const g = String(glob).trim();
  if (globCache.has(g)) return globCache.get(g);
  let re = null;
  const rx = /^\/(.+)\/([a-z]*)$/.exec(g);
  try {
    re = rx ? new RegExp(rx[1], rx[2].replace(/[gy]/g, ""))
      : new RegExp(`^${g.split("*").map((part) => escapeRe(part).replace(/\\\.tld(?=\/|$|:)/g, "\\.(?:[a-z]{2,3}\\.)?[a-z]{2,}")).join(".*")}$`, "i"); // .com, .de, .co.uk, .com.au
  } catch { re = null; } // a broken pattern matches nothing
  if (globCache.size > 2000) globCache.clear();
  globCache.set(g, re);
  return re;
}
export const globMatch = (glob, url) => !!globRe(glob)?.test(String(url));

/** Whether a script runs on a URL: only http(s) and file pages, matched by @match or @include and not excluded. */
export function matches(meta, url) {
  const u = asUrl(url);
  if (!meta || !u || !/^(https?|file):$/.test(u.protocol)) return false;
  const href = u.href;
  const yes = meta.match.some((p) => matchPattern(p, u)) || meta.include.some((g) => globMatch(g, href));
  return yes && !meta.excludeMatch.some((p) => matchPattern(p, u)) && !meta.exclude.some((g) => globMatch(g, href));
}

// ---------- What a script may use ----------

// Each GM function, by the names a script grants it with (GM_x and GM.x).
export const GRANTS = {
  getValue: ["GM_getValue", "GM.getValue"], setValue: ["GM_setValue", "GM.setValue"], deleteValue: ["GM_deleteValue", "GM.deleteValue"], listValues: ["GM_listValues", "GM.listValues"],
  addStyle: ["GM_addStyle", "GM.addStyle"], xmlhttpRequest: ["GM_xmlhttpRequest", "GM.xmlHttpRequest"], setClipboard: ["GM_setClipboard", "GM.setClipboard"],
  openInTab: ["GM_openInTab", "GM.openInTab"], notification: ["GM_notification", "GM.notification"],
  registerMenuCommand: ["GM_registerMenuCommand", "GM.registerMenuCommand", "GM_unregisterMenuCommand", "GM.unregisterMenuCommand"],
};
/** The GM functions a script granted, as GRANTS keys. */
export const grantedApis = (meta) => Object.keys(GRANTS).filter((k) => GRANTS[k].some((n) => meta.grant.includes(n)));
/** A script with no grants, or only @grant none, runs in the page itself with no GM functions. */
export const pageWorld = (meta) => !meta.grant.some((g) => g !== "none");
const KNOWN_GRANTS = new Set(["none", "unsafeWindow", "GM_info", "GM.info", ...Object.values(GRANTS).flat()]);
/** Grants this browser doesn't provide (shown on the install card so nothing is a surprise). */
export const unsupportedGrants = (meta) => meta.grant.filter((g) => !KNOWN_GRANTS.has(g));

/**
 * Whether GM_xmlhttpRequest may reach targetUrl from a page: the page's own host always; other
 * hosts only when @connect lists them (a domain covers its subdomains, "self" is the page's host),
 * and any host only when the script declared @connect *, which the install card points out.
 */
export function connectAllowed(meta, pageUrl, targetUrl) {
  const t = asUrl(targetUrl);
  if (!t || !/^https?:$/.test(t.protocol)) return false;
  const host = t.hostname.toLowerCase();
  const page = asUrl(pageUrl)?.hostname.toLowerCase() ?? "";
  if (page && host === page) return true;
  return (meta?.connect ?? []).some((c) => {
    const x = c.trim().toLowerCase();
    if (x === "*") return true;
    if (x === "self") return !!page && host === page;
    const d = x.replace(/^\*?\./, "");
    return !!d && (host === d || host.endsWith(`.${d}`));
  });
}

/** Compares two versions like 1.2.10 and 1.2.9: -1, 0 or 1. Missing parts count as 0; 1.0 is newer than 1.0beta. */
export function compareVersions(a, b) {
  const parts = (v) => String(v ?? "").trim().split(/[.+]/).map((p) => { const m = /^(\d*)(.*)$/.exec(p); return [m[1] === "" ? 0 : Number(m[1]), m[2]]; });
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const [n1, s1] = x[i] ?? [0, ""], [n2, s2] = y[i] ?? [0, ""];
    if (n1 !== n2) return n1 > n2 ? 1 : -1;
    if (s1 !== s2) return !s1 ? 1 : !s2 ? -1 : s1 > s2 ? 1 : -1;
  }
  return 0;
}

// ---------- The store ----------

const NOT_A_SCRIPT = "This isn't a userscript: it needs a // ==UserScript== header with an @name.";
const cleanCode = (code) => {
  const s = String(code ?? "");
  if (s.length > LIMITS.code) throw new Error(`That script is too big (over ${LIMITS.code / 1_000_000} MB).`);
  return s;
};
const cleanRequires = (list) => {
  const out = (list ?? []).slice(0, LIMITS.requires).map((r) => ({ url: String(r.url ?? ""), code: String(r.code ?? "") }));
  if (out.reduce((n, r) => n + r.code.length, 0) > LIMITS.requiresTotal) throw new Error("The script's @require files are too big together.");
  return out;
};
const metaOf = (code) => { const meta = parseMeta(code); if (!meta?.name) throw new Error(NOT_A_SCRIPT); return meta; };

export class UserScripts {
  constructor(dir) {
    this.file = path.join(dir, "userscripts.json");
    this.valuesFile = path.join(dir, "userscripts-values.json");
    try { this.items = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { this.items = []; }
    if (!Array.isArray(this.items)) this.items = [];
    try { this.vals = JSON.parse(fs.readFileSync(this.valuesFile, "utf8")); } catch { this.vals = {}; }
    if (!this.vals || typeof this.vals !== "object") this.vals = {};
    this.valuesTimer = null;
  }

  #save() { try { fs.writeFileSync(this.file, JSON.stringify(this.items, null, 1)); } catch {} }
  // GM_setValue can be called many times a second, so values are written shortly after, not each time.
  #saveValues() {
    if (this.valuesTimer) return;
    this.valuesTimer = setTimeout(() => this.flush(), 250);
    this.valuesTimer.unref?.();
  }
  flush() {
    clearTimeout(this.valuesTimer);
    this.valuesTimer = null;
    try { fs.writeFileSync(this.valuesFile, JSON.stringify(this.vals)); } catch {}
  }

  list() { return this.items; }
  get(id) { return this.items.find((s) => s.id === id) ?? null; }
  /** The installed script a new one would replace: the same @name and @namespace. */
  same(meta) { return meta ? this.items.find((s) => s.meta.name === meta.name && s.meta.namespace === meta.namespace) ?? null : null; }

  /** Installs a script, or updates the one with the same name and namespace (keeping its values and on/off). */
  install(code, { source = "", requires } = {}) {
    code = cleanCode(code);
    const meta = metaOf(code);
    const old = this.same(meta);
    if (old) return this.update(old.id, code, { requires, source: source || old.source });
    if (this.items.length >= LIMITS.scripts) throw new Error(`You have ${LIMITS.scripts} userscripts already; remove one first.`);
    const now = Date.now();
    const s = { id: randomUUID(), meta, code, requires: cleanRequires(requires ?? []), enabled: true, source: String(source).slice(0, 2000), installedAt: now, updatedAt: now };
    this.items.push(s);
    this.#save();
    return s;
  }

  /** New code for a script; requires stays as it was unless given. */
  update(id, code, { requires, source } = {}) {
    const s = this.get(id);
    if (!s) return null;
    code = cleanCode(code);
    s.meta = metaOf(code);
    s.code = code;
    if (requires) s.requires = cleanRequires(requires);
    if (source != null) s.source = String(source).slice(0, 2000);
    s.updatedAt = Date.now();
    this.#save();
    return s;
  }

  remove(id) {
    this.items = this.items.filter((s) => s.id !== id);
    this.#save();
    if (this.vals[id]) { delete this.vals[id]; this.flush(); }
  }

  setEnabled(id, on) {
    const s = this.get(id);
    if (!s) return null;
    s.enabled = !!on;
    this.#save();
    return s;
  }

  /** The scripts that run on a page: on, matching it, and not @noframes when it's a frame. */
  forUrl(url, { top = true } = {}) {
    return this.items.filter((s) => s.enabled && (top || !s.meta.noframes) && matches(s.meta, url));
  }

  // ---------- GM values, per script ----------
  values(id) { return structuredClone(this.vals[id] ?? {}); }
  getValue(id, key, def) { const v = this.vals[id]; return v && Object.hasOwn(v, key) ? structuredClone(v[key]) : def; }
  listValues(id) { return Object.keys(this.vals[id] ?? {}); }
  /** Saves a JSON value; refused (false) when it would take the script's values over the limit. */
  setValue(id, key, value) {
    if (!this.get(id)) return false;
    let json;
    try { json = JSON.stringify(value); } catch { return false; }
    if (json === undefined) return this.deleteValue(id, key);
    const next = { ...(this.vals[id] ?? {}), [String(key)]: JSON.parse(json) };
    const size = JSON.stringify(next).length;
    if (size > LIMITS.values) return false;
    const total = Object.entries(this.vals).reduce((n, [k, v]) => n + (k === id ? 0 : JSON.stringify(v).length), 0);
    if (total + size > LIMITS.valuesTotal) return false;
    this.vals[id] = next;
    this.#saveValues();
    return true;
  }
  deleteValue(id, key) {
    if (!this.vals[id] || !Object.hasOwn(this.vals[id], key)) return true;
    delete this.vals[id][key];
    this.#saveValues();
    return true;
  }
}

/** A new script's starting point on ghost://userscripts. */
export const TEMPLATE = `// ==UserScript==
// @name         New script
// @namespace    ghost-prime
// @version      0.1
// @description  What it does
// @match        https://example.com/*
// @grant        none
// ==/UserScript==

(function () {
  'use strict';
  // Your code here.
})();
`;
