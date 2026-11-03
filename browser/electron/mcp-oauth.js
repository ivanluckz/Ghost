import http from "node:http";
import crypto from "node:crypto";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";

// One-click sign-in for remote MCP servers, the way claude.ai's connectors work: the server
// says it needs OAuth (a 401 pointing at its metadata), Ghost-Prime registers itself as a client
// on the fly (dynamic client registration), opens the service's own sign-in page in a tab, and
// gets the code back on a one-time listener on 127.0.0.1 (RFC 8252, the way desktop apps do it).
// Discovery, registration, PKCE and the token exchange are the MCP SDK's auth(); this file keeps
// what it learns in the connector's encrypted secrets and runs the listener.
//
// state: what's kept per connector (electron/connectors.js keeps it with the other secrets):
//   { client, tokens, expiresAt, verifier, port }
// No Electron imports, so tests run it under plain Node with a fake sign-in.

const CLIENT_NAME = "Ghost-Prime Browser";
const SIGN_IN_MS = 5 * 60_000; // how long a sign-in tab may take before we give up
const REFRESH_EARLY_MS = 60_000; // refresh tokens this long before they run out

/** The SDK's provider interface over one connector's saved state. save(patch) persists. */
function provider(state, save, { port, open = null }) {
  const redirect = `http://127.0.0.1:${port}/callback`;
  let oauthState = null;
  return {
    get redirectUrl() { return redirect; },
    get clientMetadata() {
      return { client_name: CLIENT_NAME, redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"], token_endpoint_auth_method: "none" };
    },
    state: () => (oauthState = crypto.randomBytes(16).toString("hex")),
    expectedState: () => oauthState,
    clientInformation: () => state.client ?? undefined,
    saveClientInformation: (client) => save({ client }),
    tokens: () => state.tokens ?? undefined,
    saveTokens: (tokens) => save({ tokens, expiresAt: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : null }),
    // Silent mode (a refresh before a run) has no tab to open: the user has to sign in again.
    redirectToAuthorization: async (url) => { if (!open) throw new SignInNeeded(); await open(url.href); },
    saveCodeVerifier: (verifier) => save({ verifier }),
    codeVerifier: () => state.verifier ?? "",
    invalidateCredentials: (scope) => save(scope === "all" ? { client: null, tokens: null, verifier: null, expiresAt: null }
      : scope === "client" ? { client: null } : scope === "tokens" ? { tokens: null, expiresAt: null } : scope === "verifier" ? { verifier: null } : {}),
  };
}

export class SignInNeeded extends Error {
  constructor() { super("Sign in again to use this connector."); this.signIn = true; }
}

/** A one-time listener for the sign-in's redirect. → { port, code: Promise<string>, close() } */
async function listen(preferred, expectedState, { timeoutMs = SIGN_IN_MS } = {}) {
  let done;
  const code = new Promise((resolve, reject) => { done = { resolve, reject }; });
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname !== "/callback") { res.writeHead(404).end(); return; }
    const err = u.searchParams.get("error");
    const ok = !err && u.searchParams.get("code") && (!expectedState() || u.searchParams.get("state") === expectedState());
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset="utf-8"><title>${ok ? "Connected" : "Not connected"}</title>
      <body style="font:16px system-ui;display:grid;place-items:center;height:90vh;background:#0b0b0f;color:#eee">
      <p>${ok ? "Connected. You can go back to Ghost-Prime." : `Sign-in didn't finish${err ? `: ${String(err).replace(/[<>&"]/g, "")}` : ""}.`}</p>`);
    if (ok) done.resolve(u.searchParams.get("code"));
    else done.reject(new Error(err === "access_denied" ? "Sign-in was cancelled." : `Sign-in didn't finish${err ? ` (${err})` : ""}.`));
  });
  const port = await new Promise((resolve, reject) => {
    const tryPort = (p) => {
      server.once("error", (e) => (p && e.code === "EADDRINUSE" ? tryPort(0) : reject(e)));
      server.listen(p, "127.0.0.1", () => resolve(server.address().port));
    };
    tryPort(preferred || 0);
  });
  const timer = setTimeout(() => done.reject(new Error("Sign-in took too long. Try Connect again.")), timeoutMs);
  const close = () => { clearTimeout(timer); server.close(); server.closeAllConnections?.(); };
  // The tab can answer (or be cancelled) before signIn() waits on the code: never an unhandled rejection.
  const settled = code.finally(close);
  settled.catch(() => {});
  return { port, code: settled, close };
}

/**
 * The full sign-in: register if needed, open the service's sign-in page (open(url)), wait for
 * the code and swap it for tokens. state/save: this connector's OAuth state. → resolves when
 * signed in; throws with a message for the user.
 */
export async function signIn(serverUrl, state, save, { open, timeoutMs, fetchFn } = {}) {
  let p = null;
  const l = await listen(state.port, () => p?.expectedState(), { timeoutMs });
  // A new port is a new redirect address: the old registration doesn't know it.
  if (state.port && state.port !== l.port) save({ client: null });
  save({ port: l.port });
  p = provider(state, save, { port: l.port, open });
  try {
    if (await auth(p, { serverUrl, fetchFn }) === "AUTHORIZED") { l.close(); return; }
    const code = await l.code;
    if (await auth(p, { serverUrl, authorizationCode: code, fetchFn }) !== "AUTHORIZED") throw new Error("The service didn't give Ghost-Prime access.");
  } catch (err) {
    l.close();
    throw err;
  }
}

/** Before a run: a token that's about to run out is refreshed (no tab opens). Throws SignInNeeded. */
export async function fresh(serverUrl, state, save, { fetchFn, force = false } = {}) {
  if (!state.tokens?.access_token) throw new SignInNeeded();
  if (!force && (!state.expiresAt || state.expiresAt - Date.now() > REFRESH_EARLY_MS)) return state.tokens.access_token;
  if (!state.tokens.refresh_token) throw new SignInNeeded();
  const p = provider(state, save, { port: state.port || 1 });
  try {
    if (await auth(p, { serverUrl, fetchFn }) !== "AUTHORIZED") throw new SignInNeeded();
  } catch (err) {
    if (err?.signIn) throw err;
    throw Object.assign(new SignInNeeded(), { cause: err });
  }
  return state.tokens.access_token;
}
