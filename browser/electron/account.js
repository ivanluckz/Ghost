import { safeStorage } from "electron";
import Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import path from "node:path";

/**
 * Ghost-Prime's own account, separate from your Claude Code / claude.ai login:
 *   - its own Anthropic API key, stored encrypted with the OS keychain via
 *     safeStorage where one is available
 *   - its own Claude Code home: the Agent SDK's subprocess runs with HOME and
 *     CLAUDE_CONFIG_DIR inside the app's data folder, so it never reads
 *     ~/.claude (no login, settings, CLAUDE.md or transcripts) and its own
 *     sessions are written here instead
 *   - a clean environment: inherited ANTHROPIC_* / CLAUDE_* variables (OAuth
 *     tokens, base URLs, provider switches) are dropped
 */
export class Account {
  constructor(userData) {
    this.dir = path.join(userData, "ghost-prime-agent");
    this.home = path.join(this.dir, "home");
    this.configDir = path.join(this.dir, "claude");
    this.keyFile = path.join(this.dir, "api-key.bin");
    this.tokenFile = path.join(this.dir, "login-token.bin");
    this.geminiFile = path.join(this.dir, "gemini-key.bin");
    for (const d of [this.home, this.configDir]) fs.mkdirSync(d, { recursive: true });
  }

  /** "keychain" when the key is encrypted by the OS, "basic" when not (no keyring available). */
  storage() {
    if (!safeStorage.isEncryptionAvailable()) return "basic";
    const backend = safeStorage.getSelectedStorageBackend?.() ?? "";
    return backend === "basic_text" ? "basic" : "keychain";
  }

  getKey() {
    if (process.env.GP_API_KEY) return process.env.GP_API_KEY; // tests
    try {
      const raw = fs.readFileSync(this.keyFile);
      return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString("utf8");
    } catch { return null; }
  }

  hasKey() {
    return !!this.getKey();
  }

