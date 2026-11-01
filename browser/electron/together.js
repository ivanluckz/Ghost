import { powerMonitor } from "electron";
import { internalKit as K } from "./internal.js";
import { ghostEvents } from "./ghost-events.js";
import { Journal, KINDS, WIN_KINDS, taskKind, streaks, computeMood, weeklyRecap, PERSONALITIES, personalityOf, styleHint, linePrompt, checkLine, fallbackLine,
  celebrateFacts, dayKey } from "../src/together.js";

// Moods & relationship memory in the app (rules: src/together.js).
//  - The journal ("together"): finished background tasks (assignments when the title says so),
//    focus sessions from the island timer, flashcards from Watch-along and the Library, research,
//    gaming sessions, skills and tricks learned, and streaks. Local, private, deletable.
//  - The ghost's personality (Chill, Hype, Strict study coach or your own words) sets the tone of
//    its short lines, written by llm() under a strict style guide, else a plain template.
//  - The mood (happy, proud, sleepy, focused, excited) is worked out from recent activity and
//    sent to the buddy through ghost-events ("mood"); each win sends "celebrate".
//  - ghost://together: the journal, streaks, mood, the weekly recap, personality, the daily
//    check-in's settings (electron/checkin.js), and "Forget everything".
//
// ctx: { dir, settings, saveSettings, llm, aiReady(), jobs, timer, library(), gaming(), skills, sidekick(), openInternal, theme() }
// → { journal, record(kind, data, o), line(kind, facts), mood(), weekly(now), page(url, o), commands(), hubControls(), attachCheckin(c) }

const LINE_GAP_MS = 20_000; // at most one AI line every 20 s; others use the template

