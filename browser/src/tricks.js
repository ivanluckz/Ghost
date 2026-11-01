import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// Ghost tricks: saved macros with a trigger phrase. "When I say grind mode: open my study tabs,
// start a 50-minute focus timer, mute Discord, island do-not-disturb on."
// A trick = a name, 1–5 trigger phrases, ordered steps of typed actions and an optional hotkey.
// Steps are local browser actions (open tabs, timers, mute, do-not-disturb, gaming mode, a web
// panel, a buddy animation, a summary). Skill, companion and agent steps are handed to the
// sidebar as a normal request, so they go through the usual permission rules.
// This file has no Electron: matching, validation, the starters, drafts and the store
// (tricks.json next to GHOST.md). electron/tricks.js runs them. Tests: test/tricks.js.

export const MAX_TRICKS = 60;
export const MAX_STEPS = 12;
export const MAX_PHRASES = 5;
export const MAX_URLS = 8;

const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// Sites people name in a trick, by the words they use.
export const SITES = {
  managebac: "https://www.managebac.com/",
  toddle: "https://web.toddleapp.com/",
  docs: "https://docs.google.com/",
  "google docs": "https://docs.google.com/",
  drive: "https://drive.google.com/",
  classroom: "https://classroom.google.com/",
  calendar: "https://calendar.google.com/",
  gmail: "https://mail.google.com/",
  github: "https://github.com/",
  mdn: "https://developer.mozilla.org/",
  "vs code docs": "https://code.visualstudio.com/docs",
  "vscode docs": "https://code.visualstudio.com/docs",
  "stack overflow": "https://stackoverflow.com/",
  stackoverflow: "https://stackoverflow.com/",
  youtube: "https://www.youtube.com/",
  spotify: "https://open.spotify.com/",
  discord: "https://discord.com/app",
  twitch: "https://www.twitch.tv/",
  steam: "https://store.steampowered.com/",
  quizlet: "https://quizlet.com/",
  "khan academy": "https://www.khanacademy.org/",
  notion: "https://www.notion.so/",
  chatgpt: "https://chatgpt.com/",
};

