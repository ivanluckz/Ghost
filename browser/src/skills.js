import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { writeJsonAtomic } from "../electron/json-file.js";

// Ghost-Prime's skills: tasks it was taught, by watching the user do them once (teach by
// showing: electron/recorder.js) or by saving what it just did (the save_skill tool). A skill
// is a name, a short description and plain-language steps. Ghost-Prime replays one by reading
// the steps (get_skill) and doing them with its usual tools, so a page that changed since the
// recording is handled like any other page: it looks, and finds the new way.
// Kept in skills.json next to GHOST.md.

const MAX_SKILLS = 200;
const MAX_STEPS = 200;
const clean = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
// Card numbers and API keys never go into a skill, even inside a step the model wrote.
const scrub = (s) => s.replace(/\b(?:\d[ -]?){13,19}\b/g, "‹removed›").replace(/\bsk-ant-[\w-]+/gi, "‹removed›");

const q = (s) => `"${s}"`;
const where = (field) => (field ? ` into ${q(field)}` : "");

/**
 * Turns recorded steps (electron/recorder-preload.cjs, electron/recorder.js) into plain-language
 * instructions. A page change straight after a click or Enter is that action's result, shown
 * as "→ …"; any other one is the user going there (address bar, bookmark), so it's a step.
 */
export function describeSteps(steps) {
  const out = [];
  let prev = null;
  for (const s of steps) {
    switch (s.kind) {
      case "start": out.push(`Start on ${s.title ? `${q(s.title)} — ` : ""}${s.url}`); break;
      case "page":
        if (prev && ["click", "key"].includes(prev.kind)) out.push(`   → that opens ${s.url}`);
        else out.push(`Go to ${s.url}`);
        break;
      case "tab": out.push(`Switch to the tab ${s.title ? `${q(s.title)} — ` : ""}${s.url}`); break;
      case "click": {
        const what = s.name ? `the ${s.role} ${q(s.name)}` : `the ${s.role}`;
        out.push(`Click ${what}${s.href && !s.name ? ` (${s.href})` : ""}`);
        break;
      }
      case "type":
        out.push(s.secret
          ? `Fill in ${q(s.field || "the field")} with the user's secret (a password or code; it wasn't recorded: use use_saved_login, or ask_user)`
          : `Type ${q(s.value)}${where(s.field)}`);
        break;
      case "select": out.push(`Choose ${q(s.value)}${s.field ? ` in ${q(s.field)}` : ""}`); break;
      case "check": out.push(`${s.checked ? "Tick" : "Untick"} ${q(s.field || "the checkbox")}`); break;
      case "file": out.push(`Attach a file to ${q(s.field || "the file field")} (ask the user which file)`); break;
      case "key": out.push(`Press ${s.key}${s.field ? ` in ${q(s.field)}` : ""}`); break;
      default: continue;
    }
    prev = s;
  }
  return out;
}

// A skill's inputs: [{ name, question, example }], names made safe for {{name}} in steps.
function cleanParams(params) {
  if (!Array.isArray(params)) return [];
  const seen = new Set();
  return params.map((p) => ({ name: clean(p?.name, 30).toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_|_$/g, ""), question: clean(p?.question, 120), example: scrub(clean(p?.example, 120)) }))
    .filter((p) => p.name && !seen.has(p.name) && seen.add(p.name)).slice(0, 8);
}

// ---------- Sharing: a skill as a code (or a .ghostskill file holding the same text) ----------
const CODE_PREFIX = "ghostprime-skill:v1:";

/** The share code for a skill: its name, description, inputs and steps, nothing else. */
export function skillToCode(skill) {
  const body = { name: skill.name, description: skill.description ?? "", params: skill.params ?? [], steps: skill.steps };
  return CODE_PREFIX + Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
}

/** Reads a share code (or a file's text). Throws a readable error for anything else. */
export function skillFromCode(code) {
  const s = String(code ?? "").trim();
  const at = s.indexOf(CODE_PREFIX);
  if (at < 0) throw new Error("That isn't a Ghost-Prime skill code (it starts with ghostprime-skill:v1:).");
  let body;
  try { body = JSON.parse(Buffer.from(s.slice(at + CODE_PREFIX.length).split(/\s/)[0], "base64url").toString("utf8")); } catch { throw new Error("That skill code is damaged; ask for it again."); }
  if (!body || typeof body.name !== "string" || !Array.isArray(body.steps) || !body.steps.length) throw new Error("That skill code has no steps.");
  return { name: clean(body.name, 80), description: clean(body.description, 300), params: cleanParams(body.params),
    steps: body.steps.map((x) => scrub(String(x).replace(/\r/g, "").slice(0, 600))).filter((x) => x.trim()).slice(0, MAX_STEPS) };
}

export class Skills {
  constructor(dir) {
    this.file = path.join(dir, "skills.json");
    fs.mkdirSync(dir, { recursive: true });
  }

  list() {
    try {
      const all = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(all) ? all : [];
    } catch { return []; }
  }

  #write(all) {
    writeJsonAtomic(this.file, all, 2);
  }

  /** By id, else by name: exact (any case), then the only one whose name contains it. */
  find(nameOrId) {
    const all = this.list();
    const k = clean(nameOrId, 200).toLowerCase();
    if (!k) return null;
    const byId = all.find((s) => s.id === nameOrId);
    if (byId) return byId;
    const exact = all.find((s) => s.name.toLowerCase() === k);
    if (exact) return exact;
    const partial = all.filter((s) => s.name.toLowerCase().includes(k) || k.includes(s.name.toLowerCase()));
    return partial.length === 1 ? partial[0] : null;
  }

  /**
   * Saves a skill; one with the same name is replaced. steps: plain-language strings.
   * source: "shown" (recorded from the user) or "agent" (saved by Ghost-Prime). Returns it.
   */
  save({ name, description = "", steps, params, source = "agent" }) {
    name = clean(name, 80);
    if (!name) throw new Error("A skill needs a name");
    const lines = (steps ?? []).map((s) => scrub(String(s).replace(/\r/g, "").trimEnd().slice(0, 600))).filter((s) => s.trim()).slice(0, MAX_STEPS);
    if (!lines.length) throw new Error("A skill needs at least one step");
    const all = this.list();
    const old = all.find((s) => s.name.toLowerCase() === name.toLowerCase());
    const skill = { id: old?.id ?? randomUUID(), name, description: scrub(clean(description, 300)), steps: lines, params: cleanParams(params ?? old?.params), source,
      created: old?.created ?? new Date().toISOString(), updated: new Date().toISOString() };
    this.#write([skill, ...all.filter((s) => s !== old)].slice(0, MAX_SKILLS));
    return skill;
  }

  /** Changes a skill's inputs and steps in place (after Ghost-Prime suggests inputs for a recording). */
  update(id, { params, steps, description }) {
    const all = this.list();
    const skill = all.find((s) => s.id === id);
    if (!skill) return null;
    if (params) skill.params = cleanParams(params);
    if (steps?.length) skill.steps = steps.map((s) => scrub(String(s).slice(0, 600))).slice(0, MAX_STEPS);
    if (description) skill.description = scrub(clean(description, 300));
    skill.updated = new Date().toISOString();
    this.#write(all);
    return skill;
  }

  remove(id) {
    const all = this.list();
    const rest = all.filter((s) => s.id !== id);
    if (rest.length !== all.length) this.#write(rest);
    return rest.length !== all.length;
  }
}