export function setupTogether(ctx) {
  const journal = new Journal(ctx.dir);
  const prefs = () => ({ style: personalityOf(ctx.settings.ghostPersonality?.style), custom: String(ctx.settings.ghostPersonality?.custom ?? "").slice(0, 300) });
  const setPrefs = (p) => { ctx.settings.ghostPersonality = { ...prefs(), ...p }; ctx.saveSettings(); };
  let checkin = null;
  let lastLineAt = 0;
  let lastHint = "";

  /** A short line in the ghost's voice. → { text, ai, hint } (ai: the AI wrote it and it passed the checks). */
  async function line(kind, facts = {}, { timeoutMs = 6000 } = {}) {
    const p = prefs();
    const { system, prompt } = linePrompt(kind, facts, p.style, p.custom);
    lastHint = styleHint(p.style, p.custom);
    let text = null;
    if (ctx.aiReady?.() && Date.now() - lastLineAt > LINE_GAP_MS) {
      lastLineAt = Date.now();
      try {
        const out = await Promise.race([ctx.llm({ system, prompt, maxTokens: 80 }), new Promise((_r, no) => setTimeout(() => no(new Error("slow")), timeoutMs))]);
        text = checkLine(out, facts);
      } catch {}
    }
    const r = { text: text ?? fallbackLine(kind, facts, p.style), ai: !!text, hint: lastHint };
    ghostEvents.emit("line", { kind, text: r.text });
    return r;
  }

  // ---------- The mood ----------
  let mood = null;
  const idleMinutes = () => { try { return Math.floor(powerMonitor.getSystemIdleTime() / 60); } catch { return 0; } };
  function updateMood() {
    const m = computeMood(journal.events, Date.now(), { focusing: ctx.timer?.state?.kind === "focus" && !ctx.timer.state.paused, gaming: !!ctx.gaming?.()?.isOn, idleMinutes: idleMinutes() });
    if (m.mood !== mood) { const previous = mood; mood = m.mood; ghostEvents.emit("mood", { mood: m.mood, previous, why: m.why }); }
    return m;
  }

  /** Records a journal event and celebrates a win. */
  function record(kind, data = {}, o = {}) {
    const e = journal.record(kind, data, o);
    if (!e) return null;
    if (WIN_KINDS.has(kind) && kind !== "streak") {
      const before = streaks(journal.events.filter((x) => x.id !== e.id), e.at).current;
      const s = streaks(journal.events, e.at);
      line(kind === "focus" ? "focus" : "celebrate", celebrateFacts(e, { streak: s.current })).then((l) => ghostEvents.emit("celebrate", { kind, title: e.title ?? null, text: l.text }));
      if (s.current >= 2 && s.current > before) {
        const st = journal.record("streak", { days: s.current, title: `${s.current} days in a row` }, { key: `streak:${e.day}` });
        if (st) line("streak", { days: s.current }).then((l) => ghostEvents.emit("celebrate", { kind: "streak", title: st.title, text: l.text }));
      }
    }
    updateMood();
    return e;
  }

  // ---------- Where the events come from ----------
  ctx.jobs?.on("attention", (job, kind) => {
    if (kind !== "done" || job.source === "checkin" || job.meta?.duel) return;
    record(job.kind === "research" ? "research" : taskKind(job.title), { title: job.title }, { key: `job:${job.id}` });
  });
  let focusTotal = 0;
  ctx.timer?.on("change", (s) => { if (s?.kind === "focus") focusTotal = s.total; updateMood(); });
  ctx.timer?.on("done", ({ kind }) => { if (kind === "focus") record("focus", { minutes: focusTotal / 60000, title: `${Math.max(1, Math.round(focusTotal / 60000))}-minute focus session` }); });
  const lib = ctx.library?.();
  lib?.on?.("change", ({ type, item } = {}) => {
    if (type !== "add" || !item) return;
    const tags = (item.tags ?? []).map((t) => String(t).toLowerCase());
    if (item.source?.kind === "watchalong" || tags.includes("flashcards")) record("flashcards", { title: item.title }, { key: `lib:${item.id}` });
    else if (taskKind(item.title) === "assignment") record("assignment", { title: item.title }, { key: `lib:${item.id}` });
  });
  let gameSince = null, gameName = null;
  const gaming = ctx.gaming?.();
  gaming?.on?.("change", () => {
    if (gaming.isOn && !gameSince) { gameSince = Date.now(); gameName = null; }
    else if (!gaming.isOn && gameSince) {
      const minutes = (Date.now() - gameSince) / 60000;
      if (minutes >= 5) record("game", { minutes, game: gameName ?? undefined, title: gameName ? `Played ${gameName}` : "Gaming session" });
      gameSince = null;
    }
    updateMood();
  });
  // Skills learned: new names since last time (the first look only remembers what's there).
  function checkSkills() {
    const ids = ctx.skills?.list().map((s) => s.id) ?? [];
    const known = journal.meta.skillIds;
    if (!Array.isArray(known)) { journal.setMeta({ skillIds: ids }); return; }
    const fresh = ctx.skills.list().filter((s) => !known.includes(s.id));
    if (fresh.length) { journal.setMeta({ skillIds: ids }); for (const s of fresh) record("skill", { title: s.name }, { key: `skill:${s.id}` }); }
  }
  const tick = setInterval(() => {
    try { if (gaming?.isOn) gameName = ctx.sidekick?.()?.islandState?.()?.game ?? gameName; } catch {}
    try { checkSkills(); } catch {}
    updateMood();
  }, Number(process.env.GP_TEST_TOGETHER_TICK) || 60_000);
  tick.unref?.();
  setTimeout(() => { try { checkSkills(); } catch {} updateMood(); }, 1500).unref?.();

  const weekly = (now = Date.now()) => weeklyRecap(journal.events, now);

  // ---------- ghost://together ----------
  async function page(url, { action, form }) {
    if (url.host !== "together") return null;
    const f = (k) => String(form?.get(k) ?? url.searchParams.get(k) ?? "");
    const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
    if (action === "personality") {
      setPrefs({ style: personalityOf(f("style")), custom: f("custom").slice(0, 300) });
      return json({ ok: true, ...prefs(), hint: styleHint(prefs().style, prefs().custom) });
    }
    if (action === "try") {
      const facts = { what: "Assignment done", title: "Science lab report" };
      lastLineAt = 0; // a button press always asks
      const l = await line("celebrate", facts);
      return json({ ok: true, ...l });
    }
    if (action === "forget") { journal.forget(); mood = null; updateMood(); return form ? K.back("ghost://together?n=forgot") : json({ ok: true }); }
    if (action === "remove") { journal.remove(f("id")); return K.back("ghost://together"); }
    if (action === "checkin") { checkin?.setPrefs?.(fromForm(form)); return K.back("ghost://together?n=saved#checkin"); }
    if (action === "checkin-now") { checkin?.show?.({ force: true }); return K.back("ghost://together"); }
    if (action === "status") return json({ ok: true, mood: updateMood(), streak: streaks(journal.events), events: journal.list({ limit: 50 }), personality: prefs(), hint: styleHint(prefs().style, prefs().custom) });
    if (action) return K.back("ghost://together");
    return K.html(render(url.searchParams.get("n") ?? ""));
  }
  const fromForm = (form) => ({ on: form?.has("on"), spoken: form?.has("spoken"), sources: { due: form?.has("src_due"), changed: form?.has("src_changed"), deal: form?.has("src_deal"), away: form?.has("src_away") },
    from: String(form?.get("from") ?? ""), to: String(form?.get("to") ?? ""), dueDays: Number(form?.get("dueDays")), calendarUrl: String(form?.get("calendarUrl") ?? "").trim() });

  function render(n) {
    const { esc, token } = K;
    const p = prefs();
    const st = streaks(journal.events);
    const focusSt = streaks(journal.events, Date.now(), { kinds: new Set(["focus"]) });
    const m = updateMood();
    const w = weekly();
    const fmt = (ts) => new Date(ts).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const groups = new Map();
    for (const e of journal.list({ limit: 300 })) { if (!groups.has(e.day)) groups.set(e.day, []); groups.get(e.day).push(e); }
    const today = dayKey(), yday = dayKey(Date.now() - 86400_000);
    const rows = [...groups].map(([day, es]) => `<p class="day">${day === today ? "Today" : day === yday ? "Yesterday" : esc(new Date(`${day}T12:00`).toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" }))}</p>
      ${es.map((e) => `<div class="row ev" data-kind="${esc(e.kind)}"><span class="k">${esc(KINDS[e.kind]?.label ?? e.kind)}</span><div class="main"><span>${esc(e.title ?? "")}${e.minutes && e.kind !== "focus" ? ` <span class="dim">· ${e.minutes} min</span>` : ""}</span></div>
        <span class="meta">${esc(new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))}</span><a class="gp-btn gp-btn-ghost sm" href="ghost://together/remove?t=${token}&id=${e.id}" title="Forget this one">×</a></div>`).join("")}`).join("");
    const c = checkin?.prefs?.() ?? null;
    const chk = (name, on, label) => `<label class="chk"><input type="checkbox" name="${name}"${on ? " checked" : ""}> ${esc(label)}</label>`;
    const opt = (v, l, cur) => `<option value="${esc(v)}"${String(v) === String(cur) ? " selected" : ""}>${esc(l)}</option>`;
    const notice = { saved: "Saved.", forgot: "Forgotten. The journal is empty." }[n] ?? "";
    return K.page({ title: "Together", theme: ctx.theme?.(), style: STYLE, body: `
      <h1>Together<span>.</span></h1>
      <p class="lede">What you and Ghost-Prime got done: tasks, assignments, flashcards, focus sessions, games and streaks. It's kept only on this computer, it's only used for the ghost's short lines and your check-in, and you can forget any of it.</p>
      ${notice ? `<div class="card status" role="status">${esc(notice)}</div>` : ""}
      <div class="stats">
        <div class="card stat"><b id="streak-now">${st.current}</b><span>day streak</span></div>
        <div class="card stat"><b id="streak-best">${st.best}</b><span>best streak</span></div>
        <div class="card stat"><b id="focus-streak">${focusSt.current}</b><span>focus days in a row</span></div>
        <div class="card stat"><b id="mood">${esc(m.mood)}</b><span>the ghost's mood · ${esc(m.why)}</span></div>
      </div>
      ${w ? `<div class="card recap" id="weekly"><p class="day">This week</p><p class="big">${esc(w.text)}</p>${w.streakText ? `<p class="dim">${esc(w.streakText)}</p>` : ""}</div>` : ""}
      <div class="card pad" id="personality"><h2>The ghost's personality</h2>
        <p class="dim">How its short lines sound: greetings, celebrations and your check-in. It always keeps them short and friendly, never guilt-trips, and never makes up numbers.</p>
        <div class="tgrid"><label class="tf"><span>Personality</span><select class="msg-sel" id="p-style">${Object.entries(PERSONALITIES).map(([k, v]) => opt(k, v.label, p.style)).join("")}</select></label>
          <label class="tf wide"><span>Custom, in your words (for Custom)</span><textarea class="msg-field" id="p-custom" maxlength="300" placeholder="Like a calm senpai who loves Minecraft">${esc(p.custom)}</textarea></label></div>
        <div class="btns"><button class="gp-btn gp-btn-primary sm" id="p-save" type="button">Save</button><button class="gp-btn gp-btn-glass sm" id="p-try" type="button">Try a line</button></div>
        <p class="dim" id="p-out" role="status"></p></div>
      <div class="card pad" id="checkin"><h2>Daily check-in</h2>
        ${c ? `<p class="dim">After the unlock greeting (or the first time you open Ghost-Prime that day), a short card: what's due, what changed, one game deal and what happened while you were away. Lines with nothing in them are left out. Once a day.</p>
        <form method="post" action="ghost://together/checkin"><input type="hidden" name="t" value="${token}">
          <div class="tgrid">${chk("on", c.on, "Show the check-in")}${chk("spoken", c.spoken, "Say it out loud")}</div>
          <p class="dim">Sources</p>
          <div class="tgrid">${chk("src_due", c.sources.due, "What's due")}${chk("src_changed", c.sources.changed, "What changed")}${chk("src_deal", c.sources.deal, "A game deal")}${chk("src_away", c.sources.away, "While you were away")}</div>
          <div class="tgrid"><label class="tf"><span>Show between</span><input class="msg-field" type="time" name="from" value="${esc(c.from)}"></label>
            <label class="tf"><span>and</span><input class="msg-field" type="time" name="to" value="${esc(c.to)}"></label>
            <label class="tf"><span>Due within</span><select class="msg-sel" name="dueDays">${[1, 3, 7, 14].map((d) => opt(d, `${d} day${d === 1 ? "" : "s"}`, c.dueDays)).join("")}</select></label></div>
          <label class="tf wide"><span>School calendar page (ManageBac, Toddle or Google Calendar), read once a day by a background task with your permission rules</span>
            <input class="msg-field" name="calendarUrl" value="${esc(c.calendarUrl)}" placeholder="https://yourschool.managebac.com/student/tasks_and_deadlines" spellcheck="false"></label>
          <div class="btns"><button class="gp-btn gp-btn-primary sm" type="submit">Save</button><a class="gp-btn gp-btn-glass sm" href="ghost://together/checkin-now?t=${token}">Show it now</a></div></form>` : '<p class="dim">Not available.</p>'}</div>
      <div class="card" id="journal">${rows || K.emptyState("Nothing here yet.", "Finish a task, a focus session or some flashcards and it shows up here.")}</div>
      <div class="card pad danger"><h2>Forget everything</h2><p class="dim">Deletes the whole journal, streaks and what the check-in remembers. Your tasks, skills and library aren't touched.</p>
        <form method="post" action="ghost://together/forget" onsubmit="return confirm('Forget everything in the journal?')"><input type="hidden" name="t" value="${token}"><button class="gp-btn gp-btn-ghost sm" id="forget" type="submit">Forget everything</button></form></div>
      <script>(() => {
        const T = ${JSON.stringify(token)}, $ = (id) => document.getElementById(id);
        const call = (a, body = {}) => fetch("ghost://together/" + a, { method: "POST", body: new URLSearchParams({ ...body, t: T }) }).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) }));
        $("p-save").onclick = async () => { const r = await call("personality", { style: $("p-style").value, custom: $("p-custom").value }); $("p-out").textContent = r.ok ? "Saved." : (r.error || "Couldn't save."); };
        $("p-try").onclick = async () => { $("p-out").textContent = "…"; await call("personality", { style: $("p-style").value, custom: $("p-custom").value }); const r = await call("try"); $("p-out").textContent = r.ok ? "“" + r.text + "”" + (r.ai ? "" : " (template: no AI connected or it broke the style rules)") : (r.error || ""); };
      })();</script>` });
  }

  const commands = () => [
    { id: "together:page", title: "Open Together", sub: "Our journal, streaks, the ghost's mood and personality · ghost://together", group: "Agent & tasks", icon: "brain", run: () => ctx.openInternal?.("together"), keywords: "together journal streak streaks mood personality relationship memory recap week" },
    { id: "together:personality", title: "Change the ghost's personality…", sub: `Now: ${PERSONALITIES[prefs().style].label}`, group: "Agent & tasks", icon: "brain", run: () => ctx.openInternal?.("together", "#personality"), keywords: "personality tone chill hype coach strict custom ghost voice style" },
  ];

  const hubControls = () => ({
    ghostPersonality: { title: "The ghost's personality", desc: "The tone of its short lines: greetings, celebrations and the check-in. Custom words go on the Together page.", k: "personality tone chill hype coach strict custom",
      options: Object.entries(PERSONALITIES).map(([k, v]) => [k, v.label]), get: () => prefs().style, set: (v) => setPrefs({ style: personalityOf(v) }) },
  });

  return { journal, record, line, mood: updateMood, weekly, page, commands, hubControls, prefs, lastHint: () => lastHint, attachCheckin: (c) => { checkin = c; }, stop: () => clearInterval(tick) };
}

