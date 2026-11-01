// Per-tab volume: clicking a tab's speaker opens a small slider inside the tab itself
// (it stays in the tab strip, so no overlay view is needed above the page). Ctrl/Shift/Alt
// click, or the speaker inside the slider, mutes. Main applies the level in the page
// (electron/tab-volume.js) and keeps it for the session.
// Uses app.js's tabEls and icon(): classic scripts share the global scope.
(() => {
  const ipc = window.api;
  let volumes = {}; // tab id -> 0..1 (missing = 100%)
  let tabs = [];
  let open = null; // { id, node, box }
  let idle = 0;
  let pending = null;

  const levelOf = (id) => volumes[id] ?? 1;
  const pct = (v) => `${Math.round(v * 100)}%`;
  const tabOf = (id) => tabs.find((t) => t.id === id);

  function close() {
    if (!open) return;
    const { box, node } = open;
    open = null;
    clearTimeout(idle);
    node.classList.remove("has-vol");
    box.classList.add("is-leaving");
    setTimeout(() => box.remove(), 160);
  }
  // Closes on its own once the pointer has been away a little while.
  const armIdle = () => { clearTimeout(idle); idle = setTimeout(() => { if (open && !open.box.matches(":hover, :focus-within")) close(); }, 2500); };

  function paint() {
    if (!open) return;
    const t = tabOf(open.id);
    const v = levelOf(open.id);
    const muted = !!t?.muted;
    const range = open.box.querySelector("input");
    if (document.activeElement !== range || !pending) range.value = String(Math.round(v * 100));
    range.style.setProperty("--vol", `${muted ? 0 : v * 100}%`);
    open.box.querySelector(".gp-tab-vol-pct").textContent = muted ? "Muted" : pct(v);
    const mute = open.box.querySelector(".gp-tab-vol-mute");
    mute.replaceChildren(icon(muted ? "muted" : "sound"));
    mute.title = mute.ariaLabel = muted ? "Unmute tab" : "Mute tab";
    open.box.classList.toggle("is-muted", muted);
  }

  function openFor(id, node) {
    if (open?.id === id) { close(); return; }
    close();
    const range = Object.assign(document.createElement("input"), { type: "range", min: "0", max: "100", step: "1" });
    range.className = "gp-tab-vol-range";
    range.setAttribute("aria-label", "Tab volume");
    const mute = Object.assign(document.createElement("button"), { type: "button", className: "gp-tab-vol-mute" });
    const label = Object.assign(document.createElement("span"), { className: "gp-tab-vol-pct" });
    const box = document.createElement("div");
    box.className = "gp-tab-vol";
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "Tab volume");
    box.append(mute, range, label);
    // Clicks in here must not reach the tab (activate) or start a window drag.
    for (const ev of ["click", "mousedown", "dblclick", "contextmenu"]) box.addEventListener(ev, (e) => e.stopPropagation());
    mute.onclick = () => ipc.send("tab:mute", id);
    range.oninput = () => {
      const v = Number(range.value) / 100;
      volumes = { ...volumes, [id]: v }; // feels instant; main's "volume:state" confirms
      pending = v;
      requestAnimationFrame(() => { if (pending != null) { ipc.send("tab:volume", { id, volume: pending }); pending = null; } });
      paint();
      armIdle();
    };
    range.onwheel = (e) => {
      e.preventDefault();
      range.value = String(Number(range.value) + (e.deltaY < 0 ? 5 : -5));
      range.oninput();
    };
    box.onkeydown = (e) => { if (e.key === "Escape") { close(); node.querySelector(".gp-tab-audio")?.focus(); } };
    box.onmouseleave = armIdle;
    node.append(box);
    node.classList.add("has-vol");
    open = { id, node, box };
    paint();
    range.focus();
    armIdle();
  }

  // Speaker buttons show when a tab isn't at full volume.
  function mark() {
    for (const t of tabs) {
      const btn = tabEls.get(t.id)?.querySelector(".gp-tab-audio");
      if (!btn) continue;
      const v = levelOf(t.id);
      // A tab turned down to silence stops counting as audible: keep its speaker so it can be turned back up.
      if (v < 1 && btn.hidden) {
        btn.hidden = false;
        if (!btn.firstChild) { btn.dataset.state = String(!!t.muted); btn.append(icon(t.muted ? "muted" : "sound")); }
      }
      btn.classList.toggle("is-quiet", v < 1 && !t.muted);
      btn.title = t.muted ? "Muted · click for volume, Ctrl+click to unmute" : `Volume ${pct(v)} · click to change, Ctrl+click to mute`;
      btn.ariaLabel = t.muted ? "Tab muted: volume" : `Tab volume ${pct(v)}`;
    }
  }

  window.gpVolume = {
    open(id, node, e) {
      if (e && (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey)) return false;
      openFor(id, node);
      return true;
    },
  };

  document.addEventListener("pointerdown", (e) => { if (open && !open.node.contains(e.target)) close(); }, true);
  window.addEventListener("blur", close);
  ipc.on("tabs", (data) => {
    tabs = data?.list ?? [];
    if (open && !tabs.some((t) => t.id === open.id)) close();
    mark();
    paint();
  });
  ipc.on("volume:state", (v) => {
    volumes = v ?? {};
    mark();
    paint();
  });
})();
