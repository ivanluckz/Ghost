import fs from "node:fs";
import path from "node:path";
import { detect, patternOf, prune, isSuppressed, describePattern, inferredSteps, scheduleOf, offerLine, suggestName, whenText, DEFAULTS } from "../src/habits.js";
import { internalKit as K } from "./internal.js";

// Habit autopilot: Ghost-Prime notices routines ("Mondays ~9:00: opens 4 dashboards, types the
// numbers into a sheet") and offers, once, to do them for you. On this computer only, and OFF by
// default (settings.habitsOn). While it's on it logs lightweight events in habits.json in
// Ghost-Prime's private folder: which site (host + first path segment) a tab opened and when, and,
// only on sites in the allowlist, the teach-by-showing recorder's action stream (clicks by label,
// typing, choices: electron/recorder-preload.cjs; secret fields are never recorded). Raw events are
// deleted after 30 days. The detector is src/habits.js. When it finds a routine it pops the island
// once (ui/habits-island.js); "Review steps" opens ghost://habits?review=<id>, where the inferred
// steps are editable before they become a skill (src/skills.js) plus a schedule (electron/schedules.js)
// or a "browser starts" trigger (electron/triggers.js). "Never suggest this" is remembered.
//
// ctx: { dir, settings, saveSettings, tabs, ipcMain, skills, schedules, triggers() (the engine), send, openInternal,
//        refreshIsland, hidePanel, store, paused(), agentTab(id) }
// → { page, islandState, act, commands, scan, state }
// Test hook: GP_HABITS_CLOCK_FILE holds a time (ms) the clock reads instead of now (test/e2e-habits.js).