  /** Checks the key with Anthropic (lists one model, no tokens used), then saves it. */
  async setKey(key) {
    const k = String(key ?? "").trim();
    if (!/^sk-ant-/.test(k)) throw new Error("That doesn't look like an Anthropic API key (they start with sk-ant-).");
    const client = new Anthropic({ apiKey: k, authToken: null, maxRetries: 1, timeout: 15000 });
    try {
      await client.models.list({ limit: 1 });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) throw new Error("Anthropic rejected that key. Check it and try again.");
      if (err instanceof Anthropic.PermissionDeniedError) throw new Error("That key doesn't have permission to use the API.");
      if (err instanceof Anthropic.APIConnectionError) throw new Error("Couldn't reach Anthropic to check the key. Are you online?");
      throw new Error(`Couldn't verify the key: ${err.message}`);
    }
    const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(k) : Buffer.from(k, "utf8");
    fs.writeFileSync(this.keyFile, data, { mode: 0o600 });
  }

  clearKey() {
    fs.rmSync(this.keyFile, { force: true });
  }

  // ---------- Claude login token (from `claude setup-token`) ----------
  // A long-lived token for your Claude account, made for SDK/automation use. With
  // it Ghost-Prime runs on your Claude plan while staying as isolated as API-key
  // mode: own config dir and HOME, nothing read from ~/.claude.

  #readSecret(file) {
    try {
      const raw = fs.readFileSync(file);
      return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString("utf8");
    } catch { return null; }
  }

  #writeSecret(file, value) {
    const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(value) : Buffer.from(value, "utf8");
    fs.writeFileSync(file, data, { mode: 0o600 });
  }

  getToken() {
    if (process.env.GP_LOGIN_TOKEN) return process.env.GP_LOGIN_TOKEN; // tests
    return this.#readSecret(this.tokenFile);
  }

  hasToken() {
    return !!this.getToken();
  }

  setToken(token) {
    const t = String(token ?? "").trim();
    if (!/^sk-ant-oat\d*-[\w-]{20,}$/.test(t)) throw new Error("That doesn't look like a Claude login token. Run `claude setup-token` in a terminal and paste the token it prints (it starts with sk-ant-oat).");
    this.#writeSecret(this.tokenFile, t);
  }

  clearToken() {
    fs.rmSync(this.tokenFile, { force: true });
  }

  // Gemini (Google AI Studio key): Ghost-Prime's agent can also run on Gemini (src/gemini-runner.js).
  getGeminiKey() {
    if (process.env.GP_GEMINI_KEY) return process.env.GP_GEMINI_KEY; // tests
    return this.#readSecret(this.geminiFile);
  }

  hasGeminiKey() {
    return !!this.getGeminiKey();
  }

  /** Checks the key with Google (listing models is free), then stores it encrypted. */
  async setGeminiKey(key) {
    const k = String(key ?? "").trim();
    if (k.length < 30 || /\s/.test(k)) throw new Error("That doesn't look like a Gemini API key. Get a free one at aistudio.google.com/apikey.");
    let r;
    try {
      r = await fetch(`${process.env.GP_GEMINI_BASE || "https://generativelanguage.googleapis.com"}/v1beta/models?pageSize=1`,
        { headers: { "x-goog-api-key": k }, signal: AbortSignal.timeout(15000) });
    } catch {
      throw new Error("Couldn't reach Google to check the key. Are you online?");
    }
    if (r.status === 400 || r.status === 401 || r.status === 403) throw new Error("Google rejected that key. Check it and try again.");
    if (!r.ok) throw new Error(`Couldn't verify the key (Google answered ${r.status}).`);
    this.#writeSecret(this.geminiFile, k);
  }

  clearGeminiKey() {
    fs.rmSync(this.geminiFile, { force: true });
  }

  // Other providers' keys (src/providers.js), one encrypted file each. Checking a key needs
  // the provider's address, so electron/ai-providers.js does that before calling setProviderKey.
  #providerFile(id) {
    return id === "gemini" ? this.geminiFile : path.join(this.dir, `provider-${String(id).replace(/[^\w-]/g, "")}.bin`);
  }

  getProviderKey(id) {
    const env = process.env[`GP_${String(id).toUpperCase()}_KEY`]; // tests
    return env || this.#readSecret(this.#providerFile(id));
  }

  setProviderKey(id, key) {
    this.#writeSecret(this.#providerFile(id), String(key));
  }

  clearProviderKey(id) {
    fs.rmSync(this.#providerFile(id), { force: true });
  }

  /** Isolated environment that authenticates with the login token instead of an API key. */
  tokenEnv() {
    const { ANTHROPIC_API_KEY: _drop, ...env } = this.env();
    return { ...env, CLAUDE_CODE_OAUTH_TOKEN: this.getToken() ?? "" };
  }

  /**
   * For "use my Claude Code login": the normal environment (so the SDK finds your
   * login in ~/.claude), minus Ghost-Prime's own test variables. Ghost-Prime still
   * ignores your settings and CLAUDE.md (settingSources: []) and keeps its own memory.
   */
  loginEnv() {
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (!/^GP_/.test(k)) env[k] = v;
    return { ...env, CLAUDE_AGENT_SDK_CLIENT_APP: "ghost-prime-browser/1.0.0" };
  }

  /** The Agent SDK subprocess environment: inherited basics, nothing tying it to your Claude login. */
  env() {
    const env = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (/^(ANTHROPIC_|CLAUDE_|CLAUDECODE|GP_)/.test(k)) continue;
      env[k] = v;
    }
    return {
      ...env,
      HOME: this.home,
      XDG_CONFIG_HOME: path.join(this.home, ".config"), // keeps `ant auth login` profiles out too
      CLAUDE_CONFIG_DIR: this.configDir,
      ANTHROPIC_API_KEY: this.getKey() ?? "",
      CLAUDE_AGENT_SDK_CLIENT_APP: "ghost-prime-browser/1.0.0",
    };
  }
}
