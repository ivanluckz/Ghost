import { PROVIDERS, PROVIDER_IDS, isProvider, chatModels, preferredModel } from "../src/providers.js";
import { GEMINI_DEFAULT_MODEL, GEMINI_MODELS } from "../src/gemini-runner.js";
import { LOCAL_ID, LOCAL_EMPTY, localV1, listLocalModels } from "../src/local-models.js";

/**
 * The other AI providers Ghost-Prime can run on (src/providers.js): checks a key with the
 * provider (listing its models costs nothing), keeps the key encrypted in the Account, and
 * remembers each provider's model list, chosen model and address in settings.providers:
 *   { [id]: { model, models: [ids], base } }   (no secrets: keys stay in the Account)
 */
export class AiProviders {
  constructor({ account, settings, saveSettings }) {
    this.account = account;
    this.settings = settings;
    this.save = saveSettings;
    settings.providers ??= {};
  }

  #saved(id) { return this.settings.providers[id] ?? {}; }

  base(id) {
    const p = PROVIDERS[id];
    if (p.kind === "gemini") return process.env.GP_GEMINI_BASE || "https://generativelanguage.googleapis.com";
    return process.env[`GP_${id.toUpperCase()}_BASE`] || (p.editBase && this.#saved(id).base) || p.base || "";
  }

  key(id) { return this.account.getProviderKey(id); }

  connected(id) {
    const p = PROVIDERS[id];
    if (!p) return false;
    if (p.noKey || p.optionalKey) return !!this.settings.providers[id];
    return !!this.key(id);
  }

  models(id) {
    const saved = this.#saved(id).models ?? [];
    if (id === "gemini") return [...new Set([...GEMINI_MODELS.map((m) => m.id), ...saved])];
    return saved;
  }

  model(id) {
    return this.#saved(id).model || (id === "gemini" ? GEMINI_DEFAULT_MODEL : preferredModel(id, this.models(id)));
  }

  setModel(id, model) {
    const m = String(model ?? "").trim();
    if (!isProvider(id) || !m || m.length > 200) return false;
    this.settings.providers[id] = { ...this.#saved(id), model: m };
    this.save();
    return true;
  }

  list() {
    return PROVIDER_IDS.map((id) => ({ id, ...PROVIDERS[id], connected: this.connected(id), model: this.connected(id) ? this.model(id) : null,
      models: this.models(id), base: this.base(id), hasKey: !!this.key(id) }));
  }

  /** What a runner needs for this provider. */
  runtime(id) {
    const p = PROVIDERS[id];
    return { id, kind: p.kind, label: p.short, key: this.key(id) ?? "", base: this.base(id), model: this.model(id),
      headers: p.headers ?? {}, vision: p.vision !== false, extraBody: p.extraBody ?? {} };
  }

  /**
   * Checks and saves a provider. key: blank keeps the saved one. base: for Ollama and custom
   * servers. model: optional; otherwise the saved one, or the provider's preferred model.
   */
  async connect(id, { key, base, model } = {}) {
    const p = PROVIDERS[id];
    if (!p) throw new Error("Unknown provider.");
    let k = String(key ?? "").trim();
    const fresh = !!k;
    if (!k) k = this.key(id) ?? "";
    if (!k && !p.noKey && !p.optionalKey) throw new Error(`Paste your ${p.label} API key${p.keyUrl ? ` (get one at ${p.keyUrl.replace(/^https:\/\//, "")})` : ""}.`);
    const a = /^[aeiou]/i.test(p.label) ? "an" : "a";
    if (fresh && (/\s/.test(k) || k.length < 8)) throw new Error(`That doesn't look like ${a} ${p.label} API key.`);
    if (fresh && p.keyRe && !p.keyRe.test(k)) throw new Error(`That doesn't look like ${a} ${p.label} API key (they start with ${p.keyHint.replace("…", "")}).`);

    let addr = this.base(id);
    if (p.editBase && String(base ?? "").trim()) {
      addr = String(base).trim().replace(/\/+$/, "");
      if (!/^https?:\/\/[^\s/]+/i.test(addr)) throw new Error("The server address should start with http:// or https://");
    }
    if (p.needsBase && !addr) throw new Error("Enter the server's address, e.g. http://localhost:1234/v1");
    if (id === LOCAL_ID) addr = localV1(addr); // "http://127.0.0.1:11434" or ".../v1" (src/local-models.js)

    const listed = p.kind === "gemini" ? await this.#geminiModels(k)
      : id === LOCAL_ID ? (await listLocalModels(addr)).models.map((m) => m.id) : await this.#openaiModels(id, p, addr, k);
    if (id === LOCAL_ID && !listed.length && !String(model ?? "").trim()) throw new Error(LOCAL_EMPTY);
    const wanted = String(model ?? "").trim();
    const saved = this.#saved(id);
    const choice = wanted || (listed.includes(saved.model) ? saved.model : null)
      || (p.kind === "gemini" ? GEMINI_DEFAULT_MODEL : preferredModel(id, listed));
    if (!choice) throw new Error(`${p.label} didn't list any chat models. Type the model's name.`);

    if (fresh) this.account.setProviderKey(id, k);
    this.settings.providers[id] = { model: choice, models: listed, ...(p.editBase ? { base: addr } : {}) };
    this.save();
    return { model: choice };
  }

  remove(id) {
    if (!isProvider(id)) return;
    this.account.clearProviderKey(id);
    delete this.settings.providers[id];
    this.save();
  }

  async #openaiModels(id, p, base, key) {
    let r;
    try {
      r = await fetch(`${base}/models`, { headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(p.headers ?? {}) },
        signal: AbortSignal.timeout(15000) });
    } catch {
      throw new Error(p.noKey || p.needsBase ? `Couldn't reach ${base}. Is the server running?` : `Couldn't reach ${p.label} to check the key. Are you online?`);
    }
    if (r.status === 401 || r.status === 403) throw new Error(`${p.label} rejected that key. Check it and try again.`);
    // Some self-hosted servers have no model list: then the model has to be typed.
    if (!r.ok) {
      if (p.needsBase && r.status === 404) return [];
      throw new Error(`Couldn't verify with ${p.label} (it answered ${r.status}).`);
    }
    return chatModels(id, await r.json().catch(() => ({})));
  }

  async #geminiModels(key) {
    let r;
    try {
      r = await fetch(`${this.base("gemini")}/v1beta/models?pageSize=200`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(15000) });
    } catch {
      throw new Error("Couldn't reach Google to check the key. Are you online?");
    }
    if (r.status === 400 || r.status === 401 || r.status === 403) throw new Error("Google rejected that key. Check it and try again.");
    if (!r.ok) throw new Error(`Couldn't verify the key (Google answered ${r.status}).`);
    const j = await r.json().catch(() => ({}));
    return (j.models ?? [])
      .filter((m) => /^models\/gemini-/.test(m.name ?? "") && (m.supportedGenerationMethods ?? []).includes("generateContent") && !/embedding|image|tts|audio/.test(m.name))
      .map((m) => m.name.replace(/^models\//, "")).sort().slice(0, 100);
  }
}
