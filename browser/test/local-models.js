// Local models (src/local-models.js, electron/local-ai.js) against tiny fake servers: one that
// speaks Ollama (/api/tags + the OpenAI-compatible /v1), one that's only OpenAI-compatible
// (LM Studio, llama.cpp). No real models: model listing, connecting the "ollama" provider, a
// one-shot completion through src/llm.js, a tool call roundtrip through the agent's runner,
// the privacy routing, and the ghost://local-ai page.
import http from "node:http";
import assert from "node:assert/strict";
import { z } from "zod";
import { complete } from "../src/llm.js";
import { runOpenAI } from "../src/openai-runner.js";
import { AiProviders } from "../electron/ai-providers.js";
import { setupLocalAi } from "../electron/local-ai.js";
import { LOCAL_ID, localRoot, localV1, listLocalModels, pickLocalModel, describeModel, smallFeaturesAuth, privateAuth, testLocalModel } from "../src/local-models.js";

let ok = 0;
const check = async (name, fn) => { await fn(); ok++; console.log(`  ✓ ${name}`); };

function fakeServer({ ollama, models, script }) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const json = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (req.url === "/api/tags" && ollama) return json(200, { models: models.map((m) => ({ name: m.name, model: m.name, size: m.size, details: { parameter_size: m.params } })) });
    if (req.url === "/v1/models") return json(200, { object: "list", data: models.map((m) => ({ id: m.name, object: "model" })) });
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      const b = JSON.parse(body);
      requests.push(b);
      const next = script.shift() ?? { choices: [{ message: { role: "assistant", content: "OK" } }] };
      return json(200, next);
    }
    json(404, { error: "not found" });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, requests, root: `http://127.0.0.1:${server.address().port}` })));
}

const OLLAMA_MODELS = [
  { name: "qwen2.5:7b", size: 4683087332, params: "7.6B" },
  { name: "llama3.2:1b", size: 1321098329, params: "1.2B" },
  { name: "nomic-embed-text:latest", size: 274302450, params: "137M" },
  { name: "gemma2:9b", size: 5443152417, params: "9.2B" },
];
const script = [];
const ol = await fakeServer({ ollama: true, models: OLLAMA_MODELS, script });
const lm = await fakeServer({ ollama: false, models: [{ name: "lmstudio-community/mistral-nemo-instruct" }, { name: "text-embedding-nomic" }], script: [] });
const reply = (message) => ({ choices: [{ message, finish_reason: "stop" }], usage: { total_tokens: 7 } });

console.log("Local models");

await check("addresses: root and /v1 are both accepted", () => {
  assert.equal(localRoot("http://127.0.0.1:11434/v1/"), "http://127.0.0.1:11434");
  assert.equal(localRoot("localhost:1234"), "http://localhost:1234");
  assert.equal(localRoot(""), "http://127.0.0.1:11434");
  assert.equal(localV1("http://localhost:8080/"), "http://localhost:8080/v1");
});

await check("Ollama: models from /api/tags, embeddings dropped, tools and small flagged", async () => {
  const r = await listLocalModels(`${ol.root}/v1`);
  assert.equal(r.server, "ollama");
  assert.deepEqual(r.models.map((m) => m.id), ["qwen2.5:7b", "llama3.2:1b", "gemma2:9b"]);
  const q = r.models[0], small = r.models[1], gemma = r.models[2];
  assert.ok(q.tools && !q.small && q.gb === 4.7, JSON.stringify(q));
  assert.ok(small.small && small.tools, "1B is small (weaker at browsing)");
  assert.equal(gemma.tools, false, "gemma2 isn't a tool-calling family");
  assert.equal(pickLocalModel(r.models), "qwen2.5:7b");
  assert.equal(pickLocalModel([describeModel("llama3.2:1b"), describeModel("mistral-small:24b")]), "mistral-small:24b", "prefers a tool model that isn't tiny");
});

await check("OpenAI-compatible server (LM Studio / llama.cpp): models from /v1/models", async () => {
  const r = await listLocalModels(lm.root);
  assert.equal(r.server, "openai");
  assert.deepEqual(r.models.map((m) => m.id), ["lmstudio-community/mistral-nemo-instruct"]);
  assert.ok(r.models[0].tools);
});

