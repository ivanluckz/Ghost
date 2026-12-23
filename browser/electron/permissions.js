import path from "node:path";
import { internalKit as K } from "./internal.js";
import { readJson, writeJsonAtomic } from "./json-file.js";
import { CATEGORIES, POLICIES, IRREVERSIBLE, DEFAULT_RULES, cleanSite, permissionGate } from "../src/permissions.js";

// The agent's permission rules (src/permissions.js has the engine): what Ghost-Prime may do on
// each site, by kind of action, and a log of what it recently allowed, asked or blocked.
// Kept in permissions.json in the app's data folder; ghost://permissions views and edits them.
// Applies to the sidebar, background jobs and scheduled tasks alike (main.js toolsFor).

const MAX_RULES = 300;
const MAX_LOG = 200;

const cleanRule = (r) => {
  const site = cleanSite(r?.site);
  const category = r?.category === "*" || CATEGORIES[r?.category] ? r.category : null;
  return site && category && POLICIES.includes(r?.policy) ? { site, category, policy: r.policy } : null;
};

export class Permissions {
  constructor({ dir, onChange = null }) {
    this.file = path.join(dir, "permissions.json");
    this.onChange = onChange;
    const data = readJson(this.file, {}) ?? {}; // a damaged file is set aside, never overwritten (electron/json-file.js)
    this.data = {
      // The user's own rules; the defaults (DEFAULT_RULES) are underneath and can be overridden with "*" rules.
      rules: (Array.isArray(data.rules) ? data.rules : []).map(cleanRule).filter(Boolean).slice(0, MAX_RULES),
      irreversibleAsk: data.irreversibleAsk !== false,
      log: Array.isArray(data.log) ? data.log.slice(-MAX_LOG) : [],
    };
  }

