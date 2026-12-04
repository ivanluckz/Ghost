import { query } from "@anthropic-ai/claude-agent-sdk";
import Anthropic from "@anthropic-ai/sdk";
import { maxTokens as tokenLimit, deadline, slowOr } from "./providers.js";

// Streaming one-shot completions, for Ghost Render (electron/showme.js): the text arrives in pieces
// (onText) so each GRS line can be drawn the moment it's complete. The same routes as complete() in
// src/llm.js and completeSee() in src/llm-vision.js — Ghost-Prime's Anthropic key, the Claude login
// through the Agent SDK (partial messages), OpenAI-compatible chat completions (OpenAI, OpenRouter,
// Groq, custom servers: stream: true, SSE) and Gemini (streamGenerateContent, SSE) — with an optional
// screenshot. A model that refuses the image is asked again without it, and remembered.

const FAST_CLAUDE = "claude-haiku-5-5";
export const HAIKU_MODEL = FAST_CLAUDE; // the cheapest and quickest; also the fall-back when the visual model fails
// Show me's default on Claude (electron/agent-run.js visualClaude): Opus 5.5 at low effort, normal speed — good
// visuals, quick. Fast mode stays opt-in: on a Claude subscription it draws on paid usage credits.
export const VISUAL_MODEL = "claude-opus-5-5";
// The opt-in "Best": Opus with Claude's fast mode (up to 2.5x the output speed, at 2x Opus prices). The only current
// models with fast mode are Opus 5.5 and Fable 5.2; Haiku has none (it's already the quickest).
export const FAST_MODE_MODEL = "claude-opus-5-5";
export const TOP_MODEL = "claude-fable-5-2"; // the most capable; fast mode too (Show me's "Fable 5.2" choice, hard agent tasks)
/**
 * How much a Claude model thinks before drawing: as little as it accepts, so the first element comes sooner.
 * Haiku: thinking off. Opus 5.5, Sonnet 5.5 and Fable refuse "off" (a 400), so they get low effort instead.
 * Older models that don't think unless asked get nothing. → { thinking?, effort? }
 */
export function claudeQuick(model) {
  const m = String(model ?? FAST_CLAUDE);
  if (/haiku/.test(m)) return { thinking: { type: "disabled" } };
  if (/fable|mythos|opus-5|sonnet-5|opus-4-[678]/.test(m)) return { effort: "low" };
  return {};
}
const blind = new Set();
const STREAM_MS = 150_000; // a whole streamed answer (Ghost Render's lines), longer than a one-shot

// Thinking. Gemini 2.5+/3.x, OpenAI's gpt-5 and o-series (and the same models on OpenRouter) think
// before answering by default, and the thinking counts against the output limit: the first GRS line
// came seconds late and long scenes were cut off. A visual needs little thought, so streamSee asks for
// the least each model accepts (thinking: "minimal", the default · "low" · "model" = send nothing),
// adds headroom to the output limit for whatever thinking remains, and when a model rejects the
// setting (400) steps down a ladder — minimal → low → nothing — remembering what worked per model.
const HEADROOM = { minimal: 1024, low: 4096, model: 8192 };
const thinkStep = new Map(); // `${base}|${model}` → the ladder rung that worked (or the next to try)

