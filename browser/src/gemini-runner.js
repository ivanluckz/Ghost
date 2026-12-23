import { z } from "zod";
import { systemPrompt } from "./runner.js";
import { sendPatiently } from "./wait-steps.js";

// Ghost-Prime's agent on Google's Gemini instead of Claude, with a free AI Studio key. It
// drives the same browser tools as runAgent (src/tools.js: the handlers are called directly,
// no MCP server needed) and reports progress through the same onEvent shapes, so the sidebar
// can't tell the difference. The conversation lives in `history` (Gemini's own format),
// which the caller keeps between messages; model turns go back unchanged because newer
// Gemini models attach thought signatures that must be returned as they came.

export const GEMINI_DEFAULT_MODEL = "gemini-3.8-flash";
export const GEMINI_MODELS = [
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", note: "Fast, free tier (default)" },
  { id: "gemini-flash-latest", label: "Gemini Flash (latest)", note: "Google's newest Flash" },
  { id: "gemini-pro-latest", label: "Gemini Pro (latest)", note: "Most capable, slower, tighter free limits" },
];

const BASE = () => process.env.GP_GEMINI_BASE || "https://generativelanguage.googleapis.com";
const RETRY_WAITS = [2000, 5000, 10000];
const BUSY = new Set([500, 502, 503, 504]);
const REQUEST_MS = 120_000;
const KEEP_IMAGES = 2; // screenshots kept in the history sent back; older ones become a note

// JSON Schema (from zod) → Gemini's OpenAPI subset: upper-case types, no $schema/additionalProperties.
function geminiSchema(s) {
  if (!s || typeof s !== "object") return { type: "STRING" };
  if (s.anyOf) return geminiSchema(s.anyOf.find((x) => x.type !== "null") ?? s.anyOf[0]);
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type;
  const out = { type: String(type ?? "string").toUpperCase() };
  if (s.description) out.description = s.description;
  if (s.enum) out.enum = s.enum.map(String);
  if (out.type === "OBJECT") {
    out.properties = Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, geminiSchema(v)]));
    if (s.required?.length) out.required = s.required;
  }
  if (out.type === "ARRAY") out.items = geminiSchema(s.items);
  return out;
}

export function geminiTools(tools) {
  return [{
    functionDeclarations: tools.map((t) => {
      const schema = z.toJSONSchema(z.object(t.inputSchema ?? {}));
      const decl = { name: t.name, description: t.description };
      if (Object.keys(schema.properties ?? {}).length) decl.parameters = geminiSchema(schema);
      return decl;
    }),
  }];
}

function friendly(status, message) {
  if (status === 400 && /API key/i.test(message ?? "")) return "Google rejected Ghost-Prime's Gemini key. Update it under Memory & account (app menu).";
  if (status === 401 || status === 403) return "Google rejected Ghost-Prime's Gemini key. Update it under Memory & account (app menu).";
  if (status === 429) return "Gemini's free-tier limit was reached. Wait a minute, or pick another Gemini model.";
  if (status === 404) return "Gemini doesn't know that model. Pick another one in the model picker.";
  if (BUSY.has(status)) return "Gemini is busy right now. Try again in a minute, or pick another Gemini model.";
  return `Gemini error ${status}${message ? `: ${message}` : ""}`;
}

