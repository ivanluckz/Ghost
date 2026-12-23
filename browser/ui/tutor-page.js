// The exam simulator's page (electron/tutor.js): ghost://exam (build, take, result, history). Everything
// is built with createElement/textContent: nothing the AI wrote is parsed as HTML. Ghost Render
// (ui/ghost-render*.js) draws the feedback visual. Actions are token-checked POSTs to ghost://exam/api;
// the page polls ghost://exam/state while something is running.
(() => {
  "use strict";
  const B = JSON.parse(document.getElementById("tu-boot").textContent);
  const app = document.getElementById("tu-app");
  const H = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v; else if (k === "text") e.textContent = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (k === "html") throw new Error("no html"); else e.setAttribute(k, v === true ? "" : String(v));
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
    return e;
  };
  /** **bold** → <b>, the rest as text. */
  const rich = (s) => { const f = document.createDocumentFragment(); String(s ?? "").split(/(\*\*[^*]+\*\*)/).forEach((p) => f.append(/^\*\*[^*]+\*\*$/.test(p) ? H("b", { class: "tu-term", text: p.slice(2, -2) }) : p)); return f; };
  const post = (op, data = {}) => fetch("ghost://exam/api", { method: "POST", body: new URLSearchParams({ t: B.token, data: JSON.stringify({ op, ...data }) }) }).then((r) => r.json());
  const state = (id) => fetch(`ghost://exam/state?t=${encodeURIComponent(B.token)}${id ? `&id=${encodeURIComponent(id)}` : ""}`).then((r) => r.json());
  const go = (q) => { location.href = `ghost://exam${q}`; };
  const subjectOf = (name) => B.myp.subjects.find((s) => s.name === name) ?? B.myp.subjects[3];
  const disclaimer = () => H("aside", { class: "tu-integrity", role: "note", "data-testid": "disclaimer" }, H("b", { text: "Practice & feedback only. " }), B.disclaimer.replace(/^Practice and feedback only\.\s*/, ""));
  const fmt = (ms) => { ms = Math.max(0, ms); const s = Math.ceil(ms / 1000), m = Math.floor(s / 60); return `${m}:${String(s % 60).padStart(2, "0")}`; };
  const spinner = (text) => H("div", { class: "tu-wait card" }, H("i", { class: "tu-spin" }), H("p", { text }));
  function grs(lines, host) {
    if (!window.GhostRender || !window.GhostRenderCore || !Array.isArray(lines)) return;
    try { const r = window.GhostRender.create(host, { instant: true, make3d: () => H("div") }); for (const l of lines) { const v = window.GhostRenderCore.validate(l); if (v.el) r.add(v.el); } r.end(); } catch (err) { host.append(H("p", { class: "tu-muted", text: `(visual unavailable: ${err.message})` })); }
  }
  // (Without the missing parts: replaceChildren writes a null out as the word "null".)
  const head = (title, accent, lede) => [H("h1", {}, title, " ", H("span", { text: accent })), lede ? H("p", { class: "lede", text: lede }) : null].filter(Boolean);

  // ================= ghost://exam =================
  function buildView() {
    const pre = B.prefill ?? {};
    let subject = subjectOf(pre.subject ?? B.prefs.subject ?? "Sciences");
    const sel = { criteria: new Set(pre.criteria ?? ["A"]), styles: new Set(pre.styles ?? []), sources: new Map((pre.sources ?? []).map((s) => [`${s.kind}:${s.id}`, s])) };
    const form = H("form", { class: "tu-form", id: "tu-build" });
    const subj = H("select", { id: "tu-subject", "aria-label": "Subject group" }, B.myp.subjects.map((s) => H("option", { value: s.name, text: s.name, selected: s.name === subject.name })));
    const critBox = H("div", { class: "tu-chips", id: "tu-criteria" }), styleBox = H("div", { class: "tu-chips", id: "tu-styles" });
    function paintCriteria() {
      critBox.replaceChildren(...subject.criteria.map((c) => H("label", { class: `tu-chip${sel.criteria.has(c.letter) ? " on" : ""}`, title: c.focus },
        H("input", { type: "checkbox", value: c.letter, checked: sel.criteria.has(c.letter), onchange: (e) => { e.target.checked ? sel.criteria.add(c.letter) : sel.criteria.delete(c.letter); sel.styles.clear(); paintCriteria(); paintStyles(); } }),
        H("b", { text: c.letter }), " ", c.name)));
    }
    function paintStyles() {
      const fit = subject.styles.filter((s) => s.criteria.some((c) => sel.criteria.has(c)));
      const shown = fit.length ? fit : subject.styles;
      if (!sel.styles.size) for (const s of shown) sel.styles.add(s.id);
      styleBox.replaceChildren(...subject.styles.map((s) => H("label", { class: `tu-chip${sel.styles.has(s.id) ? " on" : ""}${shown.includes(s) ? "" : " dim"}`, title: `Practises criteria ${s.criteria.join(", ")}` },
        H("input", { type: "checkbox", value: s.id, checked: sel.styles.has(s.id), onchange: (e) => { e.target.checked ? sel.styles.add(s.id) : sel.styles.delete(s.id); paintStyles(); } }), s.label)));
    }
    subj.onchange = () => { subject = subjectOf(subj.value); sel.criteria = new Set(["A"]); sel.styles.clear(); paintCriteria(); paintStyles(); };
    const radio = (name, items, cur) => H("div", { class: "tu-seg", role: "radiogroup" }, items.map(([v, label]) => H("label", {}, H("input", { type: "radio", name, value: v, checked: String(v) === String(cur) }), H("span", { text: label }))));
    // Sources
    const libList = H("div", { class: "tu-srcs", id: "tu-lib" });
    const search = H("input", { class: "tu-input", placeholder: "Search your Library", "aria-label": "Search your Library", oninput: () => paintLib() });
    function paintLib() {
      const q = search.value.trim().toLowerCase();
      const items = B.library.filter((x) => !q || x.title.toLowerCase().includes(q)).slice(0, 30);
      libList.replaceChildren(...(items.length ? items.map((x) => { const key = `library:${x.id}`; return H("label", { class: "tu-src" }, H("input", { type: "checkbox", checked: sel.sources.has(key), "data-id": x.id,
        onchange: (e) => (e.target.checked ? sel.sources.set(key, { kind: "library", id: x.id, title: x.title }) : sel.sources.delete(key)) }), H("span", { text: x.title }), H("small", { text: (x.tags ?? []).slice(0, 3).join(" · ") || x.kind })); })
        : [H("p", { class: "tu-muted", text: B.library.length ? "Nothing matches." : "Your Library is empty: notes, flashcards and reports you save show up here." })]));
    }
    const topic = H("input", { class: "tu-input", id: "tu-topic", placeholder: "e.g. Rates of reaction", value: pre.topic ?? "", maxlength: 200 });
    const notes = H("textarea", { class: "tu-input", id: "tu-notes", rows: 4, placeholder: "Paste notes (optional)" }, pre.notes ?? "");
    const urls = H("textarea", { class: "tu-input", id: "tu-urls", rows: 2, placeholder: "Links to read, one per line (optional)" });
    const opt = (id, label, sub, on) => H("label", { class: "tu-opt" }, H("input", { type: "checkbox", id, checked: on }), H("span", {}, H("b", { text: label }), H("small", { text: sub })));
    const err = H("p", { class: "tu-err", id: "tu-err", role: "alert" });
    const btn = H("button", { class: "gp-btn gp-btn-primary", type: "submit", id: "tu-create", text: "Build my practice exam" });
    form.append(
      H("section", { class: "card tu-box" }, H("h2", { text: "1. Subject and criteria" }), H("div", { class: "tu-row" }, subj), critBox, H("h3", { text: "Question styles" }), styleBox),
      H("section", { class: "card tu-box" }, H("h2", { text: "2. Topic and your sources" }), H("p", { class: "tu-muted", text: "Questions are written only from these. Anything extra (data, sources, extracts) is fictional and labelled so." }),
        H("label", { class: "tu-field" }, H("span", { text: "Topic" }), topic),
        H("div", { class: "tu-field" }, H("span", { text: "From your Library" }), search, libList), H("label", { class: "tu-field" }, H("span", { text: "Pasted notes" }), notes), H("label", { class: "tu-field" }, H("span", { text: "Links" }), urls)),
      H("section", { class: "card tu-box" }, H("h2", { text: "3. Length and difficulty" }), radio("minutes", B.lengths.map((m) => [m, `${m} min`]), pre.minutes ?? 30),
        radio("difficulty", Object.entries(B.difficulties), pre.difficulty ?? "standard"),
        H("div", { class: "tu-opts" }, opt("tu-lock", "Lock distractions", "Mutes other tabs, gaming mode off (all restored after)", pre.lock ?? B.prefs.lock),
          opt("tu-invig", "Ghost invigilator", "The ghost sits in the corner and warns you at half time, 10 min and 1 min", pre.invigilator ?? B.prefs.invigilator),
          opt("tu-voice", "Spoken time warnings", "In the natural voice", pre.voice ?? B.prefs.voice))),
      err, H("div", { class: "tu-actions" }, btn, H("a", { class: "gp-btn gp-btn-ghost", href: "ghost://exam?view=history", text: "History" })));
    form.onsubmit = async (e) => {
      e.preventDefault();
      const sources = [...sel.sources.values()];
      const spec = { subject: subject.name, criteria: [...sel.criteria], styles: [...sel.styles], minutes: Number(form.querySelector("[name=minutes]:checked")?.value), difficulty: form.querySelector("[name=difficulty]:checked")?.value,
        topic: topic.value, notes: notes.value, urls: urls.value.split(/\s+/).filter(Boolean), sources, lock: form.querySelector("#tu-lock").checked, invigilator: form.querySelector("#tu-invig").checked, voice: form.querySelector("#tu-voice").checked };
      btn.disabled = true; err.textContent = "";
      const r = await post("create", { spec }).catch((x) => ({ ok: false, errors: [String(x)] }));
      if (!r.ok) { err.textContent = (r.errors ?? [r.error]).join(" "); btn.disabled = false; return; }
      go(`?view=take&id=${encodeURIComponent(r.id)}`);
    };
    app.replaceChildren(...head("Exam", "simulator", "A timed MYP-style practice exam from your own notes, marked against the criteria you choose."), disclaimer(), form);
    paintCriteria(); paintStyles(); paintLib();
  }

  function stimulus(s) {
    if (!s) return null;
    const box = H("figure", { class: `tu-stim k-${s.kind}` }, H("figcaption", {}, H("b", { text: s.title || "Stimulus" }), H("small", { text: " · fictional, written for this practice exam" })));
    if (s.origin) box.append(H("p", { class: "tu-origin", text: `Origin: ${s.origin}` }));
    if (s.text) box.append(...s.text.split(/\n+/).map((p) => H("p", { text: p })));
    if (s.rows) box.append(H("table", {}, s.columns?.length ? H("thead", {}, H("tr", {}, s.columns.map((c) => H("th", { text: c })))) : null, H("tbody", {}, s.rows.map((r) => H("tr", {}, r.map((c) => H("td", { text: c })))))));
    return box;
  }

  async function takeView() {
    let rec = B.record, timer = null, saveT = null, dirty = {}, submitting = false;
    const answers = { ...(rec?.answers ?? {}) };
    async function save() { const send = dirty; dirty = {}; if (!Object.keys(send).length) return; const r = await post("save", { id: rec.id, answers: send }).catch(() => null); const el = document.getElementById("tu-saved"); if (el && r?.ok) { el.textContent = `Saved ${new Date(r.savedAt).toLocaleTimeString()}`; el.dataset.saved = String(r.savedAt); } }
    async function submit(auto) {
      if (submitting) return; submitting = true;
      clearTimeout(saveT); saveT = null;
      await post("submit", { id: rec.id, answers }).catch(() => null);
      paint({ ...rec, phase: "marking" });
      poll();
    }
    function paint(r) {
      rec = r;
      clearInterval(timer);
      if (!r) return app.replaceChildren(...head("Practice", "exam", "That practice exam isn't here any more."), H("a", { class: "gp-btn gp-btn-glass", href: "ghost://exam", text: "Build a new one" }));
      if (r.phase === "done") return go(`?view=result&id=${encodeURIComponent(r.id)}`);
      if (r.phase === "generating") return app.replaceChildren(...head("Writing your", "exam", `${r.spec.subject} · criteria ${r.spec.criteria.join(", ")} · ${r.spec.minutes} minutes`), disclaimer(), spinner("Writing original practice questions from your notes…"));
      if (r.phase === "marking") return app.replaceChildren(...head("Marking", "now", "Against the criteria's descriptors, quoting your own words."), disclaimer(), spinner("Marking your answers (indicative practice bands)…"));
      if (r.phase === "error") return app.replaceChildren(...head("Something went", "wrong"), H("p", { class: "tu-err", text: r.error }), H("a", { class: "gp-btn gp-btn-glass", href: "ghost://exam", text: "Try again" }));
      const ex = r.exam;
      if (r.phase === "ready") {
        return app.replaceChildren(...head(ex.title, "", ex.instructions), disclaimer(), H("section", { class: "card tu-box tu-ready" },
          H("ul", { class: "tu-facts" }, H("li", { text: `${r.spec.subject}` }), H("li", { text: `Criteria ${r.spec.criteria.map((c) => `${c} ${r.spec.criteriaNames?.[c] ?? ""}`).join(", ")}` }),
            H("li", { text: `${ex.questions.length} questions · ${ex.totalMarks} marks · ${r.spec.minutes} minutes` }), H("li", { text: r.spec.lock ? "Distractions locked while it runs" : "Distractions not locked" }), H("li", { text: r.spec.invigilator ? "The ghost invigilates" : "No invigilator" })),
          H("button", { class: "gp-btn gp-btn-primary", id: "tu-start", text: "Start the exam", onclick: async (e) => { e.target.disabled = true; await post("start", { id: r.id }); paint((await state(r.id)).record); } })));
      }
      // running: the exam itself
      const clock = H("b", { id: "tu-clock", class: "tu-clock", text: fmt(r.endsAt - Date.now()) });
      const bar = H("i", { class: "tu-bar" });
      const top = H("header", { class: "tu-examhead" }, H("div", {}, H("b", { class: "tu-ex-title", text: ex.title }), H("small", { text: ` ${r.spec.subject} · ${ex.totalMarks} marks` })),
        H("span", { class: "tu-saved", id: "tu-saved", text: r.savedAt ? `Saved ${new Date(r.savedAt).toLocaleTimeString()}` : "Answers save as you type" }), clock,
        H("button", { class: "gp-btn gp-btn-primary sm", id: "tu-submit", type: "button", text: "Submit", onclick: () => { if (confirm("Submit your answers for marking?")) submit(false); } }), H("div", { class: "tu-progress" }, bar));
      const qs = ex.questions.map((q) => {
        const ta = H("textarea", { class: "tu-answer", "data-n": q.n, rows: Math.min(14, 3 + q.marks), placeholder: "Your answer, in your own words", spellcheck: "true" }, answers[q.n] ?? "");
        ta.addEventListener("input", () => { answers[q.n] = ta.value; dirty[q.n] = ta.value; if (!saveT) saveT = setTimeout(() => { saveT = null; save(); }, 700); }); // at most every 0.7 s while typing, not only after a pause
        return H("article", { class: "card tu-q", id: `q${q.n}` }, H("div", { class: "tu-qhead" }, H("span", { class: "tu-qn", text: `${q.n}` }), H("span", { class: "tu-crit", text: `Criterion ${q.criterion}` }), H("span", { class: "tu-marks", text: `[${q.marks}]` })),
          H("p", { class: "tu-prompt" }, rich(q.prompt)), stimulus(q.stimulus), ta);
      });
      app.replaceChildren(top, H("p", { class: "tu-integrity sm" }, "Practice exam: original questions written from your notes, not a real IB paper. Your answers are yours; feedback won't rewrite them."), ...qs);
      const tick = () => { const left = r.endsAt - Date.now(); clock.textContent = fmt(left); bar.style.width = `${Math.min(100, 100 * (1 - left / r.durationMs))}%`; clock.classList.toggle("low", left < 60000 * (r.durationMs / (r.spec.minutes * 60000))); if (left <= 0) { clearInterval(timer); save(); poll(); } };
      tick(); timer = setInterval(tick, 250);
      for (const w of r.invigilator ?? []) seen.add(`${w.id}:${w.at}`);
    }
    const seen = new Set();
    function toast(text) { const t = H("div", { class: "tu-toast", role: "status", text }); document.body.append(t); setTimeout(() => t.remove(), 6000); }
    async function poll() {
      const r = (await state(rec.id).catch(() => null))?.record;
      if (!r) return setTimeout(poll, 1500);
      if (rec.phase === "running" && r.phase === "running") { for (const w of r.invigilator ?? []) { const k = `${w.id}:${w.at}`; if (!seen.has(k)) { seen.add(k); if (w.id !== "start") toast(`👓 ${w.text}`); } } return setTimeout(poll, 1000); }
      if (r.phase !== rec.phase) paint(r);
      if (!["done", "error"].includes(r.phase)) setTimeout(poll, 900);
    }
    paint(rec);
    poll();
    window.__tutor = { answers, save: () => save(), submit: () => submit(false) };
  }

  function resultView() {
    const r = B.record;
    if (!r || r.phase !== "done") return go(r ? `?view=take&id=${encodeURIComponent(r.id)}` : "");
    const res = r.result;
    const bands = H("section", { class: "card tu-box tu-bands", id: "tu-bands" }, H("h2", {}, "Indicative practice bands ", H("small", { text: "(an estimate for practice: your teacher decides real levels)" })),
      res.criteria.map((c) => H("div", { class: "tu-band", "data-letter": c.letter }, H("span", { class: "tu-bl", text: c.letter }), H("span", { class: "tu-bn", text: c.name }),
        H("span", { class: "tu-meter" }, H("i", { style: `width:${((c.band ?? 0) / 8) * 100}%` })), H("b", { class: "tu-bv", text: c.band == null ? "–" : `${c.band}/8` }), H("small", { text: c.range ? `band ${c.range} · ${c.word}` : "" }))),
      res.grade ? H("p", { class: "tu-muted", text: `${res.grade.label}: ${res.grade.grade} (total ${res.grade.total}/32)` }) : null,
      H("p", { class: "tu-muted", text: `Marks ${res.marks.got}/${res.marks.of}${r.timeUp ? " · submitted when time ran out" : ""}` }), res.summary ? H("p", { text: res.summary }) : null);
    const vis = H("section", { class: "card tu-box tu-visual", id: "tu-visual" });
    grs(r.grs, vis);
    const per = res.criteria.map((c) => H("section", { class: "card tu-box tu-crit-fb" }, H("h3", { text: `${c.letter} ${c.name}` }),
      c.strengths.length ? H("div", {}, H("h4", { text: "Strengths" }), H("ul", {}, c.strengths.map((s) => H("li", { text: s })))) : null,
      c.gaps.length ? H("div", {}, H("h4", { text: "Gaps" }), H("ul", {}, c.gaps.map((s) => H("li", { text: s })))) : null,
      c.evidence.length ? H("div", { class: "tu-quotes" }, H("h4", { text: "In your words" }), c.evidence.map((q) => H("blockquote", { text: `“${q}”` }))) : null,
      c.higher ? H("p", { class: "tu-higher" }, H("b", { text: "What a higher band would include: " }), c.higher) : null));
    const qs = H("section", { class: "card tu-box" }, H("h2", { text: "Question by question" }), r.exam.questions.map((q) => { const m = res.questions.find((x) => x.n === q.n) ?? {}; return H("details", { class: "tu-qr" },
      H("summary", {}, H("b", { text: `${q.n}. ` }), H("span", { class: "tu-qt" }, rich(q.prompt)), H("span", { class: "tu-marks", text: ` ${m.marks ?? "?"}/${q.marks}` })), H("p", { class: "tu-yours" }, H("b", { text: "Your answer: " }), r.answers[q.n] || "(no answer)"),
      m.feedback ? H("p", { text: m.feedback }) : null, m.quote ? H("blockquote", { text: `“${m.quote}”` }) : null); }));
    const next = res.next.length ? H("section", { class: "card tu-box" }, H("h2", { text: "Next steps" }), H("ol", {}, res.next.map((s) => H("li", { text: s })))) : null;
    const weakest = res.weakest;
    app.replaceChildren(...head("Your", "feedback", `${r.spec.subject}${r.spec.topic ? ` · ${r.spec.topic}` : ""} · ${r.spec.minutes} minutes`), disclaimer(), bands, vis, ...per, qs,
      ...[next, r.libraryId ? H("p", { class: "tu-muted", id: "tu-lib-saved", text: "Saved to your Library as a practice exam." }) : null].filter(Boolean),
      H("div", { class: "tu-actions" }, H("a", { class: "gp-btn gp-btn-primary", href: `ghost://exam?retake=${encodeURIComponent(r.id)}`, text: "Retake (new questions)" }),
        weakest ? H("a", { class: "gp-btn gp-btn-glass", id: "tu-focus", href: `ghost://exam?focus=${encodeURIComponent(r.id)}`, text: `Focus on criterion ${weakest}` }) : null,
        H("a", { class: "gp-btn gp-btn-ghost", href: "ghost://exam?view=history", text: "History" })));
  }

  function historyView() {
    const list = B.history ?? [];
    app.replaceChildren(...head("Practice exam", "history"), disclaimer(), H("section", { class: "card tu-box" }, list.length ? list.map((x) => H("a", { class: "tu-hist", href: `ghost://exam?view=${x.phase === "done" ? "result" : "take"}&id=${encodeURIComponent(x.id)}` },
      H("b", { text: `${x.subject}${x.topic ? ` — ${x.topic}` : ""}` }), H("small", { text: `${new Date(x.created).toLocaleString()} · ${x.minutes} min · criteria ${x.criteria.join(", ")} · ${x.phase}` }),
      x.bands ? H("span", { class: "tu-hbands", text: x.bands.map((b) => `${b.letter} ${b.band ?? "–"}/8`).join("  ") }) : null)) : H("p", { class: "tu-muted", text: "No practice exams yet." })),
      H("a", { class: "gp-btn gp-btn-primary", href: "ghost://exam", text: "New practice exam" }));
  }

  // ---------- Route ----------
  try {
    ({ build: buildView, take: takeView, result: resultView, history: historyView }[B.view] ?? buildView)();
  } catch (err) { app.replaceChildren(H("p", { class: "tu-err", text: `The page failed: ${err.message}` })); console.error(err); }
})();
