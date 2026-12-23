// Tab peek: resting the pointer on the collapsed vertical tabs (the icon rail) opens them to full
// width over the page, with titles, and they fold back when the pointer leaves. Pin them open
// with the rail's expand button, as before.
//
// Pages are native views drawn above the window's UI, so the rail can't simply overlap one.
// For the length of the peek, main.js takes stills of the pages on screen, this script shows
// them exactly where the pages are, and only then are the views hidden (electron/tabs.js
// setPeek). Leaving folds the rail first, then brings the live pages back under the stills,
// then removes the stills. The page never changes size, so sites don't re-layout on hover.
(() => {
  const ipc = window.api;
  const body = document.body;
  const rail = document.querySelector(".gp-vtabs");
  if (!rail || !ipc) return;

  const OPEN_DELAY = 280; // hover intent: brushing past the rail doesn't open it
  const CLOSE_DELAY = 240;
  const still = () => window.gpMotion?.still() ?? body.classList.contains("gp-rm");
  const ms = (t, fallback) => window.gpMotion?.ms(t) || fallback;
  const frames = (n, fn) => (n ? requestAnimationFrame(() => frames(n - 1, fn)) : fn());

  const layer = document.createElement("div");
  layer.className = "gp-peek-shots";
  layer.setAttribute("aria-hidden", "true");
  body.append(layer);

  let state = "closed"; // closed | asking | open | closing
  let openTimer = null, closeTimer = null, foldTimer = null;
  let activeAtOpen = null;
  let activeId = null;

  const canPeek = () => body.classList.contains("tabs-vertical") && body.classList.contains("vt-collapsed") && !body.classList.contains("ah")
    && !body.classList.contains("focus-mode") && !body.classList.contains("is-fullscreen");

  function clearShots() { layer.replaceChildren(); }

  // Folds at once and puts the live pages back (tab switched, window blurred, layout changed).
  function closeNow() {
    clearTimeout(openTimer); clearTimeout(closeTimer); clearTimeout(foldTimer);
    if (state === "closed") return;
    body.classList.remove("vt-peek");
    ipc.send("vt:peek", false);
    state = "closed";
    frames(2, () => { if (state === "closed") clearShots(); });
  }

  function open() {
    if (!canPeek() || state !== "closed") return;
    state = "asking";
    activeAtOpen = activeId;
    ipc.send("vt:peek", true);
  }

  ipc.on("vt:peek-shots", ({ seq, shots } = {}) => {
    if (state !== "asking") return;
    if (!shots || !canPeek()) { state = "closed"; ipc.send("vt:peek", false); return; }
    layer.replaceChildren(...shots.filter((s) => s.src).map(({ rect, src }) => {
      const img = new Image();
      img.src = src;
      img.alt = "";
      Object.assign(img.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      return img;
    }));
    // Once the stills are painted, hide the live pages and open the rail over them.
    Promise.all([...layer.querySelectorAll("img")].map((i) => i.decode().catch(() => {}))).then(() => frames(2, () => {
      if (state !== "asking") return;
      ipc.send("vt:peek-ready", seq);
      body.classList.add("vt-peek");
      state = "open";
    }));
  });

  function fold() {
    if (state === "asking") { state = "closed"; ipc.send("vt:peek", false); return; }
    if (state !== "open") return;
    state = "closing";
    body.classList.remove("vt-peek");
    // The rail folds over the stills; then the pages come back underneath them.
    foldTimer = setTimeout(() => {
      if (state !== "closing") return;
      ipc.send("vt:peek", false);
      state = "closed";
      frames(3, () => { if (state === "closed") clearShots(); });
    }, still() ? 0 : ms("--gp-d-4", 320));
  }

  // Closing follows the pointer itself, not mouseleave: hiding the page views makes Chromium
  // send the rail a mouseleave although the pointer hasn't moved.
  let pointer = { x: -1, y: -1 };
  const inRail = () => {
    const r = rail.getBoundingClientRect();
    return pointer.x >= r.left - 2 && pointer.x <= r.right + 2 && pointer.y >= r.top - 2 && pointer.y <= r.bottom + 2;
  };
  function back() {
    clearTimeout(closeTimer);
    closeTimer = null;
    if (state === "closing") { clearTimeout(foldTimer); body.classList.add("vt-peek"); state = "open"; }
  }
  // (Not while a name is being typed in it: the menu that asks for one lies beside the rail, and so does the pointer then.)
  const typing = () => !!rail.querySelector(".gp-tab-rename, .gp-tgroup-input");
  const away = () => { if (!closeTimer) closeTimer = setTimeout(() => { closeTimer = null; if (typing()) away(); else fold(); }, CLOSE_DELAY); };

  rail.addEventListener("mouseenter", () => {
    back();
    if (state === "closed" && canPeek()) openTimer = setTimeout(open, OPEN_DELAY);
  });
  rail.addEventListener("mouseleave", () => {
    clearTimeout(openTimer);
    if (state === "asking" && !inRail()) away();
  });
  document.addEventListener("mousemove", (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (state === "closed") return;
    if (inRail()) back(); else away();
  }, true);
  // Out of the window altogether: only believed when the pointer was at an edge.
  document.documentElement.addEventListener("mouseleave", () => {
    if (state === "closed") return;
    const edge = pointer.x <= 8 || pointer.y <= 8 || pointer.x >= innerWidth - 8 || pointer.y >= innerHeight - 8;
    if (edge) away();
  });

  // Picking or opening a tab shows it right away (the still would be the old page).
  ipc.on("tabs", ({ list }) => {
    activeId = list?.find((t) => t.active)?.id ?? null;
    if (state !== "closed" && activeAtOpen != null && activeId !== activeAtOpen) closeNow();
  });
  ipc.on("vt:peek-end", closeNow);
  for (const ask of ["tab:rename", "group:rename"]) ipc.on(ask, () => { back(); open(); }); // a folded rail has no room for the field
  rail.addEventListener("focusout", (e) => { if (state !== "closed" && !inRail() && e.target.matches(".gp-tab-rename, .gp-tgroup-input")) away(); });
  addEventListener("resize", closeNow);
  addEventListener("blur", () => { clearTimeout(openTimer); });
  // Pinned open, turned off, or focus mode: no more peek.
  new MutationObserver(() => { if (state !== "closed" && !canPeek()) closeNow(); })
    .observe(body, { attributes: true, attributeFilter: ["class"] });
})();
