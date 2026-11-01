// Agent duels in the Tasks drawer (electron/duels.js): one split card per duel, A on the left and
// B on the right, each streaming its current step, then the judge's verdict. The duel's two runs
// are ordinary background jobs (meta.duel); app.js's renderTasks leaves them to these cards.
// Uses app.js's globals: el, ipc, tbtn, since, renderTasks, tasksPanel.
(() => {
  let duels = [];
  const css = document.createElement("style");
  css.textContent = `
.gp-duel-split{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:6px 0}
.gp-duel-side{border:1px solid rgba(127,127,127,.25);border-radius:10px;padding:6px 8px;min-width:0;font-size:12px}
.gp-duel-side.is-winner{border-color:var(--gp-accent,#e5484d);box-shadow:0 0 0 1px var(--gp-accent,#e5484d) inset}
.gp-duel-side b{display:block;font-size:12.5px}
.gp-duel-side small{display:block;opacity:.75;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gp-duel-side p{margin:4px 0 0;max-height:4.2em;overflow:hidden;opacity:.9}
.gp-duel-verdict{font-size:12px;margin:4px 0}`;
  document.head.append(css);

  const ST = { queued: "Waiting", running: "Working…", waiting: "Working…", done: "Finished", error: "Couldn't finish", stopped: "Stopped" };
  function side(d, k) {
    const s = d.sides[k];
    const status = s.outOfBudget && s.status === "stopped" ? `Out of ${s.outOfBudget}` : ST[s.status] ?? s.status;
    return el("div", { className: `gp-duel-side is-${s.status}${d.winner === k ? " is-winner" : ""}` },
      el("b", { textContent: `${k} · ${s.label}${d.winner === k ? " · winner" : ""}` }),
      el("small", { textContent: `${s.model ? `${s.model} · ` : ""}${status} · ${s.stepCount} step${s.stepCount === 1 ? "" : "s"}${s.blocked ? ` · ${s.blocked} held back` : ""}${s.score != null ? ` · ${s.score}/10` : ""}` }),
      el("p", { textContent: s.status === "running" || s.status === "waiting" ? s.last || "Starting…" : s.answer || "" }));
  }
  function card(d) {
    const live = d.status === "running" || d.status === "judging";
    const head = el("div", { className: "gp-task-head" }, el("i", { className: `gp-task-dot is-${live ? "running" : d.status === "done" ? "done" : d.status}` }),
      el("b", { textContent: `Duel: ${d.task}` }),
      el("small", { textContent: d.status === "running" ? `${d.category} · racing` : d.status === "judging" ? "Judging…" : `${d.category} · ${since(d.finished ?? d.created)}` }));
    const verdict = d.status === "done" ? el("p", { className: "gp-duel-verdict", textContent: `${d.winner ? `${d.winner} · ${d.sides[d.winner].label} wins${d.picked ? " (your pick)" : ""}.` : "A tie."} ${d.verdict}` }) : null;
    return el("div", { className: `gp-task gp-duel is-${d.status}`, role: "listitem", id: `duel-${d.id}` }, head,
      el("div", { className: "gp-duel-split" }, side(d, "A"), side(d, "B")), verdict,
      el("div", { className: "gp-task-btns" },
        live && d.status === "running" ? tbtn("Stop both", "gp-btn-glass", () => ipc.send("duels:stop", d.id)) : null,
        tbtn(d.status === "done" ? "Open · pick winner" : "Open duel", "gp-btn-primary", () => ipc.send("duels:open", d.id))));
  }

  window.gpDuels = {
    /** The drawer's duel section (live ones first, then the last few finished). */
    cards: () => duels.filter((d) => d.status === "running" || d.status === "judging" || Date.now() - (d.finished ?? d.created) < 24 * 3600e3).slice(0, 4).map(card),
    isDuelJob: (j) => !!j.meta?.duel,
  };
  ipc.on("duels:state", (list) => { duels = Array.isArray(list) ? list : []; if (typeof renderTasks === "function") renderTasks(); });
  ipc.send("duels:get");
})();
