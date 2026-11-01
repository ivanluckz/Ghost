import { ipcMain } from "electron";
import { Companions, TEMPLATES, COMPANION_COLORS, companionPrompt, companionToCode, companionFromCode } from "../src/companions.js";
import { describeWhen } from "./schedules.js";
import { internalKit as K } from "./internal.js";
import { companionLooks, crewEmit, lookFields, lookFromForm, LOOK_STYLE } from "./companion-looks.js"; // each companion's own little ghost (electron/ghost-crew.js)

// Companions in the app (the store, templates and briefs are in src/companions.js):
//   · "@Iris …" or "Ask Inbox Iris …" in the sidebar runs as that companion (route, from main.js runTask)
//   · Run / background runs and the agent's ask_companion start a background job (electron/jobs.js)
//   · a companion's schedule is an ordinary schedule (electron/schedules.js); runJob asks
//     jobPrompt() for the brief at run time, so edits and new notes always count
//   · electron/triggers.js, when present, gets a "companion" action
//   · ghost://companions: the gallery, the form, history, sharing
// Every run lands in the companion's history; REMEMBER: lines in its reply become its notes.
//
// ctx: { dir, jobs, schedules, skills, send, openInternal, copy, ask(payload) }

export function setupCompanions(ctx) {
  const { jobs, schedules } = ctx;
  const store = new Companions(ctx.dir);
  const looks = companionLooks(ctx.dir); // its ghost's colour, accessories and voice (electron/companion-looks.js)
  const tracked = new Map(); // job id → run id
  const changed = () => ctx.send?.("companions:state", uiState());
  store.onChange = changed;
  const uiState = () => ({ list: store.list().map(({ id, name, emoji, color, role, enabled }) => ({ id, name, emoji, color, role, enabled })) });

  // ---------- Schedules: one per companion that has one, kept in step with it ----------
  function syncSchedule(c) {
    if (c.scheduleId && schedules.find(c.scheduleId)) schedules.remove(c.scheduleId);
    c.scheduleId = null;
    if (c.schedule && c.enabled) c.scheduleId = schedules.add({ title: `${c.emoji} ${c.name}`, prompt: c.task || "Do your usual job.", when: c.schedule }).id;
    store.save();
  }
  const bySchedule = (sid) => sid && store.list().find((c) => c.scheduleId === sid);

  /** The prompt a background job runs with: the brief for a companion's scheduled job, else null. */
  function jobPrompt(job) {
    const c = bySchedule(job.scheduleId);
    if (!c || tracked.has(job.id)) return null;
    tracked.set(job.id, store.startRun(c.id, { task: job.prompt, via: "schedule", jobId: job.id }).id);
    crewEmit("start", { companion: c, via: "schedule", jobId: job.id });
    return companionPrompt(c, job.prompt, { via: "schedule" });
  }

  // Background jobs report back into the history as they finish.
  jobs.on("change", () => {
    for (const [jobId, runId] of tracked) {
      const j = jobs.jobs.find((x) => x.id === jobId);
      if (!j) { store.updateRun(runId, { status: "stopped" }); tracked.delete(jobId); continue; }
      if (["done", "error", "stopped"].includes(j.status)) {
        store.updateRun(runId, { status: j.status, text: j.text, error: j.error });
        tracked.delete(jobId);
      }
    }
  });

  /** Runs a companion as a background job. via: "background" | "agent" | "trigger". */
  function runInBackground(c, task, { via = "background", event = null } = {}) {
    const t = String(task ?? "").trim() || c.task;
    const job = jobs.start({ prompt: companionPrompt(c, t, { via, event }), title: `${c.emoji} ${c.name}: ${t || "usual job"}`, source: "companion" });
    tracked.set(job.id, store.startRun(c.id, { task: t, via, jobId: job.id }).id);
    crewEmit("start", { companion: c, via, jobId: job.id }); // its ghost pops in (electron/ghost-crew.js follows the job)
    return job;
  }

  /**
   * For the sidebar (main.js runTask): a request addressed to a companion → what to run and
   * how to follow it. Null for any other request.
   */
  function route(text) {
    const m = store.mention(text);
    if (!m) return null;
    const { companion: c, task } = m;
    const run = store.startRun(c.id, { task: task || c.task, via: "sidebar" });
    let last = "", error = null, stopped = false;
    crewEmit("start", { companion: c, via: "sidebar", runId: run.id }); // its ghost pops in next to the buddy (electron/ghost-crew.js)
    return {
      companion: c,
      prompt: companionPrompt(c, task, { via: "sidebar" }),
      watch: (onEvent) => (e) => {
        if (e.type === "text") { last = e.text; crewEmit("text", { id: c.id, text: e.text }); }
        else if (e.type === "error") error = e.message;
        else if (e.type === "result" && e.subtype === "stopped") stopped = true;
        onEvent(e);
      },
      finish: () => {
        const status = stopped ? "stopped" : error && !last ? "error" : "done";
        crewEmit("done", { id: c.id, status, text: last, error });
        return store.updateRun(run.id, { status, text: last, error });
      },
    };
  }

  /** A request typed with Background on: true when a companion took it. */
  function startFromPrompt(text) {
    const m = store.mention(text);
    if (!m) return false;
    runInBackground(m.companion, m.task);
    return true;
  }

  // ---------- Triggers (electron/triggers.js, when it exists): a "companion" action ----------
  function onTrigger(action = {}, event = null) {
    const c = store.find(action.id ?? action.companionId ?? action.name);
    if (!c) throw new Error(`There's no companion "${action.id ?? action.name ?? ""}".`);
    if (!c.enabled) return null; // paused: automatic runs wait
    return runInBackground(c, action.task || c.onTrigger || c.task, { via: "trigger", event });
  }
  // engine: the Triggers instance (its registerAction(type, fn(action, data, trigger) → text)); main.js passes it.
  const hookTriggers = (engine) => {
    if (typeof engine?.registerAction !== "function") return false;
    engine.registerAction("companion", (action, data, trigger) => {
      const job = onTrigger(action, { trigger: trigger?.name, ...data });
      const c = store.find(action.id ?? action.companionId ?? action.name);
      return job ? `Started ${c.emoji} ${c.name} in the background.` : `${c.name} is paused, so it didn't run.`;
    });
    return true;
  };

  // ---------- What the agent's tools do (src/tools.js ask_companion, create_companion) ----------
  const toolsApi = {
    list: () => store.list().map((c) => `- ${c.emoji} ${c.name} (@${c.name.split(/\s+/).pop()}): ${c.role || "no role"}${c.enabled ? "" : " (paused)"}`).join("\n") || "No companions yet.",
    ask: ({ name, task }) => {
      const c = store.find(name);
      if (!c) throw new Error(`There's no companion called "${name}". Companions:\n${toolsApi.list()}`);
      const job = runInBackground(c, task, { via: "agent" });
      return `Started ${c.emoji} ${c.name} on "${task || c.task}" in the background ("${job.title}"). Its result goes to its history on ghost://companions and the Tasks drawer; you don't need to wait for it.`;
    },
    create: (fields) => {
      const c = store.add(fields, { source: "agent" });
      if (fields.schedule) syncSchedule(c);
      return `Made the companion ${c.emoji} ${c.name}${c.role ? ` (${c.role})` : ""}. The user can ask it with @${c.name.split(/\s+/).pop()} in the sidebar, and edit it on ghost://companions.`;
    },
  };

  // ---------- The command palette ----------
  const commands = () => [
    { id: "companions", title: "Manage companions", group: "Agent & tasks", icon: "brain", run: () => ctx.openInternal("companions"), keywords: "companions companion agent assistant specialist persona helper" },
    ...store.list().map((c) => ({ id: `companion:${c.id}`, title: `Ask ${c.name}…`, sub: c.role, group: "Agent & tasks", icon: "brain", keywords: `companion ${c.name} ${c.role}`,
      run: () => ctx.ask({ text: `@${handle(c)} `, prefill: true }) })),
  ];
  const handle = (c) => c.name.split(/\s+/).pop();

  const fromUi = (e) => e.sender === ctx.win?.()?.webContents;
  ipcMain.on("companions:get", (e) => { if (fromUi(e)) e.sender.send("companions:state", uiState()); });
  ipcMain.on("companions:open", (e) => { if (fromUi(e)) ctx.openInternal("companions"); });
  ctx.win?.()?.webContents.on("dom-ready", changed); // the UI may have asked before this was set up
  changed();

  // ---------- ghost://companions ----------
  function page(url, { action, form }) {
    if (url.host !== "companions") return null;
    const get = (k) => form?.get(k) ?? url.searchParams.get(k);
    const id = get("id");
    const c = id ? store.get(id) : null;
    const done = (n, extra = "") => K.back(`ghost://companions?n=${encodeURIComponent(n)}${extra}`);
    try {
      if (action === "add-template") { const nc = store.addTemplate(get("key")); return K.back(`ghost://companions?edit=${nc.id}&n=added`); }
      if (action === "save" && form) {
        const when = form.get("every") && form.get("every") !== "none" ? { every: form.get("every"), at: form.get("at"),
          days: form.getAll("days").map(Number), date: Number(form.get("date")), minutes: Number(form.get("minutes")) } : null;
        const fields = { name: form.get("name"), emoji: form.get("emoji"), color: form.get("color"), role: form.get("role"), instructions: form.get("instructions"),
          task: form.get("task"), onTrigger: form.get("onTrigger"), sites: form.get("sites"), skills: form.getAll("skills"), schedule: when,
          notes: String(form.get("notes") ?? "").split("\n").map((l) => l.replace(/^\s*[-*]\s*/, "").trim()).filter(Boolean) };
        const saved = c ? store.update(c.id, fields) : store.add(fields);
        if (!c) store.update(saved.id, { notes: fields.notes });
        syncSchedule(saved);
        const look = lookFromForm(form); // its ghost's look (electron/companion-looks.js)
        if (look) looks.set(saved.id, look);
        if (!c && form.get("draft")) ctx.drafts?.()?.saved(form.get("draft"), saved); // a draft the ghost designed: its triggers and hello (electron/ghost-builds.js)
        return done("saved", `&open=${saved.id}`);
      }
      if (action === "toggle" && c) { store.setEnabled(c.id, !c.enabled); syncSchedule(c); return done(c.enabled ? "on" : "off"); }
      if (action === "delete" && c) { if (c.scheduleId) schedules.remove(c.scheduleId); store.remove(c.id); looks.remove(c.id); return done("deleted"); }
      if (action === "share" && c) { ctx.copy?.(companionToCode(c)); return done("copied", `&code=${c.id}`); }
      if (action === "clear" && c) { store.clearHistory(c.id); return done("cleared", `&open=${c.id}`); }
      if (action === "ask" && c) {
        const task = String(get("task") ?? "").trim();
        if (get("bg")) { runInBackground(c, task); return done("background", `&open=${c.id}`); }
        ctx.ask({ text: `@${handle(c)} ${task || c.task}`.trim(), run: true });
        return done("running", `&open=${c.id}`);
      }
      if (action === "import" && form) { const p = companionFromCode(form.get("code")); return K.html(companionsPage(url, { ...p, code: String(form.get("code")).trim() })); }
      if (action === "import-confirm" && form) { const nc = store.add(companionFromCode(form.get("code")), { source: "shared" }); return K.back(`ghost://companions?n=imported&open=${nc.id}`); }
    } catch (err) { return done(`error:${err.message}`); }
    return K.html(companionsPage(url));
  }

  function companionsPage(url, preview = null) {
    const { esc, token } = K;
    const q = (k) => url.searchParams.get(k);
    const n = q("n") ?? "";
    const list = store.list();
    const editing = q("draft") ? ctx.drafts?.()?.get(q("draft")) ?? null // "Edit" on the ghost's preview card (electron/ghost-builds.js)
      : q("new") ? { color: COMPANION_COLORS[list.length % COMPANION_COLORS.length], emoji: "🤖", sites: [], skills: [], notes: [] } : store.get(q("edit") ?? "");
    const doomed = store.get(q("confirm") ?? "");
    const open = q("open");
    const notes = { saved: "Companion saved.", added: "Added. Make it yours, then save.", deleted: "Companion deleted.", copied: "Share code copied. Anyone with Ghost-Prime can import it.",
      imported: "Companion added.", running: "On it: see the sidebar.", background: "Started in the background: follow it in the Tasks drawer.", on: "Companion on.", off: "Companion paused: its schedule and triggers wait.", cleared: "History cleared." };
    const date = (ts) => new Date(ts).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const avatar = (x, size = 40) => `<span class="cp-av" style="--cc:${esc(x.color)};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.5)}px" aria-hidden="true">${esc(x.emoji)}</span>`;
    const via = { sidebar: "in the sidebar", background: "in the background", schedule: "on its schedule", trigger: "by a trigger", agent: "asked by Ghost-Prime" };

    const runRow = (r, first) => `<details class="cp-run cp-${esc(r.status)}"${first ? " open" : ""}><summary><span class="cp-dot"></span><span class="main"><b>${esc(r.task || "Usual job")}</b>
        <small>${esc(date(r.started))} · ${esc(via[r.via] ?? r.via)} · ${esc(r.status)}</small></span></summary>
        ${r.error ? `<p class="err">${esc(r.error)}</p>` : ""}${r.text ? `<pre class="cp-out">${esc(r.text)}</pre>` : r.status === "running" ? "<p>Working…</p>" : ""}
        ${r.learned?.length ? `<p class="cp-learned">Remembered: ${r.learned.map(esc).join(" · ")}</p>` : ""}</details>`;

    const card = (c) => {
      const runs = store.history(c.id);
      const tags = [c.schedule && `⏰ ${describeWhen(c.schedule)}`, c.sites.length && `🌐 ${c.sites.join(", ")}`, c.skills.length && `🧩 ${c.skills.length} skill${c.skills.length > 1 ? "s" : ""}`,
        c.notes.length && `📝 ${c.notes.length} note${c.notes.length > 1 ? "s" : ""}`, !c.enabled && "Paused"].filter(Boolean);
      return `<div class="card cp-card${c.enabled ? "" : " off"}" data-id="${c.id}" id="c-${c.id}">
        <div class="cp-head">${avatar(c)}<div class="main"><b>${esc(c.name)}</b><small>${esc(c.role || "No role yet")}</small></div>
          <span class="actions">
            <a class="gp-btn ${c.enabled ? "gp-btn-glass" : "gp-btn-primary"} sm" href="ghost://companions/toggle?id=${c.id}&t=${token}">${c.enabled ? "Pause" : "Turn on"}</a>
            <a class="gp-btn gp-btn-glass sm" href="ghost://companions?edit=${c.id}">Edit</a>
            <a class="gp-btn gp-btn-glass sm" href="ghost://companions/share?id=${c.id}&t=${token}" title="Copy a code anyone can import">Share</a>
            <a class="gp-ibtn sm del" title="Delete" aria-label="Delete" href="ghost://companions?confirm=${c.id}">${K.ICON.x}</a></span></div>
        ${tags.length ? `<p class="cp-tags">${tags.map((t) => `<span>${esc(t)}</span>`).join("")}</p>` : ""}
        ${q("code") === c.id ? `<label class="search cp-code"><input readonly value="${esc(companionToCode(c))}" onclick="this.select()" aria-label="Share code"></label>` : ""}
        <form method="post" action="ghost://companions/ask" class="bar cp-ask"><input type="hidden" name="t" value="${token}"><input type="hidden" name="id" value="${c.id}">
          <label class="search"><input name="task" placeholder="${esc(c.task || `Ask ${c.name}…`)}" autocomplete="off"></label>
          <button class="gp-btn gp-btn-primary sm" type="submit">Ask</button>
          <button class="gp-btn gp-btn-glass sm" type="submit" name="bg" value="1" title="Runs in its own background tab">In background</button></form>
        <details class="cp-history"${open === c.id ? " open" : ""}><summary>History · ${runs.length} run${runs.length === 1 ? "" : "s"}</summary>
          ${runs.length ? runs.map((r, i) => runRow(r, i === 0)).join("") : '<p class="cp-none">No runs yet.</p>'}
          ${runs.length ? `<p><a class="gp-btn gp-btn-ghost sm" href="ghost://companions/clear?id=${c.id}&t=${token}">Clear history</a></p>` : ""}</details></div>`;
    };

    const editor = (e) => {
      const w = e.schedule ?? {};
      const opt = (v, label, cur) => `<option value="${v}"${cur === v ? " selected" : ""}>${label}</option>`;
      const field = (name, label, value, ph = "", extra = "") => `<label class="cp-f"><span>${label}</span><span class="search"><input name="${name}" value="${esc(value ?? "")}" placeholder="${esc(ph)}" ${extra}></span></label>`;
      const area = (name, label, value, ph, h = 120) => `<label class="cp-f"><span>${label}</span><textarea name="${name}" placeholder="${esc(ph)}" style="min-height:${h}px">${esc(value ?? "")}</textarea></label>`;
      const skills = ctx.skills?.list() ?? [];
      return `<div class="card danger-zone cp-edit"><h2>${e.id ? `Edit ${esc(e.name)}` : "New companion"}</h2>
        <form method="post" action="ghost://companions/save"><input type="hidden" name="t" value="${token}">${e.id ? `<input type="hidden" name="id" value="${e.id}">` : ""}
          ${e.draftId ? `<input type="hidden" name="draft" value="${esc(e.draftId)}"><p class="cp-draft">Ghost-Prime designed this companion. Change anything, then Save to make it.${e.triggers?.length ? ` Its triggers are added when you save: ${e.triggers.map(esc).join(" · ")}` : ""}</p>` : ""}
          <div class="cp-row">${field("emoji", "Avatar", e.emoji, "🤖", 'maxlength="8" style="width:56px"')}
            <label class="cp-f"><span>Colour</span><input type="color" name="color" value="${esc(e.color)}"></label>
            ${field("name", "Name", e.name, "Study Sam", "required")}</div>
          ${field("role", "Role", e.role, "What it's for, in a line")}
          ${area("instructions", "Standing instructions", e.instructions, "How it should work, every time", 160)}
          ${field("task", "Usual job (for Run, schedules and an empty Ask)", e.task, "e.g. Catch me up on Discord")}
          ${field("sites", "Sites it works on (comma-separated; empty for any)", (e.sites ?? []).join(", "), "discord.com, mail.google.com", 'spellcheck="false"')}
          ${skills.length ? `<fieldset class="cp-f"><span>Skills it may use</span><p class="cp-checks">${skills.map((s) => `<label><input type="checkbox" name="skills" value="${esc(s.name)}"${(e.skills ?? []).includes(s.name) ? " checked" : ""}> ${esc(s.name)}</label>`).join("")}</p></fieldset>` : ""}
          ${area("notes", "Its notes (one per line; it adds to these as it learns)", (e.notes ?? []).map((x) => x.text).join("\n"), "e.g. I'm in year 12; exams in June", 90)}
          <fieldset class="cp-f"><span>Schedule</span><p class="cp-row">
            <select name="every">${opt("none", "No schedule", w.every ?? "none")}${opt("day", "Every day", w.every)}${opt("week", "Every week", w.every)}${opt("month", "Every month", w.every)}${opt("hour", "Every hour", w.every)}${opt("minutes", "Every few minutes", w.every)}</select>
            <input type="time" name="at" value="${esc(w.at ?? "09:00")}" aria-label="At">
            ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, i) => `<label><input type="checkbox" name="days" value="${i}"${(w.days ?? [1]).includes(i) ? " checked" : ""}> ${d}</label>`).join("")}
            <input type="number" name="date" min="1" max="31" value="${esc(w.date ?? 1)}" aria-label="Day of the month" style="width:60px">
            <input type="number" name="minutes" min="5" value="${esc(w.minutes ?? 60)}" aria-label="Minutes" style="width:70px"></p>
            <small>Runs its usual job in the background; days are for weekly, the date for monthly, minutes for “every few minutes”.</small></fieldset>
          ${area("onTrigger", "When a trigger fires (electron/triggers.js)", e.onTrigger, "What to do with the event, e.g. Summarise the new message and draft a reply", 60)}
          ${lookFields(e, looks, esc)}
          <div class="btns"><button class="gp-btn gp-btn-primary sm" type="submit">Save companion</button><a class="gp-btn gp-btn-glass sm" href="ghost://companions">Cancel</a></div>
        </form></div>`;
    };

    const have = new Set(list.map((c) => c.key).filter(Boolean));
    const gallery = `<div class="card danger-zone"><h2>Starter companions</h2><p>One click adds a copy; then make it yours.</p><div class="cp-grid">
      ${TEMPLATES.map((t) => `<div class="cp-tpl">${avatar(t, 34)}<div class="main"><b>${esc(t.name)}</b><small>${esc(t.role)}</small></div>
        ${have.has(t.key) ? '<span class="cp-added">Added</span>' : `<a class="gp-btn gp-btn-glass sm" href="ghost://companions/add-template?key=${t.key}&t=${token}" data-key="${t.key}">Add</a>`}</div>`).join("")}</div></div>`;

    const importCard = preview ? `<div class="card danger-zone"><h2>Add this shared companion?</h2>
        <p>A companion is instructions Ghost-Prime follows. Read them before adding one from someone else; it still asks before anything irreversible.</p>
        <div class="cp-head">${avatar(preview)}<div class="main"><b>${esc(preview.name)}</b><small>${esc(preview.role)}</small></div></div>
        <pre class="cp-out">${esc(preview.instructions)}</pre>${preview.sites.length ? `<p>Sites: ${esc(preview.sites.join(", "))}</p>` : ""}
        <form method="post" action="ghost://companions/import-confirm" class="btns"><input type="hidden" name="t" value="${token}"><input type="hidden" name="code" value="${esc(preview.code)}">
          <button class="gp-btn gp-btn-primary sm" type="submit">Add companion</button><a class="gp-btn gp-btn-glass sm" href="ghost://companions">Cancel</a></form></div>`
      : `<div class="card danger-zone"><h2>Import a companion</h2><p>Paste a code someone shared (it starts with <code class="gp-code">ghostprime-companion:v1:</code>). You'll see it before it's added.</p>
        <form method="post" action="ghost://companions/import" class="bar" style="margin:0"><input type="hidden" name="t" value="${token}">
          <label class="search"><input name="code" placeholder="ghostprime-companion:v1:…" autocomplete="off" required></label>
          <button class="gp-btn gp-btn-primary sm" type="submit">Preview</button></form></div>`;

    return K.page({ title: "Companions", theme: ctx.theme?.(), style: STYLE + LOOK_STYLE, body: `
      <h1>Companions<span>.</span></h1>
      <p class="lede">Specialists Ghost-Prime becomes for a job, each with its own instructions, sites, skills and memory. Ask one in the sidebar with <b>@name</b> (“@Sam make flashcards from this page”), run it in the background, or give it a schedule.</p>
      ${notes[n] ? `<div class="card" style="padding:12px 16px">${esc(notes[n])}</div>` : ""}
      ${n.startsWith("error:") ? `<div class="confirm" role="alert"><p>${esc(n.slice(6))}</p></div>` : ""}
      ${doomed ? `<div class="confirm" role="alert"><p>Delete <b>${esc(doomed.name)}</b>, its notes and history?</p>
        <a class="gp-btn gp-btn-glass sm" href="ghost://companions">Cancel</a><a class="gp-btn gp-btn-primary sm" href="ghost://companions/delete?id=${doomed.id}&t=${token}">Delete</a></div>` : ""}
      ${editing ? editor(editing) : ""}
      ${preview ? importCard : ""}
      <div class="bar"><a class="gp-btn gp-btn-glass sm" href="ghost://companions?new=1">New companion</a></div>
      ${list.length ? list.map(card).join("") : `<div class="card">${K.emptyState("No companions yet.", "Add a starter below, or make your own.")}</div>`}
      ${gallery}
      ${preview ? "" : importCard}` });
  }

  return { companions: store, looks, route, startFromPrompt, jobPrompt, runInBackground, onTrigger, hookTriggers, toolsApi, commands, page, syncSchedule };
}

