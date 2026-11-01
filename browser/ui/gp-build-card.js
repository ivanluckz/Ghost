// The ghost's proposals as cards (electron/ghost-builds.js), in the sidebar (ui/app.js approvalCard) and the ghost chat
// (ui/ghost-chat.js): a companion preview (its little ghost in its colours with its emoji, accessories and voice, its
// instructions, schedule and triggers: Create / Edit / Cancel), a connector proposal (the exact command or address,
// downloads, expected tools, the secrets you'll type yourself: Open connector page to finish / Cancel) and the
// "want a companion for that?" offer (Yes / Not now / Never suggest this).
// They arrive as approval events with a `card`; answering is the approval's own path, so nothing happens without a click.
//   window.gpBuildCard(e, choose) → element; choose(choice, value): value is the approval's answer (true = go ahead),
//   choice "edit" / "never" is also sent as builds:choice by the caller.
(() => {
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null && k !== false)); return n; };
  const style = document.createElement("style");
  style.textContent = `
    .gp-build { position: relative; display: flex; flex-direction: column; gap: 8px; padding: 14px; border-radius: 18px; margin: 6px 0;
      background: var(--gp-sheen, none), var(--gp-glass-2, rgba(30,30,36,.7)); box-shadow: inset 0 0 0 1px var(--gp-line-2, rgba(255,255,255,.12)); color: var(--gp-text-1, #eee); font: 400 13px/1.45 var(--gp-ui, system-ui); }
    .gp-build .bk { font: 600 10.5px/1 var(--gp-ui, system-ui); letter-spacing: .08em; text-transform: uppercase; color: var(--gp-text-3, #999); }
    .gp-build .bh { display: flex; gap: 12px; align-items: center; }
    .gp-build .bh b { font-size: 15px; font-weight: 600; } .gp-build .bh small { display: block; color: var(--gp-text-2, #bbb); font-size: 12.5px; }
    .gp-build .gh { flex: none; position: relative; width: 50px; height: 58px; border-radius: 25px 25px 12px 12px;
      background: linear-gradient(180deg, var(--g-top), var(--g-mid) 55%, var(--g-bot)); box-shadow: 0 0 18px color-mix(in srgb, var(--g-mid) 45%, transparent), inset 0 -6px 10px rgba(0,0,0,.25); }
    .gp-build .gh::before, .gp-build .gh::after { content: ""; position: absolute; top: 20px; width: 7px; height: 9px; border-radius: 50%; background: #121218; }
    .gp-build .gh::before { left: 15px; } .gp-build .gh::after { right: 15px; }
    .gp-build .gh .em { position: absolute; right: -8px; bottom: -6px; width: 24px; height: 24px; display: grid; place-items: center; border-radius: 50%; font-size: 14px;
      background: var(--gp-glass-3, #222); box-shadow: inset 0 0 0 1px var(--gp-line-2, rgba(255,255,255,.15)); }
    .gp-build .tags { display: flex; flex-wrap: wrap; gap: 5px; }
    .gp-build .tags span { padding: 2px 8px; border-radius: 8px; font-size: 11.5px; color: var(--gp-text-2, #bbb); background: var(--gp-hover, rgba(255,255,255,.07)); }
    .gp-build .ins { margin: 0; max-height: 150px; overflow: auto; white-space: pre-wrap; font: 400 12.5px/1.5 var(--gp-ui, system-ui); padding: 8px 10px; border-radius: 12px; background: var(--gp-glass-1, rgba(255,255,255,.04)); }
    .gp-build dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 3px 10px; font-size: 12.5px; }
    .gp-build dt { color: var(--gp-text-3, #999); } .gp-build dd { margin: 0; word-break: break-word; }
    .gp-build code { display: block; padding: 7px 9px; border-radius: 10px; white-space: pre-wrap; word-break: break-all; font: 400 11.5px/1.5 var(--gp-mono, monospace); background: var(--gp-glass-1, rgba(0,0,0,.3)); }
    .gp-build .warn { margin: 0; color: var(--gp-warn, #f5b74e); font-size: 12px; } .gp-build .ok { margin: 0; color: var(--gp-text-3, #999); font-size: 12px; }
    .gp-build .acts { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; margin-top: 2px; }
    .gp-build .acts button { height: 30px; padding: 0 12px; border: 0; border-radius: 10px; cursor: pointer; font: 500 12.5px var(--gp-ui, system-ui); color: var(--gp-text-1, #eee); background: var(--gp-hover, rgba(255,255,255,.08)); }
    .gp-build .acts button.pri { background: var(--gp-accent, #e5484d); color: var(--gp-on-accent, #fff); }
    .gp-build .acts button:focus-visible { outline: 2px solid var(--gp-accent, #e5484d); outline-offset: 2px; }`;
  document.head.append(style);

  const dl = (rows) => el("dl", {}, ...rows.filter(([, v]) => v).flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", { textContent: v })]));
  const btn = (label, choice, primary, choose, value) => { const b = el("button", { type: "button", className: primary ? "pri" : "", textContent: label, onclick: () => choose(choice, value) }); b.dataset.choice = choice; return b; };

  function companion(c, choose) {
    const col = c.look?.colors ?? { top: "#fff", mid: c.color ?? "#e5484d", bot: "#333" };
    const ghost = el("span", { className: "gh", ariaHidden: "true" }, el("span", { className: "em", textContent: c.emoji || "🤖" }));
    ghost.style.cssText = `--g-top:${col.top};--g-mid:${col.mid};--g-bot:${col.bot}`;
    const wear = [...(c.look?.items ?? []), c.look?.skin && c.look.skin !== "Its own colour" ? c.look.skin : null].filter(Boolean);
    const card = el("section", { className: "gp-build", role: "group", ariaLabel: `New companion ${c.name}` },
      el("span", { className: "bk", textContent: c.mode === "update" ? "Change this companion?" : "A companion for you" }),
      el("div", { className: "bh" }, ghost, el("div", {}, el("b", { className: "bn", textContent: `${c.name}` }), el("small", { textContent: c.role || "" }))),
      wear.length || c.look?.voice ? el("div", { className: "tags look" }, ...wear.map((w) => el("span", { textContent: w })), c.look?.voice ? el("span", { className: "voice", textContent: `🔊 ${c.look.voice}` }) : null) : null,
      el("pre", { className: "ins", textContent: c.instructions || "" }),
      dl([["Usual job", c.task], ["Sites", (c.sites ?? []).join(", ")], ["Skills", (c.skills ?? []).join(", ")], ["Schedule", c.schedule], ...((c.triggers ?? []).map((t, i) => [i ? "" : "Triggers", t]))]),
      c.integrity ? el("p", { className: "ok integrity", textContent: "Study rule included: it coaches and never writes graded work for you." }) : null,
      ...(c.warnings ?? []).map((w) => el("p", { className: "warn", textContent: `⚠ ${w}` })),
      c.taint?.length ? el("p", { className: "warn", textContent: `⚠ Designed after reading ${c.taint.join(", ")}: check the instructions closely.` }) : null,
      el("div", { className: "acts" }, btn("Cancel", "cancel", false, choose, false), btn("Edit", "edit", false, choose, false), btn(c.mode === "update" ? "Save changes" : "Create", "create", true, choose, true)));
    return card;
  }

  function connector(c, choose) {
    return el("section", { className: "gp-build", role: "group", ariaLabel: `Connect ${c.name}` },
      el("span", { className: "bk", textContent: "Connect an app?" }),
      el("div", { className: "bh" }, el("div", {}, el("b", { className: "bn", textContent: c.name }), el("small", { textContent: c.why || c.blurb || "" }))),
      c.blurb && c.why ? el("p", { className: "ok", textContent: c.blurb }) : null,
      el("span", { className: "bk", textContent: c.type === "stdio" ? "Runs this on your computer" : `${String(c.type).toUpperCase()} server address` }),
      el("code", { className: "cmd", textContent: c.type === "stdio" ? c.line : c.url }),
      c.downloads ? el("p", { className: "warn dl", textContent: `⚠ ${c.line?.split(" ").includes("uvx") ? "uvx" : "npx"} downloads ${c.pkg || "the package"} from the internet and runs it with your user's access.` }) : null,
      el("p", { className: c.known ? "ok known" : "warn unknown", textContent: c.known ? `✓ In Ghost-Prime's list of known servers${c.docs ? ` · docs: ${c.docs}` : ""}` : "⚠ Not in Ghost-Prime's list of known servers: check what it is before you continue." }),
      dl([["Tools", c.tools?.length ? `${c.tools.join(", ")} (expected; Test shows the real list)` : "Test lists them once it's set up"],
        ["You'll type", c.secrets?.length ? `${c.secrets.join(", ")} on the connectors page (Ghost-Prime never sees them)` : ""], ["Already have", c.existing ? `${c.existing} looks the same` : ""], ["Note", c.note]]),
      el("p", { className: "ok", textContent: "Nothing runs yet: the page opens filled in, you save it and confirm the exact command, then Test." }),
      el("div", { className: "acts" }, btn("Cancel", "cancel", false, choose, false), btn("Open connector page to finish", "open", true, choose, true)));
  }

  function suggest(c, choose) {
    return el("section", { className: "gp-build", role: "group", ariaLabel: "A suggestion" },
      el("span", { className: "bk", textContent: "An idea from the ghost" }),
      el("p", { className: "sq", style: "margin:0;font-size:13.5px", textContent: c.text }),
      el("div", { className: "acts" }, btn("Never suggest this", "never", false, choose, false), btn("Not now", "later", false, choose, false), btn("Yes, make one", "yes", true, choose, true)));
  }

  window.gpBuildCard = (e, choose) => {
    const c = e?.card;
    if (!c?.kind) return null;
    let done = false;
    const once = (choice, value) => { if (done) return; done = true; choose(choice, value); };
    const card = c.kind === "companion" ? companion(c, once) : c.kind === "connector" ? connector(c, once) : c.kind === "suggest" ? suggest(c, once) : null;
    if (card) { card.dataset.kind = c.kind; card.dataset.build = c.id ?? ""; card.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); once("cancel", false); } }); }
    return card;
  };
})();
