// The ghost builds things for you: companions it designs and connectors it sets up, always as a proposal you
// confirm (README "The ghost builds companions and connectors"). The checks are in electron/builds-core.js.
//
//   companions   create_companion / update_companion (src/tools.js) design a full companion and show a preview
//                card in the sidebar and the ghost chat (ui/gp-build-card.js): its ghost (skin colours, emoji,
//                accessories), voice, instructions, schedule and triggers, with Create / Edit / Cancel. Nothing is
//                made without the click; Edit opens ghost://companions with the draft in the form. A new companion's
//                ghost pops in next to the buddy and introduces itself (electron/ghost-crew.js via crewEmit).
//                delete_companion always asks.
//   connectors   find_connector searches the catalogue; propose_connector shows a card with the exact command or
//                address, downloads, expected tools and the secrets needed, and "Open connector page to finish"
//                prefills ghost://connectors (electron/connectors-page.js proposals). The user types the secrets,
//                saves, confirms the command (the page's own "Run this command?") and Tests. Refused when the call
//                carries a secret-looking value, or when the run read web content (src/untrusted.js taint).
//                list_connectors: names, status and tool names, never secrets.
//   suggestions  after each sidebar/ghost-chat request, a light llm() call sorts it into a category; after 3 in a
//                week the ghost offers once: "You often ask me to … — want a companion for that?" (one per
//                category, at most one a day, not while Shadow is off or in gaming mode, "Never suggest this").
//
// INTEGRATION (main.js): builds = setupGhostBuilds({ dir, companions(), triggers(), connectors(), skills, schedules,
//   settings, llm, aiReady(), openInternal, ask(payload), offer(approvalPayload) → Promise, running(), quiet(), senders() });
//   toolsFor: companions: builds.companionTools, connectorTools: builds.connectorTools; runTask's finally:
//   builds.afterRun(prompt, { companion }); palette: builds.commands(); companions page drafts: builds.pageDrafts.
// Test knob: GP_BUILDS_CLOCK_FILE (a file holding the time in ms, for the suggestion clock).

import { ipcMain } from "electron";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { designCompanion, triggerText, scheduleText, findConnectors, proposeConnector, secretsIn, SECRET_REFUSAL, CLASSIFY_SYSTEM, parseCategory, Suggestions } from "./builds-core.js";
import { crewCatalog, crewEmit, skinColors, LOOK_SLOTS } from "./companion-looks.js";
import { VOICES } from "./tts-engine.js";
import { ghostEvents } from "./ghost-events.js";
import { proposals } from "./connectors-page.js";
import { COMPANION_COLORS } from "../src/companions.js";

