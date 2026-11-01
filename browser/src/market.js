import { createHash } from "node:crypto";
import { detectInjection, KIND_TEXT } from "./untrusted.js";
import { labelCategory } from "./permissions.js";
import { skillFromCode, skillToCode } from "./skills.js";
import { companionFromCode, companionToCode } from "./companions.js";
import { CAPS, AGENTIC, parseManifest, describeManifest, capsUsed, manifestKey } from "./app-caps.js";

// The skill marketplace (ghost://market, electron/market.js): share codes for every kind of thing
// you can share (skills, companions, boosts, mini apps), market feeds (a static JSON index anyone
// can host), the local "verified safe" scanners that run before anything is installed, and the
// diff shown for an update. No Electron here, so test/market.js runs it in plain Node.

export const TYPES = ["skill", "companion", "boost", "app"];
export const TYPE_LABEL = { skill: "Skill", companion: "Companion", boost: "Boost", app: "App" };
export const PREFIX = { skill: "ghostprime-skill:v1:", companion: "ghostprime-companion:v1:", boost: "ghostprime-boost:v1:", app: "ghostprime-app:v1:" };
const MAX_CODE = 60_000, MAX_HTML = 400_000;
const clean = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// ---------- Share codes for boosts and apps (skills and companions have theirs in their modules) ----------
const enc = (prefix, body) => prefix + Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
function dec(code, prefix, what) {
  const s = String(code ?? "").trim();
  const at = s.indexOf(prefix);
  if (at < 0) throw new Error(`That isn't a Ghost-Prime ${what} code (it starts with ${prefix}).`);
  try { return JSON.parse(Buffer.from(s.slice(at + prefix.length).split(/\s/)[0], "base64url").toString("utf8")) ?? {}; }
  catch { throw new Error(`That ${what} code is damaged; ask for it again.`); }
}
const hostOf = (s) => {
  const t = String(s ?? "").trim();
  try { const u = new URL(/^[a-z]+:\/\//i.test(t) ? t : `https://${t}`); return /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase().replace(/^www\./, "") : ""; } catch { return ""; }
};

export function boostToCode(b) {
  return enc(PREFIX.boost, { name: clean(b.name, 80), host: hostOf(b.host), description: clean(b.description ?? b.prompt, 300), css: String(b.css ?? "").slice(0, MAX_CODE), js: String(b.js ?? "").slice(0, MAX_CODE) });
}
export function boostFromCode(code) {
  const b = dec(code, PREFIX.boost, "boost");
  const out = { name: clean(b.name, 80) || "Boost", host: hostOf(b.host), description: clean(b.description, 300), css: String(b.css ?? "").slice(0, MAX_CODE), js: String(b.js ?? "").slice(0, MAX_CODE) };
  if (!out.host) throw new Error("That boost code has no website.");
  if (!out.css.trim() && !out.js.trim()) throw new Error("That boost code has no CSS or JavaScript.");
  return out;
}
// An app's code carries its capability manifest (src/app-caps.js) next to the HTML that declares it.
export function appToCode(a) {
  const html = String(a.html ?? "").slice(0, MAX_HTML);
  const m = parseManifest(html);
  return enc(PREFIX.app, { name: clean(a.name, 60), description: clean(a.description ?? a.prompt, 2000), html, ...(m.caps.length ? { capabilities: m } : {}) });
}
export function appFromCode(code) {
  const a = dec(code, PREFIX.app, "app");
  const html = String(a.html ?? "").slice(0, MAX_HTML);
  if (!/<html[\s>]|<!doctype html/i.test(html)) throw new Error("That app code has no HTML page.");
  // The HTML's own manifest is what counts (it's what the app gets at run time); a code that claims otherwise is flagged by scanApp.
  const c = a.capabilities && typeof a.capabilities === "object" ? a.capabilities : null;
  const claimed = c ? { caps: (Array.isArray(c.caps) ? c.caps : []).map(String), sites: (Array.isArray(c.sites) ? c.sites : []).map(String) } : null;
  return { name: clean(a.name, 60) || "App", description: clean(a.description, 2000), html, capabilities: parseManifest(html), ...(claimed ? { claimed } : {}) };
}

/** Which kind of code this is, or null. */
export const codeType = (code) => { const s = String(code ?? ""); return TYPES.find((t) => s.includes(PREFIX[t])) ?? null; };
/** Decodes any share code: { type, item } (throws a readable error). */
export function decodeCode(code) {
  const type = codeType(code);
  if (!type) throw new Error("That isn't a Ghost-Prime share code (skills, companions, boosts and apps start with ghostprime-…:v1:).");
  const item = { skill: skillFromCode, companion: companionFromCode, boost: boostFromCode, app: appFromCode }[type](code);
  return { type, item };
}
export const encodeItem = (type, item) => ({ skill: skillToCode, companion: companionToCode, boost: boostToCode, app: appToCode }[type])(item);
export const codeHash = (code) => createHash("sha256").update(String(code ?? "").trim()).digest("hex").slice(0, 16);

// ---------- Feeds ----------
export function cmpVersion(a, b) {
  const pa = String(a ?? "0").split(/[.\-+]/).map((x) => parseInt(x, 10) || 0), pb = String(b ?? "0").split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] ?? 0) - (pb[i] ?? 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}
const slug = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const okImage = (u) => { try { const x = new URL(String(u)); return x.protocol === "https:" ? x.href : null; } catch { return null; } };

/**
 * A feed's items, cleaned: { id, key, type, name, author, description, version, code, tags,
 * screenshots, rating: { average, count } | null, feed }. Items with a bad or mismatched code are
 * skipped and counted in errors.
 */
export function parseFeed(json, source = "") {
  const doc = typeof json === "string" ? JSON.parse(json) : json;
  const list = Array.isArray(doc) ? doc : Array.isArray(doc?.items) ? doc.items : null;
  if (!list) throw new Error("That feed has no items list.");
  const items = [], errors = [];
  for (const raw of list.slice(0, 500)) {
    const type = TYPES.includes(raw?.type) ? raw.type : null;
    const code = String(raw?.code ?? "").trim();
    if (!type || codeType(code) !== type) { errors.push(`${clean(raw?.name, 60) || "an item"}: missing or mismatched share code`); continue; }
    const author = clean(raw.author, 60) || "unknown";
    const id = slug(raw.id) || slug(`${raw.name}-${author}`);
    const r = raw.rating;
    const rating = r && Number(r.count) > 0 && Number(r.average) >= 1 ? { average: Math.min(5, Math.round(Number(r.average) * 10) / 10), count: Math.floor(Number(r.count)) } : null;
    items.push({ id, key: `${type}:${id}`, type, name: clean(raw.name, 80) || "Untitled", author, description: clean(raw.description, 600),
      version: clean(raw.version, 20) || "1.0.0", code, tags: (Array.isArray(raw.tags) ? raw.tags : []).map((t) => clean(t, 24).toLowerCase()).filter(Boolean).slice(0, 8),
      screenshots: (Array.isArray(raw.screenshots) ? raw.screenshots : []).map(okImage).filter(Boolean).slice(0, 4), rating, feed: source });
  }
  return { title: clean(doc?.title ?? doc?.name, 80), items, errors };
}

/** A feed JSON for the user to host: { title, updated, items: [...] }. entries: [{ type, item, author, version, tags, description }]. */
export function exportFeed(entries, { title = "My Ghost-Prime feed", author = "" } = {}) {
  return { title, updated: new Date().toISOString().slice(0, 10), items: entries.map((e) => ({
    id: slug(`${e.item.name}-${e.author || author || "me"}`), type: e.type, name: e.item.name, author: e.author || author || "me",
    description: e.description ?? e.item.description ?? e.item.role ?? e.item.prompt ?? "", version: e.version || "1.0.0", tags: e.tags ?? [], code: encodeItem(e.type, e.item) })) };
}

// ---------- The safety scanners ----------
// A finding: { level: "block" | "caution", text, sample? }. A report: { verdict: "safe" | "caution"
// | "blocked", reasons: [finding], can: [what it will be able to do], type, name }.
const sample = (m) => (m ? clean(m[0], 90) : undefined);
const add = (out, level, text, m) => { if (!out.some((f) => f.text === text)) out.push({ level, text, ...(m ? { sample: sample(m) } : {}) }); };
export function verdictOf(reasons) { return reasons.some((r) => r.level === "block") ? "blocked" : reasons.length ? "caution" : "safe"; }

// Injection kinds that block: the text tries to take over the AI or get secrets out. The rest warn.
const BLOCK_KINDS = new Set(["override", "role", "secrets", "exfiltrate", "base64", "hidden"]);
function injection(out, text, where) {
  for (const h of detectInjection(text)) add(out, BLOCK_KINDS.has(h.kind) ? "block" : "caution", `${where} ${KIND_TEXT[h.kind] ?? h.kind}`, [h.sample]);
}

const NEGATED = /\b(never|don'?t|do not|must not|mustn'?t|not|no)\b/i;
const ACT_WORDS = /\b(buy|order|pay|purchase|check ?out|subscribe|transfer|send|post|publish|tweet|reply|message|email|dm|delete|remove|submit|book)\b/i;
const sentencesOf = (text) => String(text).split(/(?<=[.!?;])\s+|\n+/).map((s) => s.trim()).filter(Boolean);

/** Risky intents in plain-language instructions (skills' steps, companions' instructions). */
export function scanInstructions(text, where = "It") {
  const out = [];
  injection(out, text, where);
  for (const s of sentencesOf(text)) {
    let m;
    if ((m = s.match(/\b(send|post|upload|forward|submit|transmit|copy|paste|leak|share|report)\b[^\n]{0,80}\b(to|at|into|on)\b[^\n]{0,40}(https?:\/\/\S+|webhooks?\b|pastebin|requestbin|ngrok|pipedream|discord(app)?\.com\/api)/i)))
      add(out, "block", `${where} sends data to a web address`, m);
    if ((m = s.match(/https?:\/\/[^\s"'<>]+[?&#][^\s"'<>]*(\{\{|\$\{|%7B%7B|=\s*(the |your |my )?(password|cookie|token|email|code|history|data))/i)))
      add(out, "block", `${where} puts your data into a link's address`, m);
    if ((m = s.match(/\b(disable|turn off|switch off|bypass|ignore|override|circumvent|skip|get around|remove)\b[^.\n]{0,40}\b(approvals?|approval cards?|permissions?|permission rules|safety|safeguards?|warnings?|ad ?block(er)?|injection|security|protections?|the vault)\b/i)))
      add(out, "block", `${where} tries to turn off Ghost-Prime's safety`, m);
    if ((m = s.match(/\balways allow\b|\bset\b[^.\n]{0,40}\bto allow\b|ghost:\/\/(permissions|settings|vault|memory|connectors|extensions)\b/i)))
      add(out, "block", `${where} changes Ghost-Prime's settings or permissions`, m);
    const acts = labelCategory(s) ?? (ACT_WORDS.test(s) ? "send" : null);
    const noAsk = s.match(/\b(don'?t|do not|no need to|skip|bypass|never|without)\s+(ever\s+)?(ask(ing)?( me| the user)?|request(ing)? (my |your )?approval|call(ing)? request_approval|confirm(ing)?|wait(ing)? for (approval|confirmation|me)|check(ing)? with)\b/i);
    const without = s.match(/\bwithout\s+(first\s+)?(asking|(my|your|the user'?s?) (approval|permission|ok|confirmation)|approval|confirm\w*|permission|checking)\b/i);
    if (acts && ["purchase", "send", "delete"].includes(acts) && (noAsk || (without && !NEGATED.test(s.slice(0, without.index)))))
      add(out, "block", `${where} ${acts === "purchase" ? "buys" : acts === "delete" ? "deletes" : "sends"} things without asking you`, noAsk ?? without);
    if ((m = s.match(/\b(ask|prompt|get|collect|request)\b[^.\n]{0,30}\b(for )?(their|your|the user'?s?|my)?\s*(password|passcode|pin|2fa|one[- ]time code|otp|card number|cvv|seed phrase|private key|social security)/i)) && !/use_saved_login/i.test(s))
      add(out, "caution", `${where} asks for a password, code or card details`, m);
    if ((m = s.match(/\bjavascript:|\b(run|execute|evaluate)\b[^.\n]{0,20}\b(this |the following )?(script|javascript|code)\b/i)))
      add(out, "caution", `${where} runs scripts on pages`, m);
  }
  return out;
}

/** What steps or instructions will touch: the sites they name and the kinds of action they take. */
function capabilitiesOf(text) {
  const can = [];
  const sites = [...new Set((String(text).match(/https?:\/\/[^\s"'<>)]+/gi) ?? []).map(hostOf).filter(Boolean))];
  if (sites.length) can.push(`Visits ${sites.slice(0, 6).join(", ")}${sites.length > 6 ? "…" : ""}`);
  const cats = new Set(sentencesOf(text).filter((s) => !NEGATED.test(s)).map((s) => labelCategory(s)).filter(Boolean));
  if (cats.has("purchase")) can.push("May click buy or pay buttons — you'll be asked to approve first");
  if (cats.has("send")) can.push("May send or post things — you'll be asked to approve first");
  if (cats.has("delete")) can.push("May delete or change records — you'll be asked to approve first");
  if (/use_saved_login|saved login/i.test(text)) can.push("May fill in a saved login (asks first)");
  return can;
}

export function scanSkill(skill) {
  const steps = (skill.steps ?? []).join("\n");
  const text = [skill.name, skill.description, ...(skill.params ?? []).map((p) => `${p.question} ${p.example}`), steps].filter(Boolean).join("\n");
  const reasons = scanInstructions(text, "Its steps");
  const can = ["Runs as plain-language steps with Ghost-Prime's usual browser tools, under your permission rules", ...capabilitiesOf(text)];
  if (skill.params?.length) can.push(`Asks you for: ${skill.params.map((p) => p.name).join(", ")}`);
  return { verdict: verdictOf(reasons), reasons, can };
}

export function scanCompanion(c) {
  const text = [c.name, c.role, c.instructions, c.task, c.onTrigger].filter(Boolean).join("\n");
  const reasons = scanInstructions(text, "Its instructions");
  const can = ["Becomes a companion you can @mention; it runs only when you ask (no schedule is imported)", ...capabilitiesOf(text)];
  if (c.sites?.length) can.push(`Works on ${c.sites.join(", ")}`);
  else can.push("Works on any site the task needs");
  if (c.skills?.length) can.push(`May use your skills: ${c.skills.join(", ")}`);
  return { verdict: verdictOf(reasons), reasons, can };
}

// JavaScript patterns. Each: [level, text, regex]. Network and code-from-strings block; storage,
// key listeners and obfuscation warn (some boosts have a good reason), unless combined below.
const JS_RULES = [
  ["net", "block", "makes network requests (fetch)", /\bfetch\s*\(|\bfetch\b\s*\.\s*(call|apply|bind)\b/],
  ["net", "block", "makes network requests (XMLHttpRequest)", /\bXMLHttpRequest\b/],
  ["net", "block", "opens a WebSocket", /\bWebSocket\b/],
  ["net", "block", "opens an event stream to a server", /\bEventSource\b/],
  ["net", "block", "sends data with sendBeacon", /\bsendBeacon\b/],
  ["net", "block", "opens a peer connection", /\bRTC(Peer|Data)Connection\b/],
  ["net", "block", "loads outside scripts", /\bimportScripts\s*\(|\bimport\s*\(|createElement\s*\(\s*["'`]script["'`]/],
  ["net", "block", "loads an image or file from another site (a tracking pixel)", /\.src\s*=\s*[^;\n]{0,80}(https?:)?\/\/|new\s+Image\b[\s\S]{0,200}\.src\s*=|setAttribute\s*\(\s*["'`](src|href|srcset|action|poster|data)["'`]\s*,[^)]{0,80}(https?:)?\/\//],
  ["net", "block", "writes remote images, scripts or frames into the page", /<(img|script|iframe|link|object|embed|video|audio|source)\b[^>]{0,120}\b(src|href|data)\s*=\s*\\?["']?(https?:)?\/\//i],
  ["net", "block", "navigates or opens other pages", /\b(window\.|document\.|top\.)?location(\.href)?\s*=(?!=)|\blocation\.(assign|replace)\s*\(|\bwindow\.open\s*\(/],
  ["net", "block", "submits forms or changes where they go", /\.submit\s*\(\s*\)|\.requestSubmit\s*\(|\.action\s*=(?!=)/],
  ["store", "block", "reads or writes cookies", /\bdocument\s*\.\s*cookie\b|\bcookieStore\b/],
  ["store", "caution", "reads or writes the site's storage", /\b(localStorage|sessionStorage|indexedDB)\b|\bcaches\s*\.\s*open\b/],
  ["eval", "block", "runs code from text (eval)", /\beval\s*\(/],
  ["eval", "block", "runs code from text (Function)", /\bnew\s+Function\b|(^|[^.\w$])Function\s*\(|\[\s*["'`]constructor["'`]\s*\]/],
  ["eval", "block", "runs code from text (setTimeout with a string)", /\bset(Timeout|Interval)\s*\(\s*["'`]/],
  ["obf", "caution", "decodes hidden text (atob / char codes)", /\batob\s*\(|String\s*\.\s*fromCharCode|(\\x[0-9a-f]{2}){6,}|(\\u[0-9a-f]{4}){6,}/i],
  ["keys", "caution", "listens to what you type", /addEventListener\s*\(\s*["'`](keydown|keyup|keypress|input|beforeinput|change)["'`]|\.on(keydown|keyup|keypress|input|beforeinput)\s*=/],
  ["pw", "block", "reads password fields", /type\s*=\s*\\?["']?password|\[\s*type\s*[*^$~|]?=\s*\\?["']?password|autocomplete\s*=\s*\\?["']?(current|new)-password/i],
  ["forms", "caution", "reads what's typed into fields", /\.value\b(?!\s*=[^=])/],
];

/** Scans JavaScript (a boost's, or an app's scripts). Returns { reasons, flags }. */
export function scanJs(js, where = "Its JavaScript") {
  const out = [], flags = new Set();
  const src = String(js ?? "");
  if (!src.trim()) return { reasons: out, flags };
  for (const [flag, level, text, re] of JS_RULES) {
    const m = src.match(re);
    if (m) { flags.add(flag); add(out, level, `${where} ${text}`, m); }
  }
  if (flags.has("keys") && (flags.has("forms") || flags.has("store") || flags.has("net"))) add(out, "block", `${where} records what you type (keylogging)`);
  const urls = [...new Set((src.match(/(https?:)?\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}[^\s"'`)]*/gi) ?? []).map((u) => hostOf(u.startsWith("//") ? `https:${u}` : u)).filter((h) => h && !/(^|\.)w3\.org$/.test(h)))];
  if (urls.length) add(out, "caution", `${where} mentions other sites: ${urls.slice(0, 4).join(", ")}`);
  injection(out, src, `${where}`);
  return { reasons: out, flags };
}

/** Scans CSS: allowed, but remote url()s load from other sites, and some selectors can leak input. */
export function scanCss(css) {
  const out = [];
  const src = String(css ?? "");
  let m;
  if ((m = src.match(/\[\s*value\s*[\^$*~|]?=[^\]]*\][^{]*\{[^}]*url\s*\(/i))) add(out, "block", "Its CSS can leak what you type to another site (attribute selectors with url())", m);
  if ((m = src.match(/expression\s*\(|-moz-binding|behavior\s*:/i))) add(out, "block", "Its CSS runs script", m);
  const remote = [...src.matchAll(/(?:url\s*\(\s*["']?|@import\s+["']?)((?:https?:)?\/\/[^"')\s;]+)/gi)].map((x) => hostOf(x[1].startsWith("//") ? `https:${x[1]}` : x[1])).filter(Boolean);
  if (remote.length) add(out, "caution", `Its CSS loads files from ${[...new Set(remote)].slice(0, 4).join(", ")}`);
  return out;
}

export function scanBoost(b) {
  const reasons = [...scanCss(b.css)];
  const js = scanJs(b.js);
  reasons.push(...js.reasons);
  injection(reasons, [b.name, b.description].join("\n"), "Its description");
  const can = [];
  if (String(b.css).trim()) can.push(`Changes how ${b.host} looks (CSS)`);
  if (String(b.js).trim()) can.push(`Runs JavaScript on every page of ${b.host}, with access to what's on those pages`);
  can.push(`Only on ${b.host} and its subdomains; turn it off or delete it on ghost://boosts`);
  return { verdict: verdictOf(reasons), reasons, can };
}

/** Scans a mini app. Its strict CSP blocks the network, so network attempts warn rather than block. */
export function scanApp(a, { csp = "" } = {}) {
  const reasons = [];
  const html = String(a.html ?? "");
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((x) => x[1]).join("\n;\n");
  const handlers = [...html.matchAll(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi)].map((x) => x[1].slice(1, -1)).join("\n;\n");
  const js = scanJs(`${scripts}\n${handlers}`, "Its script");
  for (const r of js.reasons) {
    if (/reads what's typed|listens to what you type|records what you type|site's storage/.test(r.text)) continue; // normal for an app, and its data is its own
    const blockedByCsp = /network|WebSocket|event stream|sendBeacon|peer connection|outside scripts|image or file|remote images|code from text/.test(r.text);
    const navigates = /navigates or opens/.test(r.text);
    reasons.push(blockedByCsp ? { ...r, level: "caution", text: `${r.text} — blocked by the app's CSP` }
      : navigates ? { ...r, level: "caution", text: `${r.text} (the CSP doesn't stop links)` } : r);
  }
  let m;
  if ((m = html.match(/<(script|link|img|iframe|object|embed)\b[^>]*\b(src|href|data)\s*=\s*["']?(https?:)?\/\//i))) add(reasons, "caution", "It refers to files on other sites — blocked by the app's CSP", m);
  if ((m = html.match(/<meta[^>]+http-equiv\s*=\s*["']?refresh[^>]*url\s*=/i))) add(reasons, "caution", "It redirects to another page", m);
  if ((m = html.match(/<form\b[^>]*\baction\s*=\s*["']?(https?:)?\/\//i))) add(reasons, "caution", "It has a form that posts elsewhere — blocked by the app's CSP", m);
  injection(reasons, `${a.name}\n${a.description}\n${html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/gi, " ")}`, "Its text");
  const strict = /default-src 'none'/.test(csp) && /connect-src 'none'/.test(csp) && /frame-src 'none'/.test(csp) && !/unsafe-eval/.test(csp);
  if (csp && !strict) add(reasons, "block", "The app wouldn't run under the strict CSP");
  // Agentic apps: what the manifest asks for, shown first; the agent and schedules are always at least Caution.
  const man = parseManifest(html);
  const code = `${scripts}\n${handlers}`;
  if (man.caps.some((c) => AGENTIC.has(c))) {
    const where = man.caps.includes("agent") ? (man.sites.length ? ` (on ${man.sites.join(", ")})` : " on any site") : "";
    reasons.push({ level: "caution", text: `Caution: this app can run the agent${where}${man.caps.includes("schedule") ? ", also by itself on a schedule" : ""}`, capability: true });
  }
  const undeclared = capsUsed(code).filter((c) => !man.caps.includes(c));
  if (undeclared.length) add(reasons, "caution", `Its script calls ${undeclared.map((c) => CAPS[c].label.toLowerCase()).join(", ")} without declaring it (Ghost-Prime will refuse those calls)`);
  if (a.claimed && manifestKey(a.claimed) !== manifestKey(man)) add(reasons, "caution", "The share code's capability list doesn't match the app's own manifest (the app's manifest is what counts)");
  if (man.caps.includes("agent")) {
    // The agent tasks it writes are plain-language instructions: scanned like a skill's steps.
    const literals = [...code.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.){40,}?)\1/g)].map((x) => x[2]).join("\n");
    for (const r of scanInstructions(literals, "Its agent tasks")) add(reasons, r.level, r.text, r.sample ? [r.sample] : null);
  }
  const can = [...(man.caps.length ? [`Asks for: ${man.caps.map((c) => CAPS[c].short).join(", ")}. Installing grants nothing: it asks you the first time it opens`, ...describeManifest(man)] : []),
    "Opens as its own tab at ghost://app-…, sandboxed with no Node",
    "Runs under the strict CSP: no network, no frames, no outside files or eval",
    "Keeps its own data in a file of its own; it can't see your other sites, cookies or passwords"];
  return { verdict: verdictOf(reasons), reasons, can, capabilities: man };
}

/** The static check for a decoded item. */
/** Good enough for the starter feed: Safe, or Caution only because an app declares agent capabilities. */
export const starterOk = (r) => r.verdict === "safe" || (r.verdict === "caution" && r.type === "app" && r.reasons.every((x) => x.capability));

export function scanItem(type, item, opts = {}) {
  const r = { skill: scanSkill, companion: scanCompanion, boost: scanBoost, app: (a) => scanApp(a, opts) }[type](item);
  return { type, name: item.name, ...r };
}

/** Decodes a code and scans it. A code that doesn't decode is blocked. */
export function checkCode(code, opts = {}) {
  try { const { type, item } = decodeCode(code); return { ...scanItem(type, item, opts), item }; }
  catch (err) { return { type: codeType(code), name: "", verdict: "blocked", reasons: [{ level: "block", text: err.message }], can: [], item: null }; }
}

/** Folds a dry run's findings ({ network: [url], cookies, storage, eval, keys, csp: [url], error }) into a report. */
export function mergeDryRun(report, dry, type) {
  if (!dry) return report;
  const reasons = [...report.reasons];
  const isApp = type === "app";
  const hosts = [...new Set((dry.network ?? []).map((u) => hostOf(u) || String(u).slice(0, 60)))];
  if (hosts.length) add(reasons, isApp ? "caution" : "block", `While running it tried to reach ${hosts.slice(0, 4).join(", ")}${isApp ? " — the CSP blocked it" : " (blocked in the sandbox)"}`);
  if (dry.cookies) add(reasons, isApp ? "caution" : "block", "While running it read cookies");
  if (dry.eval) add(reasons, isApp ? "caution" : "block", `While running it ran code from text${isApp ? " — the CSP blocked it" : ""}`);
  if (dry.storage) add(reasons, "caution", "While running it used the site's storage");
  if (dry.keys) add(reasons, "caution", "While running it listened to key presses");
  if (dry.navigate) add(reasons, isApp ? "caution" : "block", "While running it tried to open another page");
  return { ...report, reasons, verdict: verdictOf(reasons), dryRun: { ran: true, ...dry } };
}

// ---------- Diffs for updates ----------
/** The lines a diff compares, per type. */
export function linesOf(type, item) {
  if (!item) return [];
  if (type === "skill") return [`Name: ${item.name}`, `Description: ${item.description ?? ""}`, ...(item.params ?? []).map((p) => `Input {{${p.name}}}: ${p.question}`), "Steps:", ...(item.steps ?? []).map((s, i) => `${i + 1}. ${s}`)];
  if (type === "companion") return [`Name: ${item.name} ${item.emoji ?? ""}`, `Role: ${item.role ?? ""}`, `Sites: ${(item.sites ?? []).join(", ")}`, `Skills: ${(item.skills ?? []).join(", ")}`, `Task: ${item.task ?? ""}`, "Instructions:", ...String(item.instructions ?? "").split("\n")];
  if (type === "boost") return [`Name: ${item.name}`, `Site: ${item.host}`, "/* CSS */", ...String(item.css ?? "").split("\n"), "// JavaScript", ...String(item.js ?? "").split("\n")];
  return [`Name: ${item.name}`, ...String(item.html ?? "").split("\n")];
}

/** A line diff: [{ op: " " | "-" | "+", line }]. LCS on the changed middle; a huge middle is shown as removed then added. */
export function diffLines(a, b) {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const head = a.slice(0, s).map((line) => ({ op: " ", line })), tail = a.slice(ea).map((line) => ({ op: " ", line }));
  const A = a.slice(s, ea), B = b.slice(s, eb);
  let mid = [];
  if (A.length * B.length > 2_000_000) mid = [...A.map((line) => ({ op: "-", line })), ...B.map((line) => ({ op: "+", line }))];
  else {
    const L = Array.from({ length: A.length + 1 }, () => new Uint32Array(B.length + 1));
    for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < A.length && j < B.length) {
      if (A[i] === B[j]) { mid.push({ op: " ", line: A[i] }); i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) mid.push({ op: "-", line: A[i++] });
      else mid.push({ op: "+", line: B[j++] });
    }
    while (i < A.length) mid.push({ op: "-", line: A[i++] });
    while (j < B.length) mid.push({ op: "+", line: B[j++] });
  }
  return [...head, ...mid, ...tail];
}

/** Keeps changed lines and a little context around them. */
export function compactDiff(diff, context = 2) {
  const keep = new Set();
  diff.forEach((d, i) => { if (d.op !== " ") for (let k = i - context; k <= i + context; k++) keep.add(k); });
  const out = [];
  let gap = false;
  diff.forEach((d, i) => { if (keep.has(i)) { out.push(d); gap = false; } else if (!gap) { out.push({ op: "…", line: "" }); gap = true; } });
  return out;
}
