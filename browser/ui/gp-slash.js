// "/" commands: an autocomplete popover for a text box (the sidebar's composer, the ghost chat).
// The list comes from electron/slash.js ("slash:list"): built-ins (/flash, /research, /show…), installed
// skills and tricks, grouped, each with a description and an argument hint.
// Fuzzy match on the name (then the description); ↑/↓ move, Tab completes, Enter runs a command that
// needs nothing more (or completes one that does), Esc closes. Running is the page's job (onRun).
//
//   GpSlash.attach(input, { load: () => Promise<list>, onRun(text), mount: element the popover goes in, above: true })
//   → { close(), refresh() }
// The sidebar attaches itself below (window.api + #prompt). window.__slash: what's shown, for tests.
(() => {
  if (window.GpSlash) return;
  const ORDER = ["Study", "Page", "Agent", "Skills", "Tricks"];
  // The popover is a sheet of glass (data-lg, ui/liquid-glass.css) and its list scrolls inside it: glass that
  // scrolls itself would lose its rim. A page without the material gets the plain card below.
  const css = `
    .gp-slash { position: absolute; left: 8px; right: 8px; bottom: calc(100% + 6px); z-index: 30; padding: 5px; border-radius: 20px; font: 500 13px var(--gp-ui, system-ui); color: var(--gp-text-1, #f6f0f1); }
    .gp-slash-list { max-height: 300px; overflow: auto; border-radius: 15px; scrollbar-width: thin; scrollbar-color: var(--gp-line-2, rgba(255,255,255,.12)) transparent; }
    :root:not([data-glass]) .gp-slash { background: var(--gp-sheen), var(--gp-glass-4, rgba(30,12,16,.92)); box-shadow: inset 0 1px 0 var(--gp-spec, rgba(255,255,255,.08)), inset 0 0 0 1px var(--gp-line-2, rgba(255,255,255,.12)), var(--gp-shadow-2, 0 12px 32px rgba(0,0,0,.4)); }
    .gp-slash.below { bottom: auto; top: calc(100% + 6px); }
    .gp-slash .g { padding: 8px 10px 4px; color: var(--gp-text-3, #a99); font: 600 10.5px var(--gp-ui, system-ui); letter-spacing: .06em; text-transform: uppercase; }
    .gp-slash button { display: flex; width: 100%; align-items: baseline; gap: 8px; padding: 7px 10px; border: 0; border-radius: 14px; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .gp-slash button.is-on, .gp-slash button:hover { background: var(--lg-tile-hot, var(--gp-hover, rgba(255,255,255,.08))); }
    .gp-slash button.is-on { box-shadow: var(--lg-lip, 0 0 0 0 transparent), var(--lg-line, 0 0 0 0 transparent); }
    .gp-slash .n { flex: none; font-weight: 600; color: var(--gp-text-1, #fff); }
    .gp-slash .n b { color: var(--gp-accent, #ff1a3c); font-weight: 700; }
    .gp-slash .a { flex: none; color: var(--gp-text-3, #a99); font: 12px var(--gp-mono, ui-monospace, monospace); }
    .gp-slash .d { flex: 1; min-width: 0; color: var(--gp-text-2, #cbb); font-weight: 400; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }    .gp-slash-hint { position: absolute; left: 12px; bottom: calc(100% + 4px); z-index: 29; padding: 4px 11px; border-radius: 12px; pointer-events: none;
      background: var(--gp-glass-4, rgba(30,12,16,.92)); box-shadow: inset 0 0 0 1px var(--gp-line-2, rgba(255,255,255,.12)); color: var(--gp-text-2, #cbb); font: 12px var(--gp-ui, system-ui); }
    .gp-slash-hint code { font: 12px var(--gp-mono, ui-monospace, monospace); color: var(--gp-text-1, #fff); }`;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);

  // Higher is better; 0 = no match. A prefix beats a word start, beats a substring, beats letters in order.
  function score(q, name, desc) {
    if (!q) return 1;
    const n = name.toLowerCase(), d = String(desc ?? "").toLowerCase();
    if (n.startsWith(q)) return 300 - n.length;
    if (n.split("-").some((w) => w.startsWith(q))) return 220 - n.length;
    if (n.includes(q)) return 160 - n.indexOf(q);
    let k = -1, gaps = 0;
    for (const c of q) { const i = n.indexOf(c, k + 1); if (i < 0) { gaps = -1; break; } if (k >= 0) gaps += i - k - 1; k = i; }
    if (gaps >= 0 && gaps <= q.length * 2) return 100 - gaps;
    if (q.length >= 3 && d.includes(q)) return 40;
    return 0;
  }
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  function attach(input, { load, onRun, mount = input.parentElement, above = true } = {}) {
    if (!input || input.__gpSlash) return input?.__gpSlash;
    if (getComputedStyle(mount).position === "static") mount.style.position = "relative";
    const pop = document.createElement("div");
    pop.className = `gp-slash${above ? "" : " below"}`; pop.setAttribute("role", "listbox"); pop.setAttribute("aria-label", "Commands"); pop.hidden = true;
    pop.dataset.lg = "sheet";
    pop.classList.add("lg-pop");
    const rows = document.createElement("div");
    rows.className = "gp-slash-list";
    pop.append(rows);
    const hint = document.createElement("div");
    hint.className = "gp-slash-hint"; hint.hidden = true;
    mount.append(pop, hint);
    let list = [], loadedAt = 0, shown = [], at = 0, loading = null;
    const test = window.__slash = { open: false, shown: [], hint: "" };

    const fetchList = (force) => {
      if (!force && Date.now() - loadedAt < 4000) return Promise.resolve(list);
      return (loading ??= Promise.resolve().then(load).then((l) => { list = Array.isArray(l) ? l : []; loadedAt = Date.now(); return list; }).catch(() => list).finally(() => { loading = null; }));
    };
    const head = () => input.value.slice(0, input.selectionStart ?? input.value.length);
    function close() { pop.hidden = true; hint.hidden = true; test.open = false; test.hint = ""; mount.classList.remove("slash-open"); }

    function render() {
      const h = head();
      const typing = h.match(/^\/([\p{L}\p{N}_-]*)$/u); // still on the name
      const withArg = !typing && input.value.match(/^\/([\p{L}\p{N}_-]+)\s+(.*)$/su); // the name is done: a hint for its arguments
      if (withArg) {
        pop.hidden = true; test.open = false;
        const c = list.find((x) => x.name.toLowerCase() === withArg[1].toLowerCase() || x.alias?.includes(withArg[1].toLowerCase()));
        if (c?.args && !withArg[2]) { hint.innerHTML = `<code>/${esc(c.name)} ${esc(c.args)}</code> · ${esc(c.desc)}`; hint.hidden = false; test.hint = c.args; }
        else { hint.hidden = true; test.hint = ""; }
        mount.classList.remove("slash-open");
        return;
      }
      hint.hidden = true; test.hint = "";
      if (!typing) return close();
      const q = typing[1].toLowerCase();
      const scored = list.map((c, i) => ({ c, i, s: Math.max(score(q, c.name, c.desc), ...(c.alias ?? []).map((a) => score(q, a, "") - 5)) })).filter((x) => x.s > 0);
      if (q) scored.sort((a, b) => b.s - a.s || a.i - b.i);
      else scored.sort((a, b) => (ORDER.indexOf(a.c.group) + 1 || 99) - (ORDER.indexOf(b.c.group) + 1 || 99) || a.i - b.i);
      // Grouped (in the groups' order when nothing's typed; by the best match in each group otherwise).
      const groups = new Map();
      for (const x of scored.slice(0, 40)) { if (!groups.has(x.c.group)) groups.set(x.c.group, []); groups.get(x.c.group).push(x.c); }
      shown = [...groups.values()].flat();
      if (!shown.length) { close(); return; }
      at = Math.min(at, shown.length - 1);
      rows.replaceChildren();
      let i = 0;
      for (const [g, cs] of groups) {
        const gh = document.createElement("div"); gh.className = "g"; gh.textContent = g; rows.append(gh);
        for (const c of cs) {
          const k = i++;
          const b = document.createElement("button");
          b.type = "button"; b.setAttribute("role", "option"); b.className = k === at ? "is-on" : ""; b.dataset.name = c.name;
          const nm = q && c.name.toLowerCase().startsWith(q) ? `<b>${esc(c.name.slice(0, q.length))}</b>${esc(c.name.slice(q.length))}` : esc(c.name);
          b.innerHTML = `<span class="n">/${nm}</span>${c.args ? `<span class="a">${esc(c.args)}</span>` : ""}<span class="d">${esc(c.desc)}</span>`;
          b.onmousedown = (e) => { e.preventDefault(); at = k; pick(false); };
          rows.append(b);
        }
      }
      pop.hidden = false; test.open = true; test.shown = shown.map((c) => c.name);
      mount.classList.add("slash-open");
      rows.querySelector(".is-on")?.scrollIntoView({ block: "nearest" });
    }

    // Tab (complete = true) or Enter/click: a command that needs an argument is completed, others run.
    function pick(complete) {
      const c = shown[at];
      if (!c) return;
      const rest = input.value.slice(input.selectionStart ?? input.value.length).replace(/^\S*/, "").trimStart();
      const needs = /^</.test(c.args ?? "");
      if (complete || needs || rest) {
        const v = `/${c.name} ${rest}`;
        input.value = v;
        input.focus();
        input.setSelectionRange(v.length, v.length);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return;
      }
      close();
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      onRun?.(`/${c.name}`);
    }

    input.addEventListener("input", () => { at = 0; if (/^\//.test(input.value)) fetchList().then(render); else close(); });
    input.addEventListener("focus", () => { if (/^\//.test(input.value)) fetchList().then(render); });
    input.addEventListener("blur", () => setTimeout(close, 120));
    // Before the page's own Enter-to-send (capture), so keys go to the list while it's open.
    input.addEventListener("keydown", (e) => {
      if (pop.hidden || !shown.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); e.stopImmediatePropagation(); at = (at + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length; render(); }
      else if (e.key === "Tab") { e.preventDefault(); e.stopImmediatePropagation(); pick(true); }
      else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.stopImmediatePropagation(); pick(false); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    }, true);
    const api = { close, refresh: () => fetchList(true).then(() => { if (!pop.hidden) render(); }), get open() { return !pop.hidden; } };
    input.__gpSlash = api;
    return api;
  }
  window.GpSlash = { attach, score };

  // The sidebar's composer (ui/index.html, ui/app.js): "/" lists the commands; running one sends it like a typed request.
  const prompt = document.getElementById("prompt"), composer = document.getElementById("composer");
  if (prompt && composer && window.api?.invoke) {
    attach(prompt, { mount: composer, load: () => window.api.invoke("slash:list"),
      onRun: (text) => { prompt.value = text; composer.requestSubmit(); } });
  }
})();