/** "managebac", "github.com", "https://x.y/z" → an http(s) address, or null. */
export function siteUrl(input) {
  const s = clip(input, 300).replace(/^["'“”]+|["'“”.]+$/g, "");
  if (!s) return null;
  const alias = SITES[s.toLowerCase()];
  if (alias) return alias;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
    if (!/^https?:$/.test(u.protocol)) return null;
    if (!/^[a-z0-9.-]+(:\d+)?$/i.test(u.host) || (!u.hostname.includes(".") && u.hostname !== "localhost")) return null;
    return u.href;
  } catch { return null; }
}

// Each step type: what it needs, cleaned. A step that can't be cleaned is an error.
const bool = (v, def = true) => (v === undefined || v === null ? def : v === true || v === "true" || v === "on" || v === 1 || v === "1");
const site = (s) => clip(s, 80).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
export const AI_STEPS = new Set(["skill", "companion", "agent"]);
export const STEP_TYPES = {
  open: (s) => {
    const raw = Array.isArray(s.urls) ? s.urls : s.url ? [s.url] : [];
    const urls = [...new Set(raw.map(siteUrl).filter(Boolean))].slice(0, MAX_URLS);
    if (!urls.length) throw new Error("an open step needs at least one web address");
    const out = { type: "open", urls };
    const space = clip(s.space, 30);
    if (space) out.space = space;
    return out;
  },
  timer: (s) => {
    const minutes = Number(s.minutes);
    if (!Number.isFinite(minutes) || minutes < 0.1 || minutes > 600) throw new Error("a timer needs 0.1 to 600 minutes");
    return { type: "timer", minutes: Math.round(minutes * 10) / 10, kind: s.kind === "timer" ? "timer" : "focus" };
  },
  "stop-timer": () => ({ type: "stop-timer" }),
  mute: (s) => {
    const target = /^(all|everything|every tab)$/i.test(String(s.target ?? "").trim()) ? "all" : site(s.target ?? s.site);
    if (!target || !/^[a-z0-9.:-]{2,80}$/.test(target)) throw new Error("a mute step needs \"all\" or a site");
    return { type: "mute", target, on: bool(s.on) };
  },
  dnd: (s) => ({ type: "dnd", on: bool(s.on) }),
  gaming: (s) => ({ type: "gaming", on: bool(s.on) }),
  panel: (s) => {
    const p = site(s.site ?? s.url);
    if (!p || !/^[a-z0-9.:-]{2,80}$/.test(p)) throw new Error("a panel step needs a site, like discord");
    return { type: "panel", site: p };
  },
  skill: (s) => {
    const name = clip(s.name, 80);
    if (!name) throw new Error("a skill step needs the skill's name");
    return { type: "skill", name };
  },
  companion: (s) => {
    const name = clip(s.name, 40).replace(/^@/, "");
    if (!name) throw new Error("a companion step needs the companion's name");
    return { type: "companion", name, task: clip(s.task, 500) };
  },
  agent: (s) => {
    const prompt = clip(s.prompt ?? s.task, 1000);
    if (prompt.length < 3) throw new Error("an agent step needs a request");
    return { type: "agent", prompt };
  },
  animation: (s) => {
    const name = clip(s.name, 24).toLowerCase();
    if (!/^[a-z][a-z-]{1,23}$/.test(name)) throw new Error("an animation step needs a name, like wave");
    return { type: "animation", name };
  },
  summary: (s) => ({ type: "summary", of: s.of === "today" ? "today" : "tomorrow" }),
};

/** One step → { ok, step, error }. */
export function validateStep(step) {
  if (!step || typeof step !== "object") return { ok: false, error: "a step must be an object" };
  const type = String(step.type ?? "").toLowerCase().trim().replace(/^unmute$/, "mute");
  const fix = STEP_TYPES[type];
  if (!fix) return { ok: false, error: `unknown step type "${clip(step.type, 30)}"` };
  try {
    const out = fix(step);
    if (String(step.type).toLowerCase() === "unmute") out.on = false;
    return { ok: true, step: out };
  } catch (err) { return { ok: false, error: err.message }; }
}

/** A trigger phrase as it's compared: lower case, no accents or punctuation. */
export function normPhrase(s) {
  return String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

// ---------- Hotkeys: Ctrl plus Alt or Shift, and a letter, digit or F-key ----------
export function parseHotkey(s) {
  const parts = String(s ?? "").split("+").map((p) => p.trim().toLowerCase()).filter(Boolean);
  if (!parts.length) return null;
  const key = parts.pop();
  const mods = new Set(parts.map((m) => ({ control: "ctrl", cmd: "ctrl", option: "alt" })[m] ?? m));
  if ([...mods].some((m) => !["ctrl", "alt", "shift"].includes(m))) return null;
  if (!/^([a-z0-9]|f([1-9]|1[0-2]))$/.test(key)) return null;
  if (!mods.has("ctrl") || !(mods.has("alt") || mods.has("shift"))) return null;
  return { ctrl: true, alt: mods.has("alt"), shift: mods.has("shift"), key };
}
export const hotkeyText = (h) => (h ? ["Ctrl", h.alt && "Alt", h.shift && "Shift", h.key.length === 1 ? h.key.toUpperCase() : h.key.toUpperCase()].filter(Boolean).join("+") : "");
/** input: Electron's before-input-event input. */
export function hotkeyMatches(h, input) {
  if (!h || !input) return false;
  const k = String(input.key ?? "").toLowerCase();
  return k === h.key && !!(input.control || input.meta) && !!input.alt === h.alt && !!input.shift === h.shift;
}

/**
 * A whole trick → { ok, trick, errors }. others: the other tricks (their phrases and hotkeys
 * can't be reused). Steps that fail are errors; nothing is silently dropped here.
 */
export function validateTrick(t = {}, { others = [] } = {}) {
  const errors = [];
  const name = clip(t.name, 40);
  if (!name) errors.push("Give the trick a name.");
  const phrases = [...new Set((Array.isArray(t.phrases) ? t.phrases : String(t.phrases ?? "").split(/[,\n]/)).map(normPhrase).filter(Boolean))];
  if (!phrases.length) errors.push("Add a trigger phrase, like “grind mode”.");
  if (phrases.length > MAX_PHRASES) errors.push(`Up to ${MAX_PHRASES} trigger phrases.`);
  for (const p of phrases) if (p.length < 3 || p.length > 40) errors.push(`“${p}” should be 3 to 40 letters.`);
  for (const p of phrases) {
    const clash = others.find((o) => o.id !== t.id && (o.phrases ?? []).includes(p));
    if (clash) errors.push(`“${p}” already starts “${clash.name}”.`);
  }
  const steps = [];
  const raw = Array.isArray(t.steps) ? t.steps : [];
  if (!raw.length) errors.push("Add at least one step.");
  if (raw.length > MAX_STEPS) errors.push(`Up to ${MAX_STEPS} steps.`);
  raw.slice(0, MAX_STEPS).forEach((s, i) => {
    const r = validateStep(s);
    if (r.ok) steps.push(r.step); else errors.push(`Step ${i + 1}: ${r.error}.`);
  });
  if (steps.filter((s) => AI_STEPS.has(s.type)).length > 1) errors.push("Only one skill, companion or agent step per trick (the agent does one request at a time).");
  for (const s of steps) if (s.type === "agent" && others.some((o) => o.id !== t.id && (o.phrases ?? []).includes(normPhrase(s.prompt)))) errors.push("An agent step can't be another trick's phrase.");
  let hotkey = null;
  if (t.hotkey && String(t.hotkey).trim()) {
    const h = parseHotkey(t.hotkey);
    if (!h) errors.push("A hotkey needs Ctrl plus Alt or Shift and a letter, digit or F-key, like Ctrl+Alt+1.");
    else {
      hotkey = hotkeyText(h);
      const clash = others.find((o) => o.id !== t.id && o.hotkey && hotkeyText(parseHotkey(o.hotkey)) === hotkey);
      if (clash) errors.push(`${hotkey} already runs “${clash.name}”.`);
    }
  }
  const trick = { name, phrases: phrases.slice(0, MAX_PHRASES), steps, hotkey, enabled: t.enabled !== false };
  return { ok: !errors.length, trick, errors };
}

// ---------- Matching what was said or typed ----------
const LEAD = new Set(["hey", "hi", "ok", "okay", "yo", "ghost", "ghostprime", "prime", "please", "pls", "lets", "let", "us", "start", "run", "activate", "begin", "enter", "go", "do", "trick", "the", "its", "it", "is", "time", "for", "switch", "to", "into", "turn", "on", "now"]);
const TAIL = new Set(["please", "pls", "now", "thanks", "thx", "ghost", "time", "on", "go"]);
// The message with filler taken off: the front only, the end only, and both (a phrase may end in a filler word, like "game time").
const cores = (words) => {
  let a = 0, e = words.length;
  while (a < words.length && LEAD.has(words[a])) a++;
  while (e > 0 && TAIL.has(words[e - 1])) e--;
  const out = new Set();
  for (let i = 0; i <= a; i++) for (let j = Math.min(e, words.length); j <= words.length; j++) if (j > i) out.add(words.slice(i, j).join(" "));
  return [...out];
};
export function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return m || n;
  // Optimal string alignment: swapped neighbours ("mdoe") count as one edit.
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[m][n];
}

/**
 * The trick a short message asks for, or null. Exact ("grind mode"), or close enough: filler
 * around it ("ok ghost, grind mode please", "let's start game time") or a typo or two. Long
 * messages never match, so "find me the song grind mode" still goes to the agent.
 * → { trick, phrase, how: "exact" | "fuzzy", distance }
 */
export function matchTrick(text, tricks = []) {
  const n = normPhrase(text);
  if (!n) return null;
  const words = n.split(" ");
  if (words.length > 8) return null;
  const cs = cores(words);
  let best = null;
  for (const t of tricks) {
    if (t.enabled === false) continue;
    for (const p of t.phrases ?? []) {
      if (n === p) return { trick: t, phrase: p, how: "exact", distance: 0 };
      const pw = p.split(" ").length;
      const allowed = p.length <= 5 ? 0 : p.length <= 12 ? 1 : 2;
      for (const core of cs) {
        if (Math.abs(pw - core.split(" ").length) > 1) continue;
        const d = core === p ? 0 : levenshtein(core, p);
        if (d <= allowed && (!best || d < best.distance)) best = { trick: t, phrase: p, how: "fuzzy", distance: d };
      }
    }
  }
  return best;
}

/** "teach a trick: …", "new trick …", "make a trick when I say …" → the description, or null. */
export function teachRequest(text) {
  const m = String(text ?? "").trim().match(/^(?:please\s+)?(?:teach|make|create|add|new|save)\s+(?:me\s+|you\s+)?(?:a\s+|new\s+|another\s+)*trick\b\s*[:\-–—,]?\s*([\s\S]{3,})$/i);
  return m ? m[1].trim() : null;
}

// ---------- How a step reads ----------
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };
export function stepText(s) {
  switch (s?.type) {
    case "open": return `Open ${s.urls.map(hostOf).join(", ")}${s.space ? ` in the “${s.space}” space` : ""}`;
    case "timer": return s.kind === "focus" ? `Start a ${s.minutes}-minute focus session` : `Start a ${s.minutes}-minute timer`;
    case "stop-timer": return "Stop the timer (focus off)";
    case "mute": return s.target === "all" ? (s.on ? "Mute every tab" : "Unmute every tab") : `${s.on ? "Mute" : "Unmute"} ${s.target}`;
    case "dnd": return `Island do-not-disturb ${s.on ? "on" : "off"}`;
    case "gaming": return `Gaming mode ${s.on ? "on" : "off"}`;
    case "panel": return `Open the ${s.site} panel`;
    case "skill": return `Run the skill “${s.name}”`;
    case "companion": return `Ask @${s.name}${s.task ? `: ${s.task}` : ""}`;
    case "agent": return `Ask the agent: ${s.prompt}`;
    case "animation": return `Ghost buddy: ${s.name}`;
    case "summary": return `Summary of ${s.of}`;
    default: return "Unknown step";
  }
}

