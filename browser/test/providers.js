// Checks the OpenAI-compatible runner and the provider manager against a fake provider
// (no network, no model calls): key checking, model lists, tool calls, screenshots,
// the no-vision fallback and error messages.
import http from "node:http";
import assert from "node:assert/strict";
import { z } from "zod";
import { runOpenAI } from "../src/openai-runner.js";
import { chatModels, preferredModel } from "../src/providers.js";

const requests = [];
let script = []; // what the fake server answers to each /chat/completions call
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const json = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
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

server.close();
console.log("providers: all checks passed");
