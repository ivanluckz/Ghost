import path from "node:path";
import { Drop } from "./drop.js";
import { internalKit as K } from "./internal.js";

/**
 * Drop in the browser (electron/drop.js does the sending and the phone's server): "Send to phone"
 * in the right-click menus, the palette and the island, incoming items popping on the island,
 * and the ghost://drop page (pairing QR, paired phones, history).
 * ctx: { app, tabs, store, send, openInternal, clipboard, shell, dialog, win(), hidePanel(), refreshIsland(), notify(title, body, onClick), root }
 */
export function setupDrop(ctx) {
  const { tabs, send, clipboard, shell } = ctx;
  const drop = new Drop({ dir: ctx.app.getPath("userData"), downloadsDir: () => ctx.app.getPath("downloads"), uiDir: path.join(ctx.root, "ui") });
  if (drop.enabled) drop.start().catch((err) => console.warn("[drop]", err.message));
  drop.on("change", () => ctx.refreshIsland());

  const clip = (s, n = 60) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };
  const what = (it) => (it.kind === "link" ? it.title || it.url : it.kind === "text" ? it.text : it.name);
  const KIND = { link: "Link", text: "Text", file: "File", image: "Photo" };

  // Something from the phone pops on the island, like a new message.
  drop.on("received", (it) => {
    send("island:message", { id: `drop:${it.id}`, label: "Drop", sender: `From ${it.device ?? "your phone"}`, where: KIND[it.kind], preview: clip(what(it), 160), icon: "" });
    if (!ctx.win()?.isFocused()) ctx.notify?.(`From ${it.device ?? "your phone"}`, clip(what(it), 160), () => ctx.openInternal("drop"));
  });

  // After sending: a short "sent" on the island, or ghost://drop when no phone can get it yet.
  const ready = () => drop.running && drop.devices.length > 0;
  const waiting = () => (ready() ? "sent" : drop.running ? "pair" : "off"); // ghost://drop's notice after sending
  const sent = (it) => {
    if (!ready()) return ctx.openInternal("drop", `?n=${waiting()}`);
    send("island:message", { id: `drop:${it.id}`, done: true, label: "Drop", sender: "Sent to your phone", where: "", preview: clip(what(it), 160), icon: "" });
  };
  const fail = (err) => send("island:message", { id: `drop:err`, done: true, label: "Drop", sender: "Couldn't send to your phone", where: "", preview: err.message, icon: "" });
  const sendTab = (t = tabs.active) => {
    const url = t?.wc.getURL() ?? "";
    if (!/^https?:/i.test(url)) return fail(new Error("Only web pages can be sent."));
    sent(drop.sendLink(url, t.title));
  };
  const sendImage = (wc, src) => drop.sendImage(src, (u) => wc.session.fetch(u)).then(sent, fail);
  // From ghost://drop (pop = false) the page itself says what happened.
  async function pickFile(pop = true) {
    const r = await ctx.dialog.showOpenDialog(ctx.win(), { title: "Send a file to your phone", properties: ["openFile", "multiSelections"] });
    if (r.canceled) return 0;
    let n = 0;
    for (const f of r.filePaths) { try { const it = drop.sendFile(f); n++; if (pop || ready()) sent(it); } catch (e) { fail(e); } }
    return n;
  }

  // Items for the page's right-click menu: the page, a link, the selection, an image.
  function menuItems(tab, p) {
    const wc = tab.wc;
    const items = [];
    if (p.linkURL && /^https?:/i.test(p.linkURL)) items.push({ label: "Send link to your phone", click: () => sent(drop.sendLink(p.linkURL, p.linkText || p.linkURL)) });
    if (p.selectionText && !p.isEditable) items.push({ label: "Send text to your phone", click: () => sent(drop.sendText(p.selectionText.trim(), wc.getURL())) });
    if (p.mediaType === "image" && /^(https?|data):/i.test(p.srcURL ?? "")) items.push({ label: "Send image to your phone", click: () => sendImage(wc, p.srcURL) });
    if (!p.isEditable && !p.linkURL && !p.selectionText && p.mediaType !== "image" && /^https?:/i.test(wc.getURL())) items.push({ label: "Send page to your phone", click: () => sendTab(tab) });
    return items.length ? [...items, { type: "separator" }] : [];
  }
  const tabMenuItems = (t) => [{ label: "Send tab to your phone", enabled: /^https?:/i.test(t.wc.getURL()), click: () => sendTab(t) }];

  const commands = () => {
    const web = /^https?:/i.test(tabs.active?.wc.getURL() ?? "");
    return [
      { id: "drop-tab", title: "Send this tab to your phone", group: "Messages & phone", icon: "tabs", run: () => sendTab(), when: web, keywords: "drop share phone mobile send link" },
      { id: "drop-file", title: "Send a file to your phone…", group: "Messages & phone", icon: "download", run: pickFile, keywords: "drop share phone mobile photo upload" },
      { id: "drop", title: "Open Drop", sub: `Phone pairing & history${drop.running ? "" : " · off"}`, group: "Messages & phone", icon: "download", run: () => ctx.openInternal("drop"), keywords: "phone mobile pair qr send receive share" },
    ].filter((c) => c.when !== false).map(({ when, ...c }) => c);
  };

  // What the expanded island shows (ui/drop-island.js), without the files' paths.
  const islandState = () => ({ on: drop.running, devices: drop.devices.length,
    items: drop.items.filter((x) => x.dir === "in").slice(0, 3).map(({ id, dir, kind, title, url, text, name, at, device }) => ({ id, dir, kind, title, url, text: text?.slice(0, 300), name, at, device })) });

  function act(action, arg) {
    const it = drop.item(String(arg ?? ""));
    switch (action) {
      case "drop-send-tab": ctx.hidePanel(); return sendTab();
      case "drop-page": ctx.hidePanel(); return ctx.openInternal("drop");
      case "drop-open": if (it?.url && /^https?:/i.test(it.url)) { ctx.hidePanel(); tabs.create(it.url); } return;
      case "drop-copy": if (it) clipboard.writeText(it.text ?? it.url ?? ""); return;
      case "drop-show": if (it?.file && it.dir === "in") { ctx.hidePanel(); shell.showItemInFolder(it.file); } return;
    }
  }

  // ---------- ghost://drop ----------
  // Served through serveInternalPages' extraPage (its token check has passed when an action gets here).
  function page(url, { action, form }) {
    return url.host === "drop" ? dropPage(url, action, form) : null;
  }
  async function dropPage(url, action, form) {
    const { back, esc, token: TOKEN } = K;
    const id = url.searchParams.get("id") ?? "";
    const it = drop.item(id);
    const done = (n) => back(`ghost://drop${n ? `?n=${encodeURIComponent(n)}` : ""}`);
    try {
      if (action === "enable") { await drop.setEnabled(true); return done("on"); }
      if (action === "disable") { await drop.setEnabled(false); return done("off-now"); }
      if (action === "new-code") { drop.newPairCode(); return done(); }
      if (action === "revoke") { drop.revoke(id); return done("revoked"); }
      if (action === "revoke-all") { drop.revokeAll(); return done("revoked"); }
      if (action === "send-text" && form) { const t = String(form.get("text") ?? "").trim(); if (t) { const x = /^https?:\/\/\S+$/i.test(t) ? drop.sendLink(t) : drop.sendText(t); if (ready()) sent(x); } return done(t ? waiting() : ""); }
      if (action === "send-file") return done((await pickFile(false)) ? waiting() : "");
      if (action === "open" && it?.url && /^https?:/i.test(it.url)) { tabs.create(it.url); return done(); }
      if (action === "copy" && it) { clipboard.writeText(it.text ?? it.url ?? ""); return done("copied"); }
      if (action === "show" && it?.file) { shell.showItemInFolder(it.file); return done(); }
      if (action === "remove") { drop.remove(id); return done(); }
      if (action === "clear") { drop.clearHistory(); return done(); }
    } catch (e) { return done(`error:${e.message}`); }
    if (action) return done();

    const n = url.searchParams.get("n") ?? "";
    const a = (act, label, cls = "gp-btn-glass", q = "") => `<a class="gp-btn ${cls} sm" href="ghost://drop/${act}?t=${TOKEN}${q}">${label}</a>`;
    const notice = { on: "Drop is on. Scan the code with your phone.", "off-now": "Drop is off. Nothing listens on your network now.", revoked: "Done: that phone can't connect any more.",
      sent: "Sent. It's on your phone's Drop page.", copied: "Copied to the clipboard.",
      off: "Turn Drop on and pair your phone to get it there. It's waiting in the history below.", pair: "Scan the code with your phone to get it there. It's waiting in the history below." }[n]
      ?? (n.startsWith("error:") ? `Couldn't do that: ${n.slice(6)}` : "");
    const fmtTime = (ts) => new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const fmtBytes = (b) => (!b ? "" : b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`);

    const link = drop.pairLink();
    const status = drop.running ? `<div class="card danger-zone drop-pair">
        <div class="qr" data-pair="${esc(link)}">${drop.pairQr()}</div>
        <div class="steps"><h2>Drop is on</h2>
          <ol><li>Put your phone on the same Wi-Fi as this PC.</li><li>Open the camera and scan the code. It works once, for ten minutes.</li>
          <li>Your phone opens its Drop page. Bookmark it: <code class="gp-code">${esc(drop.address)}</code></li></ol>
          <p>Only phones you pair can connect, and nothing goes through the internet. If the phone can't load the page, allow Ghost-Prime Browser on <b>private networks</b> when Windows Firewall asks.</p>
          <div class="btns">${a("new-code", "New code")}${a("disable", "Turn off", "gp-btn-ghost")}</div></div></div>`
      : `<div class="card danger-zone"><h2>Drop is off</h2><p>When it's on, this PC listens on your Wi-Fi so a phone you pair can send and get tabs, text, photos and files. Nothing listens until you turn it on.</p>
        <div class="btns">${a("enable", "Turn on Drop", "gp-btn-primary")}</div></div>`;

    const devices = drop.devices.map((d) => `<div class="row"><span class="fav">📱</span><div class="main"><b>${esc(d.name)}</b><small>Paired ${esc(fmtTime(d.paired))} · last seen ${esc(fmtTime(d.seen))}</small></div>
      ${a("revoke", "Revoke", "gp-btn-ghost", `&id=${encodeURIComponent(d.id)}`)}</div>`).join("");
    const devicesCard = drop.devices.length ? `<div class="card"><p class="day">Paired phones</p>${devices}
      ${drop.devices.length > 1 ? `<div class="bar" style="margin:6px 12px 8px">${a("revoke-all", "Revoke all", "gp-btn-ghost")}</div>` : ""}</div>` : "";

    const sendCard = `<div class="card danger-zone"><h2>Send to your phone</h2>
      <form method="post" action="ghost://drop/send-text" class="bar" style="margin:0"><input type="hidden" name="t" value="${TOKEN}">
        <label class="search"><input name="text" placeholder="Text or a link" autocomplete="off"></label>
        <button class="gp-btn gp-btn-primary sm" type="submit">Send</button>${a("send-file", "Send a file…")}</form>
      <p style="margin:10px 0 0">Or right-click a page, link, selection or image and choose <b>Send to your phone</b>.</p></div>`;

    const rows = drop.items.map((x) => {
      const q = `&id=${encodeURIComponent(x.id)}`;
      const main = x.kind === "link" ? `<a href="${esc(x.url)}">${esc(x.title || x.url)}</a><small>${esc(x.url)}</small>`
        : x.kind === "text" ? `<b class="txt">${esc(clip(x.text, 300))}</b>${x.url ? `<small>from ${esc(x.url)}</small>` : ""}`
        : `<b>${esc(x.name)}</b><small>${esc(KIND[x.kind])}${x.size ? ` · ${fmtBytes(x.size)}` : ""}</small>`;
      const acts = (x.kind === "link" ? a("open", "Open", "gp-btn-glass", q) : "") + (x.kind === "link" || x.kind === "text" ? a("copy", "Copy", "gp-btn-glass", q) : "")
        + (x.file && x.dir === "in" ? a("show", "Show in folder", "gp-btn-glass", q) : "");
      return `<div class="row" data-dir="${x.dir}"><span class="fav" title="${x.dir === "in" ? "From your phone" : "Sent to your phone"}">${x.dir === "in" ? "↓" : "↑"}</span>
        <div class="main">${main}<small>${x.dir === "in" ? `From ${esc(x.device ?? "your phone")}` : "Sent"} · ${esc(fmtTime(x.at))}</small></div>
        <div class="actions">${acts}<a class="gp-ibtn sm" title="Remove" aria-label="Remove" href="ghost://drop/remove?t=${TOKEN}${q}">✕</a></div></div>`;
    }).join("");
    const history = `<div class="card"><p class="day">History</p>${rows || K.emptyState("Nothing sent or received yet.", "Things you send to your phone, and from it, show up here.")}
      ${rows ? `<div class="bar" style="margin:6px 12px 8px">${a("clear", "Clear history", "gp-btn-ghost")}</div>` : ""}</div>`;

    // Until a phone pairs, the page reloads every few seconds to show it.
    const reload = drop.running && !drop.devices.length ? '<meta http-equiv="refresh" content="5">' : "";
    return K.html(K.page({ title: "Drop", theme: ctx.store.theme, body: `${reload}<h1>Drop<span>.</span></h1><p class="lede">Send tabs, text, photos and files between this PC and your phone, over your own Wi-Fi.</p>
      ${notice ? `<div class="confirm" role="status"><p>${esc(notice)}</p></div>` : ""}
      ${status}${devicesCard}${sendCard}${history}`,
      style: `.drop-pair { display: flex; gap: 22px; align-items: flex-start; flex-wrap: wrap; }
        .drop-pair .qr { flex: none; padding: 10px; border-radius: 14px; background: #fff; line-height: 0; }
        .drop-pair .steps { flex: 1; min-width: 240px; } .drop-pair ol { margin: 0 0 10px; padding-left: 18px; font-size: 13px; line-height: 1.7; }
        .row b { font-size: 13.5px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .row b.txt { white-space: normal; }`,
    }));
  }

  /** For other features (the ghost's drop menu, electron/ghost-drop.js): sends one thing and says so like the menus do.
   *  x: { kind: "link", url, title } | { kind: "text", text, from } | { kind: "file", path } | { kind: "image", src, wc } */
  async function sendItem(x = {}) {
    try {
      if (x.kind === "image") { if (!x.wc) throw new Error("No tab to fetch the image with."); await sendImage(x.wc, x.src); return true; }
      if (x.kind === "link" && !/^https?:/i.test(x.url ?? "")) throw new Error("Only web links can be sent.");
      sent(x.kind === "file" ? drop.sendFile(x.path) : x.kind === "link" ? drop.sendLink(x.url, x.title || x.url) : drop.sendText(String(x.text ?? "").trim(), x.from ?? ""));
      return true;
    } catch (err) { fail(err); return false; }
  }

  return { drop, menuItems, tabMenuItems, commands, islandState, act, page, sendTab, sendItem };
}
