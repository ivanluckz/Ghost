import { ipcMain, Menu } from "electron";

// Spaces, like Arc's: separate sets of tabs (Work, School, Gaming…), each with a name,
// an emoji and a colour that tints the window a little. Every tab has a .space
// (electron/tabs.js); only the current space's tabs show in the strip. The others stay
// alive in the background, hidden, where Chromium throttles them. The list lives in
// settings.spaces; which tab is in which space is saved with the session (tabs.snapshot).

export const HOME = "home";
export const COLORS = ["#e5484d", "#f76b15", "#ffc53d", "#46a758", "#12a594", "#3e63dd", "#8e4ec6", "#d6409f"];
const EMOJIS = ["💼", "🎓", "🎮", "🎨", "🧪", "📚", "✈️", "🛒", "🎵", "💡"];
const MAX_SPACES = 12;

const spaceId = () => `s-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const cleanName = (s, fallback) => String(s ?? "").trim().slice(0, 40) || fallback;
const cleanEmoji = (s, fallback) => [...String(s ?? "").trim()].slice(0, 2).join("") || fallback;
const cleanColor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c ?? "")) ? String(c).toLowerCase() : null);

function cleanList(list) {
  const out = (Array.isArray(list) ? list : []).filter((s) => typeof s?.id === "string").slice(0, MAX_SPACES)
    .map((s) => ({ id: s.id, name: cleanName(s.name, "Space"), emoji: cleanEmoji(s.emoji, "•"), color: cleanColor(s.color) }));
  if (!out.some((s) => s.id === HOME)) out.unshift({ id: HOME, name: "Home", emoji: "🏠", color: null });
  return out;
}

/**
 * ctx: { win, tabs, settings, saveSettings, send, openInternal(name, query) }
 */
export class Spaces {
  last = new Map(); // space id → the tab that was active there

  constructor(ctx) {
    this.ctx = ctx;
    const { tabs, settings } = ctx;
    this.tabs = tabs;
    settings.spaces = cleanList(settings.spaces);
    tabs.on("space", () => this.notify());
    tabs.on("change", () => {
      // A restored tab whose space was deleted meanwhile goes Home.
      for (const t of tabs.tabs.values()) if (!this.has(t.space)) t.space = HOME;
      if (tabs.active) this.last.set(tabs.active.space, tabs.activeId);
    });
    ctx.win.webContents.on("dom-ready", () => this.notify());
    const fromUi = (e) => e.sender === ctx.win.webContents;
    ipcMain.on("spaces:switch", (e, id) => { if (fromUi(e)) this.switchTo(id); });
    ipcMain.on("spaces:step", (e, dir) => { if (fromUi(e)) this.step(dir > 0 ? 1 : -1); });
    ipcMain.on("spaces:new", (e, opts) => { if (fromUi(e)) this.newSpace(opts && typeof opts === "object" ? opts : {}); });
    ipcMain.on("spaces:menu", (e, id) => { if (fromUi(e)) this.showMenu(id); });
  }

  get list() { return this.ctx.settings.spaces; }
  get current() { return this.tabs.space; }
  has(id) { return this.list.some((s) => s.id === id); }
  get(id) { return this.list.find((s) => s.id === id) ?? null; }
  #save() { this.ctx.saveSettings(); }

  state() {
    const counts = {};
    for (const t of this.tabs.tabs.values()) counts[t.space] = (counts[t.space] ?? 0) + 1;
    return { list: this.list.map((s) => ({ ...s, tabs: counts[s.id] ?? 0 })), current: this.current };
  }

  notify() { this.ctx.send("spaces:state", this.state()); }

  /** The strip's tabs: the current space's, pinned first. */
  strip(list) {
    const mine = list.filter((t) => t.space === this.current);
    return [...mine.filter((t) => t.pinned), ...mine.filter((t) => !t.pinned)];
  }

  // ---------- Switching ----------

  switchTo(id) {
    if (!this.has(id)) return;
    const { tabs } = this;
    const ids = tabs.spaceIds(id);
    if (id === this.current && ids.includes(tabs.activeId)) return;
    const remembered = this.last.get(id);
    const target = ids.includes(remembered) ? remembered
      : ids.map((x) => tabs.tabs.get(x)).sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0))[0]?.id;
    if (target) { tabs.activate(target); return; }
    // An empty space starts with a new tab.
    tabs.space = id;
    tabs.create(undefined, { space: id });
    this.notify();
    this.ctx.send("ui:focus-address");
  }

  step(dir) {
    const i = this.list.findIndex((s) => s.id === this.current);
    this.switchTo(this.list[(i + dir + this.list.length) % this.list.length].id);
  }

  switchIndex(i) {
    if (this.list[i]) this.switchTo(this.list[i].id);
  }

  // ---------- Editing ----------

  create({ name, emoji, color } = {}) {
    if (this.list.length >= MAX_SPACES) return null;
    const used = new Set(this.list.map((s) => s.color));
    const id = spaceId();
    this.ctx.settings.spaces = [...this.list, {
      id, name: cleanName(name, `Space ${this.list.length + 1}`),
      emoji: cleanEmoji(emoji, EMOJIS[(this.list.length - 1) % EMOJIS.length]),
      color: cleanColor(color) ?? COLORS.find((c) => !used.has(c)) ?? COLORS[this.list.length % COLORS.length],
    }];
    this.#save();
    this.notify();
    return id;
  }

  /** "New space" from the strip or the palette: made, switched to, and named on ghost://spaces. */
  newSpace(opts = {}) {
    const id = this.create(opts);
    if (!id) return null;
    this.switchTo(id);
    if (!opts.name) this.tabs.active?.wc.loadURL(`ghost://spaces?edit=${id}`);
    return id;
  }

  update(id, { name, emoji, color } = {}) {
    const s = this.get(id);
    if (!s) return;
    if (name != null) s.name = cleanName(name, s.name);
    if (emoji != null) s.emoji = cleanEmoji(emoji, s.emoji);
    if (color !== undefined) s.color = cleanColor(color);
    this.#save();
    this.notify();
  }

  /** Deleting a space moves its tabs Home. */
  remove(id) {
    if (id === HOME || !this.has(id)) return;
    for (const t of this.tabs.tabs.values()) if (t.space === id) t.space = HOME;
    this.ctx.settings.spaces = this.list.filter((s) => s.id !== id);
    this.#save();
    if (this.current === id) { this.tabs.space = HOME; this.switchTo(HOME); }
    this.tabs.notify();
    this.notify();
  }

  // ---------- Tabs ----------

  /** Moves a tab to another space; follow: go along with it. */
  moveTab(tabId, id, { follow = false } = {}) {
    const { tabs } = this;
    const tab = tabs.tabs.get(tabId);
    if (!tab || !this.has(id) || tab.space === id) return;
    if (tabs.split && (tabs.split.left === tabId || tabs.split.right === tabId)) tabs.unsplit();
    const wasActive = tabs.activeId === tabId;
    tab.space = id;
    if (follow) { tabs.activate(tabId); return; }
    this.last.set(id, tabId);
    if (wasActive) {
      const ids = tabs.spaceIds();
      const next = ids.map((x) => tabs.tabs.get(x)).sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0))[0]?.id;
      if (next) tabs.activate(next); else tabs.create();
    }
    tabs.notify();
    this.notify();
  }

  pin(tabId, on) {
    const tab = this.tabs.tabs.get(tabId);
    if (!tab) return;
    tab.pinned = on ?? !tab.pinned;
    this.tabs.notify();
  }

  // ---------- Menus and the palette ----------

  /** For the tab strip's right-click menu (main.js showTabMenu). */
  tabMenuItems(tabId) {
    const tab = this.tabs.tabs.get(tabId);
    if (!tab) return [];
    return [
      { label: tab.pinned ? "Unpin tab" : "Pin tab", click: () => this.pin(tabId, !tab.pinned) },
      { label: "Move to space", submenu: [
        ...this.list.map((s) => ({ label: `${s.emoji}  ${s.name}`, type: "radio", checked: s.id === tab.space, click: () => this.moveTab(tabId, s.id) })),
        { type: "separator" },
        { label: "New space with this tab", enabled: this.list.length < MAX_SPACES, click: () => { const id = this.create(); if (id) this.moveTab(tabId, id, { follow: true }); } },
      ] },
    ];
  }

  /** A space's own menu: right-click on its dot. */
  showMenu(id) {
    const s = this.get(id);
    if (!s) return;
    const edit = () => this.ctx.openInternal("spaces", `?edit=${id}`);
    Menu.buildFromTemplate([
      { label: `Switch to ${s.name}`, enabled: id !== this.current, click: () => this.switchTo(id) },
      { label: "Rename or change emoji…", click: edit },
      { label: "Colour", submenu: [{ label: "None", type: "radio", checked: !s.color, click: () => this.update(id, { color: null }) },
        ...COLORS.map((c, i) => ({ label: ["Red", "Orange", "Amber", "Green", "Teal", "Blue", "Purple", "Pink"][i], type: "radio", checked: s.color === c, click: () => this.update(id, { color: c }) }))] },
      { type: "separator" },
      { label: "New space", enabled: this.list.length < MAX_SPACES, click: () => this.newSpace() },
      { label: "Link routing rules…", click: () => this.ctx.openInternal("routing") },
      { type: "separator" },
      { label: "Delete space (its tabs go to Home)", enabled: id !== HOME, click: () => this.remove(id) },
    ]).popup({ window: this.ctx.win });
  }

  /** Command palette entries (electron/overlays.js). */
  paletteCommands() {
    const others = this.list.filter((s) => s.id !== this.current);
    const active = this.tabs.activeId;
    return [
      ...this.list.map((s, i) => ({ id: `space:${s.id}`, title: `Switch to space: ${s.emoji} ${s.name}`, keys: i < 9 ? `Ctrl+Alt+${i + 1}` : undefined,
        icon: "tabs", run: () => this.switchTo(s.id), keywords: "space spaces workspace profile switch" })).filter((c) => c.id !== `space:${this.current}`),
      { id: "pin-tab", title: this.tabs.active?.pinned ? "Unpin tab" : "Pin tab", icon: "tabs", run: () => this.pin(active), keywords: "pin pinned keep" },
      { id: "space-new", title: "New space", icon: "plus", run: () => this.newSpace(), keywords: "space workspace create add", keepFocus: true },
      ...others.map((s) => ({ id: `space-move:${s.id}`, title: `Move tab to space: ${s.emoji} ${s.name}`, icon: "tabs",
        run: () => this.moveTab(active, s.id), keywords: "space send move tab" })),
      { id: "spaces", title: "Manage spaces", sub: "Rename, recolour, delete", group: "Tabs & spaces", icon: "tabs", run: () => this.ctx.openInternal("spaces"), keywords: "spaces space edit manage colour emoji" },
      { id: "routing", title: "Edit link routing rules", group: "Tabs & spaces", icon: "tabs", run: () => this.ctx.openInternal("routing"), keywords: "air traffic control route links rules open in space panel" },
    ];
  }

  // ---------- ghost://spaces ----------

  /** kit: { action, url, form, token, esc, render(title, body, style), back(to) } */
  handle({ action, url, form, token, esc, render, back }) {
    const f = (k) => form?.get(k) ?? url.searchParams.get(k);
    const id = f("id");
    if (action === "new") { const nid = this.create({ name: f("name"), emoji: f("emoji"), color: f("color") }); return back(nid ? `ghost://spaces?n=added` : "ghost://spaces?n=full"); }
    if (action === "save" && id) {
      this.update(id, { name: f("name"), emoji: f("emoji"), color: f("nocolor") ? null : f("color") });
      return back("ghost://spaces?n=saved");
    }
    if (action === "switch" && id) { this.switchTo(id); return back("ghost://spaces"); }
    if (action === "delete" && id) { this.remove(id); return back("ghost://spaces?n=deleted"); }

    const editId = url.searchParams.get("edit");
    const notice = { added: "Space added.", saved: "Saved.", deleted: "Space deleted: its tabs are in Home now.", full: `Up to ${MAX_SPACES} spaces.` }[url.searchParams.get("n")];
    const counts = this.state().list;
    const rows = counts.map((s, i) => `
      <form class="row space" method="post" action="ghost://spaces/save" data-id="${esc(s.id)}" style="--sc:${s.color ?? "transparent"}">
        <input type="hidden" name="t" value="${token}"><input type="hidden" name="id" value="${esc(s.id)}">
        <span class="dot"></span>
        <label class="search em"><input name="emoji" value="${esc(s.emoji)}" aria-label="Emoji"></label>
        <label class="search nm"><input name="name" value="${esc(s.name)}" aria-label="Name"${s.id === editId ? " autofocus" : ""}></label>
        <input class="clr" type="color" name="color" value="${s.color ?? "#888888"}" aria-label="Colour">
        <label class="meta"><input type="checkbox" name="nocolor"${s.color ? "" : " checked"}> no tint</label>
        <span class="meta">${s.tabs} tab${s.tabs === 1 ? "" : "s"}${i < 9 ? ` · Ctrl+Alt+${i + 1}` : ""}</span>
        <button class="gp-btn gp-btn-glass sm" type="submit">Save</button>
        ${s.id === this.current ? `<span class="meta">Current</span>` : `<a class="gp-btn gp-btn-ghost sm" href="ghost://spaces/switch?id=${esc(s.id)}&t=${token}">Switch</a>`}
        ${s.id === HOME ? "" : `<a class="gp-btn gp-btn-ghost sm" href="ghost://spaces/delete?id=${esc(s.id)}&t=${token}">Delete</a>`}
      </form>`).join("");
    return render("Spaces", `
      <h1>Spaces<span>.</span></h1>
      <p class="lede">Separate sets of tabs, each with its own pinned tabs. Switch with the dots at the start of the tab strip (the bottom of vertical tabs), Ctrl+Alt+1…9, a two-finger swipe on the tabs, or the palette (Ctrl+K). Right-click a tab to move it to another space. <a href="ghost://routing" style="color:var(--gp-accent-ink)">Link routing rules</a> send sites' links to a space.</p>
      ${notice ? `<div class="card" style="padding:12px 16px">${esc(notice)}</div>` : ""}
      <div class="card">${rows}</div>
      <div class="card" style="padding:12px">
        <p class="day" style="padding:0 2px 10px">New space</p>
        <form id="new-space" class="bar" method="post" action="ghost://spaces/new" style="margin:0">
          <input type="hidden" name="t" value="${token}">
          <label class="search em"><input name="emoji" placeholder="💼" aria-label="Emoji"></label>
          <label class="search"><input name="name" placeholder="Work, School, Gaming…" required aria-label="Name"></label>
          <input class="clr" type="color" name="color" value="${COLORS.find((c) => !this.list.some((s) => s.color === c)) ?? COLORS[0]}" aria-label="Colour">
          <button class="gp-btn gp-btn-primary sm" type="submit">Add space</button>
        </form>
      </div>`, `.space { gap: 8px; flex-wrap: wrap; }
      .space .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--sc); box-shadow: inset 0 0 0 1px var(--gp-line-2); flex: none; }
      .search.em { flex: none; width: 56px; min-width: 0; height: 36px; } .search.em input { text-align: center; }
      .search.nm { flex: 1; min-width: 140px; height: 36px; }
      .clr { width: 36px; height: 30px; border: 0; padding: 0; background: none; cursor: pointer; }`);
  }
}