// ---------- The starters ----------
export const STARTERS = [
  { key: "grind-mode", name: "Grind mode", phrases: ["grind mode", "study mode"], steps: [
    { type: "open", urls: [SITES.managebac, SITES.docs], space: "Study" },
    { type: "timer", minutes: 50, kind: "focus" },
    { type: "mute", target: "discord", on: true },
    { type: "gaming", on: false },
    { type: "dnd", on: true },
    { type: "animation", name: "nod" },
  ] },
  { key: "game-time", name: "Game time", phrases: ["game time", "gaming time"], steps: [
    { type: "stop-timer" },
    { type: "dnd", on: false },
    { type: "mute", target: "discord", on: false },
    { type: "gaming", on: true },
    { type: "panel", site: "discord" },
    { type: "animation", name: "cheer" },
  ] },
  { key: "wind-down", name: "Wind down", phrases: ["wind down", "goodnight ghost"], steps: [
    { type: "mute", target: "all", on: true },
    { type: "dnd", on: true },
    { type: "summary", of: "tomorrow" },
    { type: "animation", name: "yawn" },
  ] },
  { key: "code-mode", name: "Code mode", phrases: ["code mode", "coding mode"], steps: [
    { type: "open", urls: [SITES.github, SITES.mdn, SITES["vs code docs"]], space: "Code" },
    { type: "animation", name: "think" },
  ] },
];

