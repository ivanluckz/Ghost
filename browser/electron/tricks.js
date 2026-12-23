import { ipcMain } from "electron";
import { randomUUID } from "node:crypto";
import { internalKit as K } from "./internal.js";
import { ghostEvents, ANIMATIONS } from "./ghost-events.js";
import { parseJson } from "../src/llm.js";
import { TrickStore, matchTrick, teachRequest, validateTrick, cleanDraft, heuristicDraft, stepText, parseHotkey, hotkeyMatches,
  DRAFT_SYSTEM, AI_STEPS, STEP_TYPES, MAX_STEPS, normPhrase, siteUrl } from "../src/tricks.js";

// Ghost tricks in the app (rules and the store: src/tricks.js).
//  - The sidebar: a message that is a trick's phrase ("grind mode", "ok ghost, game time") runs it
//    before anything goes to the agent; "teach a trick: when I say … : …" drafts one (the AI, or a
//    plain-words parser without one) and shows a card to Save, Edit or Cancel (ui/fx-tricks.js).
//  - ghost://tricks: every trick, an editor with drag-to-reorder steps, Test run, hotkeys, starters.
//  - The palette: Run trick: <name>, Teach a trick….
//  - Hotkeys: each trick may have one (Ctrl+Alt/Shift+key); the app's own shortcuts win.
// Steps are local actions. Skill and agent steps go to the sidebar as a normal request,
// so the permission rules and approval cards apply. Each run emits ghost-events "trick" (and
// "animation" for animation steps) for the ghost buddy (electron/ghost-events.js).
//
// ctx: { dir, tabs, spaces(), panels(), timer, gaming(), skills, llm, aiReady(),
//        schedules, send, win(), openInternal, theme(), runSkill(skill), ask(text) }
// → { store, fromPrompt(text), hotkey(input), run(trick, o), page(url, o), commands() }

const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
const siteMatch = (target, url) => {
  const h = hostOf(url);
  if (!h) return false;
  const t = target.replace(/^www\./, "");
  return h === t || h.endsWith(`.${t}`) || h.split(".")[0] === t || (t.includes(".") ? h.includes(t) : h.split(/[.:]/).includes(t)) || `${h}:${(() => { try { return new URL(url).port; } catch { return ""; } })()}` === t;
};