const MAX_EVENTS = 20_000;
const OFFER_GAP_MS = 20 * 3600_000; // at most one new offer a day, whatever is found
// Look for routines once browsing has gone quiet for a while, so a routine isn't offered half-way through.
const SCAN_DELAY_MS = Number(process.env.GP_HABITS_SCAN_MS) || 3 * 60_000;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const hostOf = (url) => { try { return new URL(url).host.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };
const cleanHost = (s) => String(s ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "").slice(0, 120);
const str = (v, n) => (v == null ? undefined : String(v).replace(/\s+/g, " ").trim().slice(0, n));

// A recorder step, kept small: the page is not trusted, and secrets never have a value.
function cleanStep(s) {
  if (!s || typeof s !== "object") return null;
  switch (s.kind) {
    case "click": return { kind: "click", role: str(s.role, 40) || "element", name: str(s.name, 80), href: str(s.href, 300) };
    case "type": return s.secret ? { kind: "type", field: str(s.field, 60), secret: true } : { kind: "type", field: str(s.field, 60), value: str(s.value, 200) ?? "" };
    case "select": return { kind: "select", field: str(s.field, 60), value: str(s.value, 120) ?? "" };
    case "check": return { kind: "check", field: str(s.field, 60), checked: !!s.checked };
    case "key": return { kind: "key", key: "Enter", field: str(s.field, 60) };
    default: return null;
  }
}

export function setupHabits(ctx) {
  const { dir, settings, saveSettings, tabs, ipcMain, skills, schedules, send, openInternal } = ctx;
  const file = path.join(dir, "habits.json");
  const state = { events: [], patterns: {}, allow: [], lastOfferAt: 0 };
  try { Object.assign(state, JSON.parse(fs.readFileSync(file, "utf8"))); } catch {}
  let current = null; // the pattern id the island is offering right now
  const enabled = () => !!settings.habitsOn;

  // The clock (a test can set it through a file).
  const now = () => {
    const f = process.env.GP_HABITS_CLOCK_FILE;
    if (f) try { const at = Number(fs.readFileSync(f, "utf8")); if (at > 0) return at + Math.max(0, Date.now() - fs.statSync(f).mtimeMs); } catch {}
    return Date.now();
  };

  let saveTimer = null;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      state.events = prune(state.events, now()).slice(-MAX_EVENTS);
      try { fs.writeFileSync(file, JSON.stringify(state)); } catch (err) { console.warn("[habits] save:", err.message); }
    }, 800);
  };
  // Retention: raw events older than 30 days go, at start and every hour.
  state.events = prune(state.events ?? [], now());
  setInterval(() => { const n = state.events.length; state.events = prune(state.events, now()); if (state.events.length !== n) save(); }, 3600_000).unref?.();

  const tabIdOf = (wc) => { for (const [id, t] of tabs.tabs) if (t.wc === wc) return id; return null; };
  const ignored = (id) => !enabled() || !id || ctx.paused?.() || ctx.agentTab?.(id);
  const allowed = (url) => { const h = hostOf(url); return !!h && state.allow.some((a) => h === a || h.endsWith(`.${a}`)); };

  let scanTimer = null;
  const later = () => { clearTimeout(scanTimer); scanTimer = setTimeout(scan, SCAN_DELAY_MS); };
  function log(e) {
    state.events.push(e);
    if (state.events.length > MAX_EVENTS * 1.1) state.events = state.events.slice(-MAX_EVENTS);
    save();
    later();
  }

  // ---------- Visits: a tab arriving on a site (a new pattern in that tab, not every page of it) ----------
  const lastIn = new Map(); // tab id -> { site, at (index into events) }
  const watch = (wc) => {
    const nav = (url) => {
      const id = tabIdOf(wc);
      if (ignored(id)) return;
      const site = patternOf(url);
      if (!site || lastIn.get(id)?.site === site) return;
      const e = { t: now(), kind: "visit", site, url: url.split(/[?#]/)[0].slice(0, 300), title: "" };
      lastIn.set(id, { site, e });
      log(e);
    };
    wc.on("did-navigate", (_e, url) => nav(url));
    wc.on("did-navigate-in-page", (_e, url, isMainFrame) => { if (isMainFrame) nav(url); });
    wc.on("page-title-updated", (_e, title) => { const l = lastIn.get(tabIdOf(wc)); if (l && !l.e.title) { l.e.title = String(title).slice(0, 120); save(); } });
    wc.once("destroyed", () => { for (const id of [...lastIn.keys()]) if (!tabs.tabs.has(id)) lastIn.delete(id); });
  };
  for (const t of tabs.tabs.values()) watch(t.wc);
  tabs.on("created", watch);

  // ---------- Actions: the recorder's stream, only on allowed sites ----------
  ipcMain.handle("habits:capture", (e) => enabled() && !ctx.paused?.() && allowed(e.sender.getURL()) && !!tabIdOf(e.sender));
  const broadcast = () => { for (const t of tabs.tabs.values()) if (!t.wc.isDestroyed()) t.wc.send("habits:capture", enabled() && allowed(t.wc.getURL())); };
  ipcMain.on("recorder:step", (e, step) => {
    const id = tabIdOf(e.sender);
    if (ignored(id)) return;
    const url = e.sender.getURL();
    if (!allowed(url)) return;
    const s = cleanStep(step);
    const site = patternOf(url);
    if (s && site) log({ t: now(), kind: "action", site, step: s });
  });

  // ---------- Detection and the one-time offer ----------
  const never = () => Object.values(state.patterns).filter((p) => p.status === "never");
  const accepted = () => Object.values(state.patterns).filter((p) => p.status === "accepted");
  function scan() {
    if (!enabled()) return [];
    const t = now();
    const found = detect(state.events, { now: t });
    for (const p of found) {
      const old = state.patterns[p.id];
      state.patterns[p.id] = { ...old, ...p, status: old?.status ?? "new", detectedAt: t };
      // A routine that grew (more sites seen) replaces its earlier, unanswered offer quietly: no second pop.
      if (old) continue;
      const sites = p.sites.map((s) => s.site);
      const smaller = Object.values(state.patterns).find((q) => q.id !== p.id && q.status === "offered" && q.kind === p.kind
        && q.days.some((d) => p.days.includes(d)) && q.sites.every((s) => sites.includes(s.site)));
      if (smaller) {
        Object.assign(state.patterns[p.id], { status: "offered", offeredAt: smaller.offeredAt });
        delete state.patterns[smaller.id];
        if (current === smaller.id) current = p.id;
        ctx.refreshIsland?.();
      }
    }
    save();
    const pending = current && state.patterns[current]?.status === "offered";
    if (!pending && t - (state.lastOfferAt ?? 0) >= OFFER_GAP_MS) {
      const p = found.find((x) => x.offerable && state.patterns[x.id].status === "new" && !isSuppressed(x, never().map(toDismissed)) && !isSuppressed(x, accepted().map(toDismissed)));
      if (p) offer(state.patterns[p.id]);
    }
    return found;
  }
  const toDismissed = (p) => ({ id: p.id, kind: p.kind, days: p.days, sites: p.sites.map((s) => s.site) });

  function offer(p) {
    p.status = "offered"; // offered once: it never pops again, whatever the answer
    p.offeredAt = now();
    state.lastOfferAt = p.offeredAt;
    current = p.id;
    save();
    send("island:message", { id: `habit:${p.id}`, label: "Habit autopilot", sender: `${offerLine(p)}: want Ghost-Prime to do it?`, where: whenText(p),
      preview: `${describePattern(p)}. Open the island to see the steps.` });
    ctx.refreshIsland?.();
  }

  function islandState() {
    const p = current && state.patterns[current];
    if (!p || p.status !== "offered") return null;
    return { id: p.id, line: `${offerLine(p)}: want Ghost-Prime to do it?`, when: whenText(p), title: describePattern(p),
      steps: inferredSteps(p).filter((l) => !/^\s/.test(l)).slice(0, 5), confidence: p.confidence };
  }

  function setNever(id, on) {
    const p = state.patterns[id];
    if (!p) return;
    p.status = on ? "never" : "new";
    if (!on) p.offeredAt = null;
    if (current === id) current = null;
    save();
    ctx.refreshIsland?.();
  }

  function act(action, arg) {
    const id = String(arg ?? current ?? "");
    if (action === "habit-review") { ctx.hidePanel?.(); openInternal("habits", `?review=${encodeURIComponent(id)}`); return; }
    if (action === "habit-later") { current = null; ctx.refreshIsland?.(); return; } // stays on ghost://habits; never pops again
    if (action === "habit-never") return setNever(id, true);
  }

  function setOn(on) {
    settings.habitsOn = !!on;
    saveSettings();
    broadcast();
    if (!on) { current = null; ctx.refreshIsland?.(); }
  }

  // Accepting: a skill from the (edited) steps, plus a schedule or a trigger.
  function accept(form) {
    const p = state.patterns[form.get("id")];
    if (!p) throw new Error("That routine isn't there any more.");
    const name = String(form.get("name") ?? "").trim() || suggestName(p);
    const steps = String(form.get("steps") ?? "").split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
    if (!steps.length) throw new Error("Keep at least one step.");
    const hasActions = Object.keys(p.actions ?? {}).length > 0;
    const skill = skills.save({ name, description: `Habit autopilot: ${describePattern(p)}`, steps, source: hasActions ? "shown" : "habit" });
    const prompt = hasActions ? `Run my skill "${skill.name}".`
      : `Run my skill "${skill.name}". It was inferred from sites I open at this time (no recorded clicks), so open each one and do what its steps say; ask me before anything irreversible.`;
    const how = String(form.get("how") ?? "schedule");
    p.status = "accepted";
    p.acceptedAt = now();
    p.skillId = skill.id;
    if (how === "start" && ctx.triggers?.()) {
      const t = ctx.triggers().add({ name: skill.name, event: "start", action: { type: "skill", skill: skill.name } });
      p.triggerId = t.id;
    } else {
      const every = String(form.get("every") ?? "");
      const days = form.getAll("day").map(Number).filter((d) => d >= 0 && d <= 6);
      const at = /^\d{1,2}:\d{2}$/.test(String(form.get("at") ?? "")) ? String(form.get("at")) : p.at;
      const when = every === "day" ? { every: "day", at } : every === "week" ? { every: "week", at, days: days.length ? days : scheduleOf(p).days ?? [1] } : { ...scheduleOf(p), at };
      const s = schedules.add({ title: skill.name, prompt, when });
      p.scheduleId = s.id;
    }
    if (current === p.id) current = null;
    save();
    ctx.refreshIsland?.();
    return skill;
  }

  function deleteAll() {
    state.events = [];
    state.patterns = {};
    state.lastOfferAt = 0;
    current = null;
    lastIn.clear();
    save();
    ctx.refreshIsland?.();
  }

  // ---------- ghost://habits ----------
  function page(url, { action, form }) {
    if (url.host !== "habits") return null;
    const p = (k) => url.searchParams.get(k) ?? form?.get(k) ?? "";
    const done = (n, extra = "") => K.back(`ghost://habits${n ? `?n=${encodeURIComponent(n)}${extra}` : extra ? `?${extra.slice(1)}` : ""}`);
    try {
      if (action === "on") { setOn(true); return done("on"); }
      if (action === "off") { setOn(false); return done("off"); }
      if (action === "scan") { const f = scan(); return done(f.length ? "scanned" : "none"); }
      if (action === "never") { setNever(p("id"), true); return done("never"); }
      if (action === "unnever") { setNever(p("id"), false); return done("unnever"); }
      if (action === "accept" && form) { const s = accept(form); return done("accepted", `&skill=${encodeURIComponent(s.name)}`); }
      if (action === "allow") {
        const h = cleanHost(p("host"));
        if (h && /^[a-z0-9.-]+(:\d+)?$/.test(h) && !state.allow.includes(h)) { state.allow.push(h); save(); broadcast(); }
        return done(h ? "allowed" : "");
      }
      if (action === "disallow") { state.allow = state.allow.filter((a) => a !== p("host")); save(); broadcast(); return done("disallowed"); }
      if (action === "delete-all") { deleteAll(); return done("deleted"); }
    } catch (e) { return done(`error:${e.message}`, p("id") ? `&review=${encodeURIComponent(p("id"))}` : ""); }
    if (action) return done();
    return K.html(render(url));
  }

  function render(url) {
    const { esc, token } = K;
    const n = url.searchParams.get("n") ?? "";
    const review = url.searchParams.get("review");
    const confirm = url.searchParams.get("confirm");
    const a = (act, label, cls = "gp-btn-glass", q = "") => `<a class="gp-btn ${cls} sm" href="ghost://habits/${act}?t=${token}${q}">${label}</a>`;
    const fmt = (ts) => (ts ? new Date(ts).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
    const notice = { on: "Habit autopilot is on. Routines show up here after they've happened at least three times.", off: "Habit autopilot is off. Nothing new is logged; what's kept still expires after 30 days.",
      scanned: "Looked for routines.", none: "No routines yet: one shows up after the same sites at about the same time, at least three times.",
      never: "Won't suggest that again.", unnever: "It can be suggested again.", allowed: "Added to the action allowlist.", disallowed: "Removed from the allowlist.",
      deleted: "Deleted all habit data.", accepted: `Done: saved the skill “${url.searchParams.get("skill") ?? ""}” and set it to run. It's on ghost://skills and in the Tasks drawer.` }[n]
      ?? (n.startsWith("error:") ? n.slice(6) : "");
    const all = Object.values(state.patterns).sort((x, y) => (y.detectedAt ?? 0) - (x.detectedAt ?? 0));
    const active = all.filter((x) => x.status !== "never");
    const dismissed = all.filter((x) => x.status === "never");
    const chip = (x) => ({ new: "Found", offered: "Offered", accepted: "Set up", never: "Never suggest" }[x.status] ?? x.status);
    const row = (x) => `<div class="row hb"><div class="main"><b>${esc(describePattern(x))}</b>
        <small>${Math.round(x.confidence * 100)}% confidence · ${x.runs} of the last ${x.opportunities} time${x.opportunities === 1 ? "" : "s"} · last ${esc(fmt(x.lastRun))} · <span class="st st-${x.status}">${chip(x)}</span></small></div>
        <span class="actions">${x.status === "accepted" ? '<a class="gp-btn gp-btn-glass sm" href="ghost://skills">Skill</a>'
          : `<a class="gp-btn gp-btn-primary sm" href="ghost://habits?review=${x.id}">Set it up…</a>${a("never", "Never suggest this", "gp-btn-ghost", `&id=${x.id}`)}`}</span></div>`;
    const reviewing = review && state.patterns[review];
    const days = reviewing ? scheduleOf(reviewing).days ?? [] : [];
    const reviewCard = reviewing ? `<div class="card danger-zone" id="review"><h2>${esc(offerLine(reviewing))}: want Ghost-Prime to do it?</h2>
      <p>${esc(describePattern(reviewing))}. Edit the steps below (one per line; indented lines belong to the step above), then save. Ghost-Prime follows them with its usual tools, so a page that changed is fine, and it still asks before anything irreversible.</p>
      <form method="post" action="ghost://habits/accept"><input type="hidden" name="t" value="${token}"><input type="hidden" name="id" value="${reviewing.id}">
        <label class="tf"><span>Skill name</span><input class="hf" name="name" value="${esc(suggestName(reviewing))}" spellcheck="false"></label>
        <label class="tf"><span>Steps</span><textarea class="hf" name="steps" rows="${Math.min(16, inferredSteps(reviewing).length + 2)}" spellcheck="false">${esc(inferredSteps(reviewing).join("\n"))}</textarea></label>
        <div class="hgrid">
          <label class="tf"><span>Run it</span><select class="hf" name="how"><option value="schedule" selected>On a schedule</option><option value="start">When the browser starts</option></select></label>
          <label class="tf"><span>Every</span><select class="hf" name="every"><option value="week"${reviewing.kind !== "daily" ? " selected" : ""}>Week, on these days</option><option value="day"${reviewing.kind === "daily" ? " selected" : ""}>Day</option></select></label>
          <label class="tf"><span>At</span><input class="hf" name="at" type="time" value="${esc(reviewing.at)}"></label></div>
        <div class="days">${DAY_NAMES.map((d, i) => `<label class="chk"><input type="checkbox" name="day" value="${i}"${days.includes(i) ? " checked" : ""}> ${d.slice(0, 3)}</label>`).join("")}</div>
        <div class="btns"><button class="gp-btn gp-btn-primary sm" type="submit" id="habit-accept">Create skill &amp; schedule</button>
          <a class="gp-btn gp-btn-glass sm" href="ghost://habits">Not now</a>${a("never", "Never suggest this", "gp-btn-ghost", `&id=${reviewing.id}`)}</div></form></div>` : "";
    // Sites seen lately that could have their actions captured.
    const seen = [...new Set(state.events.filter((e) => e.kind === "visit").map((e) => hostOf(e.url)).filter((h) => h && !state.allow.includes(h)))].slice(-8).reverse();
    const allowRows = state.allow.map((h) => `<div class="row"><div class="main"><b>${esc(h)}</b><small>Clicks, typing and choices on this site are logged while Habit autopilot is on</small></div>${a("disallow", "Remove", "gp-btn-glass", `&host=${encodeURIComponent(h)}`)}</div>`).join("");
    const oldest = state.events[0]?.t;
    const on = enabled();
    return K.page({ title: "Habit autopilot", theme: ctx.store?.theme, style: `
      .hb .main b { font-size: 13.5px; font-weight: 600; white-space: normal; } .hb .main small { white-space: normal; }
      .hb .actions { display: flex; gap: 6px; flex: none; flex-wrap: wrap; justify-content: flex-end; }
      .st { font-weight: 600; } .st-offered, .st-new { color: var(--gp-accent-ink); } .st-accepted { color: var(--gp-success, #3ecf8e); }
      .explain { padding: 16px 18px; } .explain ul { margin: 8px 0 12px 18px; padding: 0; color: var(--gp-text-2); font-size: 13px; line-height: 1.6; }
      .tf { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; font-size: 12px; color: var(--gp-text-3); }
      .hf { width: 100%; box-sizing: border-box; min-height: 34px; padding: 6px 12px; border-radius: 10px; border: 0; color: var(--gp-text-1); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: inherit; outline: 0; }
      textarea.hf { font: 12.5px/1.55 var(--gp-mono); resize: vertical; }
      .hgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 0 14px; }
      .days { display: flex; flex-wrap: wrap; gap: 6px 14px; margin: 0 0 12px; }
      .chk { display: flex; gap: 6px; align-items: center; font-size: 13px; color: var(--gp-text-2); } .chk input { accent-color: var(--gp-accent); }
      .allowf { display: flex; gap: 8px; padding: 10px 12px; } .allowf .hf { flex: 1; }
      .sugg { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 12px 12px; }`, body: `
      <h1>Habit autopilot<span>.</span></h1>
      <p class="lede">Ghost-Prime notices things you do again and again (“Mondays ~9:00: opens 4 dashboards, types the numbers into a sheet”) and offers, once, to do them for you as a skill on a schedule.</p>
      ${notice ? `<div class="confirm"${n.startsWith("error:") ? ' role="alert"' : ""}><p>${esc(notice)}</p></div>` : ""}
      ${confirm === "all" ? `<div class="confirm" role="alert"><p>Delete every logged event, every routine found and the “never suggest” list? Skills and schedules you made from them stay.</p>
        <a class="gp-btn gp-btn-glass sm" href="ghost://habits">Cancel</a>${a("delete-all", "Delete all", "gp-btn-primary")}</div>` : ""}
      ${reviewCard}
      <div class="card explain"><h2 style="margin:0 0 4px;font-size:14px">${on ? "On" : "Off"}: ${on ? "logging on this computer" : "nothing is logged"}</h2>
        <ul><li><b>Off by default, and on this device only.</b> Nothing about your habits is sent anywhere or to any AI; the detector runs here.</li>
          <li>While on, it logs which <b>site</b> a tab opens (host and first path part, like <code class="gp-code">docs.google.com/spreadsheets</code>), and when (time of day, weekday).</li>
          <li>Clicks, typing and choices are logged <b>only on sites you add to the allowlist</b> below, the same way “Teach by showing” records them. Password, card and code fields are never recorded.</li>
          <li>Nothing is logged while Ghost-Prime itself is working. Raw events are <b>deleted after 30 days</b>.</li>
          <li>Each routine is offered <b>at most once</b>; “Never suggest this” keeps it quiet for good.</li></ul>
        <div class="btns">${on ? a("off", "Turn off") + a("scan", "Look for routines now") : a("on", "Turn on Habit autopilot", "gp-btn-primary")}</div></div>
      <div class="card"><p class="day">Routines found</p>${active.map(row).join("") || K.emptyState("No routines yet.", on ? "One shows up after the same sites at about the same time, three times or more." : "Turn it on to start noticing them.")}</div>
      ${dismissed.length ? `<div class="card"><p class="day">Never suggest</p>${dismissed.map((x) => `<div class="row"><div class="main"><b>${esc(describePattern(x))}</b></div>${a("unnever", "Allow again", "gp-btn-glass", `&id=${x.id}`)}</div>`).join("")}</div>` : ""}
      <div class="card"><p class="day">Action capture allowlist</p>${allowRows || '<p class="desc" style="padding:4px 12px;color:var(--gp-text-3);font-size:12.5px">No sites: only which sites you open is logged. Add a site to let a routine include what you do on it.</p>'}
        <form method="get" action="ghost://habits/allow" class="allowf"><input type="hidden" name="t" value="${token}"><input class="hf" name="host" placeholder="docs.google.com" spellcheck="false"><button class="gp-btn gp-btn-glass sm" type="submit">Allow</button></form>
        ${seen.length ? `<div class="sugg">${seen.map((h) => a("allow", `+ ${esc(h)}`, "gp-btn-ghost", `&host=${encodeURIComponent(h)}`)).join("")}</div>` : ""}</div>
      <div class="card danger-zone"><h2>Your habit data</h2>
        <p>${state.events.length} event${state.events.length === 1 ? "" : "s"} kept${oldest ? ` since ${esc(fmt(oldest))}` : ""}, in <code class="gp-code">habits.json</code> in Ghost-Prime's private folder. Raw events are deleted after ${DEFAULTS.retentionDays} days.</p>
        <div class="btns"><a class="gp-btn gp-btn-glass sm" href="ghost://habits?confirm=all">Delete all habit data</a></div></div>` });
  }

  // ---------- The command palette ----------
  const commands = () => [
    { id: "habits", title: "Open habit autopilot", sub: enabled() ? "On: routines Ghost-Prime noticed" : "Off: notice routines and offer to do them", group: "Agent & tasks", icon: "clock",
      run: () => openInternal("habits"), keywords: "habits habit autopilot routine routines repeat automate suggest pattern" },
    { id: "habits-toggle", title: enabled() ? "Turn off Habit autopilot" : "Turn on Habit autopilot", group: "Agent & tasks", icon: "clock",
      run: () => (enabled() ? setOn(false) : openInternal("habits")), keywords: "habits routine autopilot privacy" },
  ];

  return { page, islandState, act, commands, scan, state, setOn };
}
