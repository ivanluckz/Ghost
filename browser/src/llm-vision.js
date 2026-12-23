import { query } from "@anthropic-ai/claude-agent-sdk";
import Anthropic from "@anthropic-ai/sdk";
import { chatPost, deadline, filterStop, slowOr } from "./providers.js";
import { claudeQuick, complete, FAST_CLAUDE, quickFields, sdkSaid } from "./llm.js";

// One-shot completions that can also look at an image (a screenshot of the tab, for "Show me":
// electron/showme.js). Same routes as complete() in src/llm.js — Ghost-Prime's own Anthropic key,
// the Claude login through the Agent SDK, or another provider (OpenAI-compatible or Gemini) —
// with the image added in each one's own format. A model that can't take images (many open
// ones) gets the same request without it; that's remembered, so the next call skips the try.

const blind = new Set(); // provider:model pairs that refused an image this session
/** A filter, key, quota or network problem (src/azure.js): the same request without the image wouldn't fare better. */
export const notTheImage = (err) => !["other", "model"].includes(err.kind ?? "other");

/**
 * completeSee({ system, prompt, image: { data: base64, type: "image/jpeg" } | null, auth, env, apiKey, provider, model, maxTokens, signal })
 * → { text, saw } (saw: whether the model was given the image)
 */
export async function completeSee(opts) {
  const { image, blindPrompt, ...rest } = opts;
  if (blindPrompt) rest.prompt = blindPrompt; // the same request, without "a screenshot is attached"
  const key = opts.provider ? `${opts.provider.kind}:${opts.provider.base}:${opts.provider.model}` : `claude:${opts.auth}`;
  if (!image?.data || blind.has(key)) return { text: await complete(rest), saw: false };
  try {
    return { text: await withImage(opts), saw: true };
  } catch (err) {
    if (opts.signal?.aborted || err.timedOut || notTheImage(err)) throw err;
    console.warn("[llm-vision] no image this time:", err?.message ?? err);
    blind.add(key);
    return { text: await complete(rest), saw: false };
  }
}

async function withImage({ system = "", prompt, image, auth, env, apiKey, provider, model, maxTokens = 4000, signal }) {
  const type = image.type || "image/jpeg";
  if (provider?.kind === "gemini") {
    const base = (provider.base || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
    const r = await fetch(`${base}/v1beta/models/${encodeURIComponent(provider.model)}:generateContent?key=${encodeURIComponent(provider.key)}`, {
      method: "POST", signal: deadline(signal), headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents: [{ role: "user", parts: [{ inline_data: { mime_type: type, data: image.data } }, { text: prompt }] }],
        generationConfig: { maxOutputTokens: maxTokens, responseMimeType: "application/json" } }),
    }).catch((err) => { throw slowOr(err, signal, provider.label ?? "Gemini"); });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j?.error?.message ?? `Gemini error ${r.status}`);
    return (j.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? "").join("");
  }
  if (provider) {
    const r = await chatPost(provider, { model: provider.model, messages: [...(system ? [{ role: "system", content: system }] : []),
      { role: "user", content: [{ type: "image_url", image_url: { url: `data:${type};base64,${image.data}` } }, { type: "text", text: prompt }] }] },
    { signal: deadline(signal), limit: maxTokens, quick: true }).catch((err) => { throw slowOr(err, signal, provider.label); });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((typeof j?.error === "string" ? j.error : j?.error?.message) ?? `${provider.label ?? "The provider"} error ${r.status}`);
    const text = (j.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trim();
    if (!text && j.choices?.[0]?.finish_reason === "content_filter") throw filterStop(provider.label);
    return text;
  }
  const content = [{ type: "image", source: { type: "base64", media_type: type, data: image.data } }, { type: "text", text: prompt }];
  if (auth === "key" && apiKey) {
    const client = new Anthropic({ apiKey });
    const r = await client.messages.create({ model: model ?? FAST_CLAUDE, ...quickFields(model), max_tokens: maxTokens, system, messages: [{ role: "user", content }] }, { signal });
    return r.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  }
  // The Claude login: the Agent SDK takes a user message with content blocks as streamed input.
  const abortController = new AbortController();
  signal?.addEventListener("abort", () => abortController.abort());
  async function* input() { yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: "" }; }
  const q = query({
    prompt: input(),
    options: { model: model ?? FAST_CLAUDE, ...claudeQuick(model), systemPrompt: system, tools: [], allowedTools: [], maxTurns: 1, settingSources: [],
      permissionMode: "dontAsk", executable: "node", abortController, ...(env && { env }) },
  });
  let text = "";
  for await (const msg of q) {
    if (msg.type === "assistant" && msg.error) throw new Error(`The AI couldn't answer: ${sdkSaid(msg)}`);
    if (msg.type === "assistant") for (const b of msg.message.content) if (b.type === "text") text += b.text;
    if (msg.type === "result") break;
  }
  if (!text) throw new Error("No answer with the image.");
  return text;
}
