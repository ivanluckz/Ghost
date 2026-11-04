// Checks the OpenAI-compatible runner and the provider manager against a fake provider
// (no network, no model calls): key checking, model lists, tool calls, screenshots,
// the no-vision fallback and error messages.
import http from "node:http";
import assert from "node:assert/strict";
import { z } from "zod";
import fs from "node:fs";
import { runOpenAI } from "../src/openai-runner.js";
import { runGemini } from "../src/gemini-runner.js";
import { chatModels, preferredModel, maxTokens } from "../src/providers.js";

// main.js was split into several files in electron/ (see electron/README.md): these checks read the
// main process source as a whole, so they look in all of them.
function mainSource() {
  const dir = new URL("../electron/", import.meta.url);
  const files = ["main.js", "agent-run.js", "appearance.js", "menus.js", "island.js", "omnibox.js", "page-actions.js", "app-link.js", "tasks-flow.js", "vault-flow.js", "permissions-flow.js"];
  return files.map((f) => fs.readFileSync(new URL(f, dir), "utf8")).join("\n");
}

const requests = [];
let script = []; // what the fake server answers to each /chat/completions call
let gScript = []; // …and to each Gemini generateContent call
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const json = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
  if (req.url.startsWith("/v1beta/models/") && req.url.endsWith(":generateContent")) { requests.push(JSON.parse(body)); return json(200, gScript.shift()); }
  if (req.headers.authorization !== "Bearer sk-goodkey") return json(401, { error: { message: "bad key" } });
  if (req.url === "/v1/models") return json(200, { data: [{ id: "gpt-5" }, { id: "text-embedding-3-small" }, { id: "whisper-1" }, { id: "gpt-4o" }] });
  if (req.url === "/v1/chat/completions") {
    const b = JSON.parse(body);
    requests.push(b);
    const next = script.shift();
    return typeof next === "function" ? next(b, json) : json(200, next);
  }
  json(404, {});
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/v1`;

const calls = [];
const tools = [
  { name: "navigate", description: "Open a URL", inputSchema: { url: z.string() },
    handler: async ({ url }) => { calls.push(["navigate", url]); return { content: [{ type: "text", text: `Opened ${url}` }] }; } },
  { name: "screenshot", description: "Screenshot", inputSchema: {},
    handler: async () => { calls.push(["screenshot"]); return { content: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }] }; } },
];
const call = (id, name, args) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const reply = (message) => ({ choices: [{ message, finish_reason: "stop" }], usage: { total_tokens: 10 } });

// 1. A tool call, a screenshot, then an answer.
script = [
  reply({ role: "assistant", content: "<think>plan</think>Opening it.", tool_calls: [call("c1", "navigate", { url: "example.com" })] }),
  reply({ role: "assistant", content: null, tool_calls: [call("c2", "screenshot", {})] }),
  reply({ role: "assistant", content: "Done: it's the Example page." }),
];
const events = [];
const history = [];
await runOpenAI({ prompt: "open example.com", history, tools, key: "sk-goodkey", base, model: "gpt-5", label: "Fake", onEvent: (e) => events.push(e), memory: "likes tea" });
assert.deepEqual(calls, [["navigate", "example.com"], ["screenshot"]]);
assert.equal(requests.length, 3);
assert.equal(requests[0].messages[0].role, "system");
assert.match(requests[0].messages[0].content, /likes tea/);
assert.doesNotMatch(requests[0].messages[0].content, /mcp__browser__/);
assert.equal(requests[0].tools[0].function.name, "navigate");
assert.equal(requests[0].tools[0].function.parameters.type, "object");
assert.equal(requests[0].tools[0].function.parameters.$schema, undefined);
const lastReq = requests[2].messages;
assert.ok(lastReq.some((m) => m.role === "tool" && m.tool_call_id === "c2"));
assert.ok(lastReq.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === "image_url")), "screenshot sent as an image");
const texts = events.filter((e) => e.type === "text").map((e) => e.text);
assert.deepEqual(texts, ["Opening it.", "Done: it's the Example page."], "thinking is hidden");
assert.equal(events.filter((e) => e.type === "tool_start").length, 2);
assert.equal(events.at(-1).type, "result");
assert.equal(events.at(-1).subtype, "success");

// 2. The conversation continues in the same history.
script = [reply({ role: "assistant", content: "Still here." })];
requests.length = 0;
await runOpenAI({ prompt: "and now?", history, tools, key: "sk-goodkey", base, model: "gpt-5", label: "Fake" });
assert.ok(requests[0].messages.some((m) => m.content === "open example.com"), "earlier turns are sent again");

// 3. A model without vision: the image is dropped and the request is retried.
script = [
  reply({ role: "assistant", content: "", tool_calls: [call("s1", "screenshot", {})] }),
  (b, json) => json(400, { error: { message: "This model does not support image_url content" } }),
  (b, json) => { assert.ok(!JSON.stringify(b.messages).includes("image_url"), "retried without images"); json(200, reply({ role: "assistant", content: "Read it as text." })); },
];
const ev3 = [];
await runOpenAI({ prompt: "look", history: [], tools, key: "sk-goodkey", base, model: "m", label: "Fake", onEvent: (e) => ev3.push(e) });
assert.equal(ev3.filter((e) => e.type === "text").at(-1).text, "Read it as text.");

// 4. A rejected key says what to do.
await assert.rejects(runOpenAI({ prompt: "x", history: [], tools, key: "sk-bad", base, model: "m", label: "Fake" }), /Fake rejected Ghost-Prime's key/);

// 5. Stopping mid-run reports "stopped".
const ac = new AbortController();
script = [(b, json) => { ac.abort(); json(200, reply({ role: "assistant", content: "", tool_calls: [call("n", "navigate", { url: "a.com" })] })); }];
const ev5 = [];
await runOpenAI({ prompt: "x", history: [], tools, key: "sk-goodkey", base, model: "m", label: "Fake", abortController: ac, onEvent: (e) => ev5.push(e) });
assert.equal(ev5.at(-1).subtype, "stopped");

// 6. Model lists: chat models only, the preferred default.
const listed = chatModels("openai", { data: [{ id: "gpt-5" }, { id: "text-embedding-3-small" }, { id: "whisper-1" }, { id: "gpt-4o" }, { id: "dall-e-3" }] });
assert.deepEqual(listed, ["gpt-4o", "gpt-5"]);
assert.equal(preferredModel("openai", listed), "gpt-5");
const or = chatModels("openrouter", { data: [{ id: "anthropic/claude-sonnet-5", supported_parameters: ["tools"] }, { id: "someone/tiny", supported_parameters: ["tools"] }, { id: "openai/gpt-5", supported_parameters: [] }] });
assert.deepEqual(or, ["anthropic/claude-sonnet-5"], "OpenRouter: known families that call tools");

// 7. The provider manager: checks the key, keeps it in the account, picks a model.
const { AiProviders } = await import("../electron/ai-providers.js").catch(() => ({}));
if (AiProviders) {
  const keys = new Map();
  const account = { getProviderKey: (id) => keys.get(id) ?? null, setProviderKey: (id, k) => keys.set(id, k), clearProviderKey: (id) => keys.delete(id), storage: () => "keychain" };
  const settings = {};
  let saves = 0;
  const p = new AiProviders({ account, settings, saveSettings: () => saves++ });
  process.env.GP_OPENAI_BASE = base;
  await assert.rejects(p.connect("openai", { key: "sk-bad-key-123" }), /OpenAI rejected that key/);
  await assert.rejects(p.connect("openai", { key: "nope-not-a-key" }), /doesn't look like an OpenAI API key/);
  assert.equal(p.connected("openai"), false);
  const r = await p.connect("openai", { key: "sk-goodkey" });
  assert.equal(r.model, "gpt-5");
  assert.equal(keys.get("openai"), "sk-goodkey");
  assert.deepEqual(settings.providers.openai.models, ["gpt-4o", "gpt-5"]);
  assert.ok(p.connected("openai") && saves > 0);
  assert.equal(p.runtime("openai").label, "OpenAI");
  p.setModel("openai", "gpt-4o");
  assert.equal(p.model("openai"), "gpt-4o");
  await p.connect("openai", {}); // blank key keeps the saved one and the chosen model
  assert.equal(p.model("openai"), "gpt-4o");
  p.remove("openai");
  assert.equal(p.connected("openai"), false);
  // A custom server keeps its address.
  await p.connect("custom", { key: "sk-goodkey", base, model: "my-model" });
  assert.equal(p.runtime("custom").base, base);
  assert.equal(p.model("custom"), "my-model");
  delete process.env.GP_OPENAI_BASE;
} else {
  console.log("(skipped the provider manager: it needs Electron's modules)");
}

// 8. Regressions: OpenRouter's cost, thought signatures, empty answers, model picks, token limits.
requests.length = 0;
script = [
  { choices: [{ message: { role: "assistant", content: null, reasoning_details: [{ type: "reasoning.encrypted", data: "sig" }],
    tool_calls: [{ ...call("r1", "navigate", { url: "a.com" }), extra_content: { google: { thought_signature: "ts" } } }] } }], usage: { prompt_tokens: 5, completion_tokens: 2, cost: 0.001 } },
  { choices: [{ message: { role: "assistant", content: "" }, finish_reason: "length" }], usage: { prompt_tokens: 7, completion_tokens: 3, cost: 0.002 } },
];
const ev8 = [];
const h8 = [];
await runOpenAI({ prompt: "x", history: h8, tools, key: "sk-goodkey", base, model: "m", label: "Fake", extraBody: { usage: { include: true } }, onEvent: (e) => ev8.push(e) });
assert.deepEqual(requests[0].usage, { include: true }, "extraBody is sent");
const back = requests[1].messages.find((m) => m.role === "assistant");
assert.deepEqual(back.reasoning_details, [{ type: "reasoning.encrypted", data: "sig" }], "OpenRouter reasoning_details go back");
assert.deepEqual(back.tool_calls[0].extra_content, { google: { thought_signature: "ts" } }, "Gemini thought signature goes back with the call");
assert.equal(ev8.filter((e) => e.type === "text").at(-1)?.text, "Fake didn't answer (length).", "an empty answer is shown, not swallowed");
assert.equal(h8.at(-1).content, "(no answer)", "no empty assistant message in the history");
assert.deepEqual([ev8.at(-1).input, ev8.at(-1).output, ev8.at(-1).cost], [12, 5, 0.003]);
assert.ok(mainSource().includes("vision: rt.vision, extraBody: rt.extraBody }"), "main.js passes the provider's extraBody to the runner");
assert.deepEqual(chatModels("openrouter", { data: [{ id: "anthropic/claude-sonnet-5.5:batch", supported_parameters: ["tools"] }, { id: "anthropic/claude-sonnet-5.5", supported_parameters: ["tools"] }] }), ["anthropic/claude-sonnet-5.5"], ":batch variants are left out");
assert.equal(preferredModel("openrouter", ["anthropic/claude-sonnet-4.5", "anthropic/claude-sonnet-4.6", "anthropic/claude-sonnet-5", "anthropic/claude-sonnet-5.5"]), "anthropic/claude-sonnet-5.5", "the newest, not the oldest");
assert.equal(preferredModel("openai", ["gpt-4o", "gpt-5", "gpt-5.10", "gpt-5.9"]), "gpt-5.10");
assert.deepEqual(maxTokens("https://api.openai.com/v1", 9), { max_completion_tokens: 9 });
assert.deepEqual(maxTokens("https://openrouter.ai/api/v1", 9), { max_tokens: 9 });

// 9. Gemini: a turn with no parts says so, and doesn't poison the history.
process.env.GP_GEMINI_BASE = `http://127.0.0.1:${server.address().port}`;
gScript = [{ candidates: [{ content: { role: "model" }, finishReason: "MALFORMED_FUNCTION_CALL" }] }];
const ev9 = [];
const h9 = await runGemini({ prompt: "x", history: [], tools, key: "AIzaFake", model: "gemini-x", onEvent: (e) => ev9.push(e) });
assert.match(ev9.find((e) => e.type === "text")?.text ?? "", /MALFORMED_FUNCTION_CALL/);
assert.ok(h9.every((c) => c.parts?.length), "every turn kept has parts");
delete process.env.GP_GEMINI_BASE;

