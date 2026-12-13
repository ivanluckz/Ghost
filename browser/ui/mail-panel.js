// The mail panel (electron/mail.js MailPanel sends "mail:state", "mail:enter", "mail:leave"; actions go back as
// "mail:act"). Unread mail per account: a list, or one calm state (inbox zero, signed out, could not read, loading).
// Everything from Gmail is put on the page as text, never as markup. Keyboard: Tab into the list, Up and Down move
// between mails, Enter opens one, Escape closes (the mute menu first).
(() => {
  const ov = window.overlay;
  const $ = (id) => document.getElementById(id);
  const panel = $("panel"), scroll = $("mp-body"), menu = $("mp-menu"), muteBtn = $("mp-mute");
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  const act = (action, arg) => ov.send("mail:act", { action, arg });
  const calm = () => document.body.classList.contains("gp-rm") || document.body.classList.contains("gp-calm"); // still or calm: overlay-look.js sets them from the system's setting and Settings → Motion
  const ago = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
  const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const rowKey = (i, r) => `${i}:${r.threadId || `${r.senderEmail || r.sender}|${r.subject}|${r.time}`}`;

  let st = null, opened = false, rendered = false, ageTimer = 0;
  const known = new Set(); // keys of rows already shown, so only a mail that turns up while the panel is open slides in
  const sections = new Map(); // account index → { sec, head, count, link, box, list, rows: Map }

  // ---------- Building ----------

  function skeleton() {
    return el("div", { className: "mp-skel", "aria-hidden": "true" }, el("i"), el("i"), el("i"), el("i"), el("i"), el("i"));
  }
  function state(title, text, buttons = [], cls = "") {
    const box = el("div", { className: `mp-state ${cls}` }, el("h4", {}, title), el("p", {}, text));
    if (buttons.length) box.append(el("div", { className: "mp-btns" }, ...buttons.map(([label, fn, primary]) => el("button", { type: "button", className: `mp-btn${primary ? " primary" : ""}`, onclick: fn }, label))));
    return box;
  }
  const zero = (email) => {
    const box = state("Inbox zero", `Nothing unread${email ? ` in ${email}` : ""}.`, [], "mp-zero");
    box.insertAdjacentHTML("afterbegin", '<svg viewBox="0 0 34 34" aria-hidden="true"><rect x="4.5" y="8.5" width="25" height="17" rx="3.5"></rect><path d="M5 10.5l12 8.5 12-8.5" opacity=".55"></path><path class="tick" d="M12 22.5l3.6 3.4 7.2-8"></path></svg>');
    return box;
  };

  function makeRow(index, r, mode) {
    const b = el("button", { type: "button", className: "mp-row", tabIndex: -1, title: `${r.sender}: ${r.subject}` },
      el("i", { className: "mp-dot", "aria-hidden": "true" }), el("span", { className: "mp-from" }), el("time", { className: "mp-time" }), el("span", { className: "mp-subj" }), el("span", { className: "mp-snip" }));
    b.onclick = () => act("open-thread", { index, threadId: r.threadId, subject: r.subject });
    b.onfocus = () => setCurrent(b);
    if (mode) { b.classList.add(mode); b.addEventListener("animationend", (e) => { if (e.target === b && e.animationName.startsWith("mp-row")) b.classList.remove(mode); }); }
    return b;
  }
  function fillRow(b, r) {
    const set = (sel, v) => { const n = b.querySelector(sel); if (n.textContent !== v) n.textContent = v; };
    set(".mp-from", r.sender); set(".mp-time", r.timeText || ""); set(".mp-subj", r.subject); set(".mp-snip", r.snippet || "");
    b.title = `${r.sender}: ${r.subject}`;
  }

  function section(a) {
    let s = sections.get(a.index);
    if (s) return s;
    const head = el("header", { className: "mp-acct-head" });
    const h = el("h3"), count = el("span", { className: "mp-count" });
    const link = el("button", { type: "button", className: "mp-link", onclick: () => act("open-inbox", { index: a.index }) }, "Open inbox");
    head.append(h, count, link);
    const box = el("div", { className: "mp-acct-box" }), list = el("ul", { className: "mp-list", role: "list" });
    const sec = el("section", { className: "mp-acct" }, head, box, list);
    s = { sec, h, count, link, box, list, sig: "", rows: new Map() };
    sections.set(a.index, s);
    return s;
  }

  const place = (parent, node, i) => { if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null); };

  function renderAccount(a, idx) {
    const s = section(a);
    const name = a.email || `Account ${a.index + 1}`;
    if (s.h.textContent !== name) s.h.textContent = name;
    s.link.setAttribute("aria-label", `Open the inbox of ${name}`);
    const rows = a.rows ?? [];
    const ok = a.status === "ok";
    s.count.textContent = ok ? `${a.count ?? 0} unread` : "";
    s.link.hidden = a.status === "signed-out";
    const kind = a.status === "signed-out" ? "out" : a.status !== "ok" ? "bad" : rows.length ? "list" : a.count > 0 ? "hidden" : "zero";
    const sig = `${kind}|${a.status === "ok" ? a.count : ""}`;
    if (s.sig !== sig) {
      s.sig = sig;
      s.box.replaceChildren();
      if (kind === "out") s.box.append(state("Sign in to Gmail", "Your mail shows here once you are signed in. The sign-in stays in this browser.", [["Open Gmail to sign in", () => act("signin"), true]]));
      else if (kind === "bad") s.box.append(state("Couldn't read Gmail this time", rows.length ? `Showing the last check, ${ago(st.now - (a.goodAt || a.checkedAt))}.` : "Gmail may be slow, or may have changed its page. Nothing is wrong with your mail.",
        [["Check again", () => act("refresh"), true], ["Open Gmail", () => act("open-inbox", { index: a.index })]]));
      else if (kind === "hidden") s.box.append(state(`${a.count} unread`, "Gmail's list didn't show this time, but the count is Gmail's own.", [["Open inbox", () => act("open-inbox", { index: a.index }), true]]));
      else if (kind === "zero") { const z = zero(a.email); if (opened && rendered) z.classList.add("is-play"); s.box.append(z); }
    }
    s.box.hidden = kind === "list";
    // Rows: reuse the ones already there, so an update never replays an entrance.
    const want = new Set();
    rows.slice(0, 25).forEach((r, i) => {
      const k = rowKey(a.index, r);
      want.add(k);
      let b = s.rows.get(k);
      if (!b) {
        const fresh = opened && rendered && known.size > 0 && !known.has(k);
        b = makeRow(a.index, r, fresh ? "is-arrived" : null);
        s.rows.set(k, b);
        const li = el("li", {}, b);
        b.__li = li;
      }
      known.add(k);
      fillRow(b, r);
      place(s.list, b.__li, i);
    });
    for (const [k, b] of s.rows) if (!want.has(k)) { b.__li.remove(); s.rows.delete(k); }
    const total = kind === "list" || kind === "bad" ? rows.length : 0;
    const more = a.status === "ok" && a.count > total && total > 0 ? a.count - total : 0;
    let m = s.sec.querySelector(".mp-more");
    if (more) { if (!m) { m = el("p", { className: "mp-more" }); s.sec.append(m); } m.textContent = `and ${more} more in Gmail`; } else m?.remove();
    s.list.hidden = total === 0;
    place(scroll, s.sec, idx);
  }

  function render(next) {
    st = next;
    if (next.look) window.applyLook?.(next.look);
    const accts = next.accounts ?? [];
    panel.classList.toggle("is-muted", !!next.muted);
    panel.classList.toggle("is-checking", !!next.checking);
    scroll.setAttribute("aria-busy", String(!!next.checking && !accts.length));
    muteBtn.setAttribute("aria-label", next.muted ? "Mail alerts are muted. Change" : "Mute mail alerts");
    muteBtn.title = next.muted ? "Muted: change" : "Mute mail alerts";
    $("mp-unmute").hidden = !next.muted;

    // Nothing read yet: a quiet skeleton while the first check runs, else a plain statement.
    let empty = scroll.querySelector(".mp-empty");
    if (!accts.length) {
      for (const s of sections.values()) s.sec.remove();
      sections.clear();
      if (!empty) { empty = el("div", { className: "mp-empty" }); scroll.prepend(empty); }
      empty.replaceChildren(next.checking || !next.lastAt ? skeleton() : state("Not checked yet", "Open Gmail in a tab, or check now.", [["Check now", () => act("refresh"), true]]));
    } else {
      empty?.remove();
      for (const [i, s] of sections) if (!accts.some((a) => a.index === i)) { s.sec.remove(); sections.delete(i); }
      accts.forEach((a, i) => renderAccount(a, i));
    }
    rendered = true;

    // Header words and footer.
    const ok = accts.filter((a) => a.status === "ok");
    const n = ok.reduce((t, a) => t + (a.count ?? 0), 0);
    $("mp-sum").textContent = !accts.length ? (next.checking ? "Checking…" : "") : ok.length === 0 ? (accts.every((a) => a.status === "signed-out") ? "Signed out" : "Couldn't read") : n === 0 ? "Nothing unread" : `${n} unread`;
    paintAge();
    ensureCurrent();
  }

  function paintAge() {
    if (!st) return;
    const every = Math.round(st.settings.everyMinutes);
    $("mp-age").textContent = st.checking ? "Checking now…" : st.lastAt ? `Checked ${ago(Date.now() - st.lastAt)}` : "Not checked yet";
    const until = st.mutedUntil > 0 ? ` until ${new Date(st.mutedUntil).toDateString() === new Date().toDateString() ? clock(st.mutedUntil) : `tomorrow ${clock(st.mutedUntil)}`}` : "";
    $("mp-note").textContent = st.muted ? `Muted${until}` : st.quiet ? "Quiet hours" : "";
    $("mp-note").setAttribute("aria-live", "polite");
    void every;
  }

  // ---------- Keyboard ----------

  const rowsAll = () => [...scroll.querySelectorAll(".mp-row")].filter((r) => !r.closest("[hidden]"));
  function setCurrent(b) { for (const r of rowsAll()) r.tabIndex = r === b ? 0 : -1; }
  function ensureCurrent() { const all = rowsAll(); if (all.length && !all.some((r) => r.tabIndex === 0)) all[0].tabIndex = 0; }
  const menuItems = () => [...menu.querySelectorAll(".mp-mi")].filter((b) => !b.hidden);
  const closeMenu = (focusBack = true) => { if (menu.hidden) return; menu.hidden = true; muteBtn.setAttribute("aria-expanded", "false"); if (focusBack) muteBtn.focus(); };
  function openMenu() {
    menu.hidden = false; muteBtn.setAttribute("aria-expanded", "true");
    menuItems()[0]?.focus();
  }
  muteBtn.onclick = () => (menu.hidden ? openMenu() : closeMenu());
  for (const b of menu.querySelectorAll(".mp-mi")) b.onclick = () => { act("mute", b.dataset.mute); closeMenu(); };
  $("mp-refresh").onclick = () => act("refresh");
  $("mp-settings").onclick = () => act("settings");

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); if (!menu.hidden) closeMenu(); else act("close"); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const list = !menu.hidden ? menuItems() : rowsAll();
    if (!list.length) return;
    const at = list.indexOf(document.activeElement);
    let to;
    if (e.key === "Home") to = 0; else if (e.key === "End") to = list.length - 1;
    else if (e.key === "ArrowDown") to = at < 0 ? 0 : Math.min(list.length - 1, at + 1);
    else to = at < 0 ? list.length - 1 : Math.max(0, at - 1);
    if (e.key === "ArrowUp" && at === 0 && menu.hidden) { $("mp-refresh").focus(); e.preventDefault(); return; }
    e.preventDefault();
    list[to].focus();
    list[to].scrollIntoView({ block: "nearest" });
  });
  document.addEventListener("mousedown", (e) => { if (!menu.hidden && !menu.contains(e.target) && e.target !== muteBtn && !muteBtn.contains(e.target)) closeMenu(false); });

  // ---------- Opening and closing ----------

  ov.on("mail:state", render);
  ov.on("mail:enter", ({ origin, keyboard } = {}) => {
    opened = true;
    clearTimeout(leaveTimer);
    panel.style.setProperty("--mp-ox", `${Math.max(12, origin ?? 330)}px`);
    panel.classList.remove("is-leaving");
    panel.classList.toggle("no-anim", !!keyboard); // a key press gets no entrance: it is repeated all day
    panel.classList.add("is-in");
    if (!keyboard && !calm()) rowsAll().slice(0, 8).forEach((b, i) => { b.style.setProperty("--i", String(i)); b.classList.add("is-stagger"); b.addEventListener("animationend", () => b.classList.remove("is-stagger"), { once: true }); });
    const z = scroll.querySelector(".mp-zero");
    if (z && !calm()) { z.classList.remove("is-play"); void z.offsetWidth; z.classList.add("is-play"); }
    paintAge();
    clearInterval(ageTimer);
    ageTimer = setInterval(paintAge, 30_000); // only while open: nothing runs when the panel is shut
    if (keyboard) (rowsAll()[0] ?? $("mp-refresh")).focus(); else panel.focus({ preventScroll: true });
  });
  let leaveTimer = 0;
  ov.on("mail:leave", () => {
    opened = false;
    closeMenu(false);
    clearInterval(ageTimer);
    panel.classList.add("is-leaving");
    panel.classList.remove("is-in");
    leaveTimer = setTimeout(() => panel.classList.remove("is-leaving", "no-anim"), 200);
  });

  // The card reports its height so the view fits it (and the list scrolls inside past the maximum).
  // The height asked for is the content's own (scrollHeight), not the card's: once the view is short the card is capped
  // by it, and reporting the card's height would never let it grow again.
  let sizeAsk = 0;
  const reportSize = () => {
    cancelAnimationFrame(sizeAsk);
    sizeAsk = requestAnimationFrame(() => ov.send("mail:size", panel.offsetHeight - scroll.clientHeight + scroll.scrollHeight + 28));
  };
  new ResizeObserver(reportSize).observe(panel);
  new MutationObserver(reportSize).observe(scroll, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
})();