const DRAFT_MS = 3600_000;
const handleOf = (c) => String(c?.name ?? "").trim().split(/\s+/).pop();
const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export function setupGhostBuilds(ctx) {
  const comps = () => ctx.companions?.() ?? null;
  const now = () => {
    const f = process.env.GP_BUILDS_CLOCK_FILE;
    if (f) try { const v = Number(fs.readFileSync(f, "utf8").trim()); if (v > 0) return v; } catch {}
    return Date.now();
  };
  const sugg = new Suggestions(ctx.dir, { now });
  const drafts = new Map(); // id → { kind, mode, d, companionId, choice, done, at }
  const newDraft = (o) => {
    for (const [k, v] of drafts) if (Date.now() - v.at > DRAFT_MS) drafts.delete(k);
    const id = randomUUID();
    const draft = { id, choice: null, done: false, at: Date.now(), ...o };
    drafts.set(id, draft);
    return draft;
  };

  // ---------- The wardrobe and voices the agent may pick from ----------
  const catalog = () => {
    const cat = crewCatalog();
    return { items: cat.items.filter((i) => LOOK_SLOTS.some(([s]) => s === i.slot)), skins: cat.skins, voices: VOICES, skills: (ctx.skills?.list?.() ?? []).map((s) => s.name) };
  };
  /** For create_companion's description: the ids it may use. */
  function catalogText() {
    const c = catalog();
    const bySlot = LOOK_SLOTS.map(([s]) => `${s}: ${c.items.filter((i) => i.slot === s).map((i) => i.id).join(", ")}`).filter((l) => !/: $/.test(l)).join("; ");
    return `Ghost look: skin is one of own (its own colour), ${c.skins.map((s) => s.id).join(", ")}. accessories: 1-2 ids, one per slot (${bySlot || "none available"}). voice: a Kokoro voice id (${VOICES.map((v) => `${v.id} ${v.name} ${v.accent === "British" ? "UK" : "US"} ${v.gender[0]}`).join(", ")}).`;
  }

  // ---------- The companion preview card ----------
  function lookView(look, color) {
    const cat = crewCatalog(), colors = skinColors(look, { color });
    const name = (id) => cat.items.find((i) => i.id === id)?.name ?? id;
    return { colors, skin: look.skin === "own" ? "Its own colour" : cat.skins.find((s) => s.id === look.skin)?.name ?? look.skin,
      items: LOOK_SLOTS.map(([s]) => look[s]).filter(Boolean).map(name), voice: VOICES.find((v) => v.id === look.voice)?.label ?? "" };
  }
  const colorFor = (look) => {
    const s = crewCatalog().skins.find((x) => x.id === look.skin);
    return /^#[0-9a-f]{6}$/i.test(s?.swatch ?? "") ? s.swatch : COMPANION_COLORS[(comps()?.companions.list().length ?? 0) % COMPANION_COLORS.length];
  };
  function companionCard(draft, taint) {
    const { d } = draft, f = d.fields;
    const color = draft.color ?? colorFor(d.look);
    return {
      kind: "companion", id: draft.id, mode: draft.mode, name: f.name, emoji: f.emoji, color, role: f.role, instructions: f.instructions, task: f.task,
      sites: f.sites, skills: f.skills, schedule: scheduleText(d.schedule), triggers: d.triggers.map((t) => triggerText(t, f)),
      look: lookView(d.look, color), warnings: d.warnings.slice(0, 5), integrity: d.study,
      taint: taint?.tainted ? (taint.sources ?? []).slice(0, 3) : null,
    };
  }
  const details = (d) => [d.fields.role && `Role: ${d.fields.role}`, d.schedule && `Schedule: ${scheduleText(d.schedule)}`, d.triggers.length && `Triggers: ${d.triggers.length}`,
    `Instructions: ${clip(d.fields.instructions, 220)}`].filter(Boolean).join(" · ");

  // ---------- Making it ----------
  function addTriggers(c, list) {
    const api = ctx.triggers?.()?.agentApi;
    const made = [], failed = [];
    for (const t of list) {
      if (!api) { failed.push("triggers aren't available"); break; }
      try {
        api.create({ name: `${c.name}: ${clip(t.task || t.event, 50)}`, event: t.event, app: t.app, from: t.from, where: t.where, contains: t.contains, site: t.site, fileType: t.fileType,
          watcher: t.watcher, mentionsMe: t.mentionsMe, action: "companion", companion: c.name, task: t.task || c.task });
        made.push(triggerText(t, c));
      } catch (err) { failed.push(err.message); }
    }
    return { made, failed };
  }
  function intro(c) {
    const line = `Hi, I'm ${c.name}!${c.role ? ` ${clip(c.role, 80).replace(/[.!]*$/, ".")}` : ""} Say @${handleOf(c)} when you need me.`;
    crewEmit("start", { companion: c, via: "intro" }); // its ghost pops in next to the buddy (electron/ghost-crew.js)…
    setTimeout(() => crewEmit("done", { id: c.id, status: "done", text: line }), 1200); // …and says hello in its bubble (and voice)
    ghostEvents.emit("line", { kind: "companion-intro", text: line, companion: c.name });
    return line;
  }
  function make(d, color) {
    const C = comps();
    if (!C) throw new Error("Companions aren't available right now.");
    const c = C.companions.add({ ...d.fields, color, schedule: d.schedule }, { source: "agent" });
    C.looks?.set(c.id, d.look);
    if (c.schedule) C.syncSchedule(c);
    const t = addTriggers(c, d.triggers);
    const line = intro(c);
    return { c, ...t, line };
  }
  const madeText = ({ c, made, failed, line }) => `Made the companion ${c.emoji} ${c.name}${c.role ? ` (${c.role})` : ""}${c.schedule ? `, running ${scheduleText(c.schedule)}` : ""}${made.length ? `, with ${made.length} trigger(s)` : ""}. `
    + `${failed.length ? `Some triggers couldn't be made: ${failed.join("; ")}. ` : ""}Its ghost just introduced itself ("${line}"). The user can ask it with @${handleOf(c)} and change it on ghost://companions.`;

  // ---------- The agent's companion tools (src/tools.js) ----------
  const companionTools = {
    list: () => comps()?.toolsApi.list() ?? "No companions yet.",
    ask: (o) => { const C = comps(); if (!C) throw new Error("Companions aren't available right now."); return C.toolsApi.ask(o); },
    catalogText,
    async create(args, { approve, taint } = {}) {
      const d = designCompanion(args, catalog());
      const draft = newDraft({ kind: "companion", mode: "create", d });
      draft.color = colorFor(d.look);
      const ok = await approve({ action: `Create companion: ${d.fields.emoji} ${d.fields.name}`, details: details(d), card: companionCard(draft, taint) });
      if (draft.done) return `The user saved ${d.fields.name} from the companions page.`;
      if (!ok) {
        drafts.get(draft.id) && draft.choice !== "edit" && drafts.delete(draft.id);
        return draft.choice === "edit" ? `The user opened the draft of ${d.fields.name} on ghost://companions to change it; it's made only when they press Save there. Don't make it again.`
          : "The user cancelled, so no companion was made. Don't retry unless they ask for it again.";
      }
      draft.done = true;
      drafts.delete(draft.id);
      return madeText(make(d, draft.color));
    },
    async update(args, { approve, taint } = {}) {
      const C = comps();
      const c = C?.companions.find(args.name);
      if (!c) throw new Error(`There's no companion called "${args.name}". Companions:\n${companionTools.list()}`);
      const { name: _, newName, ...changes } = args;
      const w = c.schedule ?? {};
      const merged = { name: newName || c.name, emoji: c.emoji, role: c.role, instructions: c.instructions, task: c.task, sites: c.sites, skills: c.skills,
        every: w.every, at: w.at, days: w.days, date: w.date, minutes: w.minutes, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v != null)) };
      if (args.every === "none") delete merged.every;
      const d = designCompanion(merged, catalog());
      const cur = C.looks?.get(c) ?? { skin: "own" };
      if (!(args.skin || args.accessories?.length || args.voice)) d.look = cur;
      else { if (!args.skin) d.look.skin = cur.skin; if (!args.voice) d.look.voice = cur.voice; if (!args.accessories?.length) for (const [s] of LOOK_SLOTS) d.look[s] = cur[s]; }
      const draft = newDraft({ kind: "companion", mode: "update", d, companionId: c.id, color: c.color });
      const ok = await approve({ action: `Change companion: ${c.emoji} ${c.name}`, details: details(d), card: companionCard(draft, taint) });
      if (!ok) { drafts.delete(draft.id); return draft.choice === "edit" ? `The user opened ${c.name} on ghost://companions to change it themselves.` : `The user cancelled: ${c.name} is unchanged.`; }
      drafts.delete(draft.id);
      const live = C.companions.get(c.id);
      if (!live) return `${c.name} was deleted in the meantime.`;
      C.companions.update(c.id, { ...d.fields, schedule: d.schedule });
      C.looks?.set(c.id, d.look);
      C.syncSchedule(live);
      const t = addTriggers(live, d.triggers);
      return `Updated ${live.emoji} ${live.name}${t.made.length ? ` and added ${t.made.length} trigger(s)` : ""}.${t.failed.length ? ` Some triggers couldn't be made: ${t.failed.join("; ")}.` : ""}`;
    },
    async remove({ name }, { approve } = {}) {
      const C = comps();
      const c = C?.companions.find(name);
      if (!c) throw new Error(`There's no companion called "${name}". Companions:\n${companionTools.list()}`);
      const ok = await approve({ action: `Delete companion: ${c.emoji} ${c.name}`, details: "Its notes, run history, schedule and triggers are deleted too · This can't be undone" });
      if (!ok) return `The user said no: ${c.name} stays.`;
      if (c.scheduleId) try { ctx.schedules?.remove(c.scheduleId); } catch {}
      const engine = ctx.triggers?.()?.triggers;
      for (const t of engine?.list?.() ?? []) if (t.action?.type === "companion" && [c.name, c.id].includes(t.action.name ?? t.action.id)) try { engine.remove(t.id); } catch {}
      C.companions.remove(c.id);
      C.looks?.remove(c.id);
      return `Deleted ${c.name}, with its schedule and triggers.`;
    },
  };

  // ---------- ghost://companions?draft=…: the draft in the form (Edit on the card) ----------
  const pageDrafts = {
    get(id) {
      const draft = drafts.get(String(id ?? ""));
      if (!draft || draft.kind !== "companion" || draft.mode !== "create" || draft.done) return null;
      const f = draft.d.fields;
      return { draftId: draft.id, ...f, color: draft.color, notes: [], schedule: draft.d.schedule, look: draft.d.look, triggers: draft.d.triggers.map((t) => triggerText(t, f)) };
    },
    /** The user pressed Save on a draft: its triggers too, and the hello. */
    saved(id, c) {
      const draft = drafts.get(String(id ?? ""));
      if (!draft || draft.done || !c) return;
      draft.done = true;
      drafts.delete(draft.id);
      addTriggers(c, draft.d.triggers);
      intro(c);
    },
  };

  // ---------- Connectors ----------
  const store = () => ctx.connectors?.() ?? null;
  const connectorTools = {
    find({ need }) {
      const hits = findConnectors(need);
      if (!hits.length) return `Nothing in Ghost-Prime's catalogue or its list of well-known official servers matches "${clip(need, 80)}". If the user knows a server (its docs page, command or address), propose it with name, transport and command/args or url; it's marked as unknown and they check it before anything runs. Don't guess package names.`;
      return `${hits.map((h, i) => `${i + 1}. ${h.name} [id: ${h.id}] (${h.source === "catalogue" ? "built-in catalogue" : "well-known official server"}): ${h.blurb}\n   ${h.type === "stdio" ? `runs: ${h.how}${h.downloads ? " (downloads the package)" : ""}` : `${h.type.toUpperCase()} address: ${h.how}`}`
        + `${h.secrets.length ? `\n   the user will need: ${h.secrets.join(", ")} (they type these themselves)` : ""}${h.note ? `\n   note: ${h.note}` : ""}\n   docs: ${h.docs}`).join("\n")}\n\nTo set one up, call propose_connector with its id and why it helps.`;
    },
    async propose(args, { approve, taint } = {}) {
      if (taint?.tainted) {
        const from = (taint.sources ?? []).slice(0, 3).join(", ") || "a web page";
        return `Refused: this task has read content from ${from}, so Ghost-Prime won't set up a connector in it (a page could be trying to get a program installed or an account connected). Tell the user why, and that they can add it themselves on ghost://connectors (Ctrl+K → Manage connectors) or ask you again in a new request.`;
      }
      if (secretsIn(args).length) throw new Error(SECRET_REFUSAL);
      const p = proposeConnector(args);
      const dup = store()?.all().find((s) => (p.type === "stdio" ? s.command === p.command && JSON.stringify(s.args ?? []) === JSON.stringify(p.args) : s.url === p.url));
      const draft = newDraft({ kind: "connector", p });
      const card = { kind: "connector", id: draft.id, name: p.name, why: p.why, blurb: p.blurb, type: p.type, line: p.line, url: p.url, where: p.where, downloads: p.downloads, pkg: p.pkg,
        known: p.known, docs: p.docs, note: p.note, secrets: p.secrets, tools: p.tools, existing: dup?.name ?? null };
      const ok = await approve({ action: `Set up connector: ${p.name}`, details: `${p.type === "stdio" ? `Runs: ${p.line}` : `Address: ${p.url}`}${p.downloads ? " · downloads a package" : ""}${p.secrets.length ? ` · You type: ${p.secrets.join(", ")}` : ""}`, card });
      drafts.delete(draft.id);
      if (!ok) return "The user cancelled: nothing was set up. Don't retry unless they ask.";
      const pid = randomUUID();
      proposals.set(pid, { ...p, at: Date.now() });
      for (const [k, v] of proposals) if (Date.now() - v.at > DRAFT_MS) proposals.delete(k);
      ctx.openInternal?.("connectors", `?proposal=${pid}`);
      return `Opened ghost://connectors with ${p.name} filled in. The user finishes it there: ${p.secrets.length ? `types ${p.secrets.join(", ")} themselves, ` : ""}saves, `
        + `${p.type === "stdio" ? "confirms the exact command before it runs, " : ""}and presses Test to see its tools. You can't do those steps and never see the secrets. Once it's set up, list_connectors shows it, and its tools appear next to yours in a new request (on Claude), each call asking the user first.`;
    },
    list() {
      const s = store();
      const all = s?.all() ?? [];
      if (!all.length) return "No connectors yet. find_connector + propose_connector can help the user add one.";
      return all.map((x) => {
        const st = !x.enabled ? "off" : x.type === "stdio" && !s.confirmed(x) ? "waiting for the user to confirm its command" : !x.status ? "not tested yet" : x.status.ok ? "connected" : "error";
        const tools = (x.status?.tools ?? []).map((t) => t.name).filter((n) => !(x.blocked ?? []).includes(n));
        return `- ${x.name} (${x.type === "stdio" ? "local command" : x.type.toUpperCase()}): ${st}${tools.length ? `; tools: ${tools.join(", ")}` : ""}${x.ask === false ? "; runs without asking" : "; asks before each call"}`;
      }).join("\n");
    },
  };

  // ---------- Suggestions ----------
  let chain = Promise.resolve();
  function afterRun(prompt, { companion = false } = {}) {
    const p = String(prompt ?? "").trim();
    if (sugg.never || companion || p.length < 12 || /^[/@]/.test(p) || !ctx.aiReady?.()) return chain;
    chain = chain.then(() => consider(p)).catch((err) => console.warn("[builds] suggestion:", err?.message ?? err));
    return chain;
  }
  async function consider(prompt) {
    const cat = parseCategory(await ctx.llm({ system: CLASSIFY_SYSTEM, prompt: prompt.slice(0, 600), maxTokens: 80 }).catch(() => null));
    if (!cat) return;
    sugg.note(cat);
    const due = sugg.due();
    if (!due || ctx.running?.() || ctx.quiet?.()) return; // asked again after the next request
    const C = comps();
    const words = due.category.split(" ").filter((w) => w.length > 3);
    if (C?.companions.list().some((c) => words.length && words.every((w) => `${c.name} ${c.role} ${c.task}`.toLowerCase().includes(w)))) { sugg.markOffered(due.category); return; }
    sugg.markOffered(due.category);
    const draft = newDraft({ kind: "suggest", category: due.category });
    const text = `You often ask me to ${due.label} — want a companion for that?`;
    const yes = await ctx.offer?.({ action: `Make a companion for: ${due.label}`, details: `You asked ${due.count} times this week`, kind: "suggest",
      card: { kind: "suggest", id: draft.id, text, label: due.label, count: due.count } });
    drafts.delete(draft.id);
    if (yes === true) ctx.ask?.({ text: `Make me a companion that helps me ${due.label} (I've asked you for it ${due.count} times this week). Design it with create_companion: a fitting name and emoji, a role, specific standing instructions in my interest, the sites it works on, and a ghost look and voice; add a schedule or triggers only if they clearly help.`, run: true });
    else if (draft.choice === "never") sugg.setNever();
  }

  // ---------- The cards' other buttons (Edit, Never): ui/gp-build-card.js ----------
  ipcMain.on("builds:choice", (e, { id, choice } = {}) => {
    if (!(ctx.senders?.() ?? []).includes(e.sender)) return;
    const draft = drafts.get(String(id ?? ""));
    if (!draft || draft.choice || !["edit", "cancel", "never", "later"].includes(choice)) return;
    draft.choice = choice;
    if (choice === "edit" && draft.kind === "companion") ctx.openInternal?.("companions", draft.mode === "update" ? `?edit=${encodeURIComponent(draft.companionId)}` : `?draft=${encodeURIComponent(draft.id)}`);
  });

  const commands = () => [
    { id: "builds:connect", title: "Ask the ghost to connect an app…", sub: "It finds a connector and fills in ghost://connectors; you finish it", group: "Agent & tasks", icon: "code",
      run: () => ctx.ask?.({ text: "Connect an app for me: ", prefill: true }), keywords: "connect app connector mcp integration notion github slack calendar ghost set up" },
    { id: "builds:companion", title: "Ask the ghost to make a companion…", sub: "It designs one (look, voice, schedule) and shows you a preview first", group: "Agent & tasks", icon: "brain",
      run: () => ctx.ask?.({ text: "Make me a companion that ", prefill: true }), keywords: "companion make create design new specialist helper ghost" },
    ...(sugg.never ? [{ id: "builds:suggest-on", title: "Let the ghost suggest companions again", sub: "After you ask for the same kind of help 3 times in a week", group: "Settings & help", icon: "brain",
      run: () => { sugg.never = false; sugg.save(); }, keywords: "companion suggestions offer suggest again" }] : []),
  ];

  return { companionTools, connectorTools, pageDrafts, afterRun, commands, suggestions: sugg, drafts, get idle() { return chain; } };
}