await check("nothing running: a helpful empty state", async () => {
  const dead = http.createServer();
  await new Promise((r) => dead.listen(0, "127.0.0.1", r));
  const port = dead.address().port;
  await new Promise((r) => dead.close(r));
  await assert.rejects(listLocalModels(`http://127.0.0.1:${port}`), (e) => e.code === "down" && /Is the server running/.test(e.message));
  // On Ollama's own port the message says where to get it and what to pull.
  const fakeFetch = async () => { throw new TypeError("fetch failed"); };
  await assert.rejects(listLocalModels("http://127.0.0.1:11434", { fetch: fakeFetch }), (e) => /ollama\.com/.test(e.message) && /ollama pull qwen2\.5:7b/.test(e.message));
});

// The provider manager, as the app uses it (fake account: no keys for local models).
const settings = {};
const account = { getProviderKey: () => null, setProviderKey: () => {}, clearProviderKey: () => {}, storage: () => "file" };
const providers = new AiProviders({ account, settings, saveSettings: () => {} });

await check("connecting the local provider with the server's root address", async () => {
  const r = await providers.connect(LOCAL_ID, { base: ol.root });
  assert.equal(r.model, "qwen2.5:7b");
  assert.equal(settings.providers.ollama.base, `${ol.root}/v1`);
  assert.ok(providers.connected(LOCAL_ID));
  assert.ok(!providers.models(LOCAL_ID).includes("nomic-embed-text:latest"));
  const empty = await fakeServer({ ollama: true, models: [], script: [] });
  await assert.rejects(providers.connect(LOCAL_ID, { base: empty.root }), /no models yet.*ollama pull/s);
  empty.server.close();
});

