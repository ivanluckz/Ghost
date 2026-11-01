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
  let list = (json?.data ?? json?.models ?? []).filter((m) => m && typeof m.id === "string" && !NOT_CHAT.test(m.id));
  if (p?.families) {
    list = list.filter((m) => p.families.test(m.id) && (!m.supported_parameters || m.supported_parameters.includes("tools")));
  }
  return [...new Set(list.map((m) => m.id))].sort().slice(0, 200);
}

/** The model to start on: the first that matches the provider's preferences, else the first listed. */
export function preferredModel(id, models) {
  for (const re of PROVIDERS[id]?.prefer ?? []) {
    const hit = models.find((m) => re.test(m));
    if (hit) return hit;
  }
  return models[0] ?? null;
}