  #save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try { writeJsonAtomic(this.file, this.data, 1); } catch {}
    }, 200);
  }

  rules() { return this.data.rules; }
  irreversibleAsk() { return this.data.irreversibleAsk; }

  /** The policy for a site × category ("*" site for every site's default). Replaces any rule for exactly that pair. */
  set(site, category, policy) {
    const r = cleanRule({ site, category, policy });
    if (!r) return false;
    this.data.rules = [...this.data.rules.filter((x) => !(x.site === r.site && x.category === r.category)), r].slice(-MAX_RULES);
    this.#save();
    this.onChange?.();
    return true;
  }

  remove(site, category) {
    this.data.rules = this.data.rules.filter((x) => !(x.site === site && x.category === category));
    this.#save();
  }

  setIrreversibleAsk(on) { this.data.irreversibleAsk = !!on; this.#save(); }

  resetDefaults() { this.data.rules = this.data.rules.filter((r) => r.site !== "*"); this.#save(); }

  record(entry) {
    this.data.log.push(entry);
    if (this.data.log.length > MAX_LOG) this.data.log.splice(0, this.data.log.length - MAX_LOG);
    this.#save();
  }

  clearLog() { this.data.log = []; this.#save(); }

  /** The gate for one set of browser tools (createBrowserServer's `permissions`). */
  gate(opts) { return permissionGate(this, opts); }

  /** The default for a category on every site: the user's "*" rule, else the built-in one. */
  defaultFor(category) {
    return (this.data.rules.find((r) => r.site === "*" && r.category === category) ?? DEFAULT_RULES.find((r) => r.category === category)).policy;
  }

  flush() { clearTimeout(this.saveTimer); try { writeJsonAtomic(this.file, this.data, 1); } catch {} }
}

// ---------- ghost://permissions ----------

const STYLE = `
  .perm { position: relative; display: grid; grid-template-columns: 1fr auto; gap: 16px; align-items: center; min-height: 54px; box-sizing: border-box; padding: 8px 10px 8px 14px; border-radius: 16px; transition: background var(--gp-d-2); }
  .perm:hover { background: var(--pg-hover); }
  .perm + .perm::before { content: ""; position: absolute; top: -.5px; left: 14px; right: 14px; height: 1px; background: var(--pg-hair); }
  .perm b { font-weight: 500; font-size: 14px; } .perm small { display: block; color: var(--gp-text-2); font-size: 12.5px; line-height: 1.45; margin-top: 2px; }
  .seg { display: inline-flex; gap: 2px; padding: 3px; border-radius: 999px; background: var(--lg-well); box-shadow: var(--lg-dent), var(--lg-line); }
  .seg a { min-width: 52px; box-sizing: border-box; padding: 9px 13px; border-radius: 999px; font: 500 12.5px/1 var(--gp-ui); text-align: center; color: var(--gp-text-2); text-decoration: none; transition: color var(--gp-d-2), transform var(--lg-d-spring) var(--lg-spring); }
  .seg a:hover { color: var(--gp-text-1); }
  .seg a:active { transform: scale(.95); transition-duration: var(--gp-d-2), var(--lg-d-press); }
  .seg a.on { color: var(--gp-text-1); background: var(--lg-tile-hot); box-shadow: var(--lg-lip), inset 0 0 0 1px color-mix(in srgb, var(--gp-accent) 34%, transparent), 0 3px 10px -3px color-mix(in srgb, var(--gp-accent) 42%, transparent); }
  .seg a.on.block { background: linear-gradient(var(--gp-danger-tint), var(--gp-danger-tint)), var(--lg-tile-hot); box-shadow: var(--lg-lip), inset 0 0 0 1px color-mix(in srgb, var(--gp-danger) 50%, transparent); }
  .card[data-site] { padding: 10px; }
  .gp-sel { height: 44px; border-radius: 15px; }
  .log .row { font-size: 13px; } .log .dec { flex: none; width: 76px; font: 600 12px/1 var(--gp-ui); }
  .log .dec::first-letter { text-transform: uppercase; }
  .dec.block, .dec.declined { color: var(--gp-danger); } .dec.allow, .dec.approved { color: var(--gp-accent-ink); }
  .toggle { display: flex; gap: 16px; align-items: center; padding: 16px 18px 16px 22px; } .toggle p { flex: 1; margin: 0; font-size: 13.5px; line-height: 1.5; color: var(--gp-text-2); } .toggle b { color: var(--gp-text-1); font-weight: 600; }`;

/** Serves ghost://permissions (main.js extraPage). Returns null for other hosts. */
export function permissionsPage(perms, url, { action, form }, { theme }) {
  if (url.host !== "permissions") return null;
  const { esc, token: t, back } = K;
  const f = (k) => form?.get(k) ?? url.searchParams.get(k) ?? "";
  if (action === "set") return back(perms.set(f("site"), f("category"), f("policy")) ? `ghost://permissions?n=saved` : "ghost://permissions?n=bad");
  if (action === "remove") { perms.remove(f("site"), f("category")); return back("ghost://permissions?n=removed"); }
  if (action === "irreversible") { perms.setIrreversibleAsk(f("on") === "1"); return back("ghost://permissions"); }
  if (action === "reset") { perms.resetDefaults(); return back("ghost://permissions?n=reset"); }
  if (action === "clear-log") { perms.clearLog(); return back("ghost://permissions"); }

  const n = url.searchParams.get("n");
  const notice = { saved: "Rule saved.", removed: "Rule removed.", reset: "Defaults restored.", bad: "That doesn't look like a site: try amazon.com or *.bank.com." }[n];
  const seg = (site, category, current) => `<span class="seg">${POLICIES.map((p) =>
    `<a class="${p === current ? `on ${p}` : ""}" href="ghost://permissions/set?site=${encodeURIComponent(site)}&category=${encodeURIComponent(category)}&policy=${p}&t=${t}">${p[0].toUpperCase() + p.slice(1)}</a>`).join("")}</span>`;
  const defaults = Object.entries(CATEGORIES).map(([id, c]) => `<div class="perm" data-category="${id}"><div><b>${esc(c.label)}</b>
    <small>${esc(c.desc)}${IRREVERSIBLE.has(id) && perms.irreversibleAsk() ? " · always asks while “anything irreversible” is on" : ""}</small></div>${seg("*", id, perms.defaultFor(id))}</div>`).join("");

  const bySite = new Map();
  for (const r of perms.rules().filter((x) => x.site !== "*")) { if (!bySite.has(r.site)) bySite.set(r.site, []); bySite.get(r.site).push(r); }
  const sites = [...bySite].sort(([a], [b]) => a.localeCompare(b)).map(([site, list]) => `<div class="card" data-site="${esc(site)}"><p class="day">${esc(site)}</p>${list.map((r) =>
    `<div class="perm" data-category="${esc(r.category)}"><div><b>${esc(r.category === "*" ? "Everything" : CATEGORIES[r.category].label)}</b></div>
      <div class="actions">${seg(site, r.category, r.policy)}<a class="gp-ibtn sm" title="Remove rule" aria-label="Remove rule" href="ghost://permissions/remove?site=${encodeURIComponent(site)}&category=${encodeURIComponent(r.category)}&t=${t}">${K.ICON.x}</a></div></div>`).join("")}</div>`).join("");

  const catOpts = `<option value="*">Everything</option>${Object.entries(CATEGORIES).map(([id, c]) => `<option value="${id}">${esc(c.label)}</option>`).join("")}`;
  const when = (ts) => new Date(ts).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const log = perms.data.log.slice(-60).reverse().map((e) => `<div class="row"><span class="dec ${esc(e.decision)}">${esc(e.decision)}</span>
    <div class="main"><span>${esc(e.what)} <span style="color:var(--gp-text-3)">on ${esc(e.site || "a non-web page")}</span></span>
    <small>${esc(CATEGORIES[e.category]?.label ?? e.category)} · ${esc(e.rule)}${e.why === "tainted" ? " · after reading untrusted content" : ""}${e.note ? ` · ${esc(e.note)}` : ""} · ${esc(e.source)}</small></div>
    <span class="meta">${esc(when(e.at))}</span></div>`).join("");

  const on = perms.irreversibleAsk();
  return K.html(K.page({ title: "Permissions", theme, style: STYLE, body: `
    <h1>Permissions<span>.</span></h1>
    <p class="lede">What Ghost-Prime's agent may do on its own, for each kind of action, on every site or on one. <b>Allow</b> lets it go ahead, <b>Ask</b> shows you an approval card first (in the sidebar, or in the Tasks drawer for background and scheduled tasks), and <b>Block</b> stops it with a note telling the agent why. A rule for <b>amazon.com</b> covers its subdomains too; the most specific rule wins.</p>
    ${notice ? `<div class="card" style="padding:12px 16px">${esc(notice)}</div>` : ""}
    <div class="card toggle"><p><b>Always ask before anything irreversible.</b> Sending, purchases and deleting always show an approval card, even where a rule says Allow.</p>
      <a class="gp-btn ${on ? "gp-btn-primary" : "gp-btn-glass"} sm" id="irreversible" href="ghost://permissions/irreversible?on=${on ? 0 : 1}&t=${t}">${on ? "On" : "Off"}</a></div>
    <div class="card" id="defaults"><p class="day">On every site</p>${defaults}</div>
    ${sites}
    <div class="card" style="padding:12px"><p class="day" style="padding:0 2px 10px">Add a rule for a site</p>
      <form id="add-rule" class="bar" method="post" action="ghost://permissions/set" style="margin:0"><input type="hidden" name="t" value="${t}">
        <label class="search" style="flex:2;min-width:180px"><input name="site" placeholder="amazon.com" spellcheck="false" required></label>
        <select class="gp-sel" name="category" aria-label="Action">${catOpts}</select>
        <select class="gp-sel" name="policy" aria-label="Policy">${POLICIES.map((p) => `<option value="${p}"${p === "ask" ? " selected" : ""}>${p[0].toUpperCase() + p.slice(1)}</option>`).join("")}</select>
        <button class="gp-btn gp-btn-primary sm" type="submit">Add</button></form></div>
    <div class="card log" id="log"><p class="day">Recent decisions</p>${log || K.emptyState("Nothing yet.", "Steps that submit, send, buy, delete, sign in or upload show up here, with the rule that decided them.")}</div>
    <div class="bar"><a class="gp-btn gp-btn-glass sm" href="ghost://permissions/reset?t=${t}">Restore default rules</a>${log ? `<a class="gp-btn gp-btn-ghost sm" href="ghost://permissions/clear-log?t=${t}">Clear the log</a>` : ""}</div>` }));
}
