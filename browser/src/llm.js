import { query } from "@anthropic-ai/claude-agent-sdk";
import Anthropic from "@anthropic-ai/sdk";
import { chatPost, deadline, filterStop, slowOr } from "./providers.js";

// One-shot text completions for the browser's small AI jobs (naming a skill's inputs,
// summing up tabs), outside the agent loop and without browser tools.
// It goes through whichever AI Ghost-Prime is set up with:
//   key:    its own Anthropic API key, straight to the Messages API (fastest)
//   token / login: the Claude login, through the Agent SDK with no tools and one turn
//   a provider: OpenAI-compatible chat completions, or Gemini's generateContent

export const FAST_CLAUDE = "claude-haiku-5-5";

/**
 * How much a Claude model thinks about a small job or a drawing: as little as it accepts. It thinks unless told
 * otherwise, which costs seconds, and what it thinks counts against maxTokens. → { thinking?, effort? }
 * Haiku can leave it out on the API. The Agent SDK lets it think all the same, at medium effort unless told
 * otherwise, so the effort goes along (Haiku 4.5 knows none). Opus 5.5, Sonnet 5.5, Fable and newer refuse
 * "disabled" (a 400), so they get low effort. Older models that don't think unless asked get nothing.
 */
export function claudeQuick(model) {
  const m = String(model ?? FAST_CLAUDE);
  if (/haiku/.test(m)) return { thinking: { type: "disabled" }, ...(!/haiku-4/.test(m) && { effort: "low" }) };
  if (/fable|mythos|opus-5|sonnet-5|opus-4-[678]/.test(m)) return { effort: "low" };
  return {};
}
/** Claude's API refused: the Agent SDK then writes a sentence itself ("You've hit your 5-hour limit · resets 5:42am"). It says more than its code ("rate_limit"). */
export const sdkSaid = (msg) => (msg.message?.content ?? []).map((b) => b.text ?? "").join(" ").trim() || msg.error;
/** The same for the Messages API, where the effort has a place of its own. */
export function quickFields(model) {
  const { effort, ...rest } = claudeQuick(model);
  return { ...rest, ...(effort && { output_config: { effort } }) };
}

/**
 * complete({ system, prompt, auth, env, apiKey, provider, maxTokens, signal }) → text
 * provider: { id, kind: "openai" | "gemini", base, key, model, headers } for other AI providers.
 */
export async function complete({ system = "", prompt, auth, env, apiKey, provider, model, maxTokens = 4000, signal }) {
  if (provider) return provider.kind === "gemini" ? gemini(provider, system, prompt, maxTokens, signal) : openai(provider, system, prompt, maxTokens, signal);
  if (auth === "key" && apiKey) {
    const client = new Anthropic({ apiKey });
    const r = await client.messages.create({ model: model ?? FAST_CLAUDE, ...quickFields(model), max_tokens: maxTokens, system, messages: [{ role: "user", content: prompt }] }, { signal });
    return r.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  }
  const abortController = new AbortController();
  signal?.addEventListener("abort", () => abortController.abort());
  const q = query({
    prompt,
    options: { model: model ?? FAST_CLAUDE, ...claudeQuick(model), systemPrompt: system, tools: [], allowedTools: [], maxTurns: 1, settingSources: [],
      permissionMode: "dontAsk", executable: "node", abortController, ...(env && { env }) },
  });
  let text = "";
  for await (const msg of q) {
    if (msg.type === "assistant" && msg.error) throw new Error(`The AI couldn't answer: ${sdkSaid(msg)}`);
    if (msg.type === "assistant") for (const b of msg.message.content) if (b.type === "text") text += b.text;
  }
  return text;
}

async function openai(p, system, prompt, maxTokens, signal) {
  const r = await chatPost(p, { model: p.model, messages: [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: prompt }] },
    { signal: deadline(signal), limit: maxTokens, quick: true }).catch((err) => {
    if (err.kind) throw err; // Azure's, already in plain words
    if (signal?.aborted || err.name === "TimeoutError") throw slowOr(err, signal, p.label);
    // A custom server on this computer that isn't running is the usual cause.
    throw new Error(/\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(p.base) ? `${p.label ?? "The server"} isn't answering at ${p.base}. Is it running?` : `Couldn't reach ${p.label ?? "the provider"}. Are you online?`);
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((typeof j?.error === "string" ? j.error : j?.error?.message) ?? `${p.label ?? "The provider"} error ${r.status}`);
  const text = (j.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trim();
  if (!text && j.choices?.[0]?.finish_reason === "content_filter") throw filterStop(p.label);
  return text;
}

async function gemini(p, system, prompt, maxTokens, signal) {
  const base = (p.base || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
  const r = await fetch(`${base}/v1beta/models/${encodeURIComponent(p.model)}:generateContent?key=${encodeURIComponent(p.key)}`, {
    method: "POST", signal: deadline(signal), headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: maxTokens } }),
  }).catch((err) => { throw slowOr(err, signal, p.label ?? "Gemini"); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message ?? `Gemini error ${r.status}`);
  return (j.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? "").join("");
}

/** The first JSON value in a reply (models sometimes wrap it in prose or a code fence). */
export function parseJson(text) {
  const s = String(text ?? "");
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fence ? fence[1] : s;
  const start = body.search(/[[{]/);
  if (start < 0) throw new Error("The AI didn't return JSON.");
  for (let end = body.length; end > start; end--) {
    try { return JSON.parse(body.slice(start, end)); } catch {}
  }
  throw new Error("The AI's JSON couldn't be read.");
}
