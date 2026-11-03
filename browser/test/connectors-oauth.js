// One-click connectors (electron/mcp-oauth.js, electron/connectors.js), against a fake service that
// does what Notion, Linear and the rest do: a 401 pointing at its metadata, dynamic client
// registration, PKCE sign-in, refresh tokens. No real accounts, no Electron.
//   node test/connectors-oauth.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { Connectors } from "../electron/connectors.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const crypt = { available: () => true, encrypt: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)), decrypt: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString() };

// ---------- The fake service ----------
const svc = { clients: new Map(), codes: new Map(), access: new Map(), refresh: new Map(), registrations: 0, refreshes: 0, ttl: 3600, denyRefresh: false };
const issue = (client) => {
  const access = crypto.randomUUID(), refresh = crypto.randomUUID();
  svc.access.set(access, client); svc.refresh.set(refresh, client);
  return { access_token: access, token_type: "Bearer", expires_in: svc.ttl, refresh_token: refresh };
};
const server = http.createServer(async (req, res) => {
  let body = ""; for await (const c of req) body += c;
  const u = new URL(req.url, base);
  const json = (code, data, headers = {}) => { res.writeHead(code, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(data)); };
  if (u.pathname === "/.well-known/oauth-protected-resource/mcp" || u.pathname === "/.well-known/oauth-protected-resource")
    return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
  if (u.pathname === "/.well-known/oauth-authorization-server")
    return json(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
      response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], grant_types_supported: ["authorization_code", "refresh_token"] });
  if (u.pathname === "/register") {
    svc.registrations++;
    const meta = JSON.parse(body);
    const client_id = `client-${svc.registrations}`;
    svc.clients.set(client_id, meta);
    return json(201, { client_id, ...meta });
  }
  if (u.pathname === "/authorize") { // the user "approves" straight away: back to the redirect with a code
    const p = u.searchParams;
    const meta = svc.clients.get(p.get("client_id"));
    if (!meta?.redirect_uris.includes(p.get("redirect_uri"))) { res.writeHead(400).end("bad redirect"); return; }
    const code = crypto.randomUUID();
    svc.codes.set(code, { client: p.get("client_id"), challenge: p.get("code_challenge") });
    res.writeHead(302, { location: `${p.get("redirect_uri")}?code=${code}&state=${encodeURIComponent(p.get("state") ?? "")}` }).end();
    return;
  }
  if (u.pathname === "/token") {
    const p = new URLSearchParams(body);
    if (p.get("grant_type") === "authorization_code") {
      const c = svc.codes.get(p.get("code"));
      const challenge = crypto.createHash("sha256").update(p.get("code_verifier") ?? "").digest("base64url");
      if (!c || c.challenge !== challenge) return json(400, { error: "invalid_grant" });
      svc.codes.delete(p.get("code"));
      return json(200, issue(c.client));
    }
    if (p.get("grant_type") === "refresh_token") {
      svc.refreshes++;
      const client = svc.refresh.get(p.get("refresh_token"));
      if (!client || svc.denyRefresh) return json(400, { error: "invalid_grant" });
      return json(200, issue(client));
    }
    return json(400, { error: "unsupported_grant_type" });
  }
  if (u.pathname === "/mcp") {
    const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    if (!svc.access.has(token)) return json(401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
    const msg = JSON.parse(body);
    if (msg.method === "initialize") return json(200, { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-notion", version: "1" } } });
    if (msg.method === "tools/list") return json(200, { jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "search", description: "Search pages", inputSchema: { type: "object" } }] } });
    res.writeHead(202).end(); return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

// The "tab": follows the sign-in page's redirect back to Ghost-Prime's listener, like a browser would.
let opened = 0;
const open = async (url) => { opened++; const r = await fetch(url, { redirect: "manual" }); await fetch(r.headers.get("location")); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conn-oauth-"));
try {
  const c = new Connectors({ dir, crypt });
  // A one-click entry pointing at the fake service (the real list points at notion.com and the rest).
  const s = c.save({ name: "Fake Notion", type: "http", url: `${base}/mcp`, headers: {}, ask: true });
  s.auth = "oauth";
  check("not signed in yet: the agent doesn't get it", !c.signedIn(s.id) && !c.active().some((x) => x.id === s.id));

  const status = await c.connect(s.id, { open, timeoutMs: 10_000 });
  check("Connect: registers, opens the sign-in once, and signs in", svc.registrations === 1 && opened === 1 && c.signedIn(s.id));
  check("…then tests it with the token: tools listed", status.ok && status.tools?.[0]?.name === "search", JSON.stringify(status));
  check("the agent gets it, with the token as its Authorization header", c.active().some((x) => x.id === s.id) && /^Bearer [0-9a-f-]{36}$/.test(c.full(s.id).headers.Authorization));
  const disk = fs.readFileSync(path.join(dir, "connectors-secrets.bin"), "utf8");
  const access = c.full(s.id).headers.Authorization.slice(7);
  check("tokens are kept encrypted, not in connectors.json", !disk.includes(access) && !fs.readFileSync(path.join(dir, "connectors.json"), "utf8").includes(access));

  // A fresh token isn't refreshed; one about to run out is, before a run.
  await c.prepare();
  check("prepare() leaves a fresh token alone", svc.refreshes === 0);
  c.secrets[s.id].oauth.expiresAt = Date.now() + 5_000;
  await c.prepare();
  const after = c.full(s.id).headers.Authorization.slice(7);
  check("prepare() refreshes a token about to run out", svc.refreshes === 1 && after !== access && svc.access.has(after));

  // Reloading from disk keeps the sign-in.
  const c2 = new Connectors({ dir, crypt });
  check("the sign-in survives a restart", c2.signedIn(s.id) && (await c2.test(s.id)).ok);

  // A refresh the service refuses: the connector asks to sign in again, and drops out of runs.
  svc.denyRefresh = true;
  c2.secrets[s.id].oauth.expiresAt = Date.now() - 1;
  await c2.prepare();
  check("a refused refresh means 'sign in again', not a broken run", !c2.signedIn(s.id) && !c2.active().some((x) => x.id === s.id));
  svc.denyRefresh = false;
  await c2.connect(s.id, { open, timeoutMs: 10_000 });
  check("Connect again signs back in (same registration)", c2.signedIn(s.id) && svc.registrations === 1);

  c2.signOut(s.id);
  check("Sign out forgets the tokens", !c2.signedIn(s.id) && !c2.full(s.id).headers.Authorization);

  // A cancelled sign-in says so, and leaves nothing half-done.
  const cancel = async (url) => { const u = new URL(url); await fetch(`${u.searchParams.get("redirect_uri")}?error=access_denied&state=${u.searchParams.get("state")}`); };
  const err = await c2.connect(s.id, { open: cancel, timeoutMs: 10_000 }).then(() => null, (e) => e);
  check("a cancelled sign-in says so", /cancelled/.test(err?.message ?? ""), err?.message);
  check("…and the server stays signed out", !c2.signedIn(s.id) && !c2.signingIn.has(s.id));

  // The one-click list adds a real server once, as an OAuth server, with nothing to fill in.
  const n = c2.addOneClick("notion");
  check("addOneClick adds Notion as a sign-in server", n.auth === "oauth" && n.url === "https://mcp.notion.com/mcp" && c2.addOneClick("notion").id === n.id);
} finally {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed` : "\nAll one-click connector checks passed");
process.exit(failures ? 1 : 0);
