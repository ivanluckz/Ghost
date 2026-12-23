import { clipboard, shell } from "electron";
import fs from "node:fs";
import { internalKit as K } from "./internal.js";
import { Library, KINDS, exportItem, formatsFor, toMarkdown, hostOf } from "./library.js";

// The Library's wiring (the store is electron/library.js): ghost://library, its palette entry,
// the agent's save_to_library tool, "Save to library" on sidebar replies (ui/fx-library.js), and
// what's captured on its own: background tasks' final results and files downloaded during a run.
//
// setupLibrary() returns the Library store with page(), commands() and toolApi() added; main.js
// keeps it as `library`, so other modules call library.add(item) / list(query) / on("change").
// A module whose items have their own place to go back to registers an opener:
//   library.openers.<kind> = (source) => …   (used by "Open source" on ghost://library)
// Show me (electron/showme.js) registers library.scenes = { list(), reopen(id), keep(id) }: its scene history,
// shown on ghost://library?view=scenes, and the opener for "scene" items (they reopen with no model call).

const SOURCE_LABEL = { chat: "Chat", job: "Background task", schedule: "Scheduled task", research: "Research", showme: "Show me", user: "You" };
const FORMAT_LABEL = { csv: "CSV", xlsx: "Excel", md: "Markdown", json: "JSON", code: "Code file" };
const CONTEXT_MAX = 8000;