// ---------- Drafting a trick from plain words ----------
export const DRAFT_SYSTEM = `You turn a request into a Ghost-Prime "trick": a saved macro with trigger phrases and ordered steps of local browser actions. Step types (JSON objects):
{"type":"open","urls":["https://…"],"space":"optional space name"} opens tabs (into that space)
{"type":"timer","minutes":50,"kind":"focus"|"timer"} starts the island's focus session or timer
{"type":"stop-timer"} stops the timer ("focus off")
{"type":"mute","target":"all" or a site like "discord","on":true|false} mutes or unmutes tabs and panels
{"type":"dnd","on":true|false} the island's do-not-disturb for messages
{"type":"gaming","on":true|false} gaming mode
{"type":"panel","site":"discord"} opens that web panel
{"type":"skill","name":"…"} runs a saved skill
{"type":"companion","name":"…","task":"…"} asks a companion
{"type":"agent","prompt":"…"} asks the agent (only when no local step can do it; at most ONE skill, companion or agent step)
{"type":"animation","name":"wave|celebrate|cheer|think|peek|nod|spin|yawn|doze|sleep"} the ghost buddy plays it
{"type":"summary","of":"today"|"tomorrow"} a summary of what's due
Use real addresses: ManageBac https://www.managebac.com/, Google Docs https://docs.google.com/, GitHub https://github.com/, MDN https://developer.mozilla.org/. Only steps the user asked for, in their order. Trigger phrases are short (2–4 words), lower case. Reply with ONLY JSON: {"name":"Short name","phrases":["trigger phrase"],"steps":[…]}`;