const STYLE = `
  .cp-av { flex: none; display: grid; place-items: center; border-radius: 30%; background: color-mix(in srgb, var(--cc) 26%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--cc) 55%, transparent), 0 0 18px color-mix(in srgb, var(--cc) 25%, transparent); }
  .cp-card { padding: 14px 16px; }
  .cp-card.off { opacity: .7; }
  .cp-head { display: flex; align-items: center; gap: 12px; }
  .cp-head .main b, .cp-tpl .main b { font-size: 14.5px; font-weight: 600; }
  .cp-head .main small, .cp-tpl .main small { color: var(--gp-text-3); font-size: 12px; }
  .cp-tags { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 0; }
  .cp-tags span { padding: 3px 8px; border-radius: 8px; font-size: 11.5px; color: var(--gp-text-2); background: var(--gp-hover); }
  .cp-ask { margin: 12px 0 0; }
  .cp-code { margin-top: 10px; }
  .cp-history { margin-top: 10px; }
  .cp-history > summary { cursor: pointer; color: var(--gp-text-2); font-size: 12.5px; padding: 4px 0; }
  .cp-run { margin: 6px 0; padding: 6px 10px; border-radius: 12px; background: var(--gp-glass-1); }
  .cp-run summary { display: flex; gap: 10px; align-items: center; cursor: pointer; list-style: none; }
  .cp-run summary::-webkit-details-marker { display: none; }
  .cp-run .main b { font-size: 13px; font-weight: 500; }
  .cp-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--gp-text-3); }
  .cp-done .cp-dot { background: #46a758; } .cp-error .cp-dot { background: var(--gp-danger); } .cp-running .cp-dot { background: var(--gp-accent); animation: cpPulse 1.2s infinite; }
  @keyframes cpPulse { 50% { opacity: .3; } }
  .cp-run .err { color: var(--gp-danger); font-size: 12.5px; }
  .cp-out { white-space: pre-wrap; font: 400 12.5px/1.55 var(--gp-ui); color: var(--gp-text-1); margin: 8px 0; max-height: 360px; overflow: auto; }
  .cp-learned, .cp-none { font-size: 12px; color: var(--gp-text-3); }
  .cp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 8px; }
  .cp-tpl { display: flex; align-items: center; gap: 10px; padding: 10px; border-radius: 14px; background: var(--gp-glass-1); }
  .cp-tpl .main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .cp-added { font-size: 11.5px; color: var(--gp-text-3); }
  .cp-edit form { display: flex; flex-direction: column; gap: 10px; }
  .cp-f { display: flex; flex-direction: column; gap: 4px; border: 0; padding: 0; margin: 0; flex: 1; }
  .cp-f > span:first-child { font-size: 12px; color: var(--gp-text-2); }
  .cp-f .search { min-width: 0; }
  .cp-f textarea { width: 100%; box-sizing: border-box; padding: 12px; border: 0; border-radius: 12px; resize: vertical; font: 400 13px/1.55 var(--gp-ui);
    color: var(--gp-text-1); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); outline: 0; }
  .cp-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin: 0; }
  .cp-row .cp-f { flex: none; } .cp-row .cp-f:last-child { flex: 1; }
  .cp-checks { display: flex; flex-wrap: wrap; gap: 10px; margin: 0; font-size: 12.5px; }
  .cp-edit select, .cp-edit input[type=time], .cp-edit input[type=number] { height: 32px; border-radius: 10px; border: 0; padding: 0 8px; color: var(--gp-text-1);
    background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: 400 13px var(--gp-ui); }
  .cp-edit input[type=color] { width: 44px; height: 32px; border: 0; padding: 0; background: none; }
  .cp-edit small { color: var(--gp-text-3); font-size: 11.5px; }`;
