import { z } from "zod";
import { systemPrompt } from "./runner.js";
import { chatPost, filterText, isAzure } from "./providers.js";
import { sendPatiently } from "./wait-steps.js";

// Ghost-Prime's agent on any provider that speaks the OpenAI Chat Completions API with tool
// calls: OpenAI, OpenRouter, Groq, Mistral, xAI, DeepSeek, Azure, custom servers… (src/providers.js).
// Like the Gemini runner it calls the browser tools' handlers directly and reports progress
// through the same onEvent shapes as runAgent, so the sidebar can't tell the difference.
// The conversation lives in `history` (OpenAI messages, without the system message), which
// the caller keeps between requests.

const RETRY_WAITS = [2000, 5000, 10000];
const RETRY = new Set([429, 500, 502, 503, 504]);
const REQUEST_MS = 180_000;
const KEEP_IMAGES = 2; // screenshots kept in the history sent back; older ones become a note

export function openaiTools(tools) {
  return tools.map((t) => {
    const { $schema: _drop, ...parameters } = z.toJSONSchema(z.object(t.inputSchema ?? {}));
    return { type: "function", function: { name: t.name, description: t.description, parameters } };
  });
}

function friendly(label, status, message) {
  if (status === 401 || status === 403) return `${label} rejected Ghost-Prime's key. Update it under Memory & account (app menu).`;
  if (status === 402) return `${label} says the account is out of credit.`;
  if (status === 429) return `${label}'s rate limit was reached. Wait a minute, or pick another model.`;
  if (status === 404) return `${label} doesn't know that model${message ? ` (${message})` : ""}. Pick another one in the model picker.`;
  if (RETRY.has(status)) return `${label} is busy right now. Try again in a minute.`;
  return `${label} error ${status}${message ? `: ${message}` : ""}`;
}

// Models without vision answer a request with images with a 400 that says so.
const NO_VISION = /image|vision|multimodal|content.*(type|part)|unsupported.*content|image_url/i;

/** Azure can ask for a pause of up to a minute: shown as the step the sidebar already has for waiting. */
const showWait = (onEvent, signal) => (ms, why) => {
  const id = `wait_${Date.now()}`;
  onEvent({ type: "tool_start", id, name: "wait", input: { text: `Azure${/limit/.test(why) ? "'s limit per minute" : ", which is busy"} (${Math.ceil(ms / 1000)} s)` } });
  setTimeout(() => { if (!signal.aborted) onEvent({ type: "tool_end", id }); }, ms);
};

async function complete(p, body, { signal, onEvent, onBack }) {
  const { label, base } = p;
  const ask = async (sig) => {
    // Azure is asked again inside chatPost while it's busy, so there the waits count too.
    const r = await chatPost(p, body, { signal: AbortSignal.any([sig, AbortSignal.timeout(isAzure(p) ? 2 * REQUEST_MS : REQUEST_MS)]), onWait: showWait(onEvent, signal) });
    return [r, await r.json().catch((err) => { if (err instanceof SyntaxError) return {}; throw err; })];
  };
  for (let i = 0; ; i++) {
    let r, j;
    try {
      [r, j] = await sendPatiently(ask, { base, signal, onEvent, onBack });
    } catch (err) {
      if (signal.aborted || err.kind === "offline") throw err;
      if (err.kind) { // from Azure: final, and already in plain words
        err.noVision = err.status === 400 && err.kind !== "filter" && NO_VISION.test(err.said ?? "");
        throw err;
      }
      throw new Error(err.name === "TimeoutError" ? `${label} didn't answer in time. Try again, or pick a faster model.` : `Couldn't reach ${label}. Are you online${/127\.0\.0\.1|localhost/.test(base) ? ", and is it running" : ""}?`);
    }
    if (r.ok) return j;
    const message = typeof j?.error === "string" ? j.error : j?.error?.message ?? j?.message;
    if (r.status === 400 && NO_VISION.test(message ?? "")) { const e = new Error(message); e.noVision = true; throw e; }
    if (RETRY.has(r.status) && i < RETRY_WAITS.length) {
      await new Promise((res) => setTimeout(res, RETRY_WAITS[i]));
      if (signal.aborted) throw new DOMException("stopped", "AbortError");
      continue;
    }
    throw new Error(friendly(label, r.status, message));
  }
}

// Old screenshots are the bulk of a long run: keep the last few, replace the rest with a note.
function trimImages(history, keep) {
  let seen = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const c = history[i].content;
    if (!Array.isArray(c)) continue;
    for (let j = c.length - 1; j >= 0; j--) {
      if (c[j].type !== "image_url") continue;
      if (++seen > keep) c[j] = { type: "text", text: "(an earlier screenshot, no longer shown)" };
    }
  }
}

const textOf = (content) => (Array.isArray(content) ? content.filter((c) => c.type === "text").map((c) => c.text).join("") : content ?? "");
// Reasoning models served this way often inline their thinking: show only the answer.
const visible = (s) => s.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trim();
const noAnswer = (label, why) => (why === "content_filter" ? filterText(label) : `${label} didn't answer (${why ?? "empty reply"}).`);

/**
 * Runs one request to completion. history: OpenAI messages, kept by the caller.
 * tools: the browser tools ({ name, description, inputSchema, handler }) from createBrowserServer.
 * vision: false sends screenshots' text only (the model can't see images).
 * id: which provider it is (src/providers.js): some have rules of their own.
 */
