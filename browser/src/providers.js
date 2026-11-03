// The AI providers Ghost-Prime's agent can run on besides Claude. Gemini has its own runner
// (src/gemini-runner.js); every other one speaks the OpenAI Chat Completions API with tool
// calls, so one runner covers them all (src/openai-runner.js). Model lists come from each
// provider's own /models endpoint when you connect; `prefer` picks the default from it.

export const PROVIDERS = {
  gemini: {
    label: "Google Gemini", kind: "gemini", short: "Gemini",
    keyHint: "AIza…", keyUrl: "https://aistudio.google.com/apikey",
    note: "Free tier with an AI Studio key.",
  },
  openai: {
    label: "OpenAI", kind: "openai", short: "OpenAI", base: "https://api.openai.com/v1",
    keyHint: "sk-…", keyRe: /^sk-/, keyUrl: "https://platform.openai.com/api-keys",
    prefer: [/^gpt-5(\.\d+)?$/, /^gpt-5/, /^gpt-4\.1$/, /^gpt-4o$/],
    note: "GPT models, billed to the key.",
  },
  openrouter: {
    label: "OpenRouter", kind: "openai", short: "OpenRouter", base: "https://openrouter.ai/api/v1",
    keyHint: "sk-or-…", keyRe: /^sk-or-/, keyUrl: "https://openrouter.ai/keys",
    prefer: [/^anthropic\/claude-sonnet/, /^openai\/gpt-5/, /^google\/gemini-.*pro/, /^anthropic\//],
    // Hundreds of models: the picker lists the well-known families that can call tools.
    families: /^(anthropic|openai|google|x-ai|deepseek|meta-llama|mistralai|qwen|moonshotai|z-ai)\//,
    headers: { "HTTP-Referer": "https://github.com/ivanluckz/Ghost-Prime-browser", "X-Title": "Ghost-Prime Browser" },
    extraBody: { usage: { include: true } }, // so each answer says what it cost
    note: "One key for models from many labs.",
  },
  groq: {
    label: "Groq", kind: "openai", short: "Groq", base: "https://api.groq.com/openai/v1",
    keyHint: "gsk_…", keyRe: /^gsk_/, keyUrl: "https://console.groq.com/keys",
    prefer: [/llama-4-maverick/, /gpt-oss-120b/, /llama-4/, /llama-3\.3-70b/],
    note: "Very fast open models, generous free tier.",
  },
  mistral: {
    label: "Mistral", kind: "openai", short: "Mistral", base: "https://api.mistral.ai/v1",
    keyHint: "Mistral API key", keyUrl: "https://console.mistral.ai/api-keys",
    prefer: [/^mistral-large-latest$/, /^mistral-medium-latest$/, /^mistral-large/, /^mistral-small-latest$/],
    note: "European models.",
  },
  xai: {
    label: "xAI Grok", kind: "openai", short: "Grok", base: "https://api.x.ai/v1",
    keyHint: "xai-…", keyRe: /^xai-/, keyUrl: "https://console.x.ai",
    prefer: [/^grok-4(\.\d+)?$/, /^grok-4/, /^grok/],
    note: "Grok models, billed to the key.",
  },
  deepseek: {
    label: "DeepSeek", kind: "openai", short: "DeepSeek", base: "https://api.deepseek.com/v1",
    keyHint: "sk-…", keyRe: /^sk-/, keyUrl: "https://platform.deepseek.com/api_keys",
    prefer: [/^deepseek-chat$/], vision: false,
    note: "Low-cost models. No screenshots, so it works from page text.",
  },
  ollama: {
    label: "Local (Ollama)", kind: "openai", short: "Ollama", base: "http://127.0.0.1:11434/v1",
    noKey: true, editBase: true, keyUrl: "https://ollama.com/download",
    prefer: [/qwen3/, /qwen2\.5/, /llama3\.\d/, /mistral-nemo/, /mistral/],
    note: "Free and private: models run on this computer (Ollama, or LM Studio / llama.cpp at their address). Pick one that supports tools, like qwen2.5 or llama3.1.",
  },
  custom: {
    label: "Custom (OpenAI-compatible)", kind: "openai", short: "Custom",
    keyHint: "API key (optional)", optionalKey: true, editBase: true, needsBase: true,
    note: "Any server with an OpenAI-style /chat/completions: LM Studio, vLLM, Together, Azure…",
  },
};

export const PROVIDER_IDS = Object.keys(PROVIDERS);
export const isProvider = (id) => Object.hasOwn(PROVIDERS, id);

// Things on /models that can't drive a browser: embeddings, speech, images, moderation…
const NOT_CHAT = /embed|whisper|tts|dall-e|moderation|audio|realtime|transcri|image|search-preview|davinci|babbage|guard|ocr|rerank|computer-use|sora/i;

/** The chat models worth listing, from a /models answer (OpenAI shape: { data: [{ id, … }] }). */
export function chatModels(id, json) {
  const p = PROVIDERS[id];
  // ":batch" variants (OpenRouter) only take batch jobs, not live chat.
  let list = (json?.data ?? json?.models ?? []).filter((m) => m && typeof m.id === "string" && !NOT_CHAT.test(m.id) && !/:batch$/.test(m.id));
  if (p?.families) {
    list = list.filter((m) => p.families.test(m.id) && (!m.supported_parameters || m.supported_parameters.includes("tools")));
  }
  return [...new Set(list.map((m) => m.id))].sort().slice(0, 300);
}

/** The output limit, for a chat completions body: OpenAI's own API refuses max_tokens on its reasoning models (gpt-5, o-series). */
export const maxTokens = (base, n) => (/\/\/api\.openai\.com\//.test(base ?? "") ? { max_completion_tokens: n } : { max_tokens: n });

// The small jobs (src/llm*.js) call providers with fetch, which waits forever by default: a slow
// or stuck provider left "Planning…" and the like spinning with no way out. Every such request
// gets a deadline on top of the caller's own signal.
// GP_SMALL_JOB_MS shortens every such deadline for the tests (test/providers.js).
export const SMALL_JOB_MS = 90_000;
export function deadline(signal, ms = SMALL_JOB_MS) {
  ms = Number(process.env.GP_SMALL_JOB_MS) || ms;
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
}
/** The error for a request that ran past its deadline: rethrown as is when the caller stopped it. */
export function slowOr(err, signal, label) {
  if (signal?.aborted || err?.name !== "TimeoutError") return err;
  const e = new Error(`${label ?? "The AI"} didn't answer in time. Try again, or pick a faster model.`);
  e.timedOut = true; // not worth asking again without the image: that would just double the wait
  return e;
}

// Ghost Render's "auto" visual model (electron/main.js llmStream): a visual is 80–400 tokens of GRS,
// so the first line arrives sooner on a fast model than on a big one. In order of preference.
const FAST = {
  gemini: [/^gemini-[\d.]+-flash(-preview)?(-[\d-]+)?$/, /^gemini-flash-latest$/, /^gemini-[\d.]+-flash-lite(-preview)?(-[\d-]+)?$/, /^gemini-flash-lite-latest$/],
  openrouter: [/^google\/gemini-[\d.]+-flash(-preview)?$/, /^anthropic\/claude-haiku/, /^google\/gemini-[\d.]+-flash-lite(-preview)?$/, /^openai\/gpt-[\d.]+-mini$/],
};
const fastRank = (m) => Number(m.match(/(\d+(?:\.\d+)?)/)?.[1] ?? 0) * 10 + (/preview|exp/.test(m) ? 0 : 1); // newest, stable before preview
/** The model for visuals: the current one when it's already fast, else the newest fast one on the list, else the current one. */
export function fastModel(id, models, current) {
  const res = FAST[id];
  if (!res || (current && res.some((re) => re.test(current)))) return current;
  for (const re of res) {
    const hit = (models ?? []).filter((m) => re.test(m)).sort((a, b) => fastRank(a) - fastRank(b)).at(-1);
    if (hit) return hit;
  }
  return current;
}

/** The model to start on: the newest match of the provider's first preference that matches, else the first listed. */
export function preferredModel(id, models) {
  for (const re of PROVIDERS[id]?.prefer ?? []) {
    // Lists are sorted by name, so the first match was the oldest (claude-sonnet-4.5 before 5.5).
    const hit = models.filter((m) => re.test(m)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
    if (hit) return hit;
  }
  return models[0] ?? null;
}
