// The mail button: an envelope with the unread count, in the toolbar (electron/mail.js sends "mail:badge").
// Click or Enter opens the panel under it. The count rolls when it changes; a new mail nudges the envelope once.
// New mail's read-aloud arrives here too, since the voice (gpVoice) lives in this window.
(() => {
  const ipc = window.api;
  const $ = (id) => document.getElementById(id);
  const btn = $("mail-btn"), badge = $("mail-badge"), live = $("mail-live");
  if (!btn || !ipc) return;
  const calm = () => ["gp-rm", "gp-calm", "gaming"].some((c) => document.body.classList.contains(c)); // still, calm (Settings → Motion) or gaming mode: no motion beyond a fade
  let shown = "", n = null;

  const label = (b) => {
    const parts = ["Mail"];
    if (b.signedOut) parts.push("signed out");
    else if (b.n > 0) parts.push(`${b.n} unread`);
    else if (n !== null && b.text === "") parts.push("inbox zero");
    if (b.muted) parts.push("alerts muted");
    return parts.join(", ");
  };

  function paintBadge(b) {
    const text = b.text;
    badge.classList.toggle("is-muted", !!b.muted);
    badge.classList.toggle("is-stale", !!b.stale);
    if (text === shown) return;
    const up = (b.n ?? 0) >= (n ?? 0);
    if (!text) {
      if (calm()) badge.hidden = true;
      else { badge.classList.remove("is-in"); badge.classList.add("is-out"); setTimeout(() => { if (!shown) { badge.hidden = true; badge.classList.remove("is-out"); badge.replaceChildren(); } }, 160); }
      shown = text;
      return;
    }
    const v = document.createElement("span");
    v.className = "v";
    v.textContent = text;
    if (!shown) { // from nothing: the badge pops in
      badge.classList.remove("is-out");
      badge.replaceChildren(v);
      badge.hidden = false;
      if (!calm()) { badge.classList.remove("is-in"); void badge.offsetWidth; badge.classList.add("is-in"); }
    } else if (calm()) {
      badge.replaceChildren(v);
    } else {
      for (const old of badge.querySelectorAll(".v")) { old.classList.remove("up", "down"); old.classList.add(up ? "leave-up" : "leave-down"); setTimeout(() => old.remove(), 160); }
      v.classList.add(up ? "up" : "down");
      badge.append(v);
    }
    shown = text;
  }

  ipc.on("mail:badge", (b) => {
    if (!b) return;
    btn.hidden = false;
    paintBadge(b);
    const lbl = label(b);
    btn.setAttribute("aria-label", lbl);
    btn.title = lbl;
    if (n !== null && b.n > n && !b.muted) live.textContent = `${b.n} unread mail${b.n === 1 ? "" : "s"}`;
    n = b.n;
  });
  ipc.on("mail:arrived", () => {
    if (calm()) return;
    btn.classList.remove("is-arrived"); void btn.offsetWidth; btn.classList.add("is-arrived");
    setTimeout(() => btn.classList.remove("is-arrived"), 340);
  });

  const toggle = (keyboard) => {
    const r = btn.getBoundingClientRect();
    ipc.send("mail:toggle", { rect: { x: r.left, y: r.top, width: r.width, height: r.height }, keyboard: !!keyboard });
  };
  btn.addEventListener("click", (e) => toggle(e.detail === 0)); // a click made by Enter or Space has no click count
  ipc.on("mail:open-request", () => { if (btn.getAttribute("aria-expanded") !== "true") toggle(false); });
  ipc.on("mail:open", ({ open, focus } = {}) => {
    btn.setAttribute("aria-expanded", String(!!open));
    btn.classList.toggle("is-on", !!open);
    if (!open && focus) btn.focus(); // Escape in the panel: focus comes back to the button that opened it
  });

  // Read-aloud for new mail (off unless turned on in settings): the sender and the subject, in the app's voice.
  ipc.on("mail:speak", ({ text } = {}) => { if (typeof text === "string" && text) window.gpVoice?.speak(text.slice(0, 400)); });
})();