// 10. A provider that takes the request and never answers: the small jobs (Planning…, translate,
// Show me, Ghost Render) used to wait on it forever. Now they give up with a clear message,
// a Stop still reads as a stop, and a plan that's too slow lets the task run without one.
const { complete } = await import("../src/llm.js");
const { completeSee } = await import("../src/llm-vision.js");
const { streamSee } = await import("../src/llm-stream.js");
const { makePlan } = await import("../electron/plans.js");
const hung = http.createServer(() => {}); // reads the request, never writes a byte
await new Promise((r) => hung.listen(0, "127.0.0.1", r));
const hungBase = `http://127.0.0.1:${hung.address().port}`;
process.env.GP_SMALL_JOB_MS = "800";
const slow = async (name, p) => {
  const t0 = Date.now();
  const err = await p.then(() => null, (e) => e);
  assert.ok(err, `${name}: gives up instead of waiting forever`);
  assert.ok(Date.now() - t0 < 5000, `${name}: within the deadline (${Date.now() - t0} ms)`);
  return err;
};
const oai = { kind: "openai", base: `${hungBase}/v1`, key: "k", model: "m", label: "Stuck AI" };
const gem = { kind: "gemini", base: hungBase, key: "k", model: "gemini-x", label: "Gemini" };
const img = { data: "aGk=", type: "image/png" };
assert.match((await slow("complete, OpenAI-style", complete({ prompt: "x", provider: oai }))).message, /Stuck AI didn't answer in time/);
assert.match((await slow("complete, Gemini", complete({ prompt: "x", provider: gem }))).message, /Gemini didn't answer in time/);
assert.match((await slow("completeSee", completeSee({ prompt: "x", image: img, provider: oai }))).message, /didn't answer in time/);
assert.match((await slow("streamSee, OpenAI-style", streamSee({ prompt: "x", image: img, provider: oai }))).message, /didn't answer in time/);
assert.match((await slow("streamSee, Gemini", streamSee({ prompt: "x", provider: gem }))).message, /didn't answer in time/);
const stop = new AbortController();
setTimeout(() => stop.abort(), 100);
assert.equal((await slow("a Stop", complete({ prompt: "x", provider: oai, signal: stop.signal }))).name, "AbortError", "a Stop stays a stop, not a timeout message");
delete process.env.GP_SMALL_JOB_MS;
// makePlan hands its signal to the AI call, so plan:make's 25 s cap really ends it.
let planSignal = null;
await makePlan(async ({ signal }) => { planSignal = signal; return '{"steps":[]}'; }, "x", { signal: AbortSignal.timeout(25_000) });
assert.ok(planSignal instanceof AbortSignal, "makePlan passes its signal to the AI call");
assert.match(fs.readFileSync(new URL("../electron/plans.js", import.meta.url), "utf8"), /makePlan\(llm, String\(text\), \{ signal: AbortSignal\.timeout\(PLAN_MS\) \}\)/, "plan:make caps the plan");
assert.match(mainSource(), /async function llm\(\{ system, prompt, maxTokens, signal \}\)/, "main.js's llm() passes the signal on");
hung.closeAllConnections?.();
hung.close();

// 11. Ghost Render's thinking settings (src/llm-stream.js): the least thinking each model accepts, headroom
// in the output limit for what's left, and a 400 about thinking steps down the ladder (and is remembered).
{
  const { geminiThinking, openaiReasoning } = await import("../src/llm-stream.js");
  const { fastModel } = await import("../src/providers.js");
  const seen = [];
  let rejects = {}; // model → [regex of a config the fake refuses]
  const sseOut = (res, chunks) => { res.writeHead(200, { "content-type": "text/event-stream" }); for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`); res.end(); };
  const fake = http.createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    const b = JSON.parse(body), u = new URL(req.url, "http://x");
    const model = u.pathname.match(/models\/([^:]+):/)?.[1] ?? b.model;
    seen.push({ model, body: b });
    const bad = (rejects[model] ?? []).find((re) => re.test(JSON.stringify(b.generationConfig ?? b)));
    if (bad) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: model === "gemini-2.5-flash-lite" ? "API key not valid." : "Thinking level MINIMAL is not supported for this model." } })); }
    if (u.pathname.includes(":streamGenerateContent")) return sseOut(res, [
      { candidates: [{ content: { parts: [{ text: "private plan", thought: true }] } }] },
      { candidates: [{ content: { parts: [{ text: '{"t":"scene","title":"Hi","speech":"Hello."}\n' }] } }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 12, thoughtsTokenCount: 3 } },
    ]);
    sseOut(res, [{ choices: [{ delta: { content: '{"t":"scene","title":"Hi","speech":"Hello."}' } }] }, { choices: [], usage: { prompt_tokens: 40, completion_tokens: 9, completion_tokens_details: { reasoning_tokens: 2 } } }]);
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const fbase = `http://127.0.0.1:${fake.address().port}`;
  const gem = (model) => ({ kind: "gemini", base: fbase, key: "k", model, label: "Gemini" });
  const run = (provider, extra = {}) => { seen.length = 0; return streamSee({ system: "s", prompt: "p", provider, ...extra }); };
  const gc = (i = -1) => seen.at(i).body.generationConfig;

  // Gemini 2.5: a token budget (Flash off, Pro at its 128 minimum), headroom for it.
  let r = await run(gem("gemini-2.5-flash"));
  assert.deepEqual(gc().thinkingConfig, { thinkingBudget: 0 }, "2.5 Flash: thinking off");
  assert.equal(gc().maxOutputTokens, 2000);
  assert.equal(r.text, '{"t":"scene","title":"Hi","speech":"Hello."}\n', "thought parts never reach the parser");
  assert.deepEqual(r.usage, { input: 50, output: 12, thinking: 3 }, "Gemini usage, thinking included");
  await run(gem("gemini-2.5-pro"), { maxTokens: 2500 });
  assert.deepEqual([gc().thinkingConfig, gc().maxOutputTokens], [{ thinkingBudget: 128 }, 2628], "2.5 Pro: its minimum budget, plus headroom");
  // Gemini 3.x: a level. One that refuses "minimal" is asked again with "low", once, and remembered.
  rejects = { "gemini-3.8-flash": [/MINIMAL|"minimal"/] };
  r = await run(gem("gemini-3.8-flash"));
  assert.deepEqual(seen.map((s) => s.body.generationConfig.thinkingConfig), [{ thinkingLevel: "minimal" }, { thinkingLevel: "low" }], "minimal refused → low");
  assert.equal(gc().maxOutputTokens, 2000 + 4096, "headroom for low thinking");
  assert.ok(r.text.includes("scene"), "the retry answers");
  await run(gem("gemini-3.8-flash"));
  assert.deepEqual(seen.map((s) => s.body.generationConfig.thinkingConfig), [{ thinkingLevel: "low" }], "…and remembered: one request next time");
  // A model that refuses any thinking setting: asked without one, with room for its default thinking.
  rejects = { "gemini-flash-latest": [/thinking/] };
  await run(gem("gemini-flash-latest"));
  assert.equal(seen.length, 3);
  assert.equal(gc().thinkingConfig, undefined, "the last try sends no thinkingConfig");
  assert.equal(gc().maxOutputTokens, 2000 + 8192);
  // Pro on 3.x never gets "minimal"; 2.0 and Gemma never get a thinkingConfig; thinking: "model" sends none.
  rejects = {};
  await run(gem("gemini-3.1-pro-preview")); assert.deepEqual(gc().thinkingConfig, { thinkingLevel: "low" });
  await run(gem("gemini-2.0-flash")); assert.deepEqual([gc().thinkingConfig, gc().maxOutputTokens], [undefined, 2000]);
  await run(gem("gemma-3-27b-it")); assert.equal(gc().thinkingConfig, undefined);
  await run(gem("gemini-2.5-flash-lite"), { thinking: "model" }); assert.equal(gc().thinkingConfig, undefined);
  // A 400 that isn't about thinking is not retried.
  rejects = { "gemini-2.5-flash-lite": [/./] };
  seen.length = 0;
  await assert.rejects(streamSee({ prompt: "p", provider: gem("gemini-2.5-flash-lite") }), /API key not valid/);
  assert.equal(seen.length, 1, "no retry");
  rejects = {};

  // OpenAI-compatible: reasoning effort only where the API takes it.
  const oai = (id, model) => ({ id, kind: "openai", base: `${fbase}/v1`, key: "k", model, label: id });
  r = await run(oai("openrouter", "google/gemini-3-flash-preview"));
  assert.deepEqual(seen[0].body.reasoning, { effort: "low", exclude: true }, "OpenRouter: reasoning.effort");
  assert.equal(seen[0].body.max_tokens, 2000 + 4096);
  assert.deepEqual(seen[0].body.stream_options, { include_usage: true });
  assert.deepEqual(r.usage, { input: 40, output: 9, thinking: 2 }, "OpenAI-style usage");
  await run(oai("openrouter", "anthropic/claude-haiku-4.5"));
  assert.equal(seen[0].body.reasoning, undefined, "never to Claude on OpenRouter (it would turn thinking on)");
  assert.equal(seen[0].body.max_tokens, 2000);
  rejects = { "gpt-5": [/"reasoning_effort":"minimal"/] };
  await run(oai("openai", "gpt-5"));
  assert.deepEqual(seen.map((s) => s.body.reasoning_effort), ["minimal", "low"], "OpenAI gpt-5: minimal, then low if refused");
  rejects = {};
  await run(oai("openai", "o4-mini")); assert.equal(seen[0].body.reasoning_effort, "low");
  await run(oai("openai", "gpt-4.1")); assert.equal(seen[0].body.reasoning_effort, undefined);
  for (const id of ["ollama", "groq", "mistral", "custom", "deepseek", "xai"]) {
    await run(oai(id, "qwen3:8b"));
    assert.ok(!("reasoning" in seen[0].body) && !("reasoning_effort" in seen[0].body) && !("stream_options" in seen[0].body), `${id}: no reasoning fields`);
  }
  // The pure ladders, by base URL too (the app's real providers).
  assert.deepEqual(openaiReasoning("https://openrouter.ai/api/v1", "openai/gpt-5-mini")[0], { reasoning: { effort: "low", exclude: true } });
  assert.deepEqual(openaiReasoning("https://api.openai.com/v1", "gpt-5.1")[0], { reasoning_effort: "low" });
  assert.deepEqual(openaiReasoning("http://127.0.0.1:11434/v1", "gpt-oss:20b"), [null]);
  assert.deepEqual(geminiThinking("gemini-3.5-flash-lite")[0], { thinkingLevel: "minimal" });
  assert.deepEqual(geminiThinking("gemini-2.5-flash", "low")[0], { thinkingBudget: 512 });
  // Visual model routing (main.js llmStream, "auto"): a fast model from the provider's own list.
  assert.equal(fastModel("gemini", ["gemini-pro-latest", "gemini-2.5-flash", "gemini-3.8-flash", "gemini-3.8-flash-preview", "gemini-3.8-flash-lite"], "gemini-pro-latest"), "gemini-3.8-flash", "Gemini: the newest stable Flash");
  assert.equal(fastModel("gemini", ["gemini-3.8-flash", "gemini-2.5-flash-lite"], "gemini-2.5-flash-lite"), "gemini-2.5-flash-lite", "an already fast pick is kept");
  assert.equal(fastModel("gemini", ["gemini-2.5-pro"], "gemini-2.5-pro"), "gemini-2.5-pro", "no fast model listed: the configured one");
  assert.equal(fastModel("openrouter", ["anthropic/claude-sonnet-5.5", "anthropic/claude-haiku-4.5", "google/gemini-3-flash-preview"], "anthropic/claude-sonnet-5.5"), "google/gemini-3-flash-preview");
  assert.equal(fastModel("openrouter", ["anthropic/claude-sonnet-5.5", "anthropic/claude-haiku-4.5"], "anthropic/claude-sonnet-5.5"), "anthropic/claude-haiku-4.5");
  assert.equal(fastModel("openai", ["gpt-5", "gpt-5-mini"], "gpt-5"), "gpt-5", "other providers: unchanged");
  assert.match(mainSource(), /fastModel\(auth, (S\.)?aiProviders\.models\(auth\), rt\.model\)/, "main.js routes auto visuals through fastModel");
  fake.closeAllConnections?.();
  fake.close();
}

server.close();
console.log("providers: all checks passed");