async function generate({ key, model, body, signal, onEvent, onBack }) {
  const ask = async (sig) => {
    const r = await fetch(`${BASE()}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.any([sig, AbortSignal.timeout(REQUEST_MS)]),
    });
    return [r, await r.json().catch((err) => { if (err instanceof SyntaxError) return {}; throw err; })];
  };
  for (let i = 0; ; i++) {
    let r, j;
    try {
      [r, j] = await sendPatiently(ask, { base: BASE(), signal, onEvent, onBack });
    } catch (err) {
      if (signal.aborted || err.kind === "offline") throw err;
      throw new Error(err.name === "TimeoutError" ? "Gemini didn't answer in time. Try again, or pick another Gemini model." : "Couldn't reach Gemini. Are you online?");
    }
    if (r.ok) return j;
    if (BUSY.has(r.status) && i < RETRY_WAITS.length) {
      await new Promise((res) => setTimeout(res, RETRY_WAITS[i]));
      if (signal.aborted) throw new DOMException("stopped", "AbortError");
      continue;
    }
    throw new Error(friendly(r.status, j?.error?.message));
  }
}

// Old screenshots are the bulk of a long run: keep the last few, replace the rest with a note.
function trimImages(history) {
  let seen = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const parts = history[i].parts ?? [];
    for (let j = parts.length - 1; j >= 0; j--) {
      if (!parts[j].inlineData) continue;
      if (++seen > KEEP_IMAGES) parts[j] = { text: "(an earlier screenshot, no longer shown)" };
    }
  }
}

/**
 * Runs one request to completion. history: Gemini contents array, kept by the caller.
 * tools: the browser tools ({ name, description, inputSchema, handler }) from createBrowserServer.
 */
export async function runGemini({
  prompt, history, tools, key, model = GEMINI_DEFAULT_MODEL, onEvent = () => {},
  abortController = new AbortController(), memory, maxTurns = 80,
}) {
  const signal = abortController.signal;
  const byName = new Map(tools.map((t) => [t.name, t]));
  const system = systemPrompt(memory)
    .replace(/the mcp__browser__\* tools/g, "your browser tools");
  const body = { systemInstruction: { parts: [{ text: system }] }, tools: geminiTools(tools) };
  const started = Date.now();
  history.push({ role: "user", parts: [{ text: prompt }] });
  let turn = 0;
  let seq = 0;
  let input = 0, output = 0;
  try {
    for (; turn < maxTurns; turn++) {
      if (signal.aborted) throw new DOMException("stopped", "AbortError");
      trimImages(history);
      // The last entry is always the user's side: the request, or what the tools gave back.
      const onBack = (note) => history.at(-1).parts.push({ text: note });
      const j = await generate({ key, model, body: { ...body, contents: history }, signal, onEvent, onBack });
      input += j.usageMetadata?.promptTokenCount ?? 0;
      output += (j.usageMetadata?.candidatesTokenCount ?? 0) + (j.usageMetadata?.thoughtsTokenCount ?? 0);
      const cand = j.candidates?.[0];
      // A turn with no parts (MALFORMED_FUNCTION_CALL, MAX_TOKENS spent thinking…) shows nothing, and
      // kept in the history it makes every later request fail ("contents.parts must not be empty").
      if (!cand?.content?.parts?.length) {
        const why = j.promptFeedback?.blockReason || cand?.finishReason || "no answer";
        history.push({ role: "model", parts: [{ text: "(no answer)" }] });
        onEvent({ type: "text", text: `Gemini didn't answer (${why}).` });
        break;
      }
      const parts = cand.content.parts ?? [];
      history.push({ role: "model", parts });
      for (const p of parts) if (p.text && !p.thought && p.text.trim()) onEvent({ type: "text", text: p.text });
      const calls = parts.filter((p) => p.functionCall).map((p) => p.functionCall);
      if (!calls.length) break;

      const responses = [];
      const images = [];
      for (const call of calls) {
        if (signal.aborted) throw new DOMException("stopped", "AbortError");
        const id = call.id || `g${++seq}`;
        onEvent({ type: "tool_start", id, name: call.name, input: call.args ?? {} });
        const t = byName.get(call.name);
        let result;
        try {
          result = t ? await t.handler(call.args ?? {}, {}) : { content: [{ type: "text", text: `Unknown tool ${call.name}` }], isError: true };
        } catch (err) {
          result = { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
        }
        const text = (result.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n") || "(done)";
        for (const c of result.content ?? []) if (c.type === "image") images.push({ inlineData: { mimeType: c.mimeType || "image/png", data: c.data } });
        responses.push({ functionResponse: { ...(call.id ? { id: call.id } : {}), name: call.name, response: result.isError ? { error: text } : { result: text } } });
        onEvent({ type: "tool_end", id, isError: !!result.isError });
      }
      history.push({ role: "user", parts: [...responses, ...images] });
    }
    onEvent({ type: "result", subtype: turn >= maxTurns ? "error_max_turns" : "success", turns: turn + 1, durationMs: Date.now() - started, input, output });
  } catch (err) {
    if (!signal.aborted) throw err;
    onEvent({ type: "result", subtype: "stopped" });
  }
  return history;
}
