// Plan preview & edit (electron/plans.js): before a multi-step task runs, its plan shows as a card
// in the sidebar (or, for a background task, in the Tasks drawer). Steps can be edited in place,
// dragged (or Alt+↑/↓) into another order, deleted and added; then Run plan or Cancel. While the
// task runs the card ticks steps off as the agent reports them (plan_progress).
// The Plan row in the composer's options sets the mode for the next message; right-click it for the default.
// Uses app.js's globals: $, el, icon, ipc, add, noteLine, clip, running, prompt, autosize, showTasks.
(() => {
  const LABEL = { always: "on", auto: "auto", never: "off" }; // shown after "Plan" in the composer's options popover
  const TITLE = { always: "Show the plan before this task", auto: "Show the plan for long tasks", never: "Don't show a plan" };
  let defaultMode = "auto";
  let override = null; // this message's mode, from the chip; cleared once it's sent
  let seq = 0; // the latest request being planned (an older answer is dropped)
  let liveCard = null; // the sidebar card of the plan that's running

  // ---------- The Plan chip ----------
  // A row in the composer's options popover (ui/app.js), after Background; click cycles auto → on → off.
  const chip = el("button", { id: "plan-toggle", className: "gp-ctx gp-bg gp-plan-chip gp-opt", type: "button", ariaPressed: "false" },
    svgPlan(), el("span", { className: "gp-opt-l", textContent: "Plan" }), el("span", { className: "gp-plan-chip-l gp-opt-v" }));
  $("#bg-toggle")?.after(chip);
  const mode = () => override ?? defaultMode;
  function renderChip() {
    chip.querySelector(".gp-plan-chip-l").textContent = LABEL[mode()];
    chip.dataset.mode = mode();
    chip.setAttribute("aria-pressed", String(override != null));
    chip.title = `${TITLE[mode()]}${override ? " (this message)" : ""}. Right-click to change the default.`;
  }
  chip.onclick = () => {
    const order = ["auto", "always", "never"];
    const next = order[(order.indexOf(mode()) + 1) % order.length];
    override = next === defaultMode ? null : next;
    renderChip();
  };
  chip.oncontextmenu = (e) => { e.preventDefault(); ipc.send("plan:menu"); };
  ipc.invoke("plan:mode").then((m) => { defaultMode = m; renderChip(); }).catch(() => {});
  ipc.on("plan:mode", (m) => { defaultMode = m; if (override === m) override = null; renderChip(); });
  renderChip();

  function svgPlan() {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("class", "gp-i"); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true");
    s.innerHTML = '<path d="M9 6.5h10M9 12h10M9 17.5h10"></path><path d="M4.5 6.5l1 1 2-2M4.5 12l1 1 2-2M4.5 17.5l1 1 2-2"></path>';
    return s;
  }

  // ---------- The card ----------
  function stepRow(text) {
    const txt = el("div", { className: "gp-plan-txt", contentEditable: "plaintext-only", spellcheck: false, textContent: text, ariaLabel: "Step" });
    const li = el("li", { className: "gp-plan-step", draggable: true },
      el("span", { className: "gp-plan-grip", title: "Drag to reorder (or Alt+↑/↓)", ariaHidden: "true" }, "⋮⋮"),
      el("span", { className: "gp-plan-n" }), txt,
      el("button", { className: "gp-plan-del", type: "button", title: "Delete this step", ariaLabel: "Delete this step", onclick: () => { const ol = li.parentNode; li.remove(); renumber(ol); } }, icon("x")));
    txt.onkeydown = (e) => {
      if (e.key === "Enter") { e.preventDefault(); txt.blur(); }
      if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        const sib = e.key === "ArrowUp" ? li.previousElementSibling : li.nextElementSibling;
        if (sib) { e.key === "ArrowUp" ? sib.before(li) : sib.after(li); renumber(li.parentNode); txt.focus(); }
      }
    };
    // Dragging the row (not while editing its text) moves it.
    txt.addEventListener("mousedown", () => { li.draggable = false; });
    txt.addEventListener("blur", () => { li.draggable = !li.closest(".gp-plan")?.classList.contains("is-running"); });
    li.addEventListener("dragstart", (e) => { li.classList.add("is-drag"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", ""); });
    li.addEventListener("dragend", () => { li.classList.remove("is-drag"); renumber(li.parentNode); });
    return li;
  }
  function renumber(ol) {
    if (!ol) return;
    [...ol.children].forEach((li, i) => { li.querySelector(".gp-plan-n").textContent = `${i + 1}`; });
    ol.closest(".gp-plan")?.querySelector(".gp-plan-run")?.toggleAttribute("disabled", !ol.children.length);
  }
  function listOf(steps) {
    const ol = el("ol", { className: "gp-plan-list" }, ...steps.map(stepRow));
    ol.addEventListener("dragover", (e) => {
      const dragging = ol.querySelector(".is-drag");
      if (!dragging) return;
      e.preventDefault();
      const after = [...ol.children].find((li) => li !== dragging && e.clientY < li.getBoundingClientRect().top + li.offsetHeight / 2);
      ol.insertBefore(dragging, after ?? null);
    });
    ol.addEventListener("drop", (e) => { e.preventDefault(); renumber(ol); });
    renumber(ol);
    return ol;
  }
  const stepsOf = (card) => [...card.querySelectorAll(".gp-plan-txt")].map((n) => n.textContent.replace(/\s+/g, " ").trim()).filter(Boolean);

  /** An editable plan card. onRun(steps) / onCancel(). */
  function planCard({ steps, title = "Ghost-Prime's plan", runLabel = "Run plan", onRun, onCancel }) {
    const ol = listOf(steps);
    const addBtn = el("button", { className: "gp-plan-add", type: "button", onclick: () => {
      const li = stepRow("");
      ol.append(li); renumber(ol);
      li.querySelector(".gp-plan-txt").focus();
    } }, "+ Add a step");
    const card = el("section", { className: "gp-ask gp-plan", role: "group", ariaLabel: title },
      el("div", { className: "gp-ask-head" }, svgPlan(), el("p", { className: "gp-kicker", textContent: title })),
      el("p", { className: "gp-plan-help", textContent: "Edit, drag to reorder, or remove steps, then run it." }),
      ol, addBtn,
      el("div", { className: "gp-plan-btns" },
        el("button", { className: "gp-btn gp-btn-ghost sm gp-plan-cancel", type: "button", textContent: "Cancel", onclick: () => { onCancel(); } }),
        el("button", { className: "gp-btn gp-btn-primary sm gp-plan-run", type: "button", onclick: () => {
          const s = stepsOf(card);
          if (s.length) onRun(s);
        } }, icon("play"), runLabel)));
    renumber(ol);
    return card;
  }

  /** The card turns into the running plan: steps ticked off, the current one highlighted. */
  function toRunning(card, steps) {
    card.classList.add("is-running");
    card.querySelector(".gp-kicker").textContent = "Running the plan";
    card.querySelector(".gp-plan-help").remove();
    card.querySelector(".gp-plan-add").remove();
    card.querySelector(".gp-plan-btns").remove();
    card.querySelector(".gp-plan-list").replaceWith(el("ol", { className: "gp-plan-list" }, ...steps.map((t, i) =>
      el("li", { className: `gp-plan-step${i ? "" : " is-current"}` }, el("span", { className: "gp-plan-st" }, el("i", { className: "gp-plan-dot" })),
        el("span", { className: "gp-plan-n", textContent: `${i + 1}` }), el("div", { className: "gp-plan-txt", textContent: t }), el("small", { className: "gp-plan-note" })))));
  }
  function showProgress(card, state) {
    const rows = [...card.querySelectorAll(".gp-plan-step")];
    const cur = state.findIndex((s) => !s.done);
    state.forEach((s, i) => {
      const li = rows[i];
      if (!li) return;
      li.classList.toggle("is-done", !!s.done);
      li.classList.toggle("is-current", i === cur && !card.classList.contains("is-finished"));
      li.querySelector(".gp-plan-st").replaceChildren(s.done ? icon("check") : el("i", { className: "gp-plan-dot" }));
      li.querySelector(".gp-plan-note").textContent = s.note ?? "";
    });
    const done = state.filter((s) => s.done).length;
    card.querySelector(".gp-kicker").textContent = card.classList.contains("is-finished")
      ? (done === state.length ? "Plan complete" : `Plan · ${done} of ${state.length} steps done`)
      : `Running the plan · ${done} of ${state.length}`;
  }
  function resolve(card, text) {
    card.dataset.resolved = "1";
    card.replaceWith(el("div", { className: "gp-resolved no", role: "status" },
      el("span", { className: "gp-resolved-ic" }, icon("x")), el("span", { className: "what" }, el("b", { textContent: text })),
      el("time", { textContent: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) })));
  }
  // An unanswered plan in the sidebar goes when another message is sent.
  const dropOpen = () => { for (const c of document.querySelectorAll("#log .gp-plan:not(.is-running):not([data-resolved])")) resolve(c, "Plan replaced"); };

  let lastState = null;
  ipc.on("plan:state", (st) => {
    if (!liveCard) return;
    if (!st) return; // a task without a plan
    lastState = st.steps;
    showProgress(liveCard, st.steps);
  });
  ipc.on("agent:status", (s) => {
    if (s.running || !liveCard?.classList.contains("is-running") || liveCard.dataset.started !== "1") return;
    liveCard.classList.add("is-finished");
    if (lastState) showProgress(liveCard, lastState);
    else liveCard.querySelector(".gp-kicker").textContent = "Plan finished";
    liveCard = null; lastState = null;
  });
  ipc.on("agent:status", (s) => { if (s.running && liveCard?.classList.contains("is-running")) liveCard.dataset.started = "1"; });

  // Asks main whether this request gets a plan; shows "Planning…" if that takes a moment.
  async function fetchPlan(text, where) {
    const my = ++seq;
    const m = mode();
    override = null;
    renderChip();
    if (m === "never") return { my, steps: null };
    const wait = el("div", { className: "gp-note-line gp-plan-wait" }, el("i", { className: "gp-spin" }), "Planning…");
    const t = setTimeout(() => where(wait), 180);
    let r = { steps: null };
    try { r = await ipc.invoke("plan:make", { text, mode: m }); } catch {}
    clearTimeout(t);
    wait.remove();
    return { my, steps: my === seq ? r.steps : undefined };
  }

  const BG = /^\s*in the background[,:]?\s*/i;
  const bgSlot = () => {
    let slot = $("#plan-tasks");
    if (!slot) { slot = el("div", { id: "plan-tasks" }); $("#tasks-list").before(slot); }
    return slot;
  };

  /** A background task's plan, in the Tasks drawer. Starts the job on Run. */
  async function planBackground(text, fallback) {
    const { steps } = await fetchPlan(text, (n) => bgSlot().append(n));
    if (steps === undefined) return;
    if (!steps) return fallback();
    showTasks(true);
    const card = planCard({ steps, title: `Plan for a background task: ${clip(text, 40)}`, runLabel: "Start in the background",
      onRun: (s) => { card.remove(); ipc.send("jobs:start", { prompt: text, plan: s }); noteLine(`Started in the background: ${clip(text, 60)}. Follow it in Tasks.`, "play"); },
      onCancel: () => { card.remove(); noteLine("Background task cancelled", "x"); } });
    card.classList.add("gp-plan-bg");
    bgSlot().append(card);
    card.querySelector(".gp-plan-run").focus();
  }

  window.gpPlan = {
    /** sendPrompt: true when the plan flow takes the message (it sends agent:send / plan:run itself). */
    send(text) {
      dropOpen();
      if (mode() === "never") { override = null; renderChip(); return false; }
      if (BG.test(text)) {
        const task = text.replace(BG, "").trim();
        planBackground(task || text, () => ipc.send("agent:send", text));
        return true;
      }
      fetchPlan(text, (n) => add(n)).then(({ steps }) => {
        if (steps === undefined) return;
        if (!steps) return ipc.send("agent:send", text);
        const card = planCard({ steps,
          onRun: (s) => {
            if (running) return;
            toRunning(card, s);
            liveCard = card; lastState = null;
            ipc.send("plan:run", { text, steps: s });
          },
          onCancel: () => { resolve(card, "Plan cancelled · nothing was done"); prompt.focus(); } });
        add(card);
        card.querySelector(".gp-plan-run").focus();
      });
      return true;
    },
    /** chat:load (ui/app.js): the sidebar is redrawn for another chat; the live card was this one's. */
    reset() { liveCard = null; lastState = null; },
    /** chat:load: a run's approved plan as its card; live: the run is still going (main sends plan:state next). */
    replay(steps, { live = false } = {}) {
      if (!steps?.length) return null;
      const card = planCard({ steps, onRun: () => {}, onCancel: () => {} });
      toRunning(card, steps);
      if (live) { liveCard = card; lastState = null; card.dataset.started = "1"; }
      else { card.classList.add("is-finished"); card.querySelector(".gp-kicker").textContent = "Plan"; card.querySelectorAll(".is-current").forEach((n) => n.classList.remove("is-current")); }
      return card;
    },
    /** startBackground: true when the plan flow takes it. */
    background(text) {
      if (mode() === "never") { override = null; renderChip(); return false; }
      planBackground(text, () => { ipc.send("jobs:start", { prompt: text }); noteLine(`Started in the background: ${clip(text, 60)}. Follow it in Tasks.`, "play"); });
      return true;
    },
    /** jobCard: a background job's plan with its progress. */
    jobPlan(j) {
      const cur = j.plan.findIndex((s) => !s.done);
      const live = ["running", "waiting", "queued"].includes(j.status);
      return el("ol", { className: "gp-plan-list gp-plan-job" }, ...j.plan.map((s, i) =>
        el("li", { className: `gp-plan-step${s.done ? " is-done" : ""}${live && i === cur ? " is-current" : ""}` },
          el("span", { className: "gp-plan-st" }, s.done ? icon("check") : el("i", { className: "gp-plan-dot" })),
          el("span", { className: "gp-plan-n", textContent: `${i + 1}` }), el("div", { className: "gp-plan-txt", textContent: s.text }))));
    },
  };
})();
