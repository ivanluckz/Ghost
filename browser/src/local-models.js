// Local models: Ollama on this computer, or any OpenAI-compatible server (LM Studio, llama.cpp's
// llama-server, vLLM…). They all run through the "ollama" provider (src/providers.js) and the
// OpenAI-style runner (src/openai-runner.js), since Ollama serves /v1/chat/completions with tools.
// This file finds the server's models (Ollama's /api/tags first, then /v1/models), says which
// ones are good at calling tools, tests a model, and decides which AI each job runs on when the
// privacy options are on (settings.localAi: { small, private }).

export const LOCAL_ID = "ollama"; // the provider id local models run under
export const LOCAL_DEFAULT = "http://127.0.0.1:11434";
export const PULL_HINT = "ollama pull qwen2.5:7b";
export const LOCAL_DOWN = `Ollama isn't running. Get it at ollama.com, then run \`${PULL_HINT}\`.`;
export const LOCAL_EMPTY = `The server is running but has no models yet. In a terminal, run \`${PULL_HINT}\` (or llama3.1:8b), then test again.`;

// Families that are reliable at tool calls, which the agent needs to drive the browser.
const TOOLS_RE = /qwen ?(2\.5|3)|qwq|llama-?3\.[123]|llama-?4|mistral-(nemo|small|large)|mixtral|ministral|devstral|magistral|command-r|hermes-?3|firefunction|granite-?3|gpt-oss|nemotron|phi-?4-mini|smollm2|athene|cogito/i;
// Not chat models: embeddings, rerankers, speech.
const NOT_CHAT = /embed|rerank|bge-|minilm|whisper|tts|clip(?!-)/i;
// The agent's suggestions, best first, with what to type to get them.
export const RECOMMENDED = [
  { id: "qwen2.5:7b", note: "Good all-rounder at tool calls. About 5 GB; fine on 8 GB of memory." },
  { id: "llama3.1:8b", note: "Meta's model, solid at tools. About 5 GB." },
  { id: "mistral-nemo", note: "12B from Mistral, better at long pages. About 7 GB." },
  { id: "qwen2.5:14b", note: "Noticeably better at browsing if you have 16 GB or more. About 9 GB." },
];

/** "http://localhost:11434/v1/" → "http://localhost:11434" (the server's root). */
export function localRoot(base) {
  let s = String(base ?? "").trim() || LOCAL_DEFAULT;
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  return s.replace(/\/+$/, "").replace(/\/(v1|api)$/i, "").replace(/\/+$/, "");
}
/** The OpenAI-compatible address the runner and src/llm.js call. */
export const localV1 = (base) => `${localRoot(base)}/v1`;

/** Billions of parameters from Ollama's details ("7.6B", "494.03M") or the name ("qwen2.5:3b"). */
export function paramsOf(id, size) {
  const m = String(size ?? "").match(/([\d.]+)\s*([BM])/i) ?? String(id).match(/[:\-_](\d+(?:\.\d+)?)([bm])\b/i);
  if (!m) return null;
  return m[2].toUpperCase() === "M" ? Number(m[1]) / 1000 : Number(m[1]);
}

/** What the picker says about a model: good at tools? too small to browse well? */
export function describeModel(id, size) {
  const params = paramsOf(id, size);
  return { id, params, tools: TOOLS_RE.test(id), small: params != null && params < 7 };
}

/** The model to start on: a recommended one, then any tool-capable one that isn't tiny, then the first. */
export function pickLocalModel(models) {
  const ids = models.map((m) => (typeof m === "string" ? m : m.id));
  for (const want of RECOMMENDED.map((r) => r.id.split(":")[0])) {
    const hit = ids.find((id) => id.split(":")[0].replace(/^.*\//, "") === want);
    if (hit) return hit;
  }
  const described = models.map((m) => (typeof m === "string" ? describeModel(m) : m));
  return described.find((m) => m.tools && !m.small)?.id ?? described.find((m) => m.tools)?.id ?? ids[0] ?? null;
}

async function getJson(url, timeout, fetchImpl) {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(timeout) });
  return { ok: r.ok, status: r.status, json: r.ok ? await r.json().catch(() => null) : null };
}

/**
 * The server's chat models: { server: "ollama" | "openai", root, models: [{ id, params, tools, small, gb }] }.
 * Throws LOCAL_DOWN (with .code "down") when nothing answers at that address.
 */
export async function listLocalModels(base, { timeout = 8000, fetch: fetchImpl = fetch } = {}) {
  const root = localRoot(base);
  let tags;
  try {
    tags = await getJson(`${root}/api/tags`, timeout, fetchImpl);
  } catch {
    const e = new Error(/:11434\b/.test(root) ? LOCAL_DOWN : `Nothing answered at ${root}. Is the server running?`);
    e.code = "down";
    throw e;
  }
  if (tags.ok && Array.isArray(tags.json?.models)) {
    const models = tags.json.models.map((m) => ({ ...describeModel(m.name ?? m.model, m.details?.parameter_size), gb: m.size ? Math.round(m.size / 1e8) / 10 : null }))
      .filter((m) => m.id && !NOT_CHAT.test(m.id));
    return { server: "ollama", root, models };
  }
  // LM Studio, llama.cpp, vLLM…: the OpenAI-style list.
  let list;
  try { list = await getJson(`${root}/v1/models`, timeout, fetchImpl); } catch { list = { ok: false, status: 0 }; }
  if (list.ok) {
    const ids = (list.json?.data ?? list.json?.models ?? []).map((m) => m?.id ?? m?.name).filter((id) => typeof id === "string" && !NOT_CHAT.test(id));
    return { server: "openai", root, models: [...new Set(ids)].map((id) => describeModel(id)) };
  }
  // Answers, but lists nothing (some servers have no model list): the model has to be typed.
  return { server: "openai", root, models: [] };
}

/** A tiny completion, to check the model loads and answers. complete: src/llm.js's complete. */
export async function testLocalModel(base, model, { complete, timeout = 120_000 } = {}) {
  const started = Date.now();
  const text = await complete({ prompt: "Reply with just the word OK.", maxTokens: 20, signal: AbortSignal.timeout(timeout),
    provider: { kind: "openai", label: "The local model", base: localV1(base), key: "", model } });
  return { ms: Date.now() - started, text: String(text ?? "").trim().slice(0, 80) };
}

// ---------- Which AI each job runs on ----------
// Private mode: everything (the agent and the small features) runs on the local model, so no
// page content goes to a cloud AI, even when that means nothing runs until it's connected.
// "Small features only": summaries, tab names, suggestions… run locally; the agent keeps the
// cloud AI that's chosen.

export const privateMode = (settings) => !!settings?.localAi?.private;
/** The agent's AI: the local model in private mode, else whatever is chosen (null = no override). */
export const privateAuth = (settings) => (privateMode(settings) ? LOCAL_ID : null);
/** The small features' AI, given the agent's. localReady: the local model is connected. */
export function smallFeaturesAuth(settings, auth, localReady) {
  if (privateMode(settings)) return LOCAL_ID;
  return settings?.localAi?.small && localReady ? LOCAL_ID : auth;
}
