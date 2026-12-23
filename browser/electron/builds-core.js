// The connectors the ghost can set up for you, the pure part (no Electron here, so it runs under plain Node in tests):
//
//   findConnectors(need) searches the built-in catalogue (electron/connectors.js) plus a curated list of well-known
//   official MCP servers; proposeConnector(input) turns the agent's proposal into what the proposal card shows (the
//   exact command or address, whether npx/uvx downloads a package, which secrets the user will type on
//   ghost://connectors). Secret VALUES are never accepted: secretsIn(args) finds token-like strings anywhere in a
//   tool call, and the tools refuse those calls.
//
// electron/ghost-builds.js wires these to the app (the card, the connectors page).

import { CATALOGUE, validate, runLine, commandLine } from "./connectors.js";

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
  /(?:azure\w*|api[_-]?key|subscription-key)["']?\s*[=:]\s*["']?[0-9a-f]{32}\b/i, // Azure: 32 hex digits, which only the name in front tells from a checksum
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
