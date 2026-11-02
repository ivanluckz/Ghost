import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { parseJson } from "../src/llm.js";
import { internalKit as K } from "./internal.js";
import { bubbleSiteScript } from "./bubble-bundle.js";

// Boosts (like Arc's): your own CSS, and JavaScript when CSS can't do it, for one site, put into
// every page of that site as it loads. "Make this page…" has the AI write one from a request and a
// compact outline of the page's DOM (so its selectors are real), shown live on the page to keep or
// discard (electron/boosts-preload.cjs). Kept in boosts.json in Ghost-Prime's folder and managed
// on ghost://boosts. The agent makes them with its boost_site tool.
// One built-in kind: "Soap bubble" (kind: "bubble"), the browser's soap-bubble glass on a site's
// fields, buttons and menus (ui/gp-bubble-site.js), run in an isolated world. Its host can be "*":
// every site.

// The site a boost belongs to: the hostname without www. A boost for youtube.com also covers m.youtube.com.
export const siteHost = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase().replace(/^www\./, "") : ""; } catch { return ""; } };
const cleanHost = (s) => (/^(\*|all|all sites|every site)$/i.test(String(s).trim()) ? "*" : siteHost(/^[a-z]+:\/\//i.test(String(s).trim()) ? String(s).trim() : `https://${String(s).trim()}`));
const covers = (boostHost, host) => !!host && (boostHost === "*" || host === boostHost || host.endsWith(`.${boostHost}`));
// A boost that runs code: its JavaScript, or the soap-bubble film. Code can't be taken back out, so its tabs reload.
const runsCode = (b) => b.kind === "bubble" || !!b.js?.trim();
const BUBBLE_WORLD = 1078;
const MAX_CODE = 60_000;

export class Boosts {
  constructor(dir) {
    this.file = path.join(dir, "boosts.json");
    try { this.items = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { this.items = []; }
    if (!Array.isArray(this.items)) this.items = [];
  }

  #save() { try { fs.writeFileSync(this.file, JSON.stringify(this.items, null, 1)); } catch {} }

  list() { return this.items; }
  get(id) { return this.items.find((b) => b.id === id) ?? null; }
  forHost(host) { return this.items.filter((b) => covers(b.host, host)); }
  /** The boosts that run on a page: on, and for its site. */
  forUrl(url) { const h = siteHost(url); return h ? this.forHost(h).filter((b) => b.enabled) : []; }

  add({ host, name, css = "", js = "", prompt = "", source = "you", kind = null }) {
    const h = cleanHost(host);
    if (!h) throw new Error("A boost needs a website (like youtube.com).");
    const b = { id: randomUUID(), host: h, name: String(name || "Boost").slice(0, 80), css: String(css).slice(0, MAX_CODE), js: String(js).slice(0, MAX_CODE),
      prompt: String(prompt).slice(0, 500), source, enabled: true, at: Date.now(), ...(kind === "bubble" ? { kind } : {}) };
    this.items.unshift(b);
    this.#save();
    return b;
  }

  update(id, patch) {
    const b = this.get(id);
    if (!b) return null;
    if (patch.host != null) { const h = cleanHost(patch.host); if (h) b.host = h; }
    if (patch.name != null) b.name = String(patch.name).slice(0, 80) || b.name;
    if (patch.css != null) b.css = String(patch.css).slice(0, MAX_CODE);
    if (patch.js != null) b.js = String(patch.js).slice(0, MAX_CODE);
    if (patch.enabled != null) b.enabled = !!patch.enabled;
    b.updated = Date.now();
    this.#save();
    return b;
  }

  remove(id) { this.items = this.items.filter((b) => b.id !== id); this.#save(); }
}

const SYSTEM = `You write "boosts": a small piece of custom CSS (and JavaScript only when CSS can't do it) that changes how one website looks or works for this user, like Arc Boosts. You get the user's request, the page's address and title, and an outline of its DOM: one element per line, indented by depth, as tag#id.class [attributes] "text", with ×N for N similar siblings.
Reply with ONLY JSON: {"name": "<a 2-5 word name>", "css": "<CSS>", "js": "<JavaScript, or empty>"}
- Use selectors that appear in the outline (ids, classes, attributes, custom element names). Prefer stable ones (ids, aria-*, data-*, custom elements, semantic tags) over generated-looking class names.
- Add !important to every declaration so it beats the site's own styles.
- Prefer CSS. Use JS only for what CSS can't do (removing things by their text, reordering, keyboard shortcuts). It runs once per page load, in the page: make it idempotent, and use a MutationObserver for content that appears later (many sites load content as you scroll or navigate without reloading). Never make network requests, read cookies or storage, or send data anywhere.
- When there is a previous attempt, the request refines it: return the complete updated boost, not just the change.`;

// A compact outline of the page's DOM for the AI: structure, ids, classes, a few attributes and short text.
const OUTLINE = `(() => {
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "LINK", "META", "TEMPLATE", "GP-PAGE-TOOLS", "GP-BOOST"]);
  const LEAF = new Set(["svg", "img", "input", "textarea", "select", "video", "canvas", "iframe", "picture"]);
  const lines = []; let size = 0; const MAX_LINES = 700, MAX_SIZE = 16000;
  const clip = (s, n) => (s.length > n ? s.slice(0, n) + "…" : s);
  const sig = (el) => el.tagName + "." + [...el.classList].slice(0, 3).join(".");
  const desc = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id && el.id.length < 50) s += "#" + el.id;
    const cls = [...el.classList].filter((c) => c.length < 40).slice(0, 4);
    if (cls.length) s += "." + cls.join(".");
    const attrs = [];
    for (const a of ["role", "aria-label", "data-testid", "name", "type", "href", "title", "is-shorts", "page-subtype"]) {
      const v = el.getAttribute(a);
      if (v != null) attrs.push(a + (v ? '="' + clip(v.replace(/\\s+/g, " "), a === "href" ? 50 : 30) + '"' : ""));
    }
    if (attrs.length) s += " [" + attrs.join(" ") + "]";
    let text = "";
    for (const n of el.childNodes) if (n.nodeType === 3) text += n.nodeValue;
    text = text.replace(/\\s+/g, " ").trim();
    if (text) s += ' "' + clip(text, 40) + '"';
    return s;
  };
  const walk = (el, depth) => {
    if (lines.length >= MAX_LINES || size >= MAX_SIZE || depth > 14) return;
    const kids = [...el.children].filter((c) => !SKIP.has(c.tagName));
    for (let i = 0; i < kids.length && lines.length < MAX_LINES; ) {
      const k = kids[i]; let n = 1;
      while (i + n < kids.length && sig(kids[i + n]) === sig(k)) n++;
      const line = "  ".repeat(depth) + desc(k) + (n > 1 ? " ×" + n : "");
      lines.push(line); size += line.length + 1;
      if (!LEAF.has(k.tagName.toLowerCase())) walk(k, depth + 1);
      i += n;
    }
  };
  if (document.body) { lines.push(desc(document.body)); walk(document.body, 1); }
  return lines.join("\\n");
})()`;

// The boost's JavaScript, run so a mistake in it can't break the page's own scripts.
const wrapJs = (js) => `(() => { try {\n${js}\n} catch (e) { console.warn("[Ghost-Prime boost]", e); } })();`;

/**
 * deps: { session, root, ipcMain, tabs, dir, llm({ system, prompt, maxTokens }), store, openInternal(name, query) }
 */
export function setupBoosts({ session, root, ipcMain, tabs, dir, llm, store, openInternal }) {
  const boosts = new Boosts(dir);
  session.registerPreloadScript({ type: "frame", id: "gp-boosts", filePath: path.join(root, "electron/boosts-preload.cjs") });
  ipcMain.on("boosts:mode", (e) => { e.returnValue = process.env.GP_TEST_OPEN_SHADOW === "1" ? "open" : "closed"; });
  const tabOf = (wc) => { for (const t of tabs.tabs.values()) if (t.wc === wc) return t; return null; };
  const allTabs = () => [...tabs.tabs.values()].map((t) => t.wc).filter((wc) => !wc.isDestroyed());

  // ---------- Putting boosts into pages ----------
  async function apply(wc) {
    if (wc.isDestroyed()) return;
    wc.__gpBoostCss = [];
    wc.__gpBoostJs = false;
    wc.__gpBoostPreview = null; // a new document: any preview is gone
    for (const b of boosts.forUrl(wc.getURL())) {
      if (b.css.trim()) wc.__gpBoostCss.push(await wc.insertCSS(b.css).catch(() => null));
      if (b.js.trim()) { wc.__gpBoostJs = true; wc.executeJavaScript(wrapJs(b.js)).catch(() => {}); }
      if (b.kind === "bubble") { wc.__gpBoostJs = true; wc.executeJavaScriptInIsolatedWorld(BUBBLE_WORLD, [{ code: bubbleSiteScript(root) }]).catch((e) => console.warn("[boosts] soap bubble:", e?.message)); }
    }
  }
  // Soap bubble for a site, or "*" for all: turns the existing one on or off, or adds it.
  function setBubble(host, on) {
    const h = cleanHost(host);
    if (!h) throw new Error("That isn't a website.");
    const b = boosts.list().find((x) => x.kind === "bubble" && x.host === h);
    if (b) boosts.update(b.id, { enabled: on });
    else if (on) boosts.add({ host: h, name: "Soap bubble", kind: "bubble", prompt: "" });
    refresh(h, true);
    return on;
  }
  const bubbleOn = (host) => boosts.list().some((x) => x.kind === "bubble" && x.enabled && x.host === host);
  tabs.on("created", (wc) => wc.on("dom-ready", () => apply(wc)));

  // (Author-origin CSS: Electron can only take author sheets back out, which previews need.)
  // After a boost changes: tabs on its site take the new CSS at once; JS can't be taken back, so
  // those reload.
  function refresh(host, jsInvolved = false, except = null) {
    for (const wc of allTabs()) {
      if (wc === except || !covers(host, siteHost(wc.getURL()))) continue;
      if (jsInvolved || wc.__gpBoostJs) { wc.reload(); continue; }
      for (const k of wc.__gpBoostCss ?? []) if (k) wc.removeInsertedCSS(k).catch(() => {});
      apply(wc);
    }
  }

  // ---------- Making one with the AI ----------
  async function generate(wc, request, previous = null) {
    const url = wc.getURL();
    const outline = await wc.executeJavaScriptInIsolatedWorld(1077, [{ code: OUTLINE }]).catch(() => "");
    const title = wc.getTitle();
    const prompt = `Site: ${siteHost(url)}\nAddress: ${url}\nTitle: ${title}\nRequest: ${String(request).slice(0, 1000)}\n`
      + (previous ? `Previous attempt (refine it):\n${JSON.stringify({ name: previous.name, css: previous.css, js: previous.js })}\n` : "")
      + `DOM outline:\n${outline || "(not available)"}`;
    const j = parseJson(await llm({ system: SYSTEM, prompt, maxTokens: 6000 }));
    const css = String(j.css ?? "").slice(0, MAX_CODE), js = String(j.js ?? "").slice(0, MAX_CODE);
    if (!css.trim() && !js.trim()) throw new Error("The AI didn't write any CSS or JavaScript for that. Try saying it another way.");
    return { name: String(j.name || request).slice(0, 80), css, js, prompt: String(request).slice(0, 500) };
  }

  async function clearPreview(wc) {
    const p = wc.__gpBoostPreview;
    wc.__gpBoostPreview = null;
    if (p?.key) await wc.removeInsertedCSS(p.key).catch(() => {});
    return p;
  }
  async function preview(wc, boost) {
    const prev = await clearPreview(wc);
    const p = { boost, key: null, ranJs: !!prev?.ranJs };
    if (boost.css.trim()) p.key = await wc.insertCSS(boost.css).catch(() => null);
    if (boost.js.trim()) { p.ranJs = true; wc.executeJavaScript(wrapJs(boost.js)).catch(() => {}); }
    wc.__gpBoostPreview = p;
  }

  // The in-page panel (boosts-preload.cjs). Only tabs, and only for the page the tab is on.
  const pageOf = (e) => (tabOf(e.sender) && e.senderFrame && !e.senderFrame.parent && siteHost(e.sender.getURL()) ? e.sender : null);
  ipcMain.handle("boosts:info", (e) => {
    const wc = pageOf(e);
    if (!wc) return null;
    const host = siteHost(wc.getURL());
    return { host, boosts: boosts.forHost(host).map(({ id, name, enabled }) => ({ id, name, enabled })) };
  });
  ipcMain.handle("boosts:generate", async (e, { request } = {}) => {
    const wc = pageOf(e);
    if (!wc || !String(request ?? "").trim()) return { error: "Say what you'd like to change." };
    try {
      const boost = await generate(wc, request, wc.__gpBoostPreview?.boost);
      await preview(wc, boost);
      return { name: boost.name, css: boost.css, js: boost.js };
    } catch (err) { return { error: err.message }; }
  });
  ipcMain.handle("boosts:keep", (e, { name } = {}) => {
    const wc = pageOf(e);
    const p = wc?.__gpBoostPreview;
    if (!p) return null;
    const b = boosts.add({ ...p.boost, name: name || p.boost.name, host: siteHost(wc.getURL()) });
    // The preview stays on as the boost itself.
    wc.__gpBoostCss = [...(wc.__gpBoostCss ?? []), p.key];
    wc.__gpBoostJs ||= p.ranJs;
    wc.__gpBoostPreview = null;
    refresh(b.host, !!b.js.trim(), wc);
    return { id: b.id, name: b.name };
  });
  ipcMain.handle("boosts:discard", async (e) => {
    const wc = pageOf(e);
    if (!wc) return;
    const p = await clearPreview(wc);
    if (p?.ranJs) wc.reload(); // a preview's JS can't be undone in place
  });
  ipcMain.on("boosts:manage", (e) => { if (pageOf(e)) openInternal("boosts"); });

  /** Opens the "Make this page…" panel on a tab's page. */
  const prompt = (wc) => { if (wc && !wc.isDestroyed() && siteHost(wc.getURL())) { wc.focus(); wc.send("boosts:open"); } };

  // ---------- The agent's boost_site tool ----------
  async function fromAgent({ url, request = "", css, js, name, site }) {
    const host = site ? cleanHost(site) : siteHost(url);
    if (!host) return "That isn't a website, so there's nothing to boost. Open the site first, or pass site (e.g. 'youtube.com').";
    let b = { css, js, name, prompt: request };
    if (!css && !js) {
      const wc = allTabs().find((w) => w.getURL() === url) ?? allTabs().find((w) => covers(host, siteHost(w.getURL())));
      if (!wc) return `Open ${host} in a tab first, so the boost can be written for its page.`;
      b = await generate(wc, request);
    }
    const saved = boosts.add({ ...b, name: b.name || request || "Boost", host, source: "agent" });
    refresh(saved.host, !!saved.js.trim());
    return `Saved the boost "${saved.name}" for ${saved.host} (${[saved.css.trim() && "CSS", saved.js.trim() && "JavaScript"].filter(Boolean).join(" + ")}); it's on now and runs on every page of the site. The user can edit, turn off or delete it on ghost://boosts.`;
  }

  // ---------- ghost://boosts ----------
  function page(url, { action, form }) {
    if (url.host !== "boosts") return null;
    const id = url.searchParams.get("id") ?? form?.get("id");
    const b = id ? boosts.get(id) : null;
    if (action === "toggle" && b) { boosts.update(id, { enabled: !b.enabled }); refresh(b.host, runsCode(b)); return K.back("ghost://boosts"); }
    if (action === "delete" && b) { boosts.remove(id); refresh(b.host, runsCode(b)); return K.back("ghost://boosts?n=deleted"); }
    if (action === "bubble") {
      try { setBubble(url.searchParams.get("site") ?? form?.get("site") ?? "*", (url.searchParams.get("on") ?? form?.get("on")) !== "0"); return K.back("ghost://boosts?n=saved"); }
      catch (err) { return K.back(`ghost://boosts?n=${encodeURIComponent(`error:${err.message}`)}`); }
    }
    if (action === "save" && form) {
      const fields = { name: form.get("name") ?? "", host: form.get("host") ?? "", css: form.get("css") ?? "", js: form.get("js") ?? "" };
      try {
        if (b) { const was = b.host, hadJs = runsCode(b); boosts.update(id, fields); refresh(was, hadJs || runsCode(b)); if (b.host !== was) refresh(b.host, true); }
        else { const nb = boosts.add(fields); refresh(nb.host, !!nb.js.trim()); }
        return K.back("ghost://boosts?n=saved");
      } catch (err) { return K.back(`ghost://boosts?n=${encodeURIComponent(`error:${err.message}`)}`); }
    }
    return K.html(boostsPage(url));
  }

  function boostsPage(url) {
    const { esc, token } = K;
    const n = url.searchParams.get("n") ?? "";
    const editing = url.searchParams.has("new") ? {} : boosts.get(url.searchParams.get("edit") ?? "");
    const doomed = boosts.get(url.searchParams.get("confirm") ?? "");
    const bySite = new Map();
    for (const b of boosts.list()) { if (!bySite.has(b.host)) bySite.set(b.host, []); bySite.get(b.host).push(b); }
    const kinds = (b) => (b.kind === "bubble" ? "Soap-bubble film on fields, buttons and menus" : [b.css.trim() && "CSS", b.js.trim() && "JavaScript"].filter(Boolean).join(" + ") || "empty");
    const siteName = (h) => (h === "*" ? "All sites" : h);
    const everywhere = bubbleOn("*");
    const bubbleCard = `<div class="card"><div class="row boost"><div class="main"><b>Soap bubble</b><small>The browser's soap-bubble glass on websites too: their search boxes, fields, buttons and menus get a film. ${everywhere ? "On for every site." : "Turn it on for every site, or open a site and press Ctrl+K → Soap bubble on this site."}</small></div>
      <div class="actions"><a class="gp-btn ${everywhere ? "gp-btn-primary" : "gp-btn-glass"} sm" href="ghost://boosts/bubble?site=*&on=${everywhere ? 0 : 1}&t=${token}">${everywhere ? "On everywhere" : "Turn on everywhere"}</a></div></div></div>`;
    const cards = [...bySite].map(([host, list]) => `<div class="card"><p class="day">${esc(siteName(host))}</p>${list.map((b) => `<div class="row boost${b.enabled ? "" : " off"}" data-id="${b.id}">
      <div class="main">${b.host === "*" ? `<b>${esc(b.name)}</b>` : `<a href="https://${esc(b.host)}">${esc(b.name)}</a>`}<small>${kinds(b)}${b.prompt ? ` · “${esc(b.prompt.slice(0, 120))}”` : ""}${b.source === "agent" ? " · made by Ghost-Prime" : ""}</small></div>
      <div class="actions">
        <a class="gp-btn ${b.enabled ? "gp-btn-primary" : "gp-btn-glass"} sm toggle" href="ghost://boosts/toggle?id=${b.id}&t=${token}" title="Turn ${b.enabled ? "off" : "on"}">${b.enabled ? "On" : "Off"}</a>
        <a class="gp-btn gp-btn-glass sm" href="ghost://boosts?edit=${b.id}">Edit</a>
        <a class="gp-ibtn sm del" title="Delete" aria-label="Delete" href="ghost://boosts?confirm=${b.id}">${K.ICON.x}</a></div></div>`).join("")}</div>`).join("");
    const area = (name, value, ph) => `<textarea name="${name}" spellcheck="false" placeholder="${ph}" style="width:100%;min-height:160px;box-sizing:border-box;padding:12px;border:0;border-radius:12px;resize:vertical;margin-bottom:10px;
      font:400 12.5px/1.6 var(--gp-mono);color:var(--gp-text-1);background:var(--gp-glass-1);box-shadow:inset 0 0 0 1px var(--gp-line-2);outline:0">${esc(value ?? "")}</textarea>`;
    const editor = editing ? `<div class="card danger-zone"><h2>${editing.id ? "Edit boost" : "New boost"}</h2>
      <form method="post" action="ghost://boosts/save"><input type="hidden" name="t" value="${token}">${editing.id ? `<input type="hidden" name="id" value="${editing.id}">` : ""}
        <div class="bar" style="margin-bottom:10px"><label class="search"><input name="name" value="${esc(editing.name ?? "")}" placeholder="Name" required></label>
        <label class="search"><input name="host" value="${esc(editing.host ?? "")}" placeholder="Site, e.g. youtube.com" required spellcheck="false"></label></div>
        ${area("css", editing.css, "CSS, e.g. #secondary { display: none !important; }")}${area("js", editing.js, "JavaScript (optional), runs on every page load")}
        <div class="btns"><button class="gp-btn gp-btn-primary sm" type="submit">Save boost</button><a class="gp-btn gp-btn-glass sm" href="ghost://boosts">Cancel</a></div></form></div>` : "";
    const confirm = doomed ? `<div class="confirm"><p>Delete the boost <b>${esc(doomed.name)}</b> for ${esc(doomed.host)}?</p>
      <a class="gp-btn gp-btn-glass sm" href="ghost://boosts">Cancel</a><a class="gp-btn gp-btn-primary sm" href="ghost://boosts/delete?id=${doomed.id}&t=${token}">Delete</a></div>` : "";
    const note = n.startsWith("error:") ? `<div class="confirm"><p>${esc(n.slice(6))}</p></div>` : "";
    return K.page({ title: "Boosts", theme: store.theme, body: `
      <h1>Boosts<span>.</span></h1><p class="lede">Your own look for any site: CSS (and JavaScript) that runs on every page of it. On a site, press Ctrl+K → <b>Boost this site…</b> or right-click the page, and say what you want (“hide YouTube Shorts”, “make Gmail wider”, “use a serif font”); Ghost-Prime writes it and shows it live to keep or discard.</p>
      ${note}${confirm}${editor}${editing ? "" : bubbleCard}
      ${editing ? "" : `<div class="bar"><a class="gp-btn gp-btn-glass sm" href="ghost://boosts?new=1">New boost by hand</a></div>`}
      ${cards || `<div class="card">${K.emptyState("No boosts yet.", "Open a site and press Ctrl+K → Boost this site…")}</div>`}` });
  }

  // ---------- The command palette ----------
  const commands = (web) => [
    { id: "boost", title: "Boost this site…", sub: "Make this page look or work your way", group: "Create", icon: "code", run: () => prompt(tabs.active?.wc), when: web && !!siteHost(tabs.active?.wc.getURL() ?? ""),
      keywords: "boost custom css style hide make this page arc tweak" },
    { id: "bubble-site", title: bubbleOn(siteHost(tabs.active?.wc.getURL() ?? "")) ? "Soap bubble off for this site" : "Soap bubble on this site", sub: "Soap-bubble film on the site's fields, buttons and menus", group: "Create", icon: "code",
      run: () => { const h = siteHost(tabs.active?.wc.getURL() ?? ""); if (h) setBubble(h, !bubbleOn(h)); }, when: web && !!siteHost(tabs.active?.wc.getURL() ?? ""), keywords: "bubble soap glass iridescent boost film" },
    { id: "bubble-all", title: bubbleOn("*") ? "Soap bubble off for every site" : "Soap bubble on every site", sub: "A boost for all websites", group: "Create", icon: "code",
      run: () => setBubble("*", !bubbleOn("*")), keywords: "bubble soap glass iridescent boost film everywhere all sites" },
    { id: "boosts", title: "Manage boosts", group: "Create", icon: "code", run: () => openInternal("boosts"), keywords: "boosts boost custom css js site styles" },
  ].filter((c) => c.when !== false).map(({ when, ...c }) => c);

  return { boosts, prompt, fromAgent, page, commands, apply, setBubble };
}