const STYLE = `
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 18px; } @media (max-width: 760px) { .stats { grid-template-columns: 1fr 1fr; } }
  .stat { padding: 14px 16px; margin: 0; display: flex; flex-direction: column; gap: 4px; } .stat b { font: italic 600 30px/1 var(--gp-display); color: var(--gp-accent-ink); } .stat span { font-size: 12px; color: var(--gp-text-3); }
  .pad { padding: 14px 16px; } .pad h2 { margin: 2px 0 8px; font-size: 14px; } .dim { color: var(--gp-text-3); font-size: 12.5px; }
  .recap { padding: 6px 16px 14px; } .recap .big { margin: 6px 0 2px; font-size: 16px; font-weight: 600; }
  .ev .k { flex: none; width: 128px; font: 600 10.5px/1 var(--gp-mono); text-transform: uppercase; letter-spacing: .05em; color: var(--gp-text-3); }
  .ev .main { flex: 1; min-width: 0; } .ev[data-kind=assignment] .k, .ev[data-kind=streak] .k, .ev[data-kind=focus] .k { color: var(--gp-accent-ink); }
  .tgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px 14px; margin-bottom: 12px; }
  .tf { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--gp-text-3); } .tf.wide { grid-column: 1 / -1; }
  .msg-sel, .msg-field { height: 34px; padding: 0 10px; border-radius: 10px; border: 0; color: var(--gp-text-1); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: inherit; box-sizing: border-box; }
  .msg-field { width: 100%; outline: 0; } textarea.msg-field { height: 64px; padding: 8px 12px; resize: vertical; }
  .chk { display: flex; gap: 8px; align-items: center; font-size: 13px; color: var(--gp-text-2); } .chk input { accent-color: var(--gp-accent); }
  .btns { display: flex; gap: 8px; flex-wrap: wrap; } .status { padding: 12px 16px; font-size: 13px; }`;
