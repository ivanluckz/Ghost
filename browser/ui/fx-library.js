// "Save to library" on Ghost-Prime's replies in the sidebar: a small button that appears when you
// hover a reply and puts it on ghost://library (electron/library-ui.js). The reply's Markdown is
// on the message (data-md, set by app.js); without it the text as shown is saved.
// Uses app.js's $ and el: classic scripts share the global scope.
(() => {
  const ipc = window.api;
  const log = $("#log");
  if (!log) return;
  const SVG = '<svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5h10v15l-5-3.6-5 3.6z"></path></svg>';
  const SAVED = '<svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5h10v15l-5-3.6-5 3.6z"></path><path d="M9.6 10.2l1.8 1.8 3.2-3.4"></path></svg>';

  const style = document.createElement("style");
  style.textContent = `
    .gp-msg-agent { position: relative; }
    .gp-lib-save { position: absolute; top: -4px; right: -4px; width: 26px; height: 26px; display: grid; place-items: center; padding: 0; border: 0; border-radius: 50%;
      color: var(--gp-text-3); background: var(--lg-tile-hot), var(--gp-glass-2); box-shadow: var(--lg-lip), var(--lg-line); cursor: pointer; opacity: 0; transition: opacity .15s, color .15s; }
    .gp-lib-save .gp-i { width: 15px; height: 15px; }
    .gp-msg-agent:hover .gp-lib-save, .gp-lib-save:focus-visible, .gp-lib-save.is-saved { opacity: 1; }
    .gp-lib-save:hover { color: var(--gp-accent-ink); box-shadow: inset 0 0 0 1px var(--gp-line-accent); }
    .gp-lib-save.is-saved { color: var(--gp-accent-ink); cursor: default; }`;
  document.head.append(style);

  const textOf = (msg) => {
    if (msg.dataset.md) return msg.dataset.md;
    const copy = msg.cloneNode(true);
    copy.querySelectorAll(".gp-by, .gp-lib-save").forEach((n) => n.remove());
    return copy.innerText.trim();
  };

  const decorate = (msg) => {
    if (msg.querySelector(":scope > .gp-lib-save")) return;
    const btn = el("button", { className: "gp-lib-save", type: "button", title: "Save to library", ariaLabel: "Save to library" });
    btn.innerHTML = SVG;
    btn.onclick = (e) => {
      e.stopPropagation();
      if (btn.classList.contains("is-saved")) return;
      const text = textOf(msg);
      if (!text) return;
      ipc.send("library:save", { text });
      btn.classList.add("is-saved");
      btn.innerHTML = SAVED;
      btn.title = "Saved to library (ghost://library)";
    };
    msg.append(btn);
  };

  const scan = () => log.querySelectorAll(".gp-msg-agent").forEach(decorate);
  new MutationObserver(scan).observe(log, { childList: true });
  scan();
})();
