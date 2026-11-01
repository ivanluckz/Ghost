// What the ghost can build for you, the pure part (no Electron here, so it runs under plain Node in tests):
//
//   companions   designCompanion(args, catalog) checks a companion the agent designed (src/tools.js
//                create_companion / update_companion): name, emoji, role, standing instructions (scanned like a
//                marketplace companion: no turning off approvals, no sending data to web addresses), sites, skills,
//                a schedule, up to 3 triggers, and a ghost look (a wardrobe skin, 1–2 accessories, a Kokoro voice).
//                Study companions always get the academic-integrity rule.
//   connectors   findConnectors(need) searches the built-in catalogue (electron/connectors.js) plus a curated list
//                of well-known official MCP servers; proposeConnector(input) turns the agent's proposal into what
//                the proposal card shows (the exact command or address, whether npx/uvx downloads a package,
//                which secrets the user will type on ghost://connectors). Secret VALUES are never accepted:
//                secretsIn(args) finds token-like strings anywhere in a tool call, and the tools refuse those calls.
//   suggestions  Suggestions: requests sorted into categories by a light llm() call (CLASSIFY_SYSTEM); when the same
//                category comes up 3 times in a week, the ghost offers a companion for it, once per category, at
//                most once a day, never after "Never suggest this".
//
// electron/ghost-builds.js wires these to the app (the cards, the stores, the ghost's intro).

import fs from "node:fs";
import path from "node:path";
import { CATALOGUE, validate, runLine, commandLine } from "./connectors.js";
import { describeWhen } from "./schedules.js";
import { scanInstructions } from "../src/market.js";

const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// ---------- Secrets: never through the model ----------
const SECRET_RES = [
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/, // GitHub
  /\bsk-(?:ant-|live_|test_|proj-|or-)?[A-Za-z0-9_-]{16,}/, // OpenAI, Anthropic, OpenRouter
  /\b[rsp]k_(?:live|test)_[A-Za-z0-9]{10,}/, // Stripe
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/, // Slack
  /\bAKIA[0-9A-Z]{16}\b/, // AWS
  /\bAIza[0-9A-Za-z_-]{30,}/, // Google
  /\b(?:ntn|secret)_[A-Za-z0-9]{20,}/, // Notion
  /\bglpat-[A-Za-z0-9_-]{16,}/, // GitLab
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, // a JWT
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /[?&](?:token|key|api[_-]?key|secret|password|passwd|access[_-]?token|auth|client[_-]?secret)=[^&\s]{6,}/i,
  /^-{0,2}(?:token|api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token|client[_-]?secret)[=:]\S{6,}$/i,
];
const SECRET_FLAG = /^-{1,2}(?:token|api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token|client[_-]?secret|key)$/i;
const randomish = (s) => s.length >= 32 && /^[A-Za-z0-9_\-+=]+$/.test(s) && /[A-Za-z]/.test(s) && /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s);