await check("one-shot completion through src/llm.js (the small features)", async () => {
  script.push(reply({ role: "assistant", content: "<think>hmm</think>A short summary." }));
  const rt = providers.runtime(LOCAL_ID);
  assert.equal(rt.kind, "openai");
  const text = await complete({ system: "Summarise.", prompt: "Some page text", maxTokens: 100, provider: rt });
  assert.equal(text, "A short summary.");
  const req = ol.requests.at(-1);
  assert.equal(req.model, "qwen2.5:7b");
  assert.deepEqual(req.messages.map((m) => m.role), ["system", "user"]);
  // Not running: a clear message instead of "fetch failed".
  await assert.rejects(complete({ prompt: "x", provider: { ...rt, base: "http://127.0.0.1:9/v1", label: "Ollama" } }), /isn't answering.*Is it running/);
});

await check("Test connection: a tiny completion", async () => {
  script.push(reply({ role: "assistant", content: "OK" }));
  const t = await testLocalModel(ol.root, "qwen2.5:7b", { complete });
  assert.equal(t.text, "OK");
  assert.ok(t.ms >= 0);
});

await check("tool call roundtrip through the agent's runner", async () => {
  const calls = [];
  const tools = [{ name: "navigate", description: "Open a URL", inputSchema: { url: z.string() },
    handler: async ({ url }) => { calls.push(url); return { content: [{ type: "text", text: `Opened ${url}` }] }; } }];
  // Ollama sends the arguments as an object, and sometimes no id.
  script.push(reply({ role: "assistant", content: "", tool_calls: [{ type: "function", function: { name: "navigate", arguments: { url: "https://example.com" } } }] }));
  script.push(reply({ role: "assistant", content: "It's the Example Domain page." }));
  const before = ol.requests.length;
  const events = [];
  const rt = providers.runtime(LOCAL_ID);
  await runOpenAI({ prompt: "open example.com", history: [], tools, key: rt.key, base: rt.base, model: rt.model, label: rt.label, headers: rt.headers,
    vision: rt.vision, onEvent: (e) => events.push(e) });
  assert.deepEqual(calls, ["https://example.com"]);
  const reqs = ol.requests.slice(before);
  assert.equal(reqs.length, 2);
  assert.equal(reqs[0].tools[0].function.name, "navigate");
  const toolMsg = reqs[1].messages.find((m) => m.role === "tool");
  assert.ok(toolMsg && /Opened https:\/\/example\.com/.test(toolMsg.content) && toolMsg.tool_call_id, JSON.stringify(toolMsg));
  assert.deepEqual(events.filter((e) => e.type === "text").map((e) => e.text), ["It's the Example Domain page."]);
  assert.equal(events.at(-1).subtype, "success");
});

await check("privacy routing: small features local, private mode forces everything local", () => {
  assert.equal(smallFeaturesAuth({}, "openai", true), "openai");
  assert.equal(smallFeaturesAuth({ localAi: { small: true } }, "key", true), LOCAL_ID);
  assert.equal(smallFeaturesAuth({ localAi: { small: true } }, "key", false), "key", "not connected: stays on the agent's AI");
  assert.equal(privateAuth({ localAi: { small: true } }), null, "the agent keeps the cloud AI");
  assert.equal(privateAuth({ localAi: { private: true } }), LOCAL_ID);
  assert.equal(smallFeaturesAuth({ localAi: { private: true } }, "key", false), LOCAL_ID, "private never falls back to the cloud");
});

await check("ghost://local-ai: test, connect, privacy options", async () => {
  const kit = { token: "T", esc: (s) => String(s ?? "").replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`),
    html: (s) => ({ html: s }), back: (to) => ({ back: to }), page: ({ body }) => body };
  const s = { providers: {} };
  const prov = new AiProviders({ account, settings: s, saveSettings: () => {} });
  let auth = "key", routeChanges = 0;
  const la = setupLocalAi({ kit, settings: s, saveSettings: () => {}, providers: () => prov,
    getAuth: () => privateAuth(s) ?? auth, setAuth: (a) => { auth = a; }, onRouteChange: () => routeChanges++ });
  const form = (o) => new URLSearchParams(o);
  const get = (path, o = {}) => la.page(new URL(`ghost://local-ai${path}`), o);
  assert.equal(la.page(new URL("ghost://memory"), {}), null, "other pages pass through");

  let p = (await get("")).html;
  assert.match(p, /Not connected/);
  assert.match(p, /ollama pull qwen2\.5:7b/);
  assert.match(p, /name="private"[^>]*disabled/, "privacy options wait for a local model");

  await get("/test", { action: "test", form: form({ base: "http://127.0.0.1:9" }) });
  assert.match((await get("")).html, /Is the server running/);

  script.push(reply({ role: "assistant", content: "OK" }));
  await get("/test", { action: "test", form: form({ base: ol.root, model: "llama3.2:1b" }) });
  p = (await get("")).html;
  assert.match(p, /Found Ollama/);
  assert.match(p, /llama3\.2:1b<\/code> answered/);
  assert.match(p, /small model.*weaker at browsing/);
  assert.match(p, /<option value="qwen2\.5:7b">qwen2\.5:7b \(good at tools/);

  const r = await get("/connect", { action: "connect", form: form({ base: ol.root, model: "qwen2.5:7b" }) });
  assert.equal(r.back, "ghost://local-ai?n=connected");
  assert.equal(auth, "key", "the agent isn't switched unless asked");
  assert.equal(prov.model(LOCAL_ID), "qwen2.5:7b");

  await get("/privacy", { action: "privacy", form: form({ small: "on" }) });
  assert.deepEqual(s.localAi, { small: true, private: false });
  await get("/privacy", { action: "privacy", form: form({ private: "on" }) });
  assert.equal(s.localAi.private, true);
  assert.equal(privateAuth(s), LOCAL_ID);
  assert.match((await get("")).html, /name="private" checked/);
  await get("/remove", { action: "remove" });
  assert.ok(!prov.connected(LOCAL_ID));
  assert.deepEqual(s.localAi, { small: false, private: false }, "removing the model turns private mode off");
  assert.ok(routeChanges >= 3);
});

ol.server.close();
lm.server.close();
console.log(`\n${ok} checks passed.`);
