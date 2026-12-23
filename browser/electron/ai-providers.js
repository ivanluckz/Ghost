import { PROVIDERS, PROVIDER_IDS, isProvider, chatModels, preferredModel } from "../src/providers.js";
import { GEMINI_DEFAULT_MODEL, GEMINI_MODELS } from "../src/gemini-runner.js";
import { azureAddress, azureCheck } from "../src/azure.js";
import { azureRegion, azureVoices } from "../src/azure-speech.js";

const hostOf = (base) => { try { return new URL(base).hostname; } catch { return ""; } };

/**
 * The other AI providers Ghost-Prime can run on (src/providers.js): checks a key with the
 * provider (listing its models costs nothing), keeps the key encrypted in the Account, and
 * remembers each provider's model list, chosen model and address in settings.providers:
 *   { [id]: { model, models: [ids], base } }   (no secrets: keys stay in the Account)
 * Azure's models are the deployments typed so far, and trusted is an address of its owner's that isn't Microsoft's.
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
    if (p.optionalKey) return !!this.settings.providers[id];
    return !!this.key(id) && (id !== "azure" || !!(this.base(id) && this.model(id))); // there a key alone leads nowhere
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
      models: this.models(id), base: id === "azure" ? this.#saved(id).base ?? "" : this.base(id), hasKey: !!this.key(id) })); // (Azure: what was typed, never the tests' stand-in)
  }

  /** What a runner needs for this provider. */
  runtime(id) {
    const p = PROVIDERS[id];
    return { id, kind: p.kind, label: p.short, key: this.key(id) ?? "", base: this.base(id), model: this.model(id),
      headers: p.headers ?? {}, vision: p.vision !== false, extraBody: p.extraBody ?? {} };
  }

  /**
   * Checks and saves a provider. key: blank keeps the saved one. base: for custom servers and Azure.
   * model: optional; otherwise the saved one, or the provider's preferred model.
   * trust: the one host the user wants although it isn't one of Microsoft's (Azure).
   * → { model, note } (note: something the user should know, when there is)
   */
  async connect(id, { key, base, model, trust } = {}) {
    const p = PROVIDERS[id];
    if (!p) throw new Error("Unknown provider.");
    let k = String(key ?? "").trim();
    const fresh = !!k;
    if (!k) k = this.key(id) ?? "";
    if (!k && !p.optionalKey) throw new Error(`Paste your ${p.label} API key${p.keyUrl ? ` (get one at ${p.keyUrl.replace(/^https:\/\//, "")})` : ""}.`);
    const a = /^[aeiou]/i.test(p.label) ? "an" : "a";
    if (fresh && (/\s/.test(k) || k.length < 8)) throw new Error(`That doesn't look like ${a} ${p.label} API key.`);
    if (fresh && p.keyRe && !p.keyRe.test(k)) throw new Error(`That doesn't look like ${a} ${p.label} API key (they start with ${p.keyHint.replace("…", "")}).`);

    if (id === "azure") return this.#connectAzure({ key: k, fresh, base, model, trust });
    let addr = this.base(id);
    if (p.editBase && String(base ?? "").trim()) {
      addr = String(base).trim().replace(/\/+$/, "");
      if (!/^https?:\/\/[^\s/]+/i.test(addr)) throw new Error("The server address should start with http:// or https://");
    }
    if (p.needsBase && !addr) throw new Error("Enter the server's address, e.g. http://localhost:1234/v1");
    if (p.editBase && k && !fresh && this.#moved(id, addr)) throw new Error(`The saved key belongs to another address. Paste the key for ${hostOf(addr)} too, or remove this provider first if it needs none.`);

    const listed = p.kind === "gemini" ? await this.#geminiModels(k) : await this.#openaiModels(id, p, addr, k);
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

  /** A saved key belongs to the server it was saved with: it never goes to another one by itself. */
  #moved(id, base) { return hostOf(this.#saved(id).base) !== hostOf(base); }

  /**
   * Azure: the address is the user's own resource and the "model" the name they gave a deployment, which can't be
   * listed with the key. So the check is one tiny message to it.
   */
  async #connectAzure({ key, fresh, base, model, trust }) {
    const saved = this.#saved("azure"), typed = String(base ?? "").trim() || saved.base, wanted = String(model ?? "").trim();
    for (const [what, s] of [["address", typed], ["deployment's name", wanted]]) {
      if (/^([0-9a-f]{32}|[0-9a-z]{70,})$/i.test(s)) throw new Error(`That looks like the key, not the ${what}. It goes in the key field.`);
    }
    const a = azureAddress(typed);
    if (!a.known && trust !== a.host && saved.trusted !== a.host) {
      throw Object.assign(new Error(`${a.host} isn't one of Microsoft's Azure addresses, and whoever runs it would get your key. If it's your own gateway, tick "Use this address anyway".`), { kind: "unknown-host", host: a.host });
    }
    const moved = this.#moved("azure", a.base);
    if (moved && !fresh) throw new Error(`The saved key belongs to another address. Paste the key for ${a.host} too.`);
    // A pasted target URI names the deployment itself; the form may still show the one before.
    const name = (a.deployment && (!wanted || wanted === saved.model) ? a.deployment : wanted) || saved.model;
    if (!name) throw new Error("Type the deployment's name: the one it has in Azure AI Foundry, under Deployments.");

    const note = await azureCheck({ base: process.env.GP_AZURE_BASE || a.base, key, model: name });
    if (fresh) this.account.setProviderKey("azure", key);
    const models = [...new Set([name, ...(moved ? [] : saved.models ?? [])])].slice(0, 20);
    this.settings.providers.azure = { model: name, models, base: a.base, ...(a.known ? {} : { trusted: a.host }) };
    this.save();
    return { model: name, note };
  }

  remove(id) {
    if (!isProvider(id)) return;
    this.account.clearProviderKey(id);
    delete this.settings.providers[id];
    this.save();
  }

  // ---------- Azure Speech: a small resource of its own, for dictation only (electron/stt.js) ----------

  /** Checks its key (blank: the saved one) and region, which uses none of the free amount, and saves the key. → { region, note } */
  async connectSpeech({ key, region } = {}) {
    const fresh = String(key ?? "").trim(), k = fresh || this.key("azure-speech");
    if (!k) throw new Error("Paste the key of your Azure Speech resource.");
    if (!/^[\x21-\x7e]{8,}$/.test(k)) throw new Error("That doesn't look like an Azure Speech key. Copy it again.");
    const at = azureRegion(region);
    let note = null;
    try { await azureVoices({ region: at, key: k }); } catch (err) {
      if (err.name === "TimeoutError") throw new Error("Azure Speech didn't answer in time. Try again in a minute.");
      if (err.kind !== "busy") throw err;
      note = `${err.message} It couldn't be tested just now.`;
    }
    if (fresh) this.account.setProviderKey("azure-speech", fresh);
    return { region: at, note };
  }

  removeSpeech() { this.account.clearProviderKey("azure-speech"); }

  async #openaiModels(id, p, base, key) {
    let r;
    try {
      r = await fetch(`${base}/models`, { headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(p.headers ?? {}) },
        signal: AbortSignal.timeout(15000) });
    } catch {
      throw new Error(p.needsBase ? `Couldn't reach ${base}. Is the server running?` : `Couldn't reach ${p.label} to check the key. Are you online?`);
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