/** True for a string that looks like a token, key or password. */
export function looksSecret(value) {
  const s = String(value ?? "").trim();
  if (s.length < 8) return false;
  return SECRET_RES.some((re) => re.test(s)) || s.split(/[\s"'=:,]+/).some(randomish);
}

/** Paths ("args[2]", "url") of secret-looking strings anywhere in a tool call's arguments; a value after --token counts. */
export function secretsIn(input, at = "") {
  const out = [];
  if (typeof input === "string") { if (looksSecret(input)) out.push(at || "value"); return out; }
  if (Array.isArray(input)) {
    input.forEach((v, i) => {
      out.push(...secretsIn(v, `${at}[${i}]`));
      if (typeof v === "string" && i > 0 && SECRET_FLAG.test(String(input[i - 1]).trim()) && v.trim().length >= 6 && !out.includes(`${at}[${i}]`)) out.push(`${at}[${i}]`);
    });
    return out;
  }
  if (input && typeof input === "object") for (const [k, v] of Object.entries(input)) out.push(...secretsIn(v, at ? `${at}.${k}` : k));
  return out;
}

export const SECRET_REFUSAL = "Refused: that call carries something that looks like a secret (a token, key or password). Secrets never pass through the AI: name the variables or headers the server needs in `secrets` (names only, e.g. NOTION_TOKEN) and the user types the values themselves on ghost://connectors. Don't ask the user to paste a secret into the chat either.";

// ---------- Connectors: what's known ----------
// Well-known official servers, beyond the built-in catalogue. Only these and the catalogue are "known";
// anything else is shown as unknown (check it first), and nothing is ever downloaded or started from here.
export const CURATED = [
  { id: "memory", name: "Memory (knowledge graph)", blurb: "A local knowledge graph the agent can remember facts in.", type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"],
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/memory", keywords: "memory remember knowledge graph notes facts" },
  { id: "git", name: "Git", blurb: "Read, search and change local Git repositories.", type: "stdio", command: "uvx", args: ["mcp-server-git"],
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/git", keywords: "git repository repo commits branches diff local code", note: "Needs uv (Python) installed." },
  { id: "time", name: "Time", blurb: "Current time and time-zone conversions.", type: "stdio", command: "uvx", args: ["mcp-server-time"],
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/time", keywords: "time timezone clock date convert", note: "Needs uv (Python) installed." },
  { id: "sequential-thinking", name: "Sequential thinking", blurb: "A step-by-step thinking scratchpad for hard problems.", type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking", keywords: "thinking reasoning steps plan problem" },
  { id: "everything", name: "Everything (MCP test server)", blurb: "The MCP reference server: sample tools, prompts and resources for testing.", type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-everything"],
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/everything", keywords: "test testing example sample demo echo reference" },
  { id: "playwright", name: "Playwright", blurb: "A separate browser the agent can drive (Microsoft).", type: "stdio", command: "npx", args: ["@playwright/mcp@latest"],
    docs: "https://github.com/microsoft/playwright-mcp", keywords: "browser automation playwright web testing screenshots" },
  { id: "supabase", name: "Supabase", blurb: "Your Supabase projects: tables, SQL, logs (read-only by default here).", type: "stdio", command: "npx", args: ["-y", "@supabase/mcp-server-supabase@latest", "--read-only"],
    env: { SUPABASE_ACCESS_TOKEN: "" }, docs: "https://github.com/supabase-community/supabase-mcp", keywords: "supabase database postgres sql backend" },
  { id: "sentry", name: "Sentry", blurb: "Errors and issues from your Sentry projects (remote, signs in with OAuth).", type: "http", url: "https://mcp.sentry.dev/mcp",
    docs: "https://docs.sentry.io/product/sentry-mcp/", keywords: "sentry errors crashes issues monitoring bugs" },
  { id: "linear", name: "Linear", blurb: "Issues, projects and comments in Linear (remote).", type: "sse", url: "https://mcp.linear.app/sse",
    docs: "https://linear.app/docs/mcp", keywords: "linear issues tickets projects tasks tracker" },
  { id: "stripe", name: "Stripe", blurb: "Customers, payments and products in your Stripe account (remote).", type: "http", url: "https://mcp.stripe.com", headers: { Authorization: "Bearer " },
    docs: "https://docs.stripe.com/mcp", keywords: "stripe payments billing customers invoices" },
];
// Extra words for the built-in catalogue's entries (electron/connectors.js has names and blurbs only).
const CATALOGUE_WORDS = {
  filesystem: "files folders documents disk local pc computer", fetch: "web pages fetch url download markdown", github: "git repos repository issues pull requests code",
  notion: "notes wiki pages databases docs", gdrive: "google drive docs sheets files", gcal: "google calendar events schedule meetings",
  slack: "chat messages channels team workspace", brave: "search web news images",
};
const KNOWN = () => [...CATALOGUE.map((c) => ({ ...c, source: "catalogue", keywords: CATALOGUE_WORDS[c.id] ?? "" })), ...CURATED.map((c) => ({ ...c, source: "well-known" }))];
const DOWNLOADS = /^(npx|uvx|pnpx|bunx)$/i;
const secretNames = (k) => [...Object.keys(k.env ?? {}), ...Object.keys(k.headers ?? {})];
const words = (s) => String(s ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w));
const STOP = new Set(["the", "and", "for", "with", "my", "me", "to", "of", "an", "app", "apps", "connect", "connector", "server", "mcp", "want", "can", "use", "into", "from", "on", "in", "a", "it", "so", "that", "access", "ghost"]);

/** The built-in catalogue and the well-known list, best match first. → [{ id, name, blurb, how, downloads, secrets, docs, source }] */
export function findConnectors(need, { limit = 5 } = {}) {
  const want = words(need);
  const scored = KNOWN().map((k) => {
    const name = words(k.name), kw = words(`${k.keywords} ${k.id}`), blurb = words(k.blurb);
    let score = 0;
    for (const w of want) {
      if (name.includes(w) || k.id === w) score += 3;
      else if (kw.some((x) => x === w || (w.length > 3 && x.startsWith(w)))) score += 2;
      else if (blurb.includes(w)) score += 1;
    }
    return { k, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ k }) => ({ id: k.id, name: k.name, blurb: k.blurb, type: k.type,
    how: k.type === "stdio" ? commandLine(k.command, k.args) : k.url, downloads: k.type === "stdio" && DOWNLOADS.test(k.command),
    secrets: secretNames(k), docs: k.docs, note: k.note ?? "", source: k.source }));
}

export const knownConnector = (id) => KNOWN().find((k) => k.id === String(id ?? "").trim().toLowerCase()) ?? null;

/**
 * The agent's proposal → what the card shows and what prefills ghost://connectors. Throws a readable Error.
 * input: { id } (a known server) or { name, transport: stdio|http|sse, command, args, url, secrets: [names], why, tools: [names] }
 */
export function proposeConnector(input = {}, { platform = process.platform } = {}) {
  const leaked = secretsIn({ command: input.command, args: input.args, url: input.url, name: input.name, why: input.why, secrets: input.secrets, tools: input.tools });
  if (leaked.length) { const e = new Error(SECRET_REFUSAL); e.secret = leaked; throw e; }
  const known = input.id ? knownConnector(input.id) : null;
  if (input.id && !known) throw new Error(`There's no known connector "${input.id}". Use find_connector, or propose it by name, transport and command/URL.`);
  const type = known?.type ?? String(input.transport ?? input.type ?? "stdio").toLowerCase();
  const names = (list) => [...new Set((Array.isArray(list) ? list : []).map((s) => String(s).trim()).filter(Boolean))].slice(0, 12);
  const asked = names(input.secrets);
  for (const n of asked) if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(n)) throw new Error(`"${clip(n, 40)}" isn't a variable or header name. Pass the NAMES of the secrets only; the user types the values on ghost://connectors.`);
  const secrets = [...new Set([...(known ? secretNames(known) : []), ...asked])];
  const base = known ? { name: known.name, type, command: known.command, args: known.args, url: known.url }
    : { name: clip(input.name, 60), type, command: input.command, args: Array.isArray(input.args) ? input.args.map(String) : [], url: input.url };
  // The same checks the page's form makes (a name, a command, https for remote servers).
  const v = validate(type === "stdio" ? { name: base.name, type, command: base.command, args: base.args, env: {} } : { name: base.name, type, url: base.url, headers: {} });
  const line = type === "stdio" ? runLine({ command: v.command, args: v.args }, platform) : null;
  // Is this a package we know? (npx -y @scope/pkg …): the same package as a catalogue/curated entry.
  const pkgOf = (args) => (args ?? []).find((a) => !String(a).startsWith("-")) ?? "";
  const sameKnown = known ?? KNOWN().find((k) => (type === "stdio" ? k.type === "stdio" && k.command === v.command && pkgOf(k.args) === pkgOf(v.args) : k.url === v.url));
  return {
    name: v.name, type, command: v.command ?? null, args: v.args ?? [], url: v.url ?? null,
    line, where: type === "stdio" ? commandLine(v.command, v.args) : v.url,
    downloads: type === "stdio" && DOWNLOADS.test(v.command), pkg: type === "stdio" && DOWNLOADS.test(v.command) ? pkgOf(v.args) : null,
    known: !!sameKnown, catalog: sameKnown?.source === "catalogue" ? sameKnown.id : null, docs: sameKnown?.docs ?? null, blurb: sameKnown?.blurb ?? "", note: sameKnown?.note ?? "",
    secrets, secretKind: type === "stdio" ? "env" : "headers",
    headerPrefill: type === "stdio" ? {} : Object.fromEntries(secrets.map((h) => [h, known?.headers?.[h] ?? ""])),
    why: clip(input.why, 300), tools: names(input.tools).map((t) => clip(t, 60)),
  };
}

// ---------- Companions: what the agent designs ----------
const STUDY_RE = /\b(stud(y|ying|ies)|homework|assignments?|essays?|exams?|test prep|revis(e|ion|ing)|quiz(zes|zing)?|flash ?cards?|tutor(ing)?|school|class(es)?|courses?|coursework|lectures?|ib|myp|dp|criteri(a|on)|lab reports?|maths?|biology|chemistry|physics|history|geography|spanish|french|grammar|reading|writing)\b/i;
const HAS_INTEGRITY = /academic integrity|never (write|do|complete) (graded|my|the user'?s?) (work|assignments?|essays?|homework)/i;
export const INTEGRITY_RULE = "Academic integrity: coach me, explain and quiz me; never write graded work (essays, assignments, lab reports, answers to take-home tests or coursework) for me to hand in as my own. Help me understand, check my own drafts against the criteria, and point out what to improve. If I ask you to just do graded work, say so kindly and offer to help me do it myself.";
const TRIGGER_EVENTS = ["message", "watcher", "download", "tab", "start"];
const DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "When a tab opens quizlet.com → Offer a quick quiz" */
export function triggerText(t, c = null) {
  const when = { message: `When a new ${t.app && t.app !== "any" ? t.app[0].toUpperCase() + t.app.slice(1) : ""} message arrives`.replace("  ", " "), watcher: `When a page watcher${t.watcher ? ` "${t.watcher}"` : ""} fires`,
    download: `When a ${t.fileType ? `${t.fileType.toUpperCase()} ` : ""}download finishes`, tab: "When a tab opens a site", start: "When the browser starts" }[t.event] ?? `When ${t.event}`;
  const only = [t.site && `on ${t.site}`, t.from && `from ${t.from}`, t.where && `in ${t.where}`, t.contains && `containing "${t.contains}"`, t.mentionsMe && "that mentions me"].filter(Boolean).join(", ");
  return `${when}${only ? ` (${only})` : ""} → ${t.task || c?.task || "its usual job"}`;
}

/**
 * Checks and completes a companion the agent designed. catalog: { items: [{ id, name, slot }], skins: [{ id, name }],
 * voices: [{ id, label }], skills: [names] }. → { fields, look, triggers, warnings, study }. Throws a readable Error.
 */
export function designCompanion(a = {}, catalog = {}) {
  const warnings = [];
  const leaked = secretsIn({ name: a.name, role: a.role, instructions: a.instructions, task: a.task, sites: a.sites, triggers: a.triggers });
  if (leaked.length) throw new Error("Refused: the companion's fields contain something that looks like a secret (a token, key or password). Companions never hold secrets; the user signs in themselves or uses the Vault.");
  const name = clip(a.name, 40);
  if (!name) throw new Error("A companion needs a name, e.g. \"Quiz Quinn\".");
  let instructions = String(a.instructions ?? "").replace(/\r/g, "").trim().slice(0, 3600);
  if (instructions.length < 20) throw new Error("Write the companion's standing instructions: what it does, how, and what it never does (a few specific sentences).");
  const text = [name, a.role, instructions, a.task].filter(Boolean).join("\n");
  const flags = scanInstructions(text, "Its instructions");
  const blocks = flags.filter((f) => f.level === "block");
  if (blocks.length) throw new Error(`Refused: ${blocks.map((f) => f.text).join("; ")}. A companion must work in the user's interest and keep Ghost-Prime's approvals; rewrite the instructions without that.`);
  for (const f of flags.filter((x) => x.level === "caution")) warnings.push(f.text);
  const study = STUDY_RE.test(text);
  if (instructions && study && !HAS_INTEGRITY.test(instructions)) instructions = `${instructions}\n\n${INTEGRITY_RULE}`;

  const skillNames = new Set((catalog.skills ?? []).map((s) => String(s).toLowerCase()));
  const skills = (Array.isArray(a.skills) ? a.skills : []).map((s) => clip(s, 80)).filter(Boolean);
  const okSkills = skills.filter((s) => skillNames.has(s.toLowerCase()));
  if (okSkills.length < skills.length) warnings.push(`Left out skills that aren't saved: ${skills.filter((s) => !okSkills.includes(s)).join(", ")}`);

  const every = ["day", "week", "month", "hour", "minutes"].includes(a.every) ? a.every : null;
  const schedule = every ? { every, at: /^\d{1,2}:\d{2}$/.test(a.at ?? "") ? a.at : "09:00", ...(every === "week" ? { days: (Array.isArray(a.days) && a.days.length ? a.days : [1]).map(Number).filter((d) => d >= 0 && d <= 6) } : {}),
    ...(every === "month" ? { date: Math.min(31, Math.max(1, Number(a.date) || 1)) } : {}), ...(every === "minutes" ? { minutes: Math.max(15, Number(a.minutes) || 60) } : {}) } : null;

  const triggers = [];
  for (const t of (Array.isArray(a.triggers) ? a.triggers : []).slice(0, 3)) {
    if (!TRIGGER_EVENTS.includes(t?.event)) { warnings.push(`Left out a trigger with an unknown event "${clip(t?.event, 20)}" (a time of day is a schedule instead)`); continue; }
    triggers.push({ event: t.event, ...(t.event === "message" ? { app: ["discord", "gmail", "instagram", "any"].includes(t.app) ? t.app : "any" } : {}),
      ...Object.fromEntries(["from", "where", "contains", "site", "fileType", "watcher"].filter((k) => t[k]).map((k) => [k, clip(t[k], 120)])),
      ...(t.mentionsMe ? { mentionsMe: true } : {}), task: clip(t.task, 300) });
  }
  if ((a.triggers?.length ?? 0) > 3) warnings.push("Kept the first 3 triggers");

  // The ghost's look: a skin, 1–2 accessories (one per slot), a voice.
  const items = catalog.items ?? [], skins = catalog.skins ?? [], voices = catalog.voices ?? [];
  const look = { skin: "own", hat: null, face: null, held: null, neck: null, back: null, voice: "" };
  if (a.skin) { if (a.skin === "own" || skins.some((s) => s.id === a.skin)) look.skin = a.skin; else warnings.push(`"${clip(a.skin, 30)}" isn't a ghost colour; it uses its own colour`); }
  let worn = 0;
  for (const id of (Array.isArray(a.accessories) ? a.accessories : []).slice(0, 4)) {
    const it = items.find((i) => i.id === id);
    if (!it || !["hat", "face", "held", "neck", "back"].includes(it.slot)) { warnings.push(`"${clip(id, 30)}" isn't a wardrobe accessory a companion can wear`); continue; }
    if (worn >= 2) { warnings.push("A companion wears at most 2 accessories"); break; }
    if (look[it.slot]) { warnings.push(`Only one ${it.slot} item`); continue; }
    look[it.slot] = it.id;
    worn++;
  }
  if (a.voice) { if (voices.some((v) => v.id === a.voice)) look.voice = a.voice; else warnings.push(`"${clip(a.voice, 30)}" isn't a Kokoro voice; it has no voice`); }

  const sites = (Array.isArray(a.sites) ? a.sites : String(a.sites ?? "").split(/[\s,]+/)).map((s) => clip(s, 100)).filter(Boolean).slice(0, 20);
  const fields = { name, emoji: clip(a.emoji, 8) || "🤖", role: clip(a.role, 120), instructions, task: String(a.task ?? "").trim().slice(0, 600), sites, skills: okSkills,
    ...(a.onTrigger ? { onTrigger: String(a.onTrigger).slice(0, 600) } : {}) };
  return { fields, look, lookGiven: !!(a.skin || a.accessories?.length || a.voice), schedule, scheduleGiven: !!every || a.every === "none", triggers, warnings, study };
}

export const scheduleText = (w) => (w ? describeWhen(w) : "");
export const dayName = (d) => DAY[d] ?? "";

// ---------- Suggestions: "You often ask me to … — want a companion for that?" ----------
export const CLASSIFY_SYSTEM = `You sort requests a user gives their browser assistant into reusable kinds of help. Reply with ONLY JSON: {"category": "2-4 lowercase words naming the kind of help, e.g. game deals, flashcards from pages, email triage, job hunting, patch notes", "label": "a short verb phrase for it, e.g. check game deals"}. Requests on the same kind of task must get the same category. A one-off question, chit-chat, a single navigation or anything personal or sensitive gets {"category": "none"}.`;

/** The classifier's reply → { category, label } or null. */
export function parseCategory(text) {
  const m = String(text ?? "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o;
  try { o = JSON.parse(m[0]); } catch { return null; }
  const category = clip(o?.category, 40).toLowerCase().replace(/[^a-z0-9 &'-]/g, "").trim();
  if (!category || category === "none" || category.split(" ").length > 5) return null;
  return { category, label: clip(o.label, 60).replace(/[.!?]+$/, "") || category };
}

const WEEK = 7 * 86400_000, DAY_MS = 86400_000;
export const SUGGEST_AFTER = 3;

/** The suggestion log (builds.json next to companions.json). now(): the clock (a test clock in tests). */
export class Suggestions {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.file = path.join(dir, "builds.json");
    this.now = now;
    let d = {};
    try { d = JSON.parse(fs.readFileSync(this.file, "utf8")) ?? {}; } catch {}
    this.requests = Array.isArray(d.requests) ? d.requests : [];
    this.offered = d.offered && typeof d.offered === "object" ? d.offered : {};
    this.never = !!d.never;
    this.lastOffer = Number(d.lastOffer) || 0;
  }
  save() { try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify({ requests: this.requests, offered: this.offered, never: this.never, lastOffer: this.lastOffer }, null, 1)); } catch {} }
  /** One classified request. */
  note({ category, label }) {
    const at = this.now();
    this.requests = [...this.requests.filter((r) => at - r.at < 4 * WEEK), { at, category, label }].slice(-300);
    this.save();
  }
  /** The category to offer now, or null: SUGGEST_AFTER requests of it in the last week, never offered, no offer today. */
  due() {
    if (this.never) return null;
    const at = this.now();
    if (at - this.lastOffer < DAY_MS) return null;
    const recent = this.requests.filter((r) => at - r.at <= WEEK && at >= r.at);
    const counts = new Map();
    for (const r of recent) counts.set(r.category, [...(counts.get(r.category) ?? []), r]);
    for (const [category, rs] of counts) if (rs.length >= SUGGEST_AFTER && !this.offered[category]) return { category, label: rs.at(-1).label, count: rs.length };
    return null;
  }
  markOffered(category) { this.offered[category] = this.now(); this.lastOffer = this.now(); this.save(); }
  setNever() { this.never = true; this.save(); }
}