export function setupLibrary({ dir, ipcMain, session, tabs, downloads, jobs, chats, store, send, win, openInternal, agentChats = () => [], openChat }) { // agentChats(): the sidebar chats running now, one per tab (electron/tab-chats.js)
  const library = new Library(dir);
  library.openers = {};
  library.scenes = null; // Show me's scene history (electron/showme.js)

  const chatSource = (holder = chats.holder) => (holder?.chat ? { kind: "chat", id: holder.chat.id, title: holder.chat.title } : { kind: "chat" });
  const jobSource = (j) => ({ kind: j.scheduleId ? "schedule" : "job", id: j.id, title: j.title, scheduleId: j.scheduleId ?? null });
  // The sites a job went to (its start page and every navigate).
  const jobSites = (j) => [j.url, ...(j.steps ?? []).filter((s) => s.name === "navigate").map((s) => s.input?.url)].filter(Boolean);

  // ---------- Captured on their own ----------

  // A finished background task's answer (scheduled ones too).
  jobs.on("attention", (job, kind) => {
    if (kind !== "done" || !String(job.text ?? "").trim()) return;
    try { library.add({ kind: "report", title: job.title, content: job.text, source: jobSource(job), sites: jobSites(job) }); } catch {}
  });

  // Files downloaded in the agent's tab while it works, or in a background task's tab.
  const wcOf = (id) => (id ? tabs.tabs.get(id)?.wc : null);
  const agentSourceFor = (wc) => {
    if (!wc) return null;
    const chat = agentChats().find((s) => wcOf(s.tabId) === wc);
    if (chat) return chatSource(chat);
    const j = jobs.running.find((x) => wcOf(x.tabId) === wc);
    return j ? jobSource(j) : null;
  };
  const agentDownloads = new Map(); // url -> { source, page }
  session.on("will-download", (_e, item, wc) => {
    const source = agentSourceFor(wc);
    if (source && /^https?:/i.test(item.getURL())) agentDownloads.set(item.getURL(), { source, page: wc.getURL() });
  });
  downloads.on("done", (d) => {
    const hit = agentDownloads.get(d.url);
    if (!hit) return;
    agentDownloads.delete(d.url);
    if (d.state !== "completed") return;
    try { library.add({ kind: "file", file: { path: d.file, name: d.name, url: d.url, size: d.received || d.total }, source: hit.source, sites: [d.url, hit.page] }); } catch {}
  });

  // "Save to library" on a reply in the sidebar.
  ipcMain.on("library:save", (e, { text, title } = {}) => {
    if (e.sender !== win()?.webContents || !String(text ?? "").trim()) return;
    try {
      const item = library.add({ kind: "report", title, content: String(text), source: chatSource() });
      send("library:saved", { id: item.id, title: item.title });
    } catch {}
  });

  // ---------- The agent's tool (src/tools.js save_to_library) ----------

  /** For one run's tools: job is the background task they belong to, or null for the sidebar. */
  const toolApi = (job = null, holder = null) => ({ // holder: the sidebar chat the tools are for (null: the shown one)
    save: (args) => {
      const item = library.add({ ...args, source: job ? jobSource(job) : chatSource(holder ?? chats.holder) });
      const size = item.kind === "table" ? ` (${item.rows.length} rows)` : item.kind === "list" ? ` (${item.items.length} items)` : item.kind === "links" ? ` (${item.links.length} links)` : "";
      return `Saved "${item.title}" to the library as a ${KINDS[item.kind].toLowerCase()}${size}. The user can find it on ghost://library, sort, export (CSV, Excel, Markdown) or continue from it.`;
    },
  });

  // ---------- Palette ----------
  const commands = () => [{ id: "library", title: "Open library", group: "Agent & tasks", icon: "note", run: () => openInternal("library"),
    keywords: "library saved results outputs reports tables data files downloads lists links code agent research export csv excel" }];

  // ---------- ghost://library ----------

  const { esc, token } = K;
  const state = (url) => Object.fromEntries(["q", "kind", "tag", "source", "view", "open"].map((k) => [k, url.searchParams.get(k) ?? ""]));
  const href = (s, over = {}) => {
    const p = new URLSearchParams(Object.entries({ ...s, ...over }).filter(([, v]) => v));
    const qs = p.toString();
    return `ghost://library${qs ? `?${qs}` : ""}`;
  };
  const act = (name, id, s, extra = "") => `ghost://library/${name}?id=${encodeURIComponent(id)}${extra}&back=${encodeURIComponent(href(s))}&t=${token}`;
  const backTo = (url, n) => {
    let to = url.searchParams.get("back") || "ghost://library";
    if (!to.startsWith("ghost://library")) to = "ghost://library";
    if (n) to += `${to.includes("?") ? "&" : "?"}n=${encodeURIComponent(n)}`;
    return K.back(to);
  };

  function page(url, { action, form }) {
    if (url.host !== "library") return null;
    const id = url.searchParams.get("id") ?? form?.get("id");
    // Show me's scene history (ghost://library?view=scenes): reopen a scene, or keep it in the Library.
    if (action === "scene-open" || action === "scene-keep") {
      const sc = library.scenes;
      if (!sc) return backTo(url, "gone");
      if (action === "scene-open") return backTo(url, sc.reopen(id) ? "reopened" : "gone");
      return backTo(url, sc.keep(id) ? "kept" : "gone");
    }
    const item = id ? library.get(id) : null;
    if (action && !item) return backTo(url, "gone");
    switch (action) {
      case "pin": library.pin(id, !item.pinned); return backTo(url);
      case "delete": library.remove(id); return backTo(url, "deleted");
      case "copy": clipboard.writeText(item.kind === "code" ? item.content : toMarkdown(item)); return backTo(url, "copied");
      case "tags": if (form) library.update(id, { tags: form.get("tags") ?? "", title: form.get("title") ?? item.title }); return backTo(url, "saved");
      case "export": {
        const fmt = url.searchParams.get("fmt");
        if (!formatsFor(item).includes(fmt)) return backTo(url);
        const out = exportItem(item, fmt);
        // A download (into the Downloads folder, like any other), named after the item.
        return new Response(out.data, { headers: { "content-type": out.mime, "content-disposition": `attachment; filename="${out.name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(out.name)}` } });
      }
      case "continue": {
        const ctxText = toMarkdown(item, { title: false });
        const clipped = ctxText.length > CONTEXT_MAX ? `${ctxText.slice(0, CONTEXT_MAX)}\n… (cut short; the whole item is on ghost://library)` : ctxText;
        win()?.webContents.focus();
        send("ui:ask", { prefill: true, text: `Continue from "${item.title}" in my library (${KINDS[item.kind].toLowerCase()}${item.sites.length ? ` from ${item.sites.slice(0, 3).join(", ")}` : ""}):\n\n${clipped.trim()}\n\n` });
        return backTo(url, "continued");
      }
      case "source": {
        const src = item.source ?? {};
        if (library.openers[src.kind]) { library.openers[src.kind](src, item); return backTo(url); }
        if (src.kind === "chat" && src.id) { if (!openChat(src.id)) return backTo(url, "busy"); return backTo(url); }
        const job = src.id ? jobs.jobs.find((j) => j.id === src.id) : null;
        if (job) { if (job.tabId && tabs.tabs.has(job.tabId)) tabs.activate(job.tabId); win()?.webContents.focus(); send("tasks:open"); return backTo(url); }
        if (src.url) { tabs.create(src.url); return backTo(url); }
        return backTo(url, "nosource");
      }
      case "open-file": if (item.file?.path && fs.existsSync(item.file.path)) shell.openPath(item.file.path); else return backTo(url, "missing"); return backTo(url);
      case "show-file": if (item.file?.path && fs.existsSync(item.file.path)) shell.showItemInFolder(item.file.path); else return backTo(url, "missing"); return backTo(url);
      default: return K.html(libraryPage(url));
    }
  }

  const fmtWhen = (ts) => {
    const d = new Date(ts), now = new Date();
    const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (d.toDateString() === now.toDateString()) return `Today ${time}`;
    if (d.toDateString() === new Date(Date.now() - 86400000).toDateString()) return `Yesterday ${time}`;
    return d.toLocaleDateString([], { day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
  };
  const fmtBytes = (n) => (!n ? "" : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const plain = (s) => String(s ?? "").replace(/```[\s\S]*?```/g, " ").replace(/[#>*_`|[\]()-]+/g, " ").replace(/\s+/g, " ").trim();
  // A scene's parts, from its GRS lines (read as data: only the "t" of each line).
  const grsKinds = (grs) => { const t = [...String(grs ?? "").matchAll(/"t"\s*:\s*"([a-z0-9]{1,20})"/g)].map((m) => m[1]).filter((x) => x !== "scene" && x !== "say"); return t.length ? [...new Set(t)].slice(0, 6).join(", ") : "scene"; };
  const meta = (it) => [SOURCE_LABEL[it.source?.kind] ?? it.source?.kind, it.sites.slice(0, 2).join(", "), fmtWhen(it.created)].filter(Boolean).map(esc).join(" · ");

  // The bit of an item a card shows.
  function snippet(it) {
    if (it.kind === "table") return `<table class="lib-mini"><tr>${it.columns.slice(0, 4).map((c) => `<th>${esc(c)}</th>`).join("")}</tr>${it.rows.slice(0, 3).map((r) => `<tr>${r.slice(0, 4).map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</table>
      <small>${it.rows.length} row${it.rows.length === 1 ? "" : "s"} × ${it.columns.length} column${it.columns.length === 1 ? "" : "s"}</small>`;
    if (it.kind === "list") return `<ul>${it.items.slice(0, 4).map((x) => `<li>${esc(x.slice(0, 90))}</li>`).join("")}</ul>${it.items.length > 4 ? `<small>+${it.items.length - 4} more</small>` : ""}`;
    if (it.kind === "links") return `<ul>${it.links.slice(0, 3).map((l) => `<li>${esc(l.title || hostOf(l.url))}</li>`).join("")}</ul><small>${it.links.length} link${it.links.length === 1 ? "" : "s"}</small>`;
    if (it.kind === "code") return `<pre>${esc(it.content.split("\n").slice(0, 6).join("\n").slice(0, 400))}</pre>`;
    if (it.kind === "scene") return `<p>${esc(plain(it.question || it.content).slice(0, 220))}</p><small>${esc(grsKinds(it.grs))}</small>`;
    if (it.kind === "file") return `<p>${esc(it.file.name)}${it.file.size ? ` · ${fmtBytes(it.file.size)}` : ""}</p>`;
    return `<p>${esc(plain(it.content).slice(0, 220))}</p>`;
  }

  // The whole item, in the preview.
  function full(it) {
    if (it.kind === "table") return `${it.content ? `<div class="lib-md">${markdownHtml(it.content)}</div>` : ""}<div class="lib-tw"><table class="lib-table" data-sortable>
      <thead><tr>${it.columns.map((c, i) => `<th data-col="${i}" tabindex="0" title="Sort">${esc(c)}<i></i></th>`).join("")}</tr></thead>
      <tbody>${it.rows.map((r) => `<tr>${it.columns.map((_, i) => `<td>${linkify(r[i])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    if (it.kind === "list") return `<ol class="lib-list">${it.items.map((x) => `<li>${linkify(x)}</li>`).join("")}</ol>`;
    if (it.kind === "links") return `${it.content ? `<div class="lib-md">${markdownHtml(it.content)}</div>` : ""}<div class="lib-links">${it.links.map((l) => `<div class="row"><span class="fav">${esc((hostOf(l.url)[0] ?? "·").toUpperCase())}</span>
      <div class="main"><a href="${esc(l.url)}">${esc(l.title || l.url)}</a><small>${esc(hostOf(l.url))}${l.note ? ` · ${esc(l.note)}` : ""}</small></div></div>`).join("")}</div>`;
    if (it.kind === "code") return `<pre class="lib-code"><code>${esc(it.content)}</code></pre>`;
    if (it.kind === "scene") return `<p class="lib-md">${esc(it.question || it.content)}</p><p class="lib-meta">${esc(grsKinds(it.grs))} · reopens over the current tab, with no AI call</p><pre class="lib-code"><code>${esc(it.grs.slice(0, 6000))}</code></pre>`;
    if (it.kind === "file") {
      const there = it.file.path && fs.existsSync(it.file.path);
      return `<div class="row"><div class="main"><b>${esc(it.file.name)}</b><small>${esc(it.file.path || "")}${it.file.size ? ` · ${fmtBytes(it.file.size)}` : ""}${there ? "" : " · no longer on this computer"}</small>
        ${it.file.url ? `<small>From <a href="${esc(it.file.url)}">${esc(hostOf(it.file.url))}</a></small>` : ""}</div>
        ${there ? `<a class="gp-btn gp-btn-primary sm" href="${act("open-file", it.id, {})}">Open</a><a class="gp-btn gp-btn-glass sm" href="${act("show-file", it.id, {})}">Show in folder</a>` : ""}</div>
        ${it.content ? `<div class="lib-md">${markdownHtml(it.content)}</div>` : ""}`;
    }
    return `<div class="lib-md">${markdownHtml(it.content)}</div>`;
  }

  function preview(it, s) {
    const src = it.source ?? {};
    const canOpenSource = !!(library.openers[src.kind] || (src.kind === "chat" && src.id) || (src.id && jobs.jobs.some((j) => j.id === src.id)) || src.url);
    const exports = formatsFor(it).map((f) => `<a class="gp-btn gp-btn-glass sm" download href="${act("export", it.id, s, `&fmt=${f}`)}" data-fmt="${f}">${FORMAT_LABEL[f]}</a>`).join("");
    return `<div class="card lib-open" id="open" data-id="${it.id}">
      <div class="lib-open-head"><span class="lib-kind k-${it.kind}">${KINDS[it.kind]}</span><h2>${esc(it.title)}</h2>
        <a class="gp-ibtn sm" title="Close" aria-label="Close" href="${esc(href(s, { open: "" }))}">${K.ICON.x}</a></div>
      <p class="lib-meta">${meta(it)}${src.title && src.kind !== "user" ? ` · “${esc(src.title.slice(0, 80))}”` : ""}${it.tags.length ? ` · ${it.tags.map((t) => `<a href="${esc(href(s, { tag: t, open: "" }))}">#${esc(t)}</a>`).join(" ")}` : ""}</p>
      <div class="lib-acts">
        ${it.kind === "scene" && library.openers.showme ? `<a class="gp-btn gp-btn-primary sm" data-act="reopen" href="${act("source", it.id, s)}">Open again</a>` : ""}
        <a class="gp-btn ${it.kind === "scene" ? "gp-btn-glass" : "gp-btn-primary"} sm" data-act="continue" href="${act("continue", it.id, s)}">Continue with Ghost-Prime</a>
        <a class="gp-btn gp-btn-glass sm" data-act="copy" href="${act("copy", it.id, s)}">Copy</a>
        <span class="lib-export">Export ${exports}</span>
        ${canOpenSource && it.kind !== "scene" ? `<a class="gp-btn gp-btn-glass sm" data-act="source" href="${act("source", it.id, s)}">Open ${esc((SOURCE_LABEL[src.kind] ?? "source").toLowerCase())}</a>` : ""}
        <a class="gp-btn gp-btn-glass sm" data-act="pin" href="${act("pin", it.id, s)}">${it.pinned ? "Unpin" : "Pin"}</a>
        <a class="gp-btn gp-btn-glass sm" data-act="delete" href="${esc(href(s, { confirm: it.id }))}">Delete</a>
      </div>
      <div class="lib-body">${full(it)}</div>
      <form class="lib-tags" method="post" action="ghost://library/tags"><input type="hidden" name="t" value="${token}"><input type="hidden" name="id" value="${it.id}">
        <input type="hidden" name="back" value="${esc(href(s))}">
        <label class="search"><input name="title" value="${esc(it.title)}" placeholder="Title" aria-label="Title"></label>
        <label class="search"><input name="tags" value="${esc(it.tags.join(", "))}" placeholder="Tags, comma separated" aria-label="Tags"></label>
        <button class="gp-btn gp-btn-glass sm" type="submit">Save</button></form>
    </div>`;
  }

  function libraryPage(url) {
    const s = state(url);
    const n = url.searchParams.get("n") ?? "";
    const doomed = library.get(url.searchParams.get("confirm") ?? "");
    const items = library.list({ q: s.q, kind: s.kind, tag: s.tag, source: s.source });
    const f = library.facets();
    const open = library.get(s.open);
    const chip = (label, key, value, count) => `<a class="gp-chip${s[key] === value ? " is-selected" : ""}" href="${esc(href(s, { [key]: s[key] === value ? "" : value, open: "" }))}">${esc(label)}${count != null ? `<b>${count}</b>` : ""}</a>`;
    const filters = `<div class="lib-filters">
      ${chip("All", "kind", "", null)}${f.kinds.map(([k, c]) => chip(KINDS[k] ?? k, "kind", k, c)).join("")}
      ${f.sources.length > 1 || s.source ? `<span class="lib-sep"></span>${f.sources.map(([k, c]) => chip(SOURCE_LABEL[k] ?? k, "source", k, c)).join("")}` : ""}
      ${f.tags.length ? `<span class="lib-sep"></span>${f.tags.slice(0, 16).map(([t, c]) => chip(`#${t}`, "tag", t, c)).join("")}` : ""}</div>`;
    if (s.view === "scenes") return scenesPage(url, s, n);
    const list = s.view === "list";
    const cards = items.map((it) => `<div class="lib-item${list ? " is-row" : ""}${it.pinned ? " is-pinned" : ""}${open?.id === it.id ? " is-open" : ""}" data-id="${it.id}" data-kind="${it.kind}">
      <a class="lib-hit" href="${esc(href(s, { open: it.id }))}#open" aria-label="${esc(it.title)}"></a>
      <div class="lib-top"><span class="lib-kind k-${it.kind}">${KINDS[it.kind]}</span>
        <a class="lib-pin" title="${it.pinned ? "Unpin" : "Pin"}" aria-label="${it.pinned ? "Unpin" : "Pin"}" href="${act("pin", it.id, s)}">${it.pinned ? "★" : "☆"}</a></div>
      <h3>${esc(it.title)}</h3>${list ? "" : `<div class="lib-snip">${snippet(it)}</div>`}
      <p class="lib-meta">${meta(it)}${it.tags.length ? ` · ${it.tags.slice(0, 3).map((t) => `#${esc(t)}`).join(" ")}` : ""}</p></div>`).join("");
    const NOTES = { copied: "Copied to the clipboard.", deleted: "Deleted.", saved: "Saved.", continued: "It's in the sidebar: say what to do next.",
      reopened: "It's open again over this tab.", kept: "Saved to the library.",
      gone: "That item isn't in the library any more.", busy: "Ghost-Prime is busy; open the chat when it's done.", nosource: "Where this came from isn't around any more.", missing: "That file isn't on this computer any more." };
    const confirm = doomed ? `<div class="confirm"><p>Delete <b>${esc(doomed.title)}</b> from the library?${doomed.kind === "file" ? " The file itself stays where it is." : ""}</p>
      <a class="gp-btn gp-btn-glass sm" href="${esc(href(s))}">Cancel</a><a class="gp-btn gp-btn-primary sm" href="${act("delete", doomed.id, { ...s, open: s.open === doomed.id ? "" : s.open })}">Delete</a></div>` : "";
    const empty = library.items.length
      ? K.emptyState("Nothing matches.", "Try other words, or clear the filters.")
      : K.emptyState("Nothing saved yet.", "Tables, reports, lists and files Ghost-Prime makes land here. Ask it to “save that to my library”, or use the bookmark on a reply.");
    return K.page({ title: "Library", theme: store.theme, style: LIB_STYLE, body: `
      <h1>Library<span>.</span></h1><p class="lede">Everything Ghost-Prime made for you: tables it pulled from pages, reports, lists, code, links and the files it downloaded. Search it, sort a table, export it, or pick up where you left off.</p>
      ${NOTES[n] ? `<div class="card" style="padding:12px 16px" id="note">${esc(NOTES[n])}</div>` : ""}${confirm}
      <form class="bar pg-float" action="ghost://library">${["kind", "tag", "source", "view"].filter((k) => s[k]).map((k) => `<input type="hidden" name="${k}" value="${esc(s[k])}">`).join("")}
        <label class="search" data-lg="bar">${K.ICON.search}<input name="q" value="${esc(s.q)}" placeholder="Search everything in the library" autofocus></label>
        <a class="pg-chip" data-lg="bar" href="${esc(href(s, { view: list ? "" : "list" }))}">${list ? "Grid" : "List"}</a>${library.scenes ? `<a class="pg-chip" data-lg="bar" data-act="scenes" href="${esc(href({}, { view: "scenes" }))}">Show me history</a>` : ""}</form>
      ${library.items.length ? filters : ""}
      ${open ? preview(open, s) : ""}
      ${cards ? `<div class="lib-grid${list ? " is-list" : ""}" id="items">${cards}</div>` : `<div class="card">${empty}</div>`}
      <script>${SORT_SCRIPT}</script>` });
  }

  // Show me's recent scenes (electron/showme-history.js): open one again (no AI call) or keep it.
  function scenesPage(url, s, n) {
    const rows = library.scenes?.list() ?? [];
    const NOTES = { reopened: "It's open again over this tab.", kept: "Saved to the library.", gone: "That scene isn't in the history any more." };
    const back = href({}, { view: "scenes" });
    const sact = (name, id) => `ghost://library/${name}?id=${encodeURIComponent(id)}&back=${encodeURIComponent(back)}&t=${token}`;
    const list = rows.map((e) => `<div class="lib-item is-row" data-scene="${esc(e.id)}"><span class="lib-kind k-scene">Scene</span>
      <h3>${esc(e.question || e.title || "Show me scene")}</h3><p class="lib-meta">${esc([e.title && e.title !== e.question ? e.title : "", hostOf(e.url), fmtWhen(e.at)].filter(Boolean).join(" · "))}</p>
      <a class="gp-btn gp-btn-primary sm" data-act="scene-open" href="${sact("scene-open", e.id)}">Open again</a>
      <a class="gp-btn gp-btn-glass sm" data-act="scene-keep" href="${sact("scene-keep", e.id)}">Save to Library</a></div>`).join("");
    return K.page({ title: "Show me history", theme: store.theme, style: LIB_STYLE, body: `
      <h1>Show me history<span>.</span></h1><p class="lede">The last ${rows.length === 1 ? "scene" : `${rows.length} scenes`} Show me drew, kept on this computer. Open one again over the current tab (no AI call), or keep it in the library. <a href="ghost://library">Back to the library</a></p>
      ${NOTES[n] ? `<div class="card" style="padding:12px 16px" id="note">${esc(NOTES[n])}</div>` : ""}
      ${list ? `<div class="lib-grid is-list" id="scenes">${list}</div>` : `<div class="card">${K.emptyState("No scenes yet.", "Press Alt+S on a page and ask: the visuals Show me draws are kept here.")}</div>`}` });
  }

  return Object.assign(library, { page, commands, toolApi });
}

// ---------- Markdown → HTML, for reports (headings, lists, tables, code, quotes, links) ----------

const escH = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const linkify = (v) => escH(v).replace(/(^|\s)(https?:\/\/[^\s<]+)/g, '$1<a href="$2">$2</a>');
const inline = (s) => escH(s)
  .replace(/`([^`]+)`/g, "<code>$1</code>")
  .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
  .replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
  .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>')
  .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2">$2</a>');

export function markdownHtml(src) {
  const lines = String(src ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  const cells = (l) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  for (let i = 0; i < lines.length;) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const body = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) body.push(lines[i]);
      i++;
      out.push(`<pre class="lib-code"><code>${escH(body.join("\n"))}</code></pre>`);
    } else if (/^#{1,6}\s/.test(l)) {
      const level = Math.min(6, l.match(/^#+/)[0].length + 1);
      out.push(`<h${level}>${inline(l.replace(/^#+\s*/, ""))}</h${level}>`); i++;
    } else if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")) {
      const head = cells(l), rows = [];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(cells(lines[i]));
      out.push(`<div class="lib-tw"><table class="lib-table" data-sortable><thead><tr>${head.map((h, c) => `<th data-col="${c}" tabindex="0">${inline(h)}<i></i></th>`).join("")}</tr></thead>
        <tbody>${rows.map((r) => `<tr>${head.map((_, c) => `<td>${inline(r[c] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
    } else if (/^\s*([-*+]|\d+[.)])\s/.test(l)) {
      const ordered = /^\s*\d/.test(l), items = [];
      for (; i < lines.length && /^\s*([-*+]|\d+[.)])\s/.test(lines[i]); i++) items.push(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, "").replace(/^\[( |x)\]\s*/i, (m) => (/x/i.test(m) ? "☑ " : "☐ ")));
      out.push(`<${ordered ? "ol" : "ul"}>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</${ordered ? "ol" : "ul"}>`);
    } else if (/^>\s?/.test(l)) {
      const body = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]); i++) body.push(lines[i].replace(/^>\s?/, ""));
      out.push(`<blockquote>${body.map(inline).join("<br>")}</blockquote>`);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out.push("<hr>"); i++; }
    else if (!l.trim()) i++;
    else {
      const body = [];
      for (; i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|>|\s*([-*+]|\d+[.)])\s)/.test(lines[i]) && !/^\s*\|.*\|\s*$/.test(lines[i]); i++) body.push(lines[i]);
      if (!body.length) { body.push(lines[i]); i++; }
      out.push(`<p>${body.map(inline).join("<br>")}</p>`);
    }
  }
  return out.join("\n");
}

// Click a column heading to sort by it (numbers as numbers); again to reverse.
const SORT_SCRIPT = `
for (const table of document.querySelectorAll("table[data-sortable]")) {
  const body = table.tBodies[0];
  const num = (s) => { const t = s.replace(/[\\s,$€£¥%]/g, ""); return t !== "" && !isNaN(t) ? Number(t) : null; };
  const sort = (th) => {
    const col = Number(th.dataset.col), dir = th.dataset.dir === "asc" ? "desc" : "asc";
    for (const h of table.tHead.rows[0].cells) delete h.dataset.dir;
    th.dataset.dir = dir;
    const rows = [...body.rows];
    rows.sort((a, b) => {
      const x = a.cells[col]?.innerText ?? "", y = b.cells[col]?.innerText ?? "", nx = num(x), ny = num(y);
      const r = nx != null && ny != null ? nx - ny : x.localeCompare(y, undefined, { numeric: true, sensitivity: "base" });
      return dir === "asc" ? r : -r;
    });
    body.append(...rows);
  };
  for (const th of table.tHead.rows[0].cells) {
    th.addEventListener("click", () => sort(th));
    th.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); sort(th); } });
  }
}`;

const LIB_STYLE = `
  .wrap { max-width: 1080px; }
  .lib-filters { display: flex; flex-wrap: wrap; gap: 7px; align-items: center; margin: -4px 0 22px; }
  .lib-filters .gp-chip { text-decoration: none; }
  .lib-filters .gp-chip b { font: 500 11.5px/1 var(--gp-mono); color: var(--gp-text-3); }
  .lib-sep { width: 1px; height: 18px; background: var(--gp-line-2); margin: 0 5px; }
  .lib-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 14px; }
  .lib-grid.is-list { grid-template-columns: 1fr; gap: 8px; }
  .lib-item { position: relative; isolation: isolate; display: flex; flex-direction: column; gap: 9px; min-height: 156px; box-sizing: border-box; padding: 16px 18px; border-radius: 22px;
    background: var(--pg-card); box-shadow: var(--lg-lip), var(--lg-line); transition: transform var(--lg-d-spring) var(--lg-spring), box-shadow var(--gp-d-2); }
  .lib-item:hover { transform: translateY(-3px); box-shadow: var(--lg-lip), inset 0 0 0 1px var(--gp-line-3), 0 14px 26px -16px rgba(0, 0, 0, .55); }
  .lib-item:has(.lib-hit:active) { transform: scale(.985); transition-duration: var(--lg-d-press), var(--gp-d-2); }
  .lib-item.is-open { box-shadow: var(--lg-lip), inset 0 0 0 1px var(--gp-line-accent), 0 0 0 4px var(--gp-accent-tint); }
  .lib-item.is-row { min-height: 56px; flex-direction: row; align-items: center; gap: 14px; padding: 10px 14px 10px 16px; border-radius: 18px; }
  .lib-item.is-row:hover { transform: none; }
  .lib-item.is-row h3 { flex: 1; min-width: 0; -webkit-line-clamp: 1; }
  .lib-item.is-row .lib-top { order: -1; }
  .lib-hit { position: absolute; inset: 0; z-index: 0; border-radius: inherit; }
  .lib-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .lib-pin { position: relative; z-index: 1; width: 28px; height: 28px; margin: -4px -7px -4px 0; display: grid; place-items: center; color: var(--gp-text-3); text-decoration: none; font-size: 16px; line-height: 1; border-radius: 10px; transition: transform var(--lg-d-spring) var(--lg-spring), color var(--gp-d-2); }
  .lib-pin:hover { transform: scale(1.14); } .lib-pin:active { transform: scale(.86); transition-duration: var(--lg-d-press), var(--gp-d-2); }
  .lib-pin:hover, .is-pinned .lib-pin { color: var(--gp-accent-ink); }
  .lib-kind { font: 550 12px/1 var(--gp-ui); padding: 6px 10px; border-radius: 999px; color: color-mix(in srgb, var(--gp-accent-ink) 84%, var(--gp-text-1)); background: var(--gp-accent-tint); }
  .lib-item h3 { margin: 0; font: 600 14.5px/1.35 var(--gp-ui); color: var(--gp-text-1); overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .lib-snip { flex: 1; min-height: 0; overflow: hidden; color: var(--gp-text-2); font-size: 13px; line-height: 1.5; }
  .lib-snip p, .lib-snip ul, .lib-snip pre { margin: 0; }
  .lib-snip ul { padding-left: 16px; }
  .lib-snip pre { font: 400 11.5px/1.5 var(--gp-mono); white-space: pre-wrap; max-height: 90px; overflow: hidden; }
  .lib-snip small { color: var(--gp-text-3); font-size: 12px; }
  .lib-mini { width: 100%; border-collapse: collapse; font-size: 11.5px; margin-bottom: 5px; table-layout: fixed; }
  .lib-mini th, .lib-mini td { text-align: left; padding: 3px 4px 3px 0; border-bottom: 1px solid var(--pg-hair); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .lib-mini th { color: var(--gp-text-3); font-weight: 600; }
  .lib-meta { margin: 0; font: 400 12px/1.4 var(--gp-ui); color: var(--gp-text-3); }
  .lib-meta a { position: relative; z-index: 1; color: var(--gp-accent-ink); text-decoration: none; }
  .lib-open { padding: 22px 24px; margin-bottom: 22px; }
  .lib-open-head { display: flex; align-items: center; gap: 12px; }
  .lib-open-head h2 { flex: 1; margin: 0; font: italic 600 28px/1.15 var(--gp-display); }
  .lib-open .lib-meta { margin: 8px 0 16px; }
  .lib-acts { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 18px; }
  .lib-export { display: inline-flex; gap: 6px; align-items: center; margin: 0 6px; font-size: 13px; color: var(--gp-text-3); }
  .lib-body { max-height: 70vh; overflow: auto; padding: 4px 2px; }
  .lib-md { color: var(--gp-text-1); font-size: 14.5px; line-height: 1.65; }
  .lib-md h2, .lib-md h3, .lib-md h4 { margin: 20px 0 6px; font: 600 16px/1.3 var(--gp-ui); }
  .lib-md h2 { font-size: 18px; }
  .lib-md a, .lib-body a { color: var(--gp-accent-ink); }
  .lib-md code { font: 400 12.5px var(--gp-mono); padding: 2px 6px; border-radius: 7px; background: var(--pg-hover); box-shadow: var(--lg-line); }
  .lib-md blockquote { margin: 10px 0; padding: 4px 16px; border-left: 3px solid var(--gp-line-accent); color: var(--gp-text-2); }
  .lib-code { margin: 10px 0; padding: 14px 16px; border-radius: 16px; overflow: auto; font: 400 12.5px/1.6 var(--gp-mono); color: var(--gp-text-1); background: var(--lg-well); box-shadow: var(--lg-dent), var(--lg-line); }
  .lib-code code { background: none; padding: 0; box-shadow: none; }
  .lib-tw { overflow: auto; margin: 6px 0; border-radius: 16px; background: var(--lg-tile); box-shadow: var(--lg-lip), var(--lg-line); }
  .lib-table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  .lib-table th, .lib-table td { padding: 10px 14px; text-align: left; vertical-align: top; }
  .lib-table td { border-top: 1px solid var(--pg-hair); }
  .lib-table th { position: sticky; top: 0; z-index: 1; background: color-mix(in srgb, var(--gp-glass-solid) 94%, var(--gp-accent)); font-weight: 600; color: var(--gp-text-2); cursor: pointer; user-select: none; white-space: nowrap; }
  .lib-table th:hover { color: var(--gp-text-1); }
  .lib-table th i::after { content: "↕"; margin-left: 7px; opacity: .35; font-style: normal; }
  .lib-table th[data-dir=asc] i::after { content: "↑"; opacity: 1; color: var(--gp-accent-ink); }
  .lib-table th[data-dir=desc] i::after { content: "↓"; opacity: 1; color: var(--gp-accent-ink); }
  .lib-table tbody tr:hover { background: var(--pg-hover); }
  .lib-list { margin: 0; padding-left: 22px; line-height: 1.7; }
  .lib-tags { display: flex; gap: 10px; margin-top: 18px; flex-wrap: wrap; align-items: center; }
  .lib-tags .search { height: 38px; min-width: 180px; }
  .lib-tags .search input { font-size: 13px; }
`;