/** The AI's draft → { name, phrases, steps, dropped: [errors] } (bad steps are dropped and listed). */
export function cleanDraft(out = {}) {
  const steps = [], dropped = [];
  for (const s of Array.isArray(out.steps) ? out.steps.slice(0, MAX_STEPS) : []) {
    const r = validateStep(s);
    if (r.ok) steps.push(r.step); else dropped.push(r.error);
  }
  let ai = 0;
  const kept = steps.filter((s) => !AI_STEPS.has(s.type) || ai++ === 0);
  if (kept.length < steps.length) dropped.push("only one skill, companion or agent step is kept");
  const phrases = (Array.isArray(out.phrases) ? out.phrases : [out.phrase ?? out.trigger ?? ""]).map(normPhrase).filter((p) => p.length >= 3 && p.length <= 40).slice(0, MAX_PHRASES);
  return { name: clip(out.name, 40) || (phrases[0] ? phrases[0].replace(/\b\w/g, (c) => c.toUpperCase()) : "New trick"), phrases, steps: kept, dropped };
}

/**
 * Without an AI: "when I say grind mode: open ManageBac and Docs, start a 50-minute focus timer,
 * mute Discord, dnd on" → a draft. It only understands the step types above; the rest is left out.
 */
export function heuristicDraft(text) {
  let s = String(text ?? "").replace(/[*_`]/g, "");
  s = s.replace(/\(([^)]*)\)/g, (_m, inner) => ` ${inner.replace(/,|\band\b/gi, " | ")} `);
  let phrase = "", rest = s;
  const m = s.match(/\bwhen\s+i\s+(?:say|type)\s+["“'‘]?([^"”'’:,.;]+?)["”'’]?\s*(?:[:,.;\-–—]|\bthen\b)\s*([\s\S]*)$/i);
  if (m) { phrase = normPhrase(m[1]); rest = m[2]; }
  const steps = [];
  for (let c of rest.split(/[,;]|\band then\b|\bthen\b|\band\b(?=\s+(?:open|start|mute|unmute|turn|set|stop|play|run|ask|switch|enable|disable|dnd|do not disturb|gaming|focus)\b)/i)) {
    c = c.trim();
    if (!c) continue;
    const low = c.toLowerCase();
    const mins = low.match(/(\d+(?:\.\d+)?)\s*-?\s*(?:min|minute|m\b)/);
    const offWord = /\boff\b|\bdisable\b|\bstop\b/.test(low);
    if (mins && /(timer|focus|pomodoro|study|session|countdown)/.test(low)) steps.push({ type: "timer", minutes: Number(mins[1]), kind: /\btimer\b/.test(low) && !/focus|pomodoro|study/.test(low) ? "timer" : "focus" });
    else if (/\b(stop|end)\b.*\btimer\b|\bfocus off\b/.test(low)) steps.push({ type: "stop-timer" });
    else if (/\b(dnd|do not disturb|do-not-disturb)\b/.test(low)) steps.push({ type: "dnd", on: !offWord });
    else if (/gaming[- ]?mode/.test(low)) steps.push({ type: "gaming", on: !/gaming[- ]?mode[- ]?off|\boff\b|\bdisable\b/.test(low) });
    else if (/\bunmute\b/.test(low)) steps.push({ type: "mute", target: /\b(all|everything)\b/.test(low) ? "all" : low.replace(/^.*\bunmute\s+/, "").replace(/\b(tabs?|my|the|panel)\b/g, "").trim(), on: false });
    else if (/\bmute\b/.test(low)) steps.push({ type: "mute", target: /\b(all|everything)\b/.test(low) ? "all" : low.replace(/^.*\bmute\s+/, "").replace(/\b(tabs?|my|the|panel)\b/g, "").trim(), on: true });
    else if (/\bpanel\b/.test(low)) { const p = low.replace(/\b(open|show|the|my|panel)\b/g, "").trim(); if (p) steps.push({ type: "panel", site: p }); }
    else if (/\b(open|launch|load)\b/.test(low)) {
      const urls = [];
      const body = c.replace(/^.*?\b(open|launch|load)\b/i, "");
      for (const piece of body.split(/\||\band\b|\s{2,}/i)) {
        const p = piece.trim().replace(/\b(my|the|tabs?|study|code|coding)\b/gi, " ").replace(/\s+/g, " ").trim();
        if (!p) continue;
        const known = Object.keys(SITES).sort((a, b) => b.length - a.length).find((k) => new RegExp(`\\b${k}\\b`, "i").test(p));
        const u = known ? SITES[known] : /[a-z0-9-]+\.[a-z]{2,}/i.test(p) ? siteUrl(p.match(/\S+\.[a-z]{2,}\S*/i)[0]) : null;
        if (u) urls.push(u);
      }
      if (urls.length) steps.push({ type: "open", urls });
    } else if (/\b(wave|celebrate|dance)\b/.test(low)) steps.push({ type: "animation", name: low.match(/\b(wave|celebrate|dance)\b/)[1] });
  }
  return cleanDraft({ name: phrase ? phrase.replace(/\b\w/g, (ch) => ch.toUpperCase()) : "", phrases: phrase ? [phrase] : [], steps });
}

/** A Rewind run (electron/rewind.js run.json) → a draft: its pages as an open step; anything else as one agent step. */
export function fromRun(run) {
  if (!run) return null;
  const urls = [];
  let other = false;
  for (const s of run.steps ?? []) {
    const u = s.name === "navigate" ? s.input?.url : s.name === "tabs" && s.input?.action === "new" ? s.input?.url : null;
    if (u) { const x = siteUrl(u); if (x && !urls.includes(x)) urls.push(x); }
    else if (!["snapshot", "screenshot", "get_text", "wait", "scroll", "tabs", "read_tabs", "history"].includes(s.name)) other = true;
  }
  const steps = [];
  if (urls.length) steps.push({ type: "open", urls: urls.slice(0, MAX_URLS) });
  if (other && run.prompt) steps.push({ type: "agent", prompt: run.prompt });
  if (!steps.length && run.prompt) steps.push({ type: "agent", prompt: run.prompt });
  const title = clip(run.title || run.prompt, 40);
  return cleanDraft({ name: title, phrases: [normPhrase(title).split(" ").slice(0, 3).join(" ")], steps });
}

// ---------- The store: tricks.json ----------
export class TrickStore {
  constructor(dir) {
    this.file = path.join(dir, "tricks.json");
    let data = null;
    try { data = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch {}
    this.items = Array.isArray(data?.tricks) ? data.tricks : [];
    if (!data?.seeded) { this.#seed(); this.#save(); }
  }

  #seed() {
    for (const s of STARTERS) {
      if (this.items.some((t) => t.key === s.key)) continue;
      const r = validateTrick(s, { others: this.items });
      if (r.ok) this.items.push({ id: randomUUID(), key: s.key, builtin: true, ...r.trick, created: Date.now(), updated: Date.now(), runs: 0, lastRun: null });
    }
  }
  #save() { try { fs.writeFileSync(this.file, JSON.stringify({ version: 1, seeded: true, tricks: this.items }, null, 1)); } catch {} }

  list() { return this.items.slice(); }
  get(id) { return this.items.find((t) => t.id === id) ?? null; }
  find(nameOrId) {
    const k = normPhrase(nameOrId);
    return this.get(nameOrId) ?? this.items.find((t) => normPhrase(t.name) === k || t.phrases.includes(k)) ?? null;
  }

  /** → { ok, trick, errors } */
  add(input, { source = "user" } = {}) {
    if (this.items.length >= MAX_TRICKS) return { ok: false, errors: [`Up to ${MAX_TRICKS} tricks.`] };
    const r = validateTrick(input, { others: this.items });
    if (!r.ok) return r;
    const trick = { id: randomUUID(), ...r.trick, source, created: Date.now(), updated: Date.now(), runs: 0, lastRun: null };
    this.items.push(trick);
    this.#save();
    return { ok: true, trick, errors: [] };
  }

  update(id, patch) {
    const t = this.get(id);
    if (!t) return { ok: false, errors: ["That trick is gone."] };
    const r = validateTrick({ ...t, ...patch, id }, { others: this.items });
    if (!r.ok) return r;
    Object.assign(t, r.trick, { updated: Date.now() });
    this.#save();
    return { ok: true, trick: t, errors: [] };
  }

  remove(id) {
    const n = this.items.length;
    this.items = this.items.filter((t) => t.id !== id);
    if (this.items.length !== n) this.#save();
    return this.items.length !== n;
  }

  /** Puts the starters that were deleted back. */
  restoreStarters() { this.#seed(); this.#save(); }

  markRun(id) {
    const t = this.get(id);
    if (!t) return;
    t.runs = (t.runs ?? 0) + 1;
    t.lastRun = Date.now();
    this.#save();
  }
}
