// Web panels (electron/panels.js): the strip of pinned sites at the right of the page,
// beside the Ghost-Prime sidebar, and the open panel's header. The panel's page is a
// native view main lays out over #wp-body, the way tabs are laid over #page; this file
// reports where that is. Loaded after app.js and reuses its globals: $, el, ipc, body, icon.
(() => {
  const ICON = {
    plus: '<path d="M12 5v14M5 12h14"></path>',
    reload: '<path d="M20 12a8 8 0 1 1-2.34-5.66"></path><path d="M20 4v5h-5"></path>',
    tab: '<rect x="3.5" y="5.5" width="17" height="14" rx="2.5"></rect><path d="M3.5 9.5h17"></path><path d="M13 3.5h7.5V11"></path>',
    phone: '<rect x="7" y="3.5" width="10" height="17" rx="2.5"></rect><path d="M11 17.5h2"></path>',
    desktop: '<rect x="3.5" y="4.5" width="17" height="11.5" rx="2"></rect><path d="M9 20h6M12 16v4"></path>',
    x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"></path>',
  };
  const ic = (name) => {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("class", "gp-i");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = ICON[name];
    return s;
  };
  const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };

  // ---------- DOM ----------
  const list = el("div", { className: "gp-wp-list", role: "toolbar", ariaLabel: "Web panels", ariaOrientation: "vertical" });
  const add = el("button", { className: "gp-wp-add", type: "button", title: "Add a web panel", ariaLabel: "Add a web panel" }, ic("plus"));
  const strip = el("aside", { id: "wp-strip", className: "gp-wpstrip", ariaLabel: "Web panels" }, list, el("span", { className: "gp-wp-flex" }), add);
  strip.dataset.lg = "bar";

  const favBox = el("span", { className: "gp-wp-hfav" });
  const title = el("span", { className: "gp-wp-htitle" });
  const btn = (name, label, action) => {
    const b = el("button", { className: "gp-wp-hbtn", type: "button", title: label, ariaLabel: label }, ic(name));
    b.onclick = () => state.open && ipc.send("panels:act", { id: state.open, action });
    return b;
  };
  const uaBtn = btn("phone", "Use the desktop site", "ua");
  const head = el("header", { className: "gp-wp-head" }, favBox, title,
    btn("reload", "Reload", "reload"), btn("tab", "Open in a new tab", "newtab"), uaBtn, btn("x", "Close panel (Ctrl+Shift+P)", "close"));
  const pageBox = el("div", { id: "wp-body", className: "gp-wp-body" }, el("i", { className: "gp-wp-loadline" }));
  const grip = el("div", { className: "gp-wp-grip", role: "separator", ariaLabel: "Resize web panel", ariaOrientation: "vertical", tabIndex: 0 }, el("i"));
  head.dataset.lg = "bar";
  const inner = el("div", { className: "gp-wp-inner" }, head, pageBox);
  const slot = el("section", { id: "wp-panel", className: "gp-wppanel", ariaLabel: "Web panel" }, grip, inner);
  document.body.append(strip, slot);

  let state = { list: [], open: null, strip: true, min: 300, max: 640 };
  let width = 380; // the open panel's width, while dragging ahead of main

  function tileFor(p) {
    if (p.favicon) {
      const img = el("img", { src: p.favicon, alt: "" });
      img.onerror = () => img.replaceWith(letter(p));
      return img;
    }
    return letter(p);
  }
  function letter(p) {
    const h = hostOf(p.url);
    let hue = 0;
    for (const c of h) hue = (hue * 31 + c.charCodeAt(0)) % 360;
    const n = el("span", { className: "fav fav-letter", textContent: (p.title || h || "?")[0].toUpperCase() });
    n.style.setProperty("--fav-h", hue);
    return n;
  }

  // Keyed by id so icons don't flicker when only the state of one changes.
  const items = new Map();
  function renderStrip() {
    const ids = new Set(state.list.map((p) => p.id));
    for (const [id, node] of items) if (!ids.has(id)) { node.remove(); items.delete(id); }
    state.list.forEach((p, i) => {
      let node = items.get(p.id);
      if (!node) {
        node = el("button", { className: "gp-wp-item", type: "button" }, el("span", { className: "gp-wp-ic" }), el("i", { className: "gp-wp-dot" }));
        node.onclick = () => ipc.send("panels:toggle", { id: p.id });
        node.oncontextmenu = (e) => { e.preventDefault(); ipc.send("panels:menu", { id: p.id }); };
        items.set(p.id, node);
      }
      if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null);
      const sig = `${p.favicon ?? ""}|${p.title}`;
      if (node.dataset.sig !== sig) { node.dataset.sig = sig; node.firstChild.replaceChildren(tileFor(p)); }
      const open = state.open === p.id;
      node.classList.toggle("is-open", open);
      node.classList.toggle("is-live", p.live);
      node.classList.toggle("is-audible", p.audible);
      node.setAttribute("aria-pressed", String(open));
      node.title = `${p.title}${p.audible ? " · playing" : ""}`;
      node.ariaLabel = node.title;
    });
  }

  function renderHead() {
    const p = state.list.find((x) => x.id === state.open);
    if (!p) return;
    title.textContent = p.pageTitle || p.title;
    title.title = p.pageTitle || p.title;
    const sig = `${p.id}|${p.favicon ?? ""}|${p.title}`;
    if (favBox.dataset.sig !== sig) { favBox.dataset.sig = sig; favBox.replaceChildren(tileFor(p)); }
    uaBtn.replaceChildren(ic(p.mobile ? "desktop" : "phone"));
    uaBtn.title = uaBtn.ariaLabel = p.mobile ? "Use the desktop site" : "Use the mobile site";
    uaBtn.setAttribute("aria-pressed", String(!p.mobile));
    slot.classList.toggle("is-loading", !!p.loading);
  }

  // The panel never squeezes the page below a readable width in small windows. Worked
  // out from the target layout, not live rects, which lag behind while things slide.
  const PAGE_MIN = 360, GUTTER = 10, STRIP = 40;
  function fitWidth(w) {
    const cs = getComputedStyle(body);
    const sbW = parseFloat(cs.getPropertyValue("--gp-sb-w")) || 380;
    const right = (body.classList.contains("sb-closed") ? GUTTER : sbW + GUTTER * 2) + STRIP + GUTTER * 2;
    const left = body.classList.contains("tabs-vertical") ? GUTTER * 2 + (parseFloat(cs.getPropertyValue("--gp-vt-w")) || 236) : GUTTER;
    return Math.max(state.min, Math.min(w, innerWidth - left - right - PAGE_MIN));
  }
  function size() {
    const next = body.classList.contains("wp-open") ? fitWidth(width) : 0;
    if (next === effective) return;
    effective = next;
    body.style.setProperty("--wp-w", `${effective}px`);
  }
  let effective = 0;

  function apply() {
    const open = !!state.open && state.strip;
    const p = state.list.find((x) => x.id === state.open);
    if (p && !dragging) width = p.width;
    body.classList.toggle("wp-strip", !!state.strip);
    body.classList.toggle("wp-open", open);
    size();
    renderStrip();
    renderHead();
    follow();
  }

  ipc.on("panels:state", (s) => { state = s; apply(); });
  add.onclick = () => ipc.send("panels:add");

  // ---------- Where the panel's page goes ----------
  let last = "";
  function report() {
    const r = pageBox.getBoundingClientRect();
    // While a panel slides out its page follows the shrinking box (main hides it after).
    const shown = !body.classList.contains("focus-mode") && r.width >= 2 && r.height >= 2;
    const rect = shown ? { x: r.x, y: r.y, width: r.width, height: r.height } : { x: 0, y: 0, width: 0, height: 0 };
    const key = JSON.stringify(rect);
    if (key === last) return;
    last = key;
    ipc.send("panels:rect", rect);
  }
  // Slides and layout changes move the panel without always resizing it: follow
  // every frame for a moment after anything changes.
  let until = 0, raf = 0;
  function follow(ms = 700) {
    until = Math.max(until, performance.now() + ms);
    const tick = () => { report(); raf = performance.now() < until ? requestAnimationFrame(tick) : 0; };
    raf ||= requestAnimationFrame(tick);
  }
  new ResizeObserver(() => follow(120)).observe(pageBox);
  // When the sidebar closes, ui/fx-motion.js keeps the page where it was until the pane
  // has slid out; the strip and panel wait just as long so the page never runs under them.
  let sbClosed = body.classList.contains("sb-closed"), holdTimer = 0;
  new MutationObserver(() => {
    const closed = body.classList.contains("sb-closed");
    if (closed !== sbClosed) {
      sbClosed = closed;
      clearTimeout(holdTimer);
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches || body.classList.contains("gp-rm") || body.classList.contains("focus-mode");
      const v = getComputedStyle(body).getPropertyValue("--gp-d-sb-out").trim();
      const ms = v.endsWith("ms") ? parseFloat(v) : (parseFloat(v) || 0) * 1000;
      if (closed && !still && ms > 0) {
        body.classList.add("wp-sb-hold");
        holdTimer = setTimeout(() => body.classList.remove("wp-sb-hold"), ms);
      } else body.classList.remove("wp-sb-hold");
    }
    size();
    follow();
  }).observe(body, { attributes: true, attributeFilter: ["class"] });
  window.addEventListener("resize", () => { size(); follow(); });

  // ---------- Resizing: drag the grip in the gutter left of the panel ----------
  let dragging = false, startX = 0, startW = 0, frame = 0, nextW = 0;
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !state.open) return;
    e.preventDefault();
    dragging = true;
    startX = e.clientX;
    startW = effective;
    grip.setPointerCapture(e.pointerId);
    body.classList.add("wp-dragging");
  });
  grip.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    // The panel grows to the left, toward the page.
    nextW = Math.max(state.min, Math.min(state.max, startW + (startX - e.clientX)));
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      width = nextW;
      size();
      report();
      ipc.send("panels:width", { id: state.open, width });
    });
  });
  const stop = () => { if (!dragging) return; dragging = false; body.classList.remove("wp-dragging"); follow(); };
  grip.addEventListener("pointerup", stop);
  grip.addEventListener("lostpointercapture", stop);
  grip.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: 20, ArrowRight: -20 }[e.key];
    if (!step || !state.open) return;
    e.preventDefault();
    width = Math.max(state.min, Math.min(state.max, width + step));
    ipc.send("panels:width", { id: state.open, width });
    size();
    follow();
  });
})();