/** The Gemini thinkingConfig ladder for a model: [config, …, null]. Gemini 2.5 takes thinkingBudget; 3.x+ takes thinkingLevel. */
export function geminiThinking(model, level = "minimal") {
  const m = String(model ?? "").toLowerCase().replace(/^models\//, "");
  if (level === "model" || /gemma|-image|-tts|embedding|-live|native-audio/.test(m) || !/gemini/.test(m)) return [null];
  const pro = /pro/.test(m), ver = Number(m.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? NaN);
  if (ver < 2.5) return [null]; // 2.0 and older don't think, and refuse a thinkingConfig
  if (ver < 3) { // 2.5: a token budget (Pro can't turn it off: 128 is its minimum; Flash and Flash-Lite take 0)
    const b = level === "low" ? 512 : pro ? 128 : 0;
    return [{ thinkingBudget: b }, null];
  }
  // 3.x and the "-latest" aliases: a level. Not every model takes "minimal" (Pro and some Flash take low and up).
  return [...(level === "minimal" && !pro ? [{ thinkingLevel: "minimal" }] : []), { thinkingLevel: "low" }, null];
}
/** The reasoning-effort ladder for an OpenAI-compatible provider: [body fields, …, null]. Only where the API takes it. */
export function openaiReasoning(base, model, level = "minimal", id = null) {
  const b = String(base ?? ""), m = String(model ?? "").toLowerCase();
  if (level === "model") return [null];
  if (id === "openrouter" || /\/\/openrouter\.ai\//.test(b)) {
    // Only the families that think by default (Claude doesn't: an effort would turn its thinking ON).
    if (!/^(google\/gemini-(2\.5|[3-9])|openai\/(gpt-5|o\d)|openai\/gpt-oss)/.test(m) || /image|-chat\b/.test(m)) return [null];
    return [{ reasoning: { effort: "low", exclude: true } }, null];
  }
  if (id === "openai" || /\/\/api\.openai\.com\//.test(b)) {
    if (!/^(gpt-5|o\d)/.test(m) || /-chat\b|search|audio|realtime/.test(m)) return [null];
    // "minimal" exists on gpt-5 (and -mini/-nano); later gpt-5.x and o-series start at "low".
    const minimal = level === "minimal" && /^gpt-5(-mini|-nano)?(-\d{4}-\d\d-\d\d)?$/.test(m);
    return [...(minimal ? [{ reasoning_effort: "minimal" }] : []), { reasoning_effort: "low" }, null];
  }
  return [null]; // Groq, Mistral, custom servers… : never sent
}
const thinkingRejected = (status, msg) => status === 400 && /think|reason|effort|budget/i.test(msg ?? "");
/** Runs send(rung) down a ladder: a 400 about thinking moves to the next rung (and is remembered). */
async function ladder(key, rungs, send) {
  for (let i = Math.min(thinkStep.get(key) ?? 0, rungs.length - 1); ; i++) {
    try { const r = await send(rungs[i]); thinkStep.set(key, i); return r; } catch (err) {
      if (!(i < rungs.length - 1 && thinkingRejected(err.status, err.message))) throw err;
      console.warn(`[llm-stream] thinking setting refused (${JSON.stringify(rungs[i])}): ${err.message}`);
      thinkStep.set(key, i + 1);
    }
  }
}
const httpError = (msg, status) => Object.assign(new Error(msg), { status });

/**
 * streamSee({ system, prompt, blindPrompt, image, auth, env, apiKey, provider, model, maxTokens, thinking, signal, onText(delta, all) })
 * → { text, saw, firstTokenMs, ms, usage: { input, output, thinking } | null }
 */
export async function streamSee(opts) {
  const t0 = Date.now();
  let first = null, all = "";
  opts = { ...opts, meta: {} }; // the paths fill meta.usage
  const think = thinkFilter();
  const onText = (d) => {
    const out = think(d);
    if (!out) return;
    if (first == null) first = Date.now() - t0;
    all += out;
    try { opts.onText?.(out, all); } catch (err) { console.warn("[llm-stream] onText:", err?.message ?? err); }
  };
  // Claude: when the model fails before writing anything, the same request again — fast mode → normal speed
  // (on the Agent SDK too: the API-key route already does it inside one call) → the fall-back model (Haiku).
  const tries = [{}];
  if (!opts.provider) {
    if (opts.fast && opts.auth !== "key") tries.push({ fast: false });
    if (opts.fallback && opts.fallback !== (opts.model ?? FAST_CLAUDE)) tries.push({ model: opts.fallback, fast: false });
  }
  for (let i = 0; ; i++) {
    const o = { ...opts, ...tries[i], ...(i > 0 && { warm: null }) };
    try { return await once(o); } catch (err) {
      if (i >= tries.length - 1 || opts.signal?.aborted || all || err.timedOut) throw err;
      console.warn(`[llm-stream] ${o.model ?? FAST_CLAUDE}${o.fast ? " (fast mode)" : ""} failed, trying ${tries[i + 1].model ?? o.model ?? FAST_CLAUDE}${tries[i + 1].fast === false && !tries[i + 1].model ? " at normal speed" : ""}:`, err?.message ?? err);
      if (i === 0) o.warm?.dispose?.();
    }
  }
  async function once(o) {
    const key = o.provider ? `${o.provider.kind}:${o.provider.base}:${o.provider.model}` : `claude:${o.auth}:${o.model ?? ""}`;
    const withImage = !!o.image?.data && !blind.has(key);
    try {
      await route({ ...o, image: withImage ? o.image : null, prompt: withImage || !o.blindPrompt ? o.prompt : o.blindPrompt }, onText);
      return { text: all, saw: withImage, firstTokenMs: first, ms: Date.now() - t0, usage: o.meta.usage ?? null, model: o.provider?.model ?? o.model ?? FAST_CLAUDE, fast: !!o.fast && !o.meta.slowed };
    } catch (err) {
      if (!withImage || o.signal?.aborted || all || err.timedOut) throw err;
      console.warn("[llm-stream] no image this time:", err?.message ?? err);
      blind.add(key);
      await route({ ...o, image: null, prompt: o.blindPrompt ?? o.prompt }, onText);
      return { text: all, saw: false, firstTokenMs: first, ms: Date.now() - t0, usage: o.meta.usage ?? null, model: o.provider?.model ?? o.model ?? FAST_CLAUDE, fast: !!o.fast && !o.meta.slowed };
    }
  }
}

// <think>…</think> from reasoning models never reaches the parser.
export function thinkFilter() {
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

async function openai({ provider: p, signal: stop, ...o }, onText) {
  const signal = deadline(stop, STREAM_MS);
  try { await openaiStream({ ...o, provider: p, signal }, onText); } catch (err) { throw slowOr(err, stop, p.label); }
}
function openaiStream(o, onText) {
  const rungs = openaiReasoning(o.provider.base, o.provider.model, o.thinking, o.provider.id);
  return ladder(`${o.provider.base}|${o.provider.model}`, rungs, (r) => openaiOnce({ ...o, reasoning: r, thinker: rungs.length > 1 }, onText));
}
async function openaiOnce({ system, prompt, image, provider: p, maxTokens = 2000, signal, reasoning, thinker, meta }, onText) {
  const content = image ? [{ type: "image_url", image_url: { url: `data:${image.type || "image/jpeg"};base64,${image.data}` } }, { type: "text", text: prompt }] : prompt;
  // A thinking model's reasoning counts against the limit: headroom so it can't starve the scene.
  const limit = maxTokens + (thinker ? HEADROOM[reasoning ? "low" : "model"] : 0);
  const usage = p.id === "openai" || p.id === "openrouter" || /\/\/(api\.openai\.com|openrouter\.ai)\//.test(p.base) ?{ stream_options: { include_usage: true } } : {};
  const r = await fetch(`${p.base.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST", signal,
    headers: { "content-type": "application/json", ...(p.key ? { authorization: `Bearer ${p.key}` } : {}), ...(p.headers ?? {}) },
    body: JSON.stringify({ model: p.model, ...tokenLimit(p.base, limit), ...(reasoning ?? {}), ...usage, stream: true, messages: [...(system ? [{ role: "system", content: system }] : []), { role: "user", content }] }),
  }).catch((err) => {
    if (signal?.aborted || err.name === "TimeoutError") throw err;
    throw new Error(/\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(p.base) ? `${p.label ?? "The server"} isn't answering at ${p.base}. Is it running?` :`Couldn't reach ${p.label ?? "the provider"}. Are you online?`);
  });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw httpError((typeof j?.error === "string" ? j.error : j?.error?.message) ?? `${p.label ?? "The provider"} error ${r.status}`, r.status); }
  const count = (u) => { if (u) meta.usage = { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0, thinking: u.completion_tokens_details?.reasoning_tokens ?? 0 }; };
  // Some servers ignore stream: true and answer in one JSON body.
  if (!/event-stream/.test(r.headers.get("content-type") ?? "")) { const j = await r.json().catch(() => ({})); count(j.usage); onText(j.choices?.[0]?.message?.content ?? ""); return; }
  for await (const data of sse(r, signal)) {
    if (data === "[DONE]") break;
    try { const j = JSON.parse(data); const d = j.choices?.[0]?.delta?.content; if (d) onText(d); count(j.usage); if (j.error) throw new Error(j.error.message ?? String(j.error)); } catch (err) { if (!(err instanceof SyntaxError)) throw err; }
  }
}

async function gemini({ provider: p, signal: stop, ...o }, onText) {
  const signal = deadline(stop, STREAM_MS);
  try { await geminiStream({ ...o, provider: p, signal }, onText); } catch (err) { throw slowOr(err, stop, p.label ?? "Gemini"); }
}
function geminiStream(o, onText) {
  const rungs = geminiThinking(o.provider.model, o.thinking);
  return ladder(`${o.provider.base}|${o.provider.model}`, rungs, (t) => geminiOnce({ ...o, think: t, thinker: rungs.length > 1 }, onText));
}
async function geminiOnce({ system, prompt, image, provider: p, maxTokens = 2000, signal, think, thinker, meta }, onText) {
  const base = (p.base || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
  const parts = [...(image ? [{ inline_data: { mime_type: image.type || "image/jpeg", data: image.data } }] : []), { text: prompt }];
  // maxOutputTokens includes the thoughts: headroom for them, so a scene is never cut off by thinking.
  const room = !thinker ? 0 : think?.thinkingBudget != null ? think.thinkingBudget : HEADROOM[think?.thinkingLevel ?? "model"] ?? HEADROOM.low;
  const generationConfig = { maxOutputTokens: maxTokens + room, ...(think ? { thinkingConfig: think } : {}) };
  const r = await fetch(`${base}/v1beta/models/${encodeURIComponent(p.model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(p.key)}`, {
    method: "POST", signal, headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents: [{ role: "user", parts }], generationConfig }),
  });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw httpError(j?.error?.message ?? `Gemini error ${r.status}`, r.status); }
  for await (const data of sse(r, signal)) {
    try {
      const j = JSON.parse(data);
      for (const x of j.candidates?.[0]?.content?.parts ?? []) if (x.text && !x.thought) onText(x.text);
      const u = j.usageMetadata;
      if (u) meta.usage = { input: u.promptTokenCount ?? 0, output: u.candidatesTokenCount ?? 0, thinking: u.thoughtsTokenCount ?? 0 };
    } catch {}
  }
}

async function anthropicKey({ system, prompt, image, apiKey, model, fast = false, maxTokens = 2000, signal, meta }, onText) {
  const client = new Anthropic({ apiKey });
  const content = image ? [{ type: "image", source: { type: "base64", media_type: image.type || "image/jpeg", data: image.data } }, { type: "text", text: prompt }] : prompt;
  const m = model ?? FAST_CLAUDE, q = claudeQuick(m);
  const body = { model: m, max_tokens: maxTokens, system, stream: true, messages: [{ role: "user", content }],
    ...(q.thinking && { thinking: q.thinking }), ...(q.effort && { output_config: { effort: q.effort } }) };
  let stream;
  try { stream = await client.messages.create({ ...body, ...(fast && { speed: "fast" }) }, { signal, ...(fast && { maxRetries: 0 }) }); } // fast: no waiting on its limit, straight to normal speed
  catch (err) {
    // Fast mode has its own rate limit (429) and isn't on every model or account: the same request at normal speed.
    if (!fast || !(err instanceof Anthropic.RateLimitError || err instanceof Anthropic.BadRequestError)) throw err;
    console.warn("[llm-stream] fast mode refused, normal speed:", err.message);
    if (meta) meta.slowed = true;
    stream = await client.messages.create(body, { signal });
  }
  for await (const ev of stream) if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") onText(ev.delta.text);
}

/**
 * Starts the Claude login's Agent SDK process ahead of the question (it takes several seconds to boot),
 * waiting for its one message: Show me calls this when Alt+S opens, and the question that follows skips
 * the start-up. → a handle for streamSee({ warm }), or null. Unused handles close themselves after 90 s.
 */
export function prewarm({ system, env, model, fast = false } = {}) {
  let give;
  const msg = new Promise((r) => { give = r; });
  const abortController = new AbortController();
  async function* input() { const m = await msg; if (m) yield m; }
  const q = query({ prompt: input(), options: sdkOptions({ system, model, env, abortController, fast }) });
  q.next().catch(() => {}); // start the process now (the first message waits for the question)
  const h = { system, model: model ?? FAST_CLAUDE, fast, used: false, q, abortController, give,
    dispose() { if (!h.used) { h.used = true; give(null); } try { abortController.abort(); } catch {} clearTimeout(h.timer) } };
  h.timer = setTimeout(() => h.dispose(), 90_000);
  return h;
}
const sdkOptions = ({ system, model, env, abortController, fast = false }) => ({ model: model ?? FAST_CLAUDE, systemPrompt: system, tools: [], allowedTools: [], maxTurns: 1, settingSources: [], includePartialMessages: true,
  ...claudeQuick(model ?? FAST_CLAUDE), // a visual needs little thought: the first token comes sooner
  ...(fast && { settings: { fastMode: true } }), // Claude's fast mode (Opus): the Agent SDK's setting for it
  permissionMode: "dontAsk", executable: "node", abortController, ...(env && { env }) });

// The Claude login: the Agent SDK with partial messages, no tools, one turn.
async function agentSdk({ system, prompt, image, env, model, fast = false, signal, warm, meta }, onText) {
  const content = image ? [{ type: "image", source: { type: "base64", media_type: image.type || "image/jpeg", data: image.data } }, { type: "text", text: prompt }] : prompt;
  const message = { type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: "" };
  let q, abortController;
  if (warm && !warm.used && warm.system === system && warm.model === (model ?? FAST_CLAUDE) && !!warm.fast === !!fast) {
    warm.used = true; clearTimeout(warm.timer);
    ({ q, abortController } = warm);
    warm.give(message);
  } else {
    warm?.dispose?.();
    abortController = new AbortController();
    async function* input() { yield message; }
    q = query({ prompt: input(), options: sdkOptions({ system, model, env, abortController, fast }) });
  }
  signal?.addEventListener("abort", () => abortController.abort());
  let streamed = false, whole = "";
  for await (const msg of q) {
    // Newer Agent SDKs fall back from fast mode to normal speed by themselves (a refusal, its rate limit) and say so
    // in fast_mode_state: report the speed actually used.
    if (fast && meta && msg.fast_mode_state && msg.fast_mode_state !== "on") meta.slowed = true;
    if (msg.type === "stream_event" && msg.event?.type === "content_block_delta" && msg.event.delta?.type === "text_delta") { streamed = true; onText(msg.event.delta.text); }
    else if (msg.type === "assistant") {
      if (msg.error) throw new Error(`The AI couldn't answer (${msg.error}).`);
      for (const b of msg.message.content) if (b.type === "text") whole += b.text;
    } else if (msg.type === "result") {
      // A refused request (fast mode not available, no credit, an unknown model) ends in an error result: say so, so streamSee can try again.
      if ((msg.is_error || (msg.subtype && msg.subtype !== "success")) && !streamed && !whole) throw new Error(`The AI couldn't answer (${String(msg.result ?? msg.subtype ?? "error").slice(0, 200)}).`);
      break;
    }
  }
  if (!streamed && !whole) throw new Error("The AI sent nothing back.");
  if (!streamed && whole) onText(whole); // an SDK without partial messages: all at once
}