export function setupTricks(ctx) {
  const store = new TrickStore(ctx.dir);
  const drafts = new Map(); // draft id → { name, phrases, steps, dropped, source, at }
  let skipOnce = null; // an agent step's own request, so it isn't taken for a trick again
  let running = 0;
  const asked = new WeakMap(); // a page a trick has just opened → its address: getURL() is empty until it has loaded
  const say = (text) => ctx.send?.("agent:event", { type: "text", text });

  // ---------- Running ----------
  const allAudio = () => {
    const out = [];
    for (const t of ctx.tabs.tabs.values()) if (!t.wc.isDestroyed()) out.push(t.wc);
    for (const p of ctx.panels?.()?.all?.() ?? []) { const wc = p.wc ?? p.view?.webContents; if (wc && !wc.isDestroyed()) out.push(wc); }
    return out;
  };

  async function runStep(step, trick) {
    switch (step.type) {
      case "open": {
        const sp = ctx.spaces?.();
        let sid;
        if (step.space && sp) sid = sp.list.find((s) => s.name.toLowerCase() === step.space.toLowerCase())?.id ?? sp.create({ name: step.space }) ?? undefined;
        const ids = step.urls.map((u) => ctx.tabs.create(u, { activate: false, space: sid }));
        ids.forEach((id, i) => asked.set(ctx.tabs.tabs.get(id).wc, step.urls[i]));
        if (ids[0]) ctx.tabs.activate(ids[0]);
        sp?.notify?.();
        return `opened ${step.urls.length} tab${step.urls.length === 1 ? "" : "s"}${sid ? ` in ${step.space}` : ""}`;
      }
      case "timer": ctx.timer.start(step.minutes, { kind: step.kind }); return `${step.kind === "focus" ? "focus session" : "timer"}: ${step.minutes} min`;
      case "stop-timer": if (ctx.timer.state) ctx.timer.stop(); return "timer off";
      case "mute": {
        let n = 0;
        for (const wc of allAudio()) {
          if (step.target !== "all" && !siteMatch(step.target, wc.getURL() || asked.get(wc) || "")) continue;
          if (wc.audioMuted !== step.on) { wc.setAudioMuted(step.on); n++; }
          else n++;
        }
        ctx.tabs.notify?.();
        return `${step.on ? "muted" : "unmuted"} ${step.target === "all" ? "everything" : step.target}${n ? ` (${n})` : " (nothing open)"}`;
      }
      case "gaming": { const g = ctx.gaming?.(); if (!g) throw new Error("gaming mode isn't available"); g.set(step.on); return `gaming mode ${step.on ? "on" : "off"}`; }
      case "panel": {
        const panels = ctx.panels?.();
        if (!panels) throw new Error("web panels aren't available");
        const p = panels.list.find((x) => siteMatch(step.site, x.url));
        if (p) { panels.open(p.id); return `${step.site} panel open`; }
        const url = siteUrl(step.site.includes(".") ? step.site : `${step.site}.com`);
        if (url && panels.add({ url })) return `${step.site} panel added`;
        throw new Error(`no ${step.site} panel`);
      }
      case "skill": {
        const s = ctx.skills.find(step.name);
        if (!s) throw new Error(`no skill called “${step.name}”`);
        ctx.runSkill(s);
        return `running the skill “${s.name}”`;
      }
      case "agent": skipOnce = step.prompt; ctx.ask(step.prompt); return "asked the agent";
      case "animation": ghostEvents.emit("animation", { name: step.name, trick: trick.name }); return `ghost: ${step.name}`;
      case "summary": say(summary(step.of)); return `summary of ${step.of}`;
    }
    throw new Error("unknown step");
  }

  /** The "summary" step: what your schedules run today or tomorrow. Only what's there; never invents. */
  function summary(of = "tomorrow") {
    const now = Date.now();
    const day = new Date(of === "today" ? now : now + 86400_000).toDateString();
    const due = (ctx.schedules?.list() ?? []).filter((s) => s.enabled !== false && s.nextRun && new Date(s.nextRun).toDateString() === day);
    if (!due.length) return `Nothing scheduled for ${of} that I know of.`;
    return `${of === "today" ? "Today" : "Tomorrow"}: ${due.map((s) => `“${s.title}” runs at ${new Date(s.nextRun).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`).join("; ")}.`;
  }

  /** Runs a trick's steps in order: local ones now, the one AI step (if any) last. via: "sidebar" | "palette" | "hotkey" | "page". */
  async function run(trick, { via = "sidebar" } = {}) {
    if (running > 2) return { ok: false, results: [], error: "Too many tricks at once." };
    running++;
    const anim = trick.steps.find((s) => s.type === "animation")?.name ?? null;
    ghostEvents.emit("trick", { name: trick.name, animation: anim, via });
    const results = [];
    const order = [...trick.steps.filter((s) => !AI_STEPS.has(s.type)), ...trick.steps.filter((s) => AI_STEPS.has(s.type))];
    try {
      for (const s of order) {
        try { results.push({ step: s, ok: true, text: await runStep(s, trick) }); }
        catch (err) { results.push({ step: s, ok: false, text: err.message }); }
      }
    } finally { running--; }
    store.markRun(trick.id);
    const done = results.filter((r) => r.ok).map((r) => r.text);
    const failed = results.filter((r) => !r.ok).map((r) => `${stepText(r.step)}: ${r.text}`);
    say(`**${trick.name}** ✓ ${done.join(" · ")}${failed.length ? `\n\nCouldn't: ${failed.join("; ")}` : ""}`);
    return { ok: !failed.length, results };
  }

  // ---------- Drafts and the sidebar card (ui/fx-tricks.js) ----------
  function showDraft(d, intro) {
    const id = `d-${randomUUID().slice(0, 8)}`;
    drafts.set(id, { ...d, at: Date.now() });
    for (const [k, v] of drafts) if (Date.now() - v.at > 3600_000) drafts.delete(k);
    say(intro);
    ctx.send?.("tricks:draft", { id, name: d.name, phrases: d.phrases, steps: d.steps.map((s) => ({ type: s.type, text: stepText(s) })), dropped: d.dropped ?? [], via: d.source });
    return id;
  }

  async function draftFrom(text) {
    let d = null, how = "words";
    if (ctx.aiReady?.()) {
      try {
        const context = { skills: ctx.skills.list().map((s) => s.name).slice(0, 30),
          spaces: (ctx.spaces?.()?.list ?? []).map((s) => s.name) };
        d = cleanDraft(parseJson(await ctx.llm({ system: DRAFT_SYSTEM, prompt: `Request: ${text}\n\nWhat exists: ${JSON.stringify(context)}`, maxTokens: 1200 })));
        how = "ai";
      } catch (err) { console.warn("[tricks] draft:", err.message); d = null; }
    }
    const h = heuristicDraft(text);
    if (!d || !d.steps.length) { d = h; how = "words"; }
    if (!d.phrases.length && h.phrases.length) d.phrases = h.phrases;
    if (!d.phrases.length) d.phrases = [normPhrase(d.name).split(" ").slice(0, 3).join(" ")].filter((p) => p.length >= 3);
    if (!d.steps.length) { say("I couldn't turn that into steps I can do. Try: *teach a trick: when I say grind mode: open ManageBac and Docs, start a 50-minute focus timer, mute Discord*. Or build it on [ghost://tricks](ghost://tricks)."); return null; }
    return showDraft({ ...d, source: how }, `Here's the trick I drafted${how === "words" ? " (from your words, no AI)" : ""}. Check the steps, then press **Save**. You can also edit it on ghost://tricks.`);
  }

  function saveDraft(id, { name, phrases } = {}) {
    const d = drafts.get(id);
    if (!d) return { ok: false, errors: ["That draft expired. Ask again."] };
    const r = store.add({ name: name ?? d.name, phrases: phrases ?? d.phrases, steps: d.steps }, { source: d.source });
    if (r.ok) drafts.delete(id);
    return r;
  }

  const fromUi = (e) => e.sender === ctx.win?.()?.webContents;
  ipcMain.on("tricks:save", (e, { id, name, phrases } = {}) => {
    if (!fromUi(e)) return;
    const r = saveDraft(String(id), { name: name != null ? String(name) : undefined, phrases: phrases != null ? String(phrases).split(",") : undefined });
    e.sender.send("tricks:saved", { id, ok: r.ok, errors: r.errors, name: r.trick?.name, phrases: r.trick?.phrases });
    if (r.ok) say(`Saved **${r.trick.name}**. Say *${r.trick.phrases[0]}* any time${r.trick.hotkey ? ` or press ${r.trick.hotkey}` : ""}.`);
  });
  ipcMain.on("tricks:dismiss", (e, id) => { if (fromUi(e)) drafts.delete(String(id)); });
  ipcMain.on("tricks:edit", (e, id) => { if (fromUi(e) && drafts.has(String(id))) ctx.openInternal?.("tricks", `?draft=${encodeURIComponent(String(id))}`); });

  /** For the sidebar (main.js runTask): true when the message was a trick or a teach request. */
  function fromPrompt(text) {
    const t = String(text ?? "").trim();
    if (skipOnce && t === skipOnce) { skipOnce = null; return false; }
    const teach = teachRequest(t);
    if (teach) { draftFrom(teach).catch((err) => say(`Couldn't draft that trick: ${err.message}`)); return true; }    const m = matchTrick(t, store.list());
    if (!m) return false;
    run(m.trick, { via: "sidebar" });
    return true;
  }

  function hotkey(input) {
    const t = store.list().find((x) => x.enabled !== false && x.hotkey && hotkeyMatches(parseHotkey(x.hotkey), input));
    if (!t) return false;
    run(t, { via: "hotkey" });
    return true;
  }

  // ---------- ghost://tricks ----------
  async function page(url, { action, form }) {
    if (url.host !== "tricks") return null;
    const f = (k) => String(form?.get(k) ?? url.searchParams.get(k) ?? "");
    const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
    if (action === "save") {
      let t;
      try { t = JSON.parse(f("trick")); } catch { return json({ ok: false, errors: ["That didn't come through."] }); }
      const r = t.id && store.get(t.id) ? store.update(t.id, t) : store.add(t, { source: "page" });
      if (r.ok && f("draft")) drafts.delete(f("draft"));
      return json({ ok: r.ok, errors: r.errors, trick: r.trick });
    }
    if (action === "check") { let t; try { t = JSON.parse(f("trick")); } catch { t = {}; } const r = validateTrick(t, { others: store.list() }); return json({ ok: r.ok, errors: r.errors }); }
    if (action === "delete") return json({ ok: store.remove(f("id")) });
    if (action === "toggle") { const t = store.get(f("id")); if (!t) return json({ ok: false }); return json(store.update(t.id, { enabled: f("on") === "1" })); }
    if (action === "run") {
      const t = store.get(f("id"));
      if (!t) return json({ ok: false, error: "That trick is gone." });
      const r = await run(t, { via: "page" });
      return json({ ok: r.ok, results: r.results.map((x) => ({ text: stepText(x.step), ok: x.ok, note: x.text })) });
    }
    if (action === "restore") { store.restoreStarters(); return K.back("ghost://tricks"); }
    if (action) return K.back("ghost://tricks");
    return K.html(render(url.searchParams.get("draft"), url.searchParams.get("edit")));
  }

  function render(draftId, editId) {
    const { esc, token } = K;
    const d = draftId && drafts.get(draftId);
    const list = store.list();
    const data = { token, tricks: list, draft: d ? { name: d.name, phrases: d.phrases, steps: d.steps } : null, draftId: d ? draftId : null, edit: editId ?? null,
      types: Object.keys(STEP_TYPES), animations: ANIMATIONS, skills: ctx.skills.list().map((s) => s.name),
      spaces: (ctx.spaces?.()?.list ?? []).map((s) => s.name), maxSteps: MAX_STEPS };
    const cards = list.map((t) => `<div class="card trick" id="trick-${t.id}" data-id="${t.id}"><div class="row th">
        <div class="main"><span><b>${esc(t.name)}</b>${t.builtin ? ' <span class="pill">starter</span>' : ""}${t.enabled === false ? ' <span class="pill off">off</span>' : ""}</span>
        <small>Say ${t.phrases.map((p) => `“${esc(p)}”`).join(" or ")}${t.hotkey ? ` · ${esc(t.hotkey)}` : ""}${t.runs ? ` · ran ${t.runs}×` : ""}</small>
        <ol class="steps">${t.steps.map((s) => `<li>${esc(stepText(s))}</li>`).join("")}</ol></div>
        <span class="acts"><button class="gp-btn gp-btn-primary sm" data-run="${t.id}" type="button">Test run</button><button class="gp-btn gp-btn-glass sm" data-edit="${t.id}" type="button">Edit</button></span></div>
        <p class="msg" id="msg-${t.id}" role="status"></p></div>`).join("");
    return K.page({ title: "Tricks", theme: ctx.theme?.(), style: STYLE, body: `
      <h1>Ghost tricks<span>.</span></h1>
      <p class="lede">Say a phrase and Ghost-Prime does a whole routine: <i>grind mode</i> opens your study tabs, starts a focus session and mutes Discord. Type or say the phrase in the sidebar, pick <b>Run trick</b> in Ctrl+K, or give it a hotkey. Teach one in the sidebar: <i>teach a trick: when I say … : …</i>. Steps are local browser actions; a skill or agent step goes to the agent as a normal request, so your permission rules still apply.</p>
      <div class="bar"><button class="gp-btn gp-btn-primary sm" id="new" type="button">New trick</button>        <a class="gp-btn gp-btn-ghost sm" href="ghost://tricks/restore?t=${token}">Restore the starters</a></div>
      <div id="editor" class="card ed" hidden></div>
      <div id="list">${cards || K.emptyState("No tricks yet.", "Press New trick, or teach one in the sidebar.")}</div>
      <script>window.__TRICKS = ${JSON.stringify(data).replace(/</g, "\\u003c")};</script>
      <script>${EDITOR}</script>` });
  }

  // ---------- The palette ----------
  const commands = () => [
    { id: "tricks:page", title: "Run trick…", sub: "Your tricks: grind mode, game time, wind down… · ghost://tricks", group: "Agent & tasks", icon: "play", run: () => ctx.openInternal?.("tricks"), keywords: "trick tricks macro routine phrase grind mode game time wind down code mode" },
    { id: "tricks:teach", title: "Teach Ghost-Prime a trick…", sub: "“When I say grind mode: …”", group: "Agent & tasks", icon: "brain", run: () => { ctx.win?.()?.webContents.focus(); ctx.send?.("ui:ask", { text: "teach a trick: when I say ", prefill: true }); }, keywords: "teach trick macro new routine phrase" },
    ...store.list().filter((t) => t.enabled !== false).map((t) => ({ id: `trick:${t.id}`, title: `Run trick: ${t.name}`, sub: t.steps.map(stepText).join(" · ").slice(0, 110), group: "Agent & tasks", icon: "play",
      run: () => run(t, { via: "palette" }), keywords: `trick ${t.phrases.join(" ")} ${t.name}${t.hotkey ? ` ${t.hotkey}` : ""}` })),
  ];

  return { store, fromPrompt, hotkey, run, page, commands, drafts };
}

const STYLE = `
  .trick { padding: 10px; } .trick .th { align-items: flex-start; padding-top: 10px; } .trick .th:hover { background: none; } .trick .main { display: flex; flex-direction: column; gap: 4px; flex: 1; min-width: 0; }
  .trick .main b { font-size: 15px; font-weight: 600; } .trick small { color: var(--gp-text-2); font-size: 12.5px; }
  .steps { margin: 8px 0 4px; padding: 0; list-style: none; counter-reset: step; color: var(--gp-text-2); font-size: 13px; line-height: 1.45; }
  .steps li { counter-increment: step; display: flex; gap: 11px; padding: 3px 0; } .steps li::before { content: counter(step); flex: none; width: 19px; height: 19px; border-radius: 50%; display: grid; place-items: center; font: 600 11px/1 var(--gp-ui); color: var(--gp-text-2); background: var(--lg-tile-hot); box-shadow: var(--lg-line); }
  .acts { display: flex; gap: 6px; flex: none; } .pill { margin-left: 6px; padding: 4px 9px; border-radius: 999px; font: 500 11.5px/1 var(--gp-ui); background: var(--lg-tile-hot); box-shadow: var(--lg-line); color: var(--gp-text-2); }
  .pill.off { color: var(--gp-danger); } .msg { margin: 2px 14px 10px; font-size: 13px; color: var(--gp-text-2); } .msg:empty { display: none; } .msg.err { color: var(--gp-danger); }
  .ed h2 { margin: 0 0 14px; } .grid { display: grid; grid-template-columns: 1fr 1fr 160px; gap: 14px; margin-bottom: 16px; }
  @media (max-width: 700px) { .grid { grid-template-columns: 1fr; } }
  .tf { display: flex; flex-direction: column; gap: 7px; font-size: 12.5px; font-weight: 500; color: var(--gp-text-2); }
  .in { font-size: 13.5px; }
  .wrap textarea.in { height: 60px; padding: 9px 14px !important; border-radius: 14px !important; font: 400 13.5px/1.5 var(--gp-ui); }
  .srows { display: flex; flex-direction: column; gap: 8px; margin: 8px 0 12px; padding: 0; list-style: none; }
  .srow { display: flex; gap: 10px; align-items: center; padding: 8px 10px; border-radius: 18px; background: var(--lg-tile); box-shadow: var(--lg-lip), var(--lg-line); transition: box-shadow var(--gp-d-2), opacity var(--gp-d-2); }
  .srow.drag { opacity: .45; } .srow.over { box-shadow: var(--lg-lip), inset 0 0 0 2px var(--gp-accent); }
  .grip { cursor: grab; color: var(--gp-text-3); font: 600 14px/1 var(--gp-mono); padding: 0 4px; user-select: none; } .grip:active { cursor: grabbing; } .srow .n { width: 18px; color: var(--gp-text-2); font: 600 12px var(--gp-ui); }
  .srow .fields { display: flex; gap: 8px; flex: 1; flex-wrap: wrap; min-width: 0; } .srow .fields .in { flex: 1; min-width: 120px; }
  .x { flex: none; } .eerr { color: var(--gp-danger); font-size: 13px; margin: 8px 0; white-space: pre-line; } .eerr:empty { display: none; }
  .btns { display: flex; gap: 8px; flex-wrap: wrap; }`;

// The editor (ghost://tricks): plain DOM, steps drag to reorder (HTML5 drag and drop) or move with ↑/↓.
const EDITOR = `(() => {
  const D = window.__TRICKS, T = D.token, $ = (s) => document.querySelector(s);
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  const call = (a, body = {}) => fetch("ghost://tricks/" + a, { method: "POST", body: new URLSearchParams({ ...body, t: T }) }).then((r) => r.json()).catch((e) => ({ ok: false, errors: [String(e)] }));
  const LABEL = { open: "Open tabs", timer: "Timer / focus", "stop-timer": "Stop the timer", mute: "Mute / unmute", gaming: "Gaming mode", panel: "Web panel", skill: "Run a skill", agent: "Ask the agent", animation: "Buddy animation", summary: "Summary" };
  const ed = $("#editor");
  let cur = null;
  const input = (k, v, ph, list) => { const i = el("input", { className: "in", value: v ?? "", placeholder: ph || "" }); i.dataset.k = k; if (list) i.setAttribute("list", list); return i; };
  const select = (k, v, opts) => { const s = el("select", { className: "sel" }); s.dataset.k = k; for (const [val, l] of opts) s.append(el("option", { value: val, textContent: l, selected: String(v) === String(val) })); return s; };
  function fields(s) {
    switch (s.type) {
      case "open": { const t = el("textarea", { className: "in", value: (s.urls || []).join("\\n"), placeholder: "https://… (one per line)" }); t.dataset.k = "urls"; return [t, input("space", s.space, "Space (optional)", "dl-spaces")]; }
      case "timer": { const n = input("minutes", s.minutes ?? 25, "minutes"); n.type = "number"; n.step = "0.1"; n.min = "0.1"; n.max = "600"; return [n, select("kind", s.kind || "focus", [["focus", "Focus session"], ["timer", "Plain timer"]])]; }
      case "mute": return [input("target", s.target, "all, discord, youtube.com…"), select("on", s.on === false ? "false" : "true", [["true", "Mute"], ["false", "Unmute"]])];
      case "gaming": return [select("on", s.on === false ? "false" : "true", [["true", "On"], ["false", "Off"]])];
      case "panel": return [input("site", s.site, "discord")];
      case "skill": return [input("name", s.name, "Skill name", "dl-skills")];
      case "agent": return [input("prompt", s.prompt, "What the agent should do")];
      case "animation": return [select("name", s.name || "wave", D.animations.map((a) => [a, a]))];
      case "summary": return [select("of", s.of || "tomorrow", [["tomorrow", "Tomorrow"], ["today", "Today"]])];
      default: return [];
    }
  }
  function readStep(row) {
    const s = { type: row.querySelector("[data-k=type]").value };
    row.querySelectorAll(".fields [data-k]").forEach((i) => {
      const k = i.dataset.k; let v = i.value;
      if (k === "urls") v = v.split(/\\n|,/).map((x) => x.trim()).filter(Boolean);
      else if (k === "on") v = v === "true";
      else if (k === "minutes") v = Number(v);
      else if (k === "space" && !v.trim()) return;
      s[k] = v;
    });
    return s;
  }
  let dragged = null;
  function stepRow(s, ul) {
    const type = select("type", s.type, D.types.map((t) => [t, LABEL[t] || t]));
    const box = el("div", { className: "fields" }, ...fields(s));
    const up = el("button", { className: "gp-btn gp-btn-ghost sm x", type: "button", textContent: "↑", title: "Move up" });
    const down = el("button", { className: "gp-btn gp-btn-ghost sm x", type: "button", textContent: "↓", title: "Move down" });
    const rm = el("button", { className: "gp-btn gp-btn-ghost sm x", type: "button", textContent: "Remove" });
    const li = el("li", { className: "srow", draggable: true }, el("span", { className: "grip", textContent: "⋮⋮", title: "Drag to reorder" }), el("span", { className: "n" }), type, box, up, down, rm);
    type.onchange = () => box.replaceChildren(...fields({ type: type.value }));
    up.onclick = () => { if (li.previousElementSibling) li.parentNode.insertBefore(li, li.previousElementSibling); number(ul); };
    down.onclick = () => { if (li.nextElementSibling) li.parentNode.insertBefore(li.nextElementSibling, li); number(ul); };
    rm.onclick = () => { li.remove(); number(ul); };
    li.addEventListener("dragstart", (e) => { dragged = li; li.classList.add("drag"); e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", "step"); } catch {} });
    li.addEventListener("dragend", () => { li.classList.remove("drag"); ul.querySelectorAll(".over").forEach((x) => x.classList.remove("over")); dragged = null; number(ul); });
    li.addEventListener("dragover", (e) => { if (!dragged || dragged === li) return; e.preventDefault(); li.classList.add("over"); });
    li.addEventListener("dragleave", () => li.classList.remove("over"));
    li.addEventListener("drop", (e) => {
      e.preventDefault(); li.classList.remove("over");
      if (!dragged || dragged === li) return;
      const r = li.getBoundingClientRect();
      ul.insertBefore(dragged, e.clientY < r.top + r.height / 2 ? li : li.nextSibling);
      number(ul);
    });
    return li;
  }
  const number = (ul) => [...ul.children].forEach((li, i) => { li.querySelector(".n").textContent = String(i + 1); });
  function open(t, draftId) {
    cur = t;
    const name = input("name", t.name, "Grind mode"), phrases = input("phrases", (t.phrases || []).join(", "), "grind mode, study mode"), hk = input("hotkey", t.hotkey, "Ctrl+Alt+1");
    const ul = el("ul", { className: "srows", id: "steps" });
    for (const s of t.steps || []) ul.append(stepRow(s, ul));
    number(ul);
    const add = el("button", { className: "gp-btn gp-btn-glass sm", type: "button", textContent: "Add a step", onclick: () => { if (ul.children.length >= D.maxSteps) return; ul.append(stepRow({ type: "open", urls: [] }, ul)); number(ul); } });
    const on = el("input", { type: "checkbox", checked: t.enabled !== false, id: "en" });
    const err = el("p", { className: "eerr", id: "ed-err", role: "alert" });
    const read = () => ({ id: t.id, name: name.value, phrases: phrases.value.split(","), hotkey: hk.value, enabled: on.checked, steps: [...ul.children].map(readStep) });
    const save = el("button", { className: "gp-btn gp-btn-primary sm", type: "button", id: "ed-save", textContent: "Save", onclick: async () => {
      err.textContent = "";
      const r = await call("save", { trick: JSON.stringify(read()), draft: draftId || "" });
      if (r.ok) location.replace("ghost://tricks"); else err.textContent = (r.errors || ["Couldn't save it."]).join("\\n");
    } });
    const del = t.id ? el("button", { className: "gp-btn gp-btn-ghost sm", type: "button", textContent: "Delete", onclick: async () => { if (!confirm("Delete this trick?")) return; await call("delete", { id: t.id }); location.replace("ghost://tricks"); } }) : null;
    const cancel = el("button", { className: "gp-btn gp-btn-ghost sm", type: "button", textContent: "Cancel", onclick: () => { ed.hidden = true; ed.replaceChildren(); } });
    const lists = [["dl-skills", D.skills], ["dl-spaces", D.spaces]].map(([id, xs]) => el("datalist", { id }, ...xs.map((x) => el("option", { value: x }))));
    ed.replaceChildren(el("h2", { textContent: t.id ? "Edit trick" : draftId ? "Check this draft" : "New trick" }),
      el("div", { className: "grid" }, el("label", { className: "tf" }, "Name", name), el("label", { className: "tf" }, "Trigger phrases (comma-separated)", phrases), el("label", { className: "tf" }, "Hotkey (optional)", hk)),
      el("p", { className: "tf", textContent: "Steps, in order (drag to reorder)" }), ul, el("div", { className: "btns" }, add),
      el("label", { className: "tf", style: "flex-direction:row;gap:8px;align-items:center;margin:12px 0 4px" }, on, "Turned on"), err,
      el("div", { className: "btns" }, save, cancel, del), ...lists);
    ed.hidden = false;
    ed.scrollIntoView({ block: "start" });
  }
  $("#new").onclick = () => open({ name: "", phrases: [], steps: [{ type: "open", urls: [] }] });
  document.querySelectorAll("[data-edit]").forEach((b) => b.onclick = () => open(D.tricks.find((t) => t.id === b.dataset.edit)));
  document.querySelectorAll("[data-run]").forEach((b) => b.onclick = async () => {
    const m = document.getElementById("msg-" + b.dataset.run); m.classList.remove("err"); m.textContent = "Running…";
    const r = await call("run", { id: b.dataset.run });
    m.classList.toggle("err", !r.ok);
    m.textContent = r.results ? r.results.map((x) => (x.ok ? "✓ " : "✗ ") + x.text + (x.ok ? "" : " (" + x.note + ")")).join("  ·  ") : (r.error || "Couldn't run it.");
  });
  if (D.draft) open(D.draft, D.draftId);
  else if (D.edit) { const t = D.tricks.find((x) => x.id === D.edit); if (t) open(t); }
})();`;
