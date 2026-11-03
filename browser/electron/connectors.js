import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { listTools, spawnable } from "./mcp-client.js";
import { signIn, fresh } from "./mcp-oauth.js";

// Connectors: MCP servers the agent can use next to its browser tools (ghost://connectors).
// A server is a local program (stdio: command + arguments + environment) or a remote one
// (Streamable HTTP or the older SSE: address + headers). The list lives in connectors.json in
// the account folder; environment values and header values (tokens, keys) live apart in
// connectors-secrets.bin, encrypted with the system keychain (safeStorage) like the Vault.
//
// Safety: a local server runs a program on this computer, so it is only started (by "Test" or
// by the agent) after the user has confirmed that exact command line; changing the command or
// its arguments asks again. Every tool call from a connector waits for the user's approval in
// the sidebar unless they turn that off for the server, and single tools can be switched off.
//
// This module has no Electron imports (the encryption is passed in), so it runs under plain
// Node for tests: crypt = { available() → bool, encrypt(string) → Buffer, decrypt(Buffer) → string }.

export const TYPES = ["stdio", "http", "sse"];
const MASK = "••••••"; // stands for a saved secret in the edit form; sending it back keeps the value
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_KEY = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

// Popular servers, to prefill the form (never installed or started by themselves).
export const CATALOGUE = [
  { id: "filesystem", name: "Filesystem", blurb: "Read, search and write files in the folders you list.", type: "stdio",
    command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Users\\you\\Documents"],
    note: "Change the last argument to the folder (or folders, one per line) it may use.",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem" },
  { id: "fetch", name: "Fetch", blurb: "Fetches web pages as Markdown, outside the browser.", type: "stdio",
    command: "uvx", args: ["mcp-server-fetch"], note: "Needs uv (Python) installed.",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/fetch" },
  { id: "github", name: "GitHub", blurb: "Repositories, issues, pull requests and code search.", type: "http",
    url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer " },
    note: "After “Bearer ”, paste a GitHub personal access token (github.com/settings/tokens).",
    docs: "https://github.com/github/github-mcp-server" },
  { id: "notion", name: "Notion", blurb: "Search, read and edit your Notion pages and databases.", type: "stdio",
    command: "npx", args: ["-y", "@notionhq/notion-mcp-server"], env: { NOTION_TOKEN: "" },
    note: "Make an internal integration at notion.so/profile/integrations, paste its secret, and share pages with it.",
    docs: "https://github.com/makenotion/notion-mcp-server" },
  { id: "gdrive", name: "Google Drive", blurb: "Search and read files in your Drive (community server).", type: "stdio",
    command: "npx", args: ["-y", "@modelcontextprotocol/server-gdrive"], env: { GDRIVE_OAUTH_PATH: "", GDRIVE_CREDENTIALS_PATH: "" },
    note: "Needs a Google Cloud OAuth client and a one-time sign-in; see its docs.",
    docs: "https://github.com/modelcontextprotocol/servers-archived/tree/main/src/gdrive" },
  { id: "gcal", name: "Google Calendar", blurb: "List, create and change events (community server).", type: "stdio",
    command: "npx", args: ["-y", "@cocal/google-calendar-mcp"], env: { GOOGLE_OAUTH_CREDENTIALS: "" },
    note: "Point GOOGLE_OAUTH_CREDENTIALS at your OAuth client's JSON file; it signs in on first use.",
    docs: "https://github.com/nspady/google-calendar-mcp" },
  { id: "slack", name: "Slack", blurb: "Read channels and threads, post messages.", type: "stdio",
    command: "npx", args: ["-y", "@modelcontextprotocol/server-slack"], env: { SLACK_BOT_TOKEN: "", SLACK_TEAM_ID: "" },
    note: "Needs a Slack app's bot token (xoxb-…) and your workspace's team ID.",
    docs: "https://github.com/modelcontextprotocol/servers-archived/tree/main/src/slack" },
  { id: "brave", name: "Brave Search", blurb: "Web, news and image search through the Brave Search API.", type: "stdio",
    command: "npx", args: ["-y", "@brave/brave-search-mcp-server"], env: { BRAVE_API_KEY: "" },
    note: "Get a free API key at brave.com/search/api.",
    docs: "https://github.com/brave/brave-search-mcp-server" },
];

// Remote servers that connect in one click, like claude.ai's connectors: each asks for OAuth and
// lets Ghost-Prime register itself, so Connect only opens the service's own sign-in page
// (electron/mcp-oauth.js). Checked 2026-11-02 against each server's metadata.
export const ONE_CLICK = [
  { key: "notion", name: "Notion", blurb: "Search, read and edit your pages and databases.", url: "https://mcp.notion.com/mcp" },
  { key: "linear", name: "Linear", blurb: "Issues, projects and cycles.", url: "https://mcp.linear.app/mcp" },
  { key: "atlassian", name: "Atlassian", blurb: "Jira issues and Confluence pages.", url: "https://mcp.atlassian.com/v1/mcp" },
  { key: "canva", name: "Canva", blurb: "Find, create and export designs.", url: "https://mcp.canva.com/mcp" },
  { key: "figma", name: "Figma", blurb: "Read designs, components and variables.", url: "https://mcp.figma.com/mcp" },
  { key: "zapier", name: "Zapier", blurb: "Run actions across thousands of apps.", url: "https://mcp.zapier.com/api/mcp/mcp" },
  { key: "huggingface", name: "Hugging Face", blurb: "Models, datasets, Spaces and papers.", url: "https://huggingface.co/mcp" },
  { key: "sentry", name: "Sentry", blurb: "Errors, issues and releases.", url: "https://mcp.sentry.dev/mcp" },
  { key: "vercel", name: "Vercel", blurb: "Projects, deployments and logs.", url: "https://mcp.vercel.com" },
  { key: "supabase", name: "Supabase", blurb: "Databases, tables and SQL.", url: "https://mcp.supabase.com/mcp" },
  { key: "cloudflare", name: "Cloudflare", blurb: "Workers, KV, R2 and D1.", url: "https://bindings.mcp.cloudflare.com/mcp" },
  { key: "webflow", name: "Webflow", blurb: "Sites, pages and CMS collections.", url: "https://mcp.webflow.com/mcp" },
  { key: "stripe", name: "Stripe", blurb: "Customers, payments and invoices.", url: "https://mcp.stripe.com" },
  { key: "paypal", name: "PayPal", blurb: "Invoices, orders and transactions.", url: "https://mcp.paypal.com/mcp" },
  { key: "square", name: "Square", blurb: "Payments, orders and catalogue.", url: "https://mcp.squareup.com/mcp" },
  { key: "intercom", name: "Intercom", blurb: "Conversations and contacts.", url: "https://mcp.intercom.com/mcp" },
  { key: "monday", name: "monday.com", blurb: "Boards, items and updates.", url: "https://mcp.monday.com/mcp" },
];

/** The command line as one string, quoting arguments with spaces ("npx -y pkg \"C:\\My Files\""). */
export function commandLine(command, args = []) {
  const q = (s) => (/[\s"]/.test(s) || s === "" ? `"${s.replace(/"/g, '\\"')}"` : s);
  return [command, ...args].map(q).join(" ");
}

/** What will actually be started for a local server on this OS (npx goes through cmd /c on Windows). */
export function runLine({ command, args }, platform = process.platform) {
  const r = spawnable(command, args, platform);
  return commandLine(r.command, r.args);
}

/** "KEY=value" lines (env) or "Name: value" lines (headers) → { key: value }. Throws on bad lines. */
export function parsePairs(text, kind = "env") {
  const out = {};
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = kind === "env" ? line.indexOf("=") : line.indexOf(":");
    if (i <= 0) throw new Error(kind === "env" ? `“${line.slice(0, 40)}” should look like NAME=value.` : `“${line.slice(0, 40)}” should look like Header-Name: value.`);
    const key = line.slice(0, i).trim();
    const value = line.slice(i + 1).trim();
    if (!(kind === "env" ? ENV_KEY : HEADER_KEY).test(key)) throw new Error(`“${key.slice(0, 40)}” isn't a valid ${kind === "env" ? "variable" : "header"} name.`);
    out[key] = value;
  }
  return out;
}

const slugOf = (name) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24) || "server";
const isLocal = (host) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(host);

/**
 * Checks a server's settings from the form or the API and returns them cleaned up:
 * { name, type, command, args, url, env, headers, ask } (env / headers may hold MASK for "keep").
 * Throws an Error with a message for the user.
 */
export function validate(input) {
  const name = String(input?.name ?? "").trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Give the connector a name.");
  if (name.length > 60) throw new Error("Keep the name under 60 characters.");
  const type = String(input?.type ?? "stdio");
  if (!TYPES.includes(type)) throw new Error("Pick how to connect: a local command, HTTP or SSE.");
  const out = { name, type, ask: input?.ask !== false };
  const pairs = (v, kind) => (typeof v === "string" ? parsePairs(v, kind) : { ...(v ?? {}) });
  if (type === "stdio") {
    const command = String(input?.command ?? "").trim();
    if (!command) throw new Error("Enter the command that starts the server, like npx or node.");
    if (command.length > 400 || /[\r\n\0]/.test(command)) throw new Error("That command doesn't look right.");
    const args = (Array.isArray(input?.args) ? input.args : String(input?.args ?? "").split(/\r?\n/)).map((a) => String(a).trim()).filter((a) => a !== "");
    if (args.length > 60 || args.some((a) => a.length > 2000 || /[\r\n\0]/.test(a))) throw new Error("Too many or too long arguments.");
    const env = pairs(input?.env, "env");
    if (Object.values(env).some((v) => /[\0]/.test(v))) throw new Error("An environment value has a character that isn't allowed.");
    Object.assign(out, { command, args, env });
  } else {
    let u;
    try { u = new URL(String(input?.url ?? "").trim()); } catch { throw new Error("Enter the server's address, like https://example.com/mcp."); }
    if (!/^https?:$/.test(u.protocol)) throw new Error("The address should start with https://");
    if (u.protocol === "http:" && !isLocal(u.hostname)) throw new Error("Use https:// for servers that aren't on this computer (tokens would travel in the clear).");
    const headers = pairs(input?.headers, "header");
    if (Object.values(headers).some((v) => /[\r\n\0]/.test(v))) throw new Error("A header value can't span lines.");
    Object.assign(out, { url: u.href, headers });
  }
  return out;
}

export class Connectors {
  constructor({ dir, crypt }) {
    this.file = path.join(dir, "connectors.json");
    this.secretsFile = path.join(dir, "connectors-secrets.bin");
    this.crypt = crypt;
    this.locked = false; // the secrets file exists but couldn't be decrypted this session
    this.testing = new Set(); // ids with a Test running
    this.signingIn = new Set(); // ids with a sign-in tab open
    fs.mkdirSync(dir, { recursive: true });
    this.list = this.#loadList();
    this.secrets = this.#loadSecrets(); // { [id]: { env: {}, headers: {} } }
  }

  #loadList() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(data.servers) ? data.servers : [];
    } catch { return []; }
  }

  #loadSecrets() {
    let raw;
    try { raw = fs.readFileSync(this.secretsFile); } catch { return {}; }
    try {
      const text = this.crypt.available() ? this.crypt.decrypt(raw) : raw.toString("utf8");
      const data = JSON.parse(text);
      return data && typeof data === "object" ? data : {};
    } catch (err) {
      console.warn("[connectors] could not unlock secrets:", err.message);
      this.locked = true;
      return {};
    }
  }

  #write(file, data) {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  #save() {
    this.#write(this.file, JSON.stringify({ servers: this.list }, null, 2));
  }

  #saveSecrets() {
    if (this.locked) throw new Error("Saved connector secrets couldn't be unlocked, so nothing was changed.");
    const text = JSON.stringify(this.secrets);
    this.#write(this.secretsFile, this.crypt.available() ? this.crypt.encrypt(text) : Buffer.from(text, "utf8"));
  }

  /** "keychain" when secrets are encrypted by the OS, "basic" when not. */
  storage() { return this.crypt.available() ? (this.crypt.backend?.() === "basic_text" ? "basic" : "keychain") : "basic"; }

  all() { return this.list; }

  get(id) { return this.list.find((s) => s.id === id) ?? null; }

  /** The server with its secrets filled in (for connecting). */
  full(id) {
    const s = this.get(id);
    if (!s) return null;
    const sec = this.secrets[id] ?? {};
    const headers = { ...(sec.headers ?? {}) };
    // A signed-in server (one click): its access token, refreshed by prepare() before a run.
    if (s.auth === "oauth" && sec.oauth?.tokens?.access_token) headers.Authorization = `Bearer ${sec.oauth.tokens.access_token}`;
    return { ...s, env: { ...(sec.env ?? {}) }, headers };
  }

  // ---------- One-click sign-in (electron/mcp-oauth.js) ----------

  /** This connector's OAuth state and a save(patch) that keeps it encrypted with the other secrets. */
  #oauth(id) {
    const sec = (this.secrets[id] ??= {});
    const state = (sec.oauth ??= {});
    return [state, (patch) => { Object.assign(state, patch); this.#saveSecrets(); }];
  }

  /** Adds a server from ONE_CLICK (or finds the one already added). → the server */
  addOneClick(key) {
    const d = ONE_CLICK.find((x) => x.key === key);
    if (!d) throw new Error("That service isn't in the list.");
    if (this.locked) throw new Error("Saved connector secrets couldn't be unlocked, so nothing was changed.");
    const have = this.list.find((s) => s.url === d.url);
    if (have) return have;
    const s = this.save({ name: d.name, type: "http", url: d.url, headers: {}, ask: true, catalog: `oneclick:${d.key}` });
    s.auth = "oauth";
    this.#save();
    return s;
  }

  /**
   * Signs in to a one-click server: open(url) shows the service's sign-in page (a tab), and this
   * resolves once it's done and the server has been tested. Throws with a message for the user.
   */
  async connect(id, { open, timeoutMs, fetchFn } = {}) {
    const s = this.get(id);
    if (!s || s.auth !== "oauth") throw new Error("That connector doesn't sign in.");
    const [state, save] = this.#oauth(id);
    this.signingIn.add(id);
    try {
      await signIn(s.url, state, save, { open, timeoutMs, fetchFn });
    } finally {
      this.signingIn.delete(id);
    }
    s.needsSignIn = false;
    this.#save();
    return this.test(id);
  }

  /** Whether a one-click server has a sign-in the agent can use. */
  signedIn(id) {
    const s = this.get(id);
    return !!s && s.auth === "oauth" && !s.needsSignIn && !!this.secrets[id]?.oauth?.tokens?.access_token;
  }

  /** Signs out of a one-click server: forgets its tokens (the server stays, ready to Connect again). */
  signOut(id) {
    const s = this.get(id);
    if (!s || s.auth !== "oauth") return;
    const [, save] = this.#oauth(id);
    save({ tokens: null, expiresAt: null });
    s.needsSignIn = true;
    s.status = null;
    this.#save();
  }

  /** Before a run: refresh the tokens of signed-in servers that are about to run out. Never opens a tab. */
  async prepare({ fetchFn } = {}) {
    await Promise.all(this.list.filter((s) => s.enabled && s.auth === "oauth" && !s.needsSignIn).map(async (s) => {
      const [state, save] = this.#oauth(s.id);
      try { await fresh(s.url, state, save, { fetchFn }); } catch (err) {
        if (!err?.signIn) return; // offline or the like: try with the token we have
        s.needsSignIn = true;
        this.#save();
      }
    }));
  }

  /** The exact command line a local server has been confirmed to run, if it still matches. */
  confirmed(s) { return s.type !== "stdio" || s.confirmed === commandLine(s.command, s.args); }

  /**
   * Adds or updates a server. input: see validate(), plus id (to update) and confirm: the command
   * line the user confirmed on the form (for a local server). Secrets equal to MASK keep their value.
   */
  save(input) {
    const v = validate(input);
    if (this.locked) throw new Error("Saved connector secrets couldn't be unlocked, so nothing was changed.");
    const existing = input.id ? this.get(input.id) : null;
    if (input.id && !existing) throw new Error("That connector is gone.");
    const kind = v.type === "stdio" ? "env" : "headers";
    const old = existing ? (this.secrets[existing.id]?.[kind] ?? {}) : {};
    const values = v.type === "stdio" ? v.env : v.headers;
    for (const [k, val] of Object.entries(values)) if (val === MASK) { if (k in old) values[k] = old[k]; else delete values[k]; }
    const taken = new Set(this.list.filter((s) => s !== existing).map((s) => s.slug));
    let slug = existing?.slug && slugOf(existing.name) === slugOf(v.name) ? existing.slug : slugOf(v.name);
    for (let n = 2; taken.has(slug); n++) slug = `${slugOf(v.name).slice(0, 21)}_${n}`;
    const now = Date.now();
    const line = v.type === "stdio" ? commandLine(v.command, v.args) : null;
    const s = existing ?? { id: crypto.randomUUID(), enabled: true, blocked: [], status: null, created: now };
    const changed = !existing || existing.type !== v.type || existing.url !== v.url || existing.command !== v.command
      || JSON.stringify(existing.args ?? []) !== JSON.stringify(v.args ?? []);
    Object.assign(s, { name: v.name, slug, type: v.type, ask: v.ask, updated: now,
      command: v.command ?? null, args: v.args ?? [], url: v.url ?? null,
      keys: Object.keys(values), catalog: input.catalog ?? s.catalog ?? null,
      confirmed: line && input.confirm === line ? line : (line && s.confirmed === line ? line : null) });
    if (changed) s.status = null;
    // Secrets first: if they can't be written, nothing changes. A one-click sign-in is kept
    // unless the address changed (the tokens belong to the old server).
    const before = this.secrets[s.id];
    const keepOauth = before?.oauth && !(existing && existing.url !== v.url);
    if (existing?.auth === "oauth" && !keepOauth) s.needsSignIn = true;
    this.secrets[s.id] = { [kind]: values, ...(keepOauth ? { oauth: before.oauth } : {}) };
    try { this.#saveSecrets(); } catch (err) { if (before) this.secrets[s.id] = before; else delete this.secrets[s.id]; throw err; }
    if (!existing) this.list.push(s);
    this.#save();
    return s;
  }

  remove(id) {
    this.list = this.list.filter((s) => s.id !== id);
    if (this.secrets[id] && !this.locked) { delete this.secrets[id]; this.#saveSecrets(); }
    this.#save();
  }

  setEnabled(id, on) { const s = this.get(id); if (s) { s.enabled = !!on; this.#save(); } }

  setAsk(id, on) { const s = this.get(id); if (s) { s.ask = !!on; this.#save(); } }

  /** Confirms a local server's current command line (the user saw it and said yes). */
  confirm(id, line) {
    const s = this.get(id);
    if (s?.type === "stdio" && line === commandLine(s.command, s.args)) { s.confirmed = line; this.#save(); return true; }
    return false;
  }

  /** Switches one tool on or off (off: the agent never sees it). */
  setTool(id, tool, on) {
    const s = this.get(id);
    if (!s) return;
    const blocked = new Set(s.blocked ?? []);
    if (on) blocked.delete(tool); else blocked.add(String(tool).slice(0, 200));
    s.blocked = [...blocked];
    this.#save();
  }

  /** Connects, lists the tools and remembers the result as the server's status. */
  async test(id, { timeoutMs } = {}) {
    const s = this.full(id);
    if (!s) throw new Error("That connector is gone.");
    if (!this.confirmed(s)) throw new Error("Confirm the command first: a local server runs a program on this computer.");
    this.testing.add(id);
    let status;
    try {
      if (s.auth === "oauth") { // a fresh token first; no tab opens from a Test
        const [state, save] = this.#oauth(id);
        try { s.headers.Authorization = `Bearer ${await fresh(s.url, state, save)}`; } catch (err) {
          if (err?.signIn) { const live = this.get(id); if (live) live.needsSignIn = true; }
          throw err;
        }
      }
      const r = await listTools(s.type === "stdio" ? { type: "stdio", command: s.command, args: s.args, env: s.env }
        : { type: s.type, url: s.url, headers: s.headers }, { timeoutMs });
      status = { ok: true, at: Date.now(), server: r.server, tools: r.tools };
    } catch (err) {
      status = { ok: false, at: Date.now(), error: String(err?.message ?? err).slice(0, 500), tools: this.get(id)?.status?.tools ?? [] };
    } finally {
      this.testing.delete(id);
    }
    const live = this.get(id);
    if (live) { live.status = status; this.#save(); }
    return status;
  }

  // ---------- For the agent (src/runner.js) ----------

  /** The servers the agent may use now: on, confirmed, and with their secrets readable. */
  active() {
    return this.list.filter((s) => s.enabled && this.confirmed(s) && !(this.locked && s.keys?.length)
      && !(s.auth === "oauth" && (s.needsSignIn || !this.secrets[s.id]?.oauth?.tokens?.access_token)));
  }

  /** The connector behind an SDK tool name ("mcp__c_github__create_issue"), with the tool's own name. */
  toolOf(fullName) {
    const m = /^mcp__c_([a-z0-9_]+?)__(.+)$/.exec(String(fullName ?? ""));
    if (!m) return null;
    const s = this.list.find((x) => x.slug === m[1]);
    return s ? { server: s, tool: m[2] } : null;
  }

  /** "GitHub · create issue": how a connector's tool reads in the sidebar's steps. */
  label(fullName) {
    const t = this.toolOf(fullName);
    return t ? `${t.server.name} · ${t.tool.replace(/[_-]+/g, " ").trim()}` : null;
  }

  /**
   * What runAgent needs to give the agent its connectors, or null when there are none:
   * { servers, allowedTools, disallowedTools, hooks, label }. Calls wait for
   * requestApproval({ action, details }) → boolean unless the server's "ask" is off;
   * classify(call) may decide first: "allow" | "deny" | "ask"; record(entry) logs each decision
   * (ghost://permissions' log, electron/permissions.js), with category "connector:<server>".
   */
  forRun({ requestApproval, classify = null, record = null, source = "agent", platform = process.platform } = {}) {
    const active = this.active();
    if (!active.length) return null;
    const servers = {};
    const allowedTools = [];
    const disallowedTools = [];
    for (const s0 of active) {
      const s = this.full(s0.id);
      const key = `c_${s.slug}`;
      servers[key] = s.type === "stdio"
        ? { type: "stdio", ...spawnable(s.command, s.args, platform), env: s.env, alwaysLoad: true }
        : { type: s.type, url: s.url, headers: s.headers, alwaysLoad: true };
      allowedTools.push(`mcp__${key}`);
      for (const t of s.blocked ?? []) disallowedTools.push(`mcp__${key}__${t}`);
    }
    const preToolUse = async (input) => {
      const call = this.toolOf(input?.tool_name);
      if (!call) return {};
      const what = `${call.server.name}: ${call.tool.replace(/[_-]+/g, " ")}`;
      const category = `connector:${call.server.slug}`;
      const decide = (ok, why, decision, rule) => {
        try { record?.({ at: Date.now(), source, tool: call.tool, site: call.server.name, category, what, rule, decision }); } catch {}
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: ok ? "allow" : "deny", permissionDecisionReason: why } };
      };
      if ((call.server.blocked ?? []).includes(call.tool)) return decide(false, "The user switched this tool off.", "block", "Tool switched off on ghost://connectors");
      let verdict = call.server.ask === false ? "allow" : "ask";
      try {
        const c = await classify?.({ category, server: call.server.name, tool: call.tool, input: input.tool_input });
        if (c === "allow" || c === "deny" || c === "ask") verdict = c;
      } catch {}
      const rule = call.server.ask === false ? "Connector set to run without asking" : "Connectors ask before each call";
      if (verdict === "deny") return decide(false, "Ghost-Prime's permission settings block this connector call.", "block", rule);
      if (verdict === "allow") return decide(true, "Allowed in Ghost-Prime's connector settings.", "allow", rule);
      const ok = await requestApproval({ action: what, details: describeArgs(input.tool_input) });
      return ok ? decide(true, "The user approved this call.", "approved", rule)
        : decide(false, "The user declined this connector call. Don't retry it; ask what they want instead.", "declined", rule);
    };
    return {
      servers, allowedTools, disallowedTools,
      // Approvals can take a while: give the hook an hour before Claude Code gives up on it.
      hooks: { PreToolUse: [{ hooks: [preToolUse], timeout: 3600 }] },
      label: (name) => this.label(name),
    };
  }
}

/** A tool call's arguments as "key: value · key: value" (what the approval card shows as rows). */
export function describeArgs(input) {
  if (!input || typeof input !== "object") return "";
  const parts = Object.entries(input).slice(0, 8).map(([k, v]) => {
    const s = typeof v === "string" ? v : JSON.stringify(v);
    return `${k.slice(0, 24)}: ${String(s ?? "").replace(/\s+/g, " ").slice(0, 160)}`;
  });
  return parts.join(" · ");
}

export { MASK };
