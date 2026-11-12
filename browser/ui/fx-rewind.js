// Rewind & redo in the sidebar (electron/rewind.js): a "Timeline" button under each agent reply whose
// run had steps (the "timeline" event that ends a run), on job cards (ui/app.js jobCard), and the
// banner a "Redo from here" leaves in the restored conversation (the "rewind" event).
// Uses app.js's $ and el: classic scripts share the global scope.
(() => {
  const ipc = window.api;
  const log = $("#log");
  if (!log) return;
  const SVG = '<svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="6" width="17" height="12" rx="2"/><path d="M7.5 6v12M16.5 6v12M3.5 10h4M3.5 14h4M16.5 10h4M16.5 14h4"/></svg>';
  const LOCK = '<svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><rect x="5.5" y="10.5" width="13" height="9" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 017 0v2.5"/></svg>';

  const style = document.createElement("style");
  style.textContent = `
    .gp-rw-btn { display: inline-flex; align-items: center; gap: 6px; margin: 2px 0 8px; padding: 4px 9px 4px 7px; border: 0; border-radius: 8px; cursor: pointer;
      font: 500 11.5px/1 var(--gp-ui); color: var(--gp-text-3); background: transparent; box-shadow: inset 0 0 0 1px var(--gp-line-2); }
    .gp-rw-btn .gp-i { width: 14px; height: 14px; }
    .gp-rw-btn:hover { color: var(--gp-accent-ink); box-shadow: inset 0 0 0 1px var(--gp-line-accent); }
    .gp-rw-note { display: flex; gap: 8px; align-items: flex-start; margin: 6px 0 10px; padding: 9px 11px; border-radius: 12px; font-size: 12px; color: var(--gp-text-2);
      background: var(--gp-accent-tint); box-shadow: inset 0 0 0 1px var(--gp-line-accent); }
    .gp-rw-note .gp-i { flex: none; width: 15px; height: 15px; margin-top: 1px; }`;
  document.head.append(style);

  const open = (runId) => ipc.send("internal:open", `runs/${runId}`);
  const button = (runId, steps) => {
    const b = el("button", { className: "gp-rw-btn", type: "button", title: "Open this run's timeline: scrub its steps, redo from one, copy it as a skill" });
    b.innerHTML = SVG;
    b.append(document.createTextNode(steps ? `Timeline · ${steps} step${steps === 1 ? "" : "s"}` : "Timeline"));
    b.dataset.run = runId;
    b.onclick = () => open(runId);
    return b;
  };
  const banner = (e) => {
    const n = el("div", { className: "gp-rw-note", role: "status" });
    n.innerHTML = e.effects ? LOCK : SVG;
    n.append(el("span", { textContent: `Redoing “${e.title}” from step ${e.step}: the conversation and the page are back where that step left them. Type a new instruction; the steps so far go along as context.${e.effects ? ` ${e.effects === 1 ? "One step" : `${e.effects} steps`} before this sent, bought or deleted something, and that wasn't undone.` : ""}` }));
    n.dataset.rewind = e.runId;
    return n;
  };
  // Puts a node after the reply it belongs to: the run's last agent message, else at the end.
  const place = (node, anchor) => { if (anchor) anchor.after(node); else log.append(node); };

  ipc.on("agent:event", (e) => {
    if (e.type === "timeline") {
      if (log.querySelector(`.gp-rw-btn[data-run="${e.runId}"]`)) return;
      const msgs = log.querySelectorAll(":scope > .gp-msg-agent, .gp-msg-agent");
      place(button(e.runId, e.steps), msgs[msgs.length - 1] ?? null);
    } else if (e.type === "rewind") log.append(banner(e));
  });

  // A saved chat being redrawn (app.js chat:load): its "timeline" and "rewind" events go after the reply
  // they followed (counted by the agent messages before them).
  ipc.on("chat:load", ({ events }) => setTimeout(() => {
    const msgs = [...log.querySelectorAll(".gp-msg-agent")];
    const users = [...log.querySelectorAll(".gp-msg-user")];
    let a = 0, u = 0;
    for (const e of events ?? []) {
      if (e.type === "text") a++;
      else if (e.type === "user") u++;
      else if (e.type === "timeline" || e.type === "rewind") {
        const cands = [msgs[a - 1], users[u - 1]].filter(Boolean);
        const anchor = cands.sort((x, y) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1)).at(0) ?? null;
        place(e.type === "timeline" ? button(e.runId, e.steps) : banner(e), anchor);
      }
    }
  }, 0));

  // For job cards (ui/app.js jobCard): a Timeline button once the job has done something.
  window.gpRewind = {
    jobButton: (j) => (j.kind !== "research" && j.status !== "queued" && (j.steps ?? []).some((s) => s.kind === "tool")
      ? Object.assign(el("button", { className: "gp-btn gp-btn-glass sm gp-task-timeline", type: "button", textContent: "Timeline" }), { onclick: () => open(j.runId ?? `r-${j.id}`) }) // the latest turn of its chat (electron/agent-run.js runJob)
      : null),
  };
})();
