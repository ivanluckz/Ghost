// Companions in the composer: typing "@" at the start of a request lists your companions
// (electron/companions.js); pick one with a click, Tab or Enter and the request goes to it
// ("@Sam make flashcards from this page"). The last row opens ghost://companions.
// Uses app.js's $, el and body: classic scripts share the global scope.
(() => {
  const ipc = window.api;
  const input = $("#prompt");
  const composer = $("#composer");
  if (!input || !composer) return;
  let list = [], shown = [], at = 0;

  const style = document.createElement("style");
  style.textContent = `
    .gp-cpick { position: absolute; left: 10px; right: 10px; bottom: calc(100% + 6px); z-index: 20; padding: 6px; border-radius: 14px;
      background: var(--gp-sheen), var(--gp-glass-3); backdrop-filter: blur(var(--gp-blur-1)) saturate(var(--gp-sat));
      box-shadow: inset 0 1px 0 var(--gp-spec), inset 0 0 0 1px var(--gp-line-2), var(--gp-shadow-2); }
    .gp-cpick button { display: flex; width: 100%; align-items: center; gap: 10px; padding: 6px 8px; border: 0; border-radius: 10px; background: none;
      color: var(--gp-text-1); font: 500 13px var(--gp-ui); text-align: left; cursor: pointer; }
    .gp-cpick button.is-on, .gp-cpick button:hover { background: var(--gp-hover); }
    .gp-cpick .av { flex: none; width: 24px; height: 24px; display: grid; place-items: center; border-radius: 30%; font-size: 13px;
      background: color-mix(in srgb, var(--cc) 28%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--cc) 55%, transparent); }
    .gp-cpick small { color: var(--gp-text-3); font-weight: 400; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .gp-cpick .off { opacity: .6; }`;
  document.head.append(style);
  if (getComputedStyle(composer).position === "static") composer.style.position = "relative";
  const pop = el("div", { className: "gp-cpick", role: "listbox", ariaLabel: "Companions", hidden: true });
  composer.append(pop);

  const handle = (c) => c.name.split(/\s+/).pop();
  // The "@name" being typed at the start, up to the caret (the options popover can put "@" before existing text).
  const query = () => input.value.slice(0, input.selectionStart ?? input.value.length).match(/^@([\p{L}\p{N}_-]*)$/u)?.[1]?.toLowerCase() ?? null;

  function render() {
    const q = query();
    if (q === null) { pop.hidden = true; return; }
    shown = list.filter((c) => !q || c.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || c.name.toLowerCase().replace(/\s+/g, "").startsWith(q));
    at = Math.min(at, Math.max(0, shown.length - 1));
    const rows = shown.map((c, i) => {
      const b = el("button", { type: "button", className: `${i === at ? "is-on" : ""}${c.enabled ? "" : " off"}`, role: "option" },
        el("span", { className: "av", textContent: c.emoji }), el("span", { textContent: c.name }), el("small", { textContent: c.role }));
      b.querySelector(".av").style.setProperty("--cc", c.color);
      b.onmousedown = (e) => { e.preventDefault(); pick(c); };
      return b;
    });
    const more = el("button", { type: "button", role: "option" }, el("span", { className: "av", textContent: "+" }), el("small", { textContent: list.length ? "Manage companions…" : "No companions yet: add one…" }));
    more.querySelector(".av").style.setProperty("--cc", "#8e4ec6");
    more.onmousedown = (e) => { e.preventDefault(); pop.hidden = true; ipc.send("companions:open"); };
    pop.replaceChildren(...rows, more);
    pop.hidden = false;
  }

  function pick(c) {
    const rest = input.value.slice(input.selectionStart ?? input.value.length).trimStart(); // text after the caret stays
    const head = `@${handle(c)} `;
    input.value = head + rest;
    pop.hidden = true;
    input.focus();
    input.setSelectionRange(head.length, head.length);
    input.dispatchEvent(new Event("input"));
  }

  input.addEventListener("input", () => { at = 0; render(); });
  input.addEventListener("blur", () => { pop.hidden = true; });
  // Before app.js's Enter-to-send, so Enter picks while the list is open.
  input.addEventListener("keydown", (e) => {
    if (pop.hidden || !shown.length) { if (!pop.hidden && e.key === "Escape") { pop.hidden = true; e.preventDefault(); } return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); at = (at + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length; render(); }
    else if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) { e.preventDefault(); e.stopImmediatePropagation(); pick(shown[at]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); pop.hidden = true; }
  }, true);

  ipc.on("companions:state", (s) => { list = s?.list ?? []; if (!pop.hidden) render(); });
  ipc.send("companions:get");
})();
