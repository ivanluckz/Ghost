import { BrowserWindow } from "electron";

// Link routing rules, like Arc's Air Traffic Control: "links to <site> open in <a space |
// a web panel | a mini window | a new window>". Applied when a page opens a new tab
// (target=_blank, window.open, Ctrl+click, "Open link in new tab"), through TabManager's
// hooks.route. Rules live in settings.routingRules; ghost://routing edits them.

export const TARGETS = { space: "a space", panel: "a web panel", mini: "a mini window", window: "a new window" };
const MAX_RULES = 100;

const ruleId = () => `r-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** "https://www.Figma.com/files/" → "figma.com/files": a host, optionally with a path prefix. */
export function cleanPattern(p) {
  let s = String(p ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^\*\./, "").replace(/^www\./, "");
  s = s.replace(/[?#].*$/, "").replace(/\/+$/, "");
  return /^[a-z0-9.-]+(:\d+)?(\/[^\s]*)?$/.test(s) ? s.slice(0, 200) : "";
}

/** Does `url` fall under `pattern`? "figma.com" covers figma.com and its subdomains. */
export function matches(pattern, url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  const [host, ...rest] = pattern.split("/");
  const h = u.host.toLowerCase().replace(/^www\./, "");
  if (h !== host && !h.endsWith(`.${host}`)) return false;
  const path = rest.length ? `/${rest.join("/")}` : "";
  return !path || u.pathname.toLowerCase().startsWith(path);
}

function cleanRules(list) {
  return (Array.isArray(list) ? list : []).map((r) => ({
    id: typeof r?.id === "string" ? r.id : ruleId(),
    pattern: cleanPattern(r?.pattern),
    target: TARGETS[r?.target] ? r.target : "space",
    space: typeof r?.space === "string" ? r.space : null,
  })).filter((r) => r.pattern).slice(0, MAX_RULES);
}

/**
 * ctx: { tabs, settings, saveSettings, spaces, panels() → WebPanels }
 */
export class LinkRouter {
  constructor(ctx) {
    this.ctx = ctx;
    ctx.settings.routingRules = cleanRules(ctx.settings.routingRules);
    ctx.tabs.hooks.route = (url, disposition, opener) => this.route(url, disposition, opener);
  }

  get rules() { return this.ctx.settings.routingRules; }
  #save() { this.ctx.saveSettings(); }

  /** The first rule that covers `url`; the longest pattern wins when several do. */
  match(url) {
    const hits = this.rules.filter((r) => matches(r.pattern, url));
    return hits.sort((a, b) => b.pattern.length - a.pattern.length)[0] ?? null;
  }

  /** For tabs.hooks.route: null (open as usual), { space } or { handled: true } (opened elsewhere). */
  route(url, disposition, opener) {
    const rule = this.match(url);
    if (!rule) return null;
    if (rule.target === "space") {
      const ok = this.ctx.spaces.has(rule.space);
      return ok && rule.space !== opener?.space ? { space: rule.space } : null;
    }
    // A popup with window features (sign-in, payment) needs its opener: keep it a tab.
    if (disposition === "new-window") return null;
    this.open(url, rule, opener?.space);
    return { handled: true };
  }

  /** Opens `url` where `rule` says. Also the way in for links from outside (other apps). */
  open(url, rule = this.match(url), space = this.ctx.tabs.space) {
    const { tabs, spaces } = this.ctx;
    const asTab = (s = space) => tabs.create(url, { space: spaces.has(s) ? s : undefined });
    if (!rule) return asTab();
    if (rule.target === "space") return asTab(rule.space);
    if (rule.target === "panel") return this.#panel(url) ?? asTab();
    if (rule.target === "window") return this.#window(url);
    if (rule.target === "mini") {
      openMini(url).then((ok) => { if (!ok) asTab(); });
    }
  }

  #panel(url) {
    const panels = this.ctx.panels?.();
    if (!panels) return null;
    const host = (u) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return ""; } };
    const existing = panels.list.find((p) => host(p.url) === host(url));
    if (!existing) return panels.add({ url });
    panels.open(existing.id);
    const v = panels.views.get(existing.id);
    if (v && !v.wc.isDestroyed()) v.wc.loadURL(url);
    return existing.id;
  }

  // A plain window on the browser's session: no tab strip, its own links come back as tabs.
  #window(url) {
    const w = new BrowserWindow({ width: 1100, height: 780, autoHideMenuBar: true, backgroundColor: "#111",
      webPreferences: { partition: this.ctx.tabs.partition, sandbox: true, contextIsolation: true } });
    w.webContents.setWindowOpenHandler(({ url: u }) => { this.ctx.tabs.create(u); return { action: "deny" }; });
    w.loadURL(url);
    return w;
  }

  // ---------- Editing (ghost://routing) ----------

  add({ pattern, target = "space", space = null } = {}) {
    const p = cleanPattern(pattern);
    if (!p || this.rules.length >= MAX_RULES) return null;
    const rule = { id: ruleId(), pattern: p, target: TARGETS[target] ? target : "space", space };
    this.ctx.settings.routingRules = [...this.rules.filter((r) => r.pattern !== p), rule];
    this.#save();
    return rule;
  }

  update(id, patch) {
    const r = this.rules.find((x) => x.id === id);
    if (!r) return;
    if (patch.pattern != null) r.pattern = cleanPattern(patch.pattern) || r.pattern;
    if (TARGETS[patch.target]) r.target = patch.target;
    if (patch.space !== undefined) r.space = patch.space;
    this.#save();
  }

  remove(id) {
    this.ctx.settings.routingRules = this.rules.filter((r) => r.id !== id);
    this.#save();
  }

  /** ghost://routing. kit: { action, url, form, token, esc, render(title, body, style), back(to) } */
  handle({ action, url, form, token, esc, render, back }) {
    const { spaces } = this.ctx;
    const f = (k) => form?.get(k) ?? url.searchParams.get(k) ?? "";
    const spaceOf = (name, emoji) => spaces.list.find((s) => s.name.toLowerCase() === name.toLowerCase())?.id ?? spaces.create({ name, emoji });
    if (action === "add") {
      // The examples name their space; it's made on first use.
      const space = f("spaceName") ? spaceOf(f("spaceName"), f("emoji") || undefined) : f("space") || null;
      return back(this.add({ pattern: f("pattern"), target: f("target"), space }) ? "ghost://routing?n=added" : "ghost://routing?n=bad");
    }
    if (action === "save") { this.update(f("id"), { pattern: f("pattern"), target: f("target"), space: f("space") || null }); return back("ghost://routing?n=saved"); }
    if (action === "delete") { this.remove(f("id")); return back("ghost://routing?n=deleted"); }

    const n = url.searchParams.get("n");
    const notice = { added: "Rule added.", saved: "Rule saved.", deleted: "Rule deleted.", bad: "That doesn't look like a site: try figma.com or github.com/my-team." }[n];
    const spaceOpts = (sel) => spaces.list.map((s) => `<option value="${esc(s.id)}"${s.id === sel ? " selected" : ""}>${esc(`${s.emoji} ${s.name}`)}</option>`).join("");
    const targetOpts = (sel) => Object.entries(TARGETS).map(([k, v]) => `<option value="${k}"${k === sel ? " selected" : ""}>${esc(v)}</option>`).join("");
    const fields = (r = {}) => `
      <input type="hidden" name="t" value="${token}">
      <label class="search" style="flex:2;min-width:180px"><input name="pattern" value="${esc(r.pattern ?? "")}" placeholder="figma.com" spellcheck="false" required></label>
      <select class="gp-sel" name="target" aria-label="Opens in">${targetOpts(r.target ?? "space")}</select>
      <select class="gp-sel" name="space" aria-label="Space">${spaceOpts(r.space)}</select>`;
    const rows = this.rules.map((r) => `
      <form class="row rule" method="post" action="ghost://routing/save" data-pattern="${esc(r.pattern)}">
        <input type="hidden" name="id" value="${esc(r.id)}">${fields(r)}
        <button class="gp-btn gp-btn-glass sm" type="submit">Save</button>
        <a class="gp-btn gp-btn-ghost sm" href="ghost://routing/delete?id=${esc(r.id)}&t=${token}">Delete</a>
      </form>`).join("");
    const examples = [
      { pattern: "figma.com", target: "space", spaceName: "Work", emoji: "💼", text: "figma.com → 💼 Work space" },
      { pattern: "youtube.com", target: "panel", text: "youtube.com → a web panel" },
      { pattern: "meet.google.com", target: "window", text: "meet.google.com → a new window" },
      { pattern: "translate.google.com", target: "mini", text: "translate.google.com → a mini window" },
    ].filter((e) => !this.rules.some((r) => r.pattern === e.pattern));
    const exampleLink = (e) => `<a class="gp-btn gp-btn-glass sm" href="ghost://routing/add?${new URLSearchParams({ pattern: e.pattern, target: e.target, ...(e.spaceName ? { spaceName: e.spaceName, emoji: e.emoji } : {}), t: token })}">+ ${esc(e.text)}</a>`;
    return render("Routing", `
      <h1>Link routing<span>.</span></h1>
      <p class="lede">When a page opens a link in a new tab (a target=_blank link, a popup, Ctrl+click or "Open link in new tab"), these rules choose where it goes: another space, a web panel, a mini window or its own window. A rule for <b>figma.com</b> covers its subdomains too; add a path (<b>github.com/my-team</b>) to narrow it. Sign-in popups always stay tabs.</p>
      ${notice ? `<div class="card" style="padding:12px 16px">${esc(notice)}</div>` : ""}
      <div class="card"><p class="day">Rules</p>${rows || `<div class="empty">No rules yet: links open in a new tab in the same space.</div>`}</div>
      <div class="card" style="padding:12px">
        <p class="day" style="padding:0 2px 10px">Add a rule</p>
        <form id="add-rule" class="bar" method="post" action="ghost://routing/add" style="margin:0">${fields()}<button class="gp-btn gp-btn-primary sm" type="submit">Add</button></form>
        ${examples.length ? `<p class="day" style="padding:14px 2px 10px">Examples</p><div class="bar" style="margin:0">${examples.map(exampleLink).join("")}</div>` : ""}
      </div>`, `.rule { gap: 8px; flex-wrap: wrap; } .rule .search { height: 36px; }
      .gp-sel { height: 36px; padding: 0 10px; border-radius: 12px; border: 0; color: var(--gp-text-1); font: 400 13px var(--gp-ui);
        background: var(--gp-glass-2); box-shadow: inset 0 0 0 1px var(--gp-line-2); }`);
  }
}

/**
 * The mini window (electron/mini-window.js) when that module is there and running: its live
 * MiniWindows (`mini`) opens the link. false → the caller opens a tab instead.
 */
async function openMini(url) {
  try {
    const { mini } = await import("./mini-window.js");
    if (typeof mini?.open !== "function") return false;
    mini.open(url);
    return true;
  } catch { return false; }
}

/**
 * Links from other apps (mini-window.js's openExternal, on "second-instance") go through the
 * rules first: a site with a rule opens where the rule says, anything else as before.
 */
export async function routeExternalLinks(router) {
  try {
    const { mini } = await import("./mini-window.js");
    if (!mini || typeof mini.openExternal !== "function") return;
    const plain = mini.openExternal.bind(mini);
    mini.openExternal = (url) => {
      const rule = router.match(url);
      if (!rule) return plain(url);
      router.open(url, rule);
      const w = router.ctx.tabs.win;
      if (rule.target !== "mini" && rule.target !== "window" && w && !w.isDestroyed()) { if (w.isMinimized()) w.restore(); w.focus(); }
      return null;
    };
  } catch {}
}
