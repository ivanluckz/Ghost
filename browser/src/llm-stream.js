import { query } from "@anthropic-ai/claude-agent-sdk";
import Anthropic from "@anthropic-ai/sdk";

// Streaming one-shot completions, for Ghost Render (electron/showme.js): the text arrives in pieces
// (onText) so each GRS line can be drawn the moment it's complete. The same routes as complete() in
// src/llm.js and completeSee() in src/llm-vision.js — Ghost-Prime's Anthropic key, the Claude login
// through the Agent SDK (partial messages), OpenAI-compatible chat completions (OpenAI, OpenRouter,
// Ollama, LM Studio: stream: true, SSE) and Gemini (streamGenerateContent, SSE) — with an optional
// screenshot. A model that refuses the image is asked again without it, and remembered.

const FAST_CLAUDE = "claude-haiku-5-5";
const blind = new Set();

/**
 * streamSee({ system, prompt, blindPrompt, image, auth, env, apiKey, provider, model, maxTokens, signal, onText(delta, all) })
 * → { text, saw, firstTokenMs, ms }
 */
export async function streamSee(opts) {
  const t0 = Date.now();
  let first = null, all = "";
  const think = thinkFilter();
  const onText = (d) => {
    const out = think(d);
    if (!out) return;
    if (first == null) first = Date.now() - t0;
    all += out;
    try { opts.onText?.(out, all); } catch (err) { console.warn("[llm-stream] onText:", err?.message ?? err); }
  };
  const key = opts.provider ? `${opts.provider.kind}:${opts.provider.base}:${opts.provider.model}` : `claude:${opts.auth}:${opts.model ?? ""}`;
  const withImage = !!opts.image?.data && !blind.has(key);
  try {
    await route({ ...opts, image: withImage ? opts.image : null, prompt: withImage || !opts.blindPrompt ? opts.prompt : opts.blindPrompt }, onText);
    return { text: all, saw: withImage, firstTokenMs: first, ms: Date.now() - t0 };
  } catch (err) {
    if (!withImage || opts.signal?.aborted || all) throw err;
    console.warn("[llm-stream] no image this time:", err?.message ?? err);
    blind.add(key);
    await route({ ...opts, image: null, prompt: opts.blindPrompt ?? opts.prompt }, onText);
    return { text: all, saw: false, firstTokenMs: first, ms: Date.now() - t0 };
  }
}

// <think>…</think> from reasoning models never reaches the parser.
function thinkFilter() {
  let buf = "", inside = false, started = false;
  return (d) => {
    buf += d;
    let out = "";
    for (;;) {
      if (!started) { const t = buf.trimStart(); if (t.length < 7 && "<think>".startsWith(t)) return out; started = true; if (t.startsWith("<think>")) { inside = true; buf = t.slice(7); } }
      if (inside) { const i = buf.indexOf("</think>"); if (i < 0) { buf = buf.slice(-8); return out; } buf = buf.slice(i + 8); inside = false; continue; }
      out += buf; buf = ""; return out;
    }
  };
}

async function route(o, onText) {
  if (o.provider?.kind === "gemini") return gemini(o, onText);
  if (o.provider) return openai(o, onText);
  if (o.auth === "key" && o.apiKey) return anthropicKey(o, onText);
  return agentSdk(o, onText);
}