export async function runOpenAI({
  prompt, history, tools, id, key, base, model, label = "The provider", headers = {}, vision = true, extraBody = {},
  onEvent = () => {}, abortController = new AbortController(), memory, maxTurns = 80,
}) {
  const signal = abortController.signal;
  const byName = new Map(tools.map((t) => [t.name, t]));
  const system = systemPrompt(memory)
    .replace(/the mcp__browser__\* tools/g, "your browser tools");
  const toolDefs = openaiTools(tools);
  const started = Date.now();
  let seeImages = vision;
  let input = 0, output = 0, cost = null;
  const from = history.length;
  history.push({ role: "user", content: prompt });
  let turn = 0;
  try {
    for (; turn < maxTurns; turn++) {
      if (signal.aborted) throw new DOMException("stopped", "AbortError");
      trimImages(history, seeImages ? KEEP_IMAGES : 0);
      const body = { model, messages: [{ role: "system", content: system }, ...history], tools: toolDefs, tool_choice: "auto", ...extraBody };
      // After a wait for the internet. As the user's words: some providers refuse a system message this late.
      const onBack = (note) => { for (const list of [history, body.messages]) list.push({ role: "user", content: note }); };
      let j;
      try {
        j = await complete({ id, label, base, key, headers }, body, { signal, onEvent, onBack });
      } catch (err) {
        // This model can't take images: drop them for the rest of the run and ask again.
        if (!err.noVision || !seeImages) throw err;
        seeImages = false;
        turn--;
        continue;
      }
      input += j.usage?.prompt_tokens ?? 0;
      output += j.usage?.completion_tokens ?? 0;
      if (Number.isFinite(j.usage?.cost)) cost = (cost ?? 0) + j.usage.cost; // OpenRouter reports what it charged
      const msg = j.choices?.[0]?.message, why = j.choices?.[0]?.finish_reason;
      if (!msg) {
        history.push({ role: "assistant", content: "(no answer)" });
        onEvent({ type: "text", text: noAnswer(label, why) });
        break;
      }
      // Some local servers leave out ids, or send the arguments as an object. extra_content holds
      // Gemini's thought signature (its OpenAI-compatible API): it must go back with the call.
      const calls = (msg.tool_calls ?? []).filter((c) => c?.function?.name).map((c, i) => ({
        id: c.id || `call_${turn}_${i}`, type: "function",
        function: { name: c.function.name, arguments: typeof c.function.arguments === "string" ? c.function.arguments : JSON.stringify(c.function.arguments ?? {}) },
        ...(c.extra_content ? { extra_content: c.extra_content } : {}),
      }));
      const said = visible(textOf(msg.content));
      // Only the fields every provider accepts back (DeepSeek refuses its own reasoning_content),
      // plus OpenRouter's reasoning_details, which Gemini and others need back after a tool call.
      history.push({ role: "assistant", content: textOf(msg.content) || (calls.length ? null : "(no answer)"), ...(calls.length ? { tool_calls: calls } : {}),
        ...(Array.isArray(msg.reasoning_details) && msg.reasoning_details.length ? { reasoning_details: msg.reasoning_details } : {}) });
      if (said) onEvent({ type: "text", text: said });
      // An empty answer (cut off, filtered…) would otherwise show nothing at all, and one the filter stopped halfway would look finished.
      if (!calls.length && (!said || why === "content_filter")) onEvent({ type: "text", text: noAnswer(label, why) });
      if (!calls.length) break;

      const images = [];
      for (const call of calls) {
        // Stopped (the next turn ends the run): every call still needs its answer, or this chat's next message is refused.
        if (signal.aborted) { history.push({ role: "tool", tool_call_id: call.id, content: "(stopped by the user)" }); continue; }
        let args = {};
        let bad = null;
        try { args = call.function.arguments ? JSON.parse(call.function.arguments) : {}; } catch { bad = "The arguments weren't valid JSON. Try again."; }
        onEvent({ type: "tool_start", id: call.id, name: call.function.name, input: args });
        const t = byName.get(call.function.name);
        let result;
        try {
          result = bad ? { content: [{ type: "text", text: bad }], isError: true }
            : t ? await t.handler(args ?? {}, {}) : { content: [{ type: "text", text: `Unknown tool ${call.function.name}` }], isError: true };
        } catch (err) {
          result = { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
        }
        let text = (result.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n") || "(done)";
        for (const c of result.content ?? []) {
          if (c.type !== "image") continue;
          if (seeImages) images.push({ type: "image_url", image_url: { url: `data:${c.mimeType || "image/png"};base64,${c.data}` } });
          else text += "\n(A screenshot was taken, but this model can't see images: use snapshot and get_text instead.)";
        }
        history.push({ role: "tool", tool_call_id: call.id, content: result.isError ? `Error: ${text}` : text });
        onEvent({ type: "tool_end", id: call.id, isError: !!result.isError });
      }
      // Tool messages can only carry text, so screenshots follow as a user message.
      if (images.length) history.push({ role: "user", content: [{ type: "text", text: "The screenshot you just took:" }, ...images] });
    }
    onEvent({ type: "result", subtype: turn >= maxTurns ? "error_max_turns" : "success", turns: turn + 1, durationMs: Date.now() - started, input, output, cost });
  } catch (err) {
    if (err.kind === "filter") history.length = from; // what was blocked would get every later message of this chat blocked too
    if (!signal.aborted) throw err;
    onEvent({ type: "result", subtype: "stopped" });
  }
  return history;
}