async function* sse(res, signal) {
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = "";
  for (;;) {
    if (signal?.aborted) { reader.cancel().catch(() => {}); throw new DOMException("aborted", "AbortError"); }
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
  if (buf.trim().startsWith("data:")) yield buf.trim().slice(5).trim();
}

async function openai({ system, prompt, image, provider: p, maxTokens = 2000, signal }, onText) {
  const content = image ? [{ type: "image_url", image_url: { url: `data:${image.type || "image/jpeg"};base64,${image.data}` } }, { type: "text", text: prompt }] : prompt;
  const r = await fetch(`${p.base.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST", signal,
    headers: { "content-type": "application/json", ...(p.key ? { authorization: `Bearer ${p.key}` } : {}), ...(p.headers ?? {}) },
    body: JSON.stringify({ model: p.model, max_tokens: maxTokens, stream: true, messages: [...(system ? [{ role: "system", content: system }] : []), { role: "user", content }] }),
  }).catch((err) => {
    if (signal?.aborted || err.name === "TimeoutError") throw err;
    throw new Error(/\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(p.base) ? `${p.label ?? "The local model"} isn't answering at ${p.base}. Is it running? (ghost://local-ai)` : `Couldn't reach ${p.label ?? "the provider"}. Are you online?`);
  });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error((typeof j?.error === "string" ? j.error : j?.error?.message) ?? `${p.label ?? "The provider"} error ${r.status}`); }
  // Some servers ignore stream: true and answer in one JSON body.
  if (!/event-stream/.test(r.headers.get("content-type") ?? "")) { const j = await r.json().catch(() => ({})); onText(j.choices?.[0]?.message?.content ?? ""); return; }
  for await (const data of sse(r, signal)) {
    if (data === "[DONE]") break;
    try { const j = JSON.parse(data); const d = j.choices?.[0]?.delta?.content; if (d) onText(d); if (j.error) throw new Error(j.error.message ?? String(j.error)); } catch (err) { if (!(err instanceof SyntaxError)) throw err; }
  }
}

async function gemini({ system, prompt, image, provider: p, maxTokens = 2000, signal }, onText) {
  const base = (p.base || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
  const parts = [...(image ? [{ inline_data: { mime_type: image.type || "image/jpeg", data: image.data } }] : []), { text: prompt }];
  const r = await fetch(`${base}/v1beta/models/${encodeURIComponent(p.model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(p.key)}`, {
    method: "POST", signal, headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents: [{ role: "user", parts }], generationConfig: { maxOutputTokens: maxTokens } }),
  });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j?.error?.message ?? `Gemini error ${r.status}`); }
  for await (const data of sse(r, signal)) {
    try { const j = JSON.parse(data); for (const x of j.candidates?.[0]?.content?.parts ?? []) if (x.text) onText(x.text); } catch {}
  }
}

async function anthropicKey({ system, prompt, image, apiKey, model, maxTokens = 2000, signal }, onText) {
  const client = new Anthropic({ apiKey });
  const content = image ? [{ type: "image", source: { type: "base64", media_type: image.type || "image/jpeg", data: image.data } }, { type: "text", text: prompt }] : prompt;
  const stream = await client.messages.create({ model: model ?? FAST_CLAUDE, max_tokens: maxTokens, system, stream: true, messages: [{ role: "user", content }] }, { signal });
  for await (const ev of stream) if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") onText(ev.delta.text);
}

/**
 * Starts the Claude login's Agent SDK process ahead of the question (it takes several seconds to boot),
 * waiting for its one message: Show me calls this when Alt+S opens, and the question that follows skips
 * the start-up. → a handle for streamSee({ warm }), or null. Unused handles close themselves after 90 s.
 */
export function prewarm({ system, env, model } = {}) {
  let give;
  const msg = new Promise((r) => { give = r; });
  const abortController = new AbortController();
  async function* input() { const m = await msg; if (m) yield m; }
  const q = query({ prompt: input(), options: sdkOptions({ system, model, env, abortController }) });
  q.next().catch(() => {}); // start the process now (the first message waits for the question)
  const h = { system, model: model ?? FAST_CLAUDE, used: false, q, abortController, give,
    dispose() { if (!h.used) { h.used = true; give(null); } try { abortController.abort(); } catch {} clearTimeout(h.timer) } };
  h.timer = setTimeout(() => h.dispose(), 90_000);
  return h;
}
const sdkOptions = ({ system, model, env, abortController }) => ({ model: model ?? FAST_CLAUDE, systemPrompt: system, tools: [], allowedTools: [], maxTurns: 1, settingSources: [], includePartialMessages: true,
  thinking: { type: "disabled" }, // a visual description needs no extended thinking: the first token comes sooner
  permissionMode: "dontAsk", executable: "node", abortController, ...(env && { env }) });

// The Claude login: the Agent SDK with partial messages, no tools, one turn.
async function agentSdk({ system, prompt, image, env, model, signal, warm }, onText) {
  const content = image ? [{ type: "image", source: { type: "base64", media_type: image.type || "image/jpeg", data: image.data } }, { type: "text", text: prompt }] : prompt;
  const message = { type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: "" };
  let q, abortController;
  if (warm && !warm.used && warm.system === system && warm.model === (model ?? FAST_CLAUDE)) {
    warm.used = true; clearTimeout(warm.timer);
    ({ q, abortController } = warm);
    warm.give(message);
  } else {
    warm?.dispose?.();
    abortController = new AbortController();
    async function* input() { yield message; }
    q = query({ prompt: input(), options: sdkOptions({ system, model, env, abortController }) });
  }
  signal?.addEventListener("abort", () => abortController.abort());
  let streamed = false, whole = "";
  for await (const msg of q) {
    if (msg.type === "stream_event" && msg.event?.type === "content_block_delta" && msg.event.delta?.type === "text_delta") { streamed = true; onText(msg.event.delta.text); }
    else if (msg.type === "assistant") {
      if (msg.error) throw new Error(`The AI couldn't answer (${msg.error}).`);
      for (const b of msg.message.content) if (b.type === "text") whole += b.text;
    } else if (msg.type === "result") break;
  }
  if (!streamed && whole) onText(whole); // an SDK without partial messages: all at once
}
