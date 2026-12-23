// Azure AI: the rules all apps share (src/azure.js) and the browser's own ways of asking, against a stand-in
// resource on this computer (shared/test/fake-azure.mjs). It shows that the documented rules are followed, not
// that a live resource agrees. No network and no key needed.
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { fakeAzure, KEY, HOST } from "../../shared/test/fake-azure.mjs";
import { azureAddress, azureChat, azureCheck, azureWait, forgetAzure } from "../src/azure.js";
import { isAzure, meterAzure } from "../src/providers.js";
import { runOpenAI } from "../src/openai-runner.js";
import { complete } from "../src/llm.js";
import { completeSee } from "../src/llm-vision.js";
import { streamSee } from "../src/llm-stream.js";
import { AiProviders } from "../electron/ai-providers.js";
import { Usage, azureStop } from "../electron/usage.js";

let n = 0;
const ok = (what) => { n++; console.log(`ok  ${what}`); };

// ---------- 1. Addresses ----------
const V1 = `https://${HOST}/openai/v1`;
for (const [typed, base, known, deployment = ""] of [
  ["my-res", V1, true],
  ["my-res.openai.azure.com", V1, true],
  [" https://MY-RES.openai.azure.com/openai/v1/ ", V1, true],
  ["https://my-res.openai.azure.com/openai/v1/chat/completions", V1, true],
  ["https://my-res.openai.azure.com/openai/deployments/gpt%2D6-luna/chat/completions?api-version=2025-01-01-preview", V1, true, "gpt-6-luna"],
  ["https://my-res.cognitiveservices.azure.com/openai/deployments/gpt-6-luna/chat/completions?api-version=2025-01-01-preview", V1, true, "gpt-6-luna"],
  ["https://my-res.services.ai.azure.com/api/projects/demo", "https://my-res.services.ai.azure.com/openai/v1", true],
  ["https://my-res.services.ai.azure.com/models/chat/completions?api-version=2024-05-01-preview", "https://my-res.services.ai.azure.com/openai/v1", true],
  // Not Microsoft's: usable, but only when the user says so (known: false).
  ["https://gw.azure-api.net/ai/openai/v1/chat/completions", "https://gw.azure-api.net/ai/openai/v1", false],
  ["https://my-res.openai.azure.com.evil.example/", "https://my-res.openai.azure.com.evil.example/openai/v1", false],
  ["https://evil.example/my-res.openai.azure.com", "https://evil.example/my-res.openai.azure.com", false],
  ["https://a.b.openai.azure.com", "https://a.b.openai.azure.com/openai/v1", false],
  ["https://my-res.openai.azure.com:8443", "https://my-res.openai.azure.com:8443/openai/v1", false],
]) {
  const a = azureAddress(typed);
  assert.deepEqual([a.base, a.known, a.deployment], [base, known, deployment], typed);
}
for (const bad of ["", "a", "-bad-", "http://my-res.openai.azure.com", "ftp://my-res.openai.azure.com", "https://user:pw@my-res.openai.azure.com", "https://", "two words"]) assert.throws(() => azureAddress(bad), /./, `"${bad}" is refused`);
for (const key of ["0123456789abcdef0123456789ABCDEF", "a1B2".repeat(21)]) assert.throws(() => azureAddress(key), /^Error: That looks like a key/, "a key in the wrong field is not looked up as a server");
ok("what people paste becomes one address; http, passwords and nonsense are refused; look-alikes are not trusted");

// ---------- 2. One sender, every kind of deployment ----------
const az = await fakeAzure();
az.install();
const tools = [{ type: "function", function: { name: "look", description: "Look at the page.", parameters: { type: "object", properties: { where: { type: "string" } } } } }];
const hi = [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }];
/** Sends one request → [answer or "kind: text", how many requests it took]. */
async function ask(model, body = {}, opts = {}) {
  const from = az.seen.length;
  const out = await azureChat({ base: V1, key: KEY, body: { model, messages: hi, ...body }, ...opts }).then((r) => r.json(), (e) => `${e.kind ?? e.name}: ${e.message}`);
  return [out, az.seen.length - from, az.seen.slice(from).map((s) => s.path)];
}
const said = ([out]) => out.choices?.[0].message.content ?? out;
const calledTool = ([out]) => out.choices?.[0].message.tool_calls?.[0].function.name ?? out;

let r = await ask("plain", { tools }, { limit: 700 });
assert.equal(calledTool(r), "look");
assert.deepEqual([az.last().url, az.last().key, az.last().auth, az.last().body.max_completion_tokens], ["/openai/v1/chat/completions", KEY, undefined, 700]);
r = await ask("plain", { temperature: 0, top_p: 1, max_tokens: 9 });
assert.deepEqual([said(r), r[1]], ["ok", 1], "temperature, top_p and max_tokens are never sent");
r = await ask("plain", { tools: [], tool_choice: "auto" });
assert.deepEqual([said(r), r[1]], ["ok", 1], "an empty tool list is left out");
ok("the key goes in api-key alone, to /openai/v1/chat/completions, with the new name for the limit");

assert.deepEqual([said(await ask("old", {}, { limit: 50 })), az.last().body.max_tokens], ["ok", 50]);
assert.equal((await ask("old", {}, { limit: 50 }))[1], 1, "remembered");
r = await ask("plain", {}, { limit: 300, quick: true });
assert.deepEqual([az.last().body.reasoning_effort, az.last().body.max_completion_tokens], ["low", 2348], "a small job thinks a little, with room for it");
r = await ask("old", {}, { limit: 300, quick: true });
assert.deepEqual([said(r), r[1], az.last().body.max_tokens, "reasoning_effort" in az.last().body], ["ok", 2, 300, false], "a model that doesn't think is asked plainly, without the extra room");
ok("deployments that want the old limit, or don't think, are asked again their way and remembered");

r = await ask("luna", { tools });
assert.deepEqual([calledTool(r), r[2]], ["look", ["/chat/completions", "/responses"]], "tools that need the Responses API go there");
const sent = az.last().body;
assert.deepEqual([sent.store, sent.instructions, sent.input[0], sent.tools[0].name, sent.tools[0].strict], [false, "Be brief.", { type: "message", role: "user", content: "hi" }, "look", false]);
assert.equal((await ask("luna", { tools }))[1], 1, "remembered");
assert.equal((await ask("luna"))[2][0], "/chat/completions", "without tools it stays on chat completions");
r = await ask("chatonly", { tools });
assert.deepEqual([calledTool(r), r[1], az.last().path, az.last().body.reasoning_effort], ["look", 3, "/chat/completions", "none"], "no Responses API: tools without thinking");
assert.equal((await ask("chatonly", { tools }))[1], 1, "remembered");
assert.equal(calledTool(await ask("astra", { tools })), "look");
r = await ask("stuck", { tools });
assert.match(r[0], /^model: "stuck" can't use Ghost-Prime's tools/);
r = await ask("notools", { tools });
assert.match(r[0], /^model: "notools" can't use Ghost-Prime's tools/);
ok("models that refuse tools on Chat Completions work through the Responses API, or without thinking");

// A refusal can be about one request, not about the deployment: the next one has to work as if nothing had happened.
const picture = (url) => [{ role: "user", content: [{ type: "image_url", image_url: { url } }] }], PNG = "data:image/png;base64,iVBORw0KGgo=";
for (const first of [false, true]) { // also when it is the very first thing the deployment is asked
  for (const [model, url, why] of [["astra", "data:,", /^other: Azure error 400 \(Azure said: The image data/], ["nosight", PNG, /^other: Azure error 400 \(Azure said: Image input is not supported/]]) {
    forgetAzure();
    if (!first) await ask(model, { tools });
    assert.match(String((await ask(model, { tools, messages: picture(url) }))[0]), why, "what the user can change is what the user is told");
    r = await ask(model, { tools });
    assert.deepEqual([calledTool(r), r[2]], ["look", ["/responses"]], `${model} goes on`);
  }
}
assert.equal(calledTool(await ask("astra", { tools, messages: picture(PNG) })), "look", "and a good picture is seen");
{
  const both = await fakeAzure({ deployments: { half: { tools: "none", images: "chat" } } });
  forgetAzure();
  both.install();
  const paths = async (body) => { const from = both.seen.length; assert.equal(calledTool(await ask("half", { tools, ...body })), "look"); return both.seen.slice(from).map((s) => s.path); };
  await paths();
  assert.deepEqual(await paths({ messages: picture(PNG) }), ["/responses", "/chat/completions"], "what one way in refuses, the other may take");
  assert.deepEqual(await paths(), ["/responses"], "but only this once: here it can think while it uses tools");
  both.close();
  az.install();
}
ok("one refused request doesn't spoil a deployment, and goes the other way in when there is one");

{ // Another model behind the same name, while the app runs.
  const swap = async (before, after) => {
    const [a, b] = [await fakeAzure({ deployments: { mine: before } }), await fakeAzure({ deployments: { mine: after } })];
    forgetAzure();
    a.install();
    assert.equal(calledTool(await ask("mine", { tools })), "look");
    b.install();
    return () => { a.close(); b.close(); az.install(); };
  };
  const luna = { tools: "none" }, chatonly = { tools: "none", responses: false }, astra = { tools: "responses" };
  let back = await swap(luna, chatonly);
  assert.equal(calledTool(await ask("mine", { tools })), "look", "the Responses API is gone: the other way in is found");
  back();
  back = await swap(chatonly, astra);
  assert.equal(await azureCheck({ base: `${V1}/`, key: KEY, model: "mine" }), null, "Save starts from nothing");
  assert.equal(calledTool(await ask("mine", { tools })), "look");
  back();
  for (const [before, after] of [[chatonly, astra], [astra, { old: true, responses: false }]]) {
    back = await swap(before, after);
    assert.match(String((await ask("mine", { tools }))[0]), /^model: /);
    assert.equal(calledTool(await ask("mine", { tools })), "look", "or it costs one message");
    back();
  }
  ok("another model behind the same name is found out, by Save or by the first message");
}

// ---------- 3. A whole conversation over the Responses API, kept in chat form by the app ----------
{
  const script = (turn, last, names) => (turn < 2 && names.length ? [{ name: "look", args: { where: `${turn}` } }, { name: "look", args: { where: "b" } }] : `saw ${last}`);
  const two = await fakeAzure({ script });
  for (const model of ["astra", "luna", "forgetful", "chatonly", "plain"]) {
    two.install();
    forgetAzure();
    const history = [...hi];
    for (let turn = 0; turn < 3; turn++) {
      const j = await (await azureChat({ base: V1, key: KEY, body: { model, messages: history, tools, tool_choice: "auto" } })).json();
      const m = j.choices[0].message;
      history.push({ role: "assistant", content: m.content, ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}) }); // only the usual fields: nothing of Azure's own
      assert.equal(j.choices[0].finish_reason, turn < 2 ? "tool_calls" : "stop", `${model} turn ${turn}`);
      for (const [i, c] of (m.tool_calls ?? []).entries()) history.push({ role: "tool", tool_call_id: c.id, content: `result ${turn}${i}` });
      if (m.tool_calls) history.push({ role: "user", content: [{ type: "text", text: "The screenshot you just took:" }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }] });
    }
    assert.equal(history.at(-1).content, "saw result 11", model);
    const end = two.last().body;
    if (["astra", "luna"].includes(model)) {
      assert.deepEqual(end.input.map((x) => x.type).filter((t) => t === "reasoning").length, 2, "its thinking went back with both tool turns");
      assert.equal(end.input.filter((x) => x.type === "message").at(-1).content[1].type, "input_image");
      assert.equal(JSON.stringify(history).includes("gAAA"), false, "and never entered the conversation");
      // The app was restarted, or the chat came from another AI: the same history without the kept thinking.
      forgetAzure();
      const again = await (await azureChat({ base: V1, key: KEY, body: { model, messages: [...history, { role: "system", content: "One more thing." }, { role: "user", content: "and?" }], tools } })).json();
      assert.equal(again.choices[0].message.content, "saw result 11", `${model} after a restart`);
      assert.ok(two.last().body.input.some((x) => x.role === "developer"), "a later system message keeps its place");
    }
    if (model === "forgetful") assert.equal("include" in end, false, "it is not asked for thinking it can't hand over");
  }
  two.close();
  az.install();
  ok("three turns with two tools each and screenshots: same history for the app, thinking handed back where it exists");
}

{ // The chat moves on while its thinking stays with the deployment that wrote it.
  const script = (turn, _last, names) => (turn < 4 && names.length ? [{ name: "look", args: { where: `${turn}` } }] : "end");
  const A = await fakeAzure({ script }), B = await fakeAzure({ script }), C = await fakeAzure({ script });
  const history = [...hi];
  const step = async (model, base = V1) => {
    const m = (await (await azureChat({ base, key: KEY, body: { model, messages: history, tools } })).json()).choices[0].message;
    history.push({ role: "assistant", content: m.content, ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}) });
    for (const c of m.tool_calls ?? []) history.push({ role: "tool", tool_call_id: c.id, content: "seen" });
  };
  const carried = (s) => s.last().body.input.filter((x) => x.type === "reasoning").length;
  const refusals = (s, path = "/responses") => s.seen.filter((x) => x.path === path).length;
  forgetAzure();
  A.install();
  await step("astra");
  await step("luna"); // another deployment
  assert.deepEqual([carried(A), refusals(A)], [0, 2], "it isn't handed what the first one thought, so nothing is refused");
  B.install("second.openai.azure.com");
  await step("luna", "https://second.openai.azure.com/openai/v1"); // the same name on another resource
  assert.deepEqual([carried(B), refusals(B)], [0, 1]);
  A.install();
  await step("astra"); // and back
  assert.equal(carried(A), 1, "its own thinking is still there");
  C.install(); // the same deployment, which can't read what it wrote any more
  await step("astra");
  assert.deepEqual([history.at(-1).content, carried(C), refusals(C)], ["end", 0, 2], "left out after one refusal");
  assert.ok(C.last().body.include, "and still asked for the next time");
  for (const s of [C, B, A]) s.close();
  az.install();
  ok("a chat can move between deployments, resources and back; each gets only its own thinking");
}

// ---------- 4. Refusals, waits and leaks ----------
forgetAzure();
for (const [model, re, tries, body = {}] of [
  ["strict", /^filter: Azure's content filter blocked this \(jailbreak\)/, 1, { tools }],
  ["missing", /^deployment: Azure has no deployment called "missing"/, 1],
  ["embed", /^model: "embed" can't chat/, 1],
  ["long", /^long: This got too long/, 1, { tools }],
  ["noquota", /^quota: This Azure account has no quota/, 1],
  ["full", /^busy: The Azure deployment reached its limit/, 1], // it asked for an hour: say so instead of waiting
  ["moved", /^address: That address sends requests on to another site/, 1],
]) { const got = await ask(model, body); assert.match(String(got[0]), re); assert.equal(got[1], tries, model); }
assert.deepEqual(az.leaked, [], "the key never reached the second site");
const waited = [];
assert.deepEqual([said(await ask("busy", {}, { onWait: (...w) => waited.push(w) })), az.seen.filter((s) => s.body.model === "busy").length], ["ok", 3], "waits as long as Azure asks, then goes on");
assert.deepEqual(waited, Array(2).fill([20, "Azure's limit for this minute is reached"]), "and says so");
r = await ask("busy", {}, { retries: 0 });
assert.match(r[0], /^busy: /, "or not at all when told so");
const wrong = await azureChat({ base: V1, key: "bad", body: { model: "plain", messages: hi } }).catch((e) => e);
assert.deepEqual([wrong.kind, wrong.status, /bad/.test(wrong.message)], ["key", 401, false]);
const before = az.seen.length;
for (const key of ["••••••••", "two words", "über"]) await assert.rejects(azureChat({ base: V1, key, body: { model: "plain", messages: hi } }), { kind: "key", message: /^That can't be the key/ });
assert.equal(az.seen.length, before, "nothing was sent");
assert.equal((await azureChat({ base: V1, key: ` ${KEY}\n`, body: { model: "plain", messages: hi } })).status, 200, "a space or line end around it doesn't matter");
const blind = await azureChat({ base: V1, key: KEY, body: { model: "blind", messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:," } }] }] } }).catch((e) => e);
assert.match(blind.said, /image_url is only supported/, "the server's own words are kept, so a model without sight is still noticed");
const stop = new AbortController();
setTimeout(() => stop.abort(), 30);
const from = Date.now();
await assert.rejects(azureChat({ base: V1, key: KEY, body: { model: "busy", messages: hi }, signal: stop.signal, retries: 3 }).then(() => azureChat({ base: V1, key: KEY, body: { model: "busy", messages: hi }, signal: stop.signal })), { name: "AbortError" });
assert.ok(Date.now() - from < 1500, "Stop works during a wait");
await assert.rejects(azureChat({ base: "https://no-such-resource.invalid/openai/v1", key: KEY, body: { model: "plain", messages: hi } }), { kind: "network", message: /no-such-resource\.invalid/ });
assert.deepEqual([azureWait(new Headers({ "retry-after-ms": "1500", "retry-after": "9" }), 0), azureWait(new Headers({ "retry-after": "9" }), 0), azureWait(new Headers(), 1), azureWait(new Headers(), 9)], [1500, 9000, 5000, 10000]);
ok("filter, key, deployment, quota and address problems each say what to do; no key follows a redirect; Stop works while waiting");

// ---------- 5. The check behind "Save" ----------
forgetAzure();
const check = (model, key = KEY) => azureCheck({ base: V1, key, model }).catch((e) => e.kind);
assert.deepEqual([await check("plain"), await check("astra"), await check("old"), await check("chatonly")], [null, null, null, null]);
assert.deepEqual([await check("ponder"), az.last().path], [null, "/chat/completions"], "a model that was still thinking when the few words were used up works");
assert.deepEqual([await check("missing"), await check("plain", "nope"), await check("notools"), await check("embed"), await check("strict")], ["deployment", "key", "model", "model", "filter"]);
assert.match(await check("full"), /couldn't be tested/);
ok("Save finds a wrong key, name or kind of model, and lets a busy resource through with a note");

az.close();

// ---------- 6. The browser's four ways of asking: the agent, a small job, one with a screenshot, a streamed one ----------
const SHOT = { data: "iVBORw0KGgo=", type: "image/png" };
let onLook = () => {};
const browserTools = [
  { name: "look", description: "Look at the page.", inputSchema: { where: z.string().optional() }, handler: async () => { onLook(); return { content: [{ type: "text", text: "a page" }] }; } },
  { name: "screenshot", description: "See the page.", inputSchema: {}, handler: async () => ({ content: [{ type: "text", text: "taken" }, { type: "image", data: SHOT.data, mimeType: SHOT.type }] }) },
];
/** One request to the agent → { text, tools, history, end }. */
async function agent(p, history = [], opts = {}) {
  const events = [];
  await runOpenAI({ prompt: "go", history, tools: browserTools, ...p, onEvent: (e) => events.push(e), ...opts });
  return { text: events.filter((e) => e.type === "text").map((e) => e.text).join(" | "), tools: events.filter((e) => e.type === "tool_start").map((e) => e.name), history, end: events.at(-1).subtype };
}
const job = (p, o = {}) => complete({ provider: p, system: "Be brief.", prompt: "hi", maxTokens: 300, ...o });
const see = (p) => completeSee({ provider: p, prompt: "hi", image: SHOT, maxTokens: 300 });
const stream = (p, o = {}) => streamSee({ provider: p, prompt: "hi", image: SHOT, maxTokens: 300, ...o });
const hasImage = (b) => /image_url|input_image/.test(JSON.stringify(b.messages ?? b.input));
{
  forgetAzure();
  const script = (turn, last, names) => (turn === 0 && names.length ? [{ name: "look", args: { where: "top" } }, { name: "screenshot" }] : `saw ${last || "nothing"}`);
  const my = await fakeAzure({ script });
  my.install();
  const on = (model, more = {}) => ({ id: "azure", kind: "openai", label: "Azure", base: V1, key: KEY, model, ...more });
  assert.deepEqual([isAzure({ id: "azure" }), isAzure({ id: "custom", base: V1 }), isAzure({ id: "custom", base: "https://my-res.openai.azure.com.evil.example/v1" }), isAzure({ id: "groq", base: "https://api.groq.com/openai/v1" }), isAzure(null)], [true, true, false, false, false]);

  assert.equal(await job(on("plain")), "saw nothing");
  assert.deepEqual([my.last().path, my.last().body.max_completion_tokens, my.last().body.reasoning_effort], ["/chat/completions", 2348, "low"], "a small job thinks a little, with room for it");
  assert.deepEqual(await see(on("plain")), { text: "saw nothing", saw: true });
  assert.ok(hasImage(my.last().body));
  let pieces = 0;
  const live = await stream(on("plain"), { onText: () => pieces++ });
  assert.deepEqual([live.text, live.saw, pieces, live.usage, my.last().body.stream], ["saw nothing", true, 2, { input: 11, output: 7, thinking: 3 }, true]);
  for (const model of ["plain", "luna", "astra", "chatonly", "old"]) {
    const got = await agent(on(model));
    assert.deepEqual([got.tools, got.text, got.end], [["look", "screenshot"], "saw taken", "success"], model);
    assert.ok(hasImage(my.last().body), `${model} sees the screenshot`);
  }
  assert.equal((await agent({ ...on("astra"), id: "custom", base: "https://my-res.openai.azure.com/" })).text, "saw taken", "a custom server that is really Azure gets the same care");
  const paused = await agent(on("busy"));
  assert.deepEqual([paused.tools.slice(0, 3), paused.text], [["wait", "wait", "look"], "saw taken"], "the pauses Azure asks for can be seen");
  assert.ok(my.seen.every((s) => s.key === KEY && s.auth === undefined && s.url.startsWith("/openai/v1/")), "each of them: the key in api-key alone");
  ok("all four ways of asking work on every family of models, the agent's also where tools need the Responses API");

  // The filter: said as such, nothing sent again, the model still counts as one that sees.
  const strict = on("strict"), blocked = { kind: "filter", message: /content filter blocked this/ };
  for (const ask of [job, see, see, stream, stream]) {
    const from = my.seen.length;
    await assert.rejects(ask(strict), blocked);
    assert.equal(my.seen.length - from, 1, "asked once");
    if (ask !== job) assert.ok(hasImage(my.last().body), "with its screenshot, also the second time");
  }
  const chat = (await agent(on("plain"))).history, length = chat.length;
  await assert.rejects(agent(strict, chat), blocked);
  assert.equal(chat.length, length, "what was blocked is gone from the conversation");
  assert.equal((await agent(on("plain"), chat)).text, "saw taken", "so it goes on");
  assert.equal((await agent(on("cut"))).text, "Azure's content filter stopped this answer.");
  for (const ask of [job, see, stream]) await assert.rejects(ask(on("cut")), { kind: "filter", message: "Azure's content filter stopped this answer." });
  // A model without sight is still found out, by each of the three that show it something.
  assert.deepEqual([(await see(on("blind"))).saw, (await see(on("blind"))).saw, hasImage(my.last().body)], [false, false, false]);
  assert.equal((await stream(on("blind"), { provider: on("blind", { base: `${V1}/` }) })).saw, false);
  const sightless = await agent(on("blind"));
  assert.deepEqual([sightless.text, sightless.end], ["saw taken", "success"]);
  ok("a blocked prompt or answer says so and spoils nothing after it; a model without sight is asked again without the picture");

  // Stop while the first of two tools runs: both calls keep an answer, or Azure would refuse the chat's next message.
  const ac = new AbortController();
  onLook = () => ac.abort();
  const stopped = await agent(on("plain"), [], { abortController: ac });
  onLook = () => {};
  assert.deepEqual([stopped.end, stopped.tools, stopped.history.filter((m) => m.role === "tool").map((m) => m.content)], ["stopped", ["look"], ["a page", "(stopped by the user)"]]);
  assert.equal((await agent(on("plain"), stopped.history)).end, "success");
  // Wrong key, wrong name, no way there: plain words, never the key; and no key goes along with a redirect.
  for (const [p, re] of [[on("plain", { key: "wrong-key-1" }), /key/], [on("gone"), /no deployment called "gone"/], [on("moved"), /sends requests on to another site/], [on("plain", { base: "https://no-such.invalid/openai/v1" }), /Couldn't reach no-such\.invalid/]]) {
    for (const ask of [agent, job, see, stream]) await assert.rejects(ask(p), (e) => re.test(e.message) && !e.message.includes("wrong-key-1"));
  }
  assert.deepEqual(my.leaked, []);
  ok("Stop leaves a chat that can go on; wrong key, name or address are said plainly by all four, and no key leaks");

  // OpenAI's own API: its newest models have the same rule about tools, but its key travels as a Bearer token.
  const auth = [], toAzure = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    if (!String(url).startsWith("https://api.openai.com/v1")) return toAzure(url, init);
    auth.push([init.headers.authorization, "api-key" in init.headers]);
    return toAzure(String(url).replace("https://api.openai.com/v1", V1), { ...init, headers: { "content-type": "application/json", "api-key": init.headers.authorization.replace("Bearer ", "") } });
  };
  const openai = (model, more = {}) => ({ id: "openai", label: "OpenAI", base: "https://api.openai.com/v1", key: KEY, model, ...more });
  forgetAzure();
  for (const model of ["plain", "astra"]) assert.equal((await agent(openai(model))).text, "saw taken", `OpenAI ${model}`);
  assert.ok(auth.every(([a, other]) => a === `Bearer ${KEY}` && !other));
  await assert.rejects(agent(openai("plain", { key: "wrong-key-1" })), { message: "OpenAI rejected Ghost-Prime's key. Update it under Memory & account (app menu)." });
  await assert.rejects(agent(openai("gone")), { message: /^OpenAI doesn't know that model/ });
  ok("OpenAI's own models that take tools on the Responses API only work too, with its own texts");
  my.close();
}

// ---------- 7. Everybody else is asked exactly as before ----------
{
  const got = [];
  const server = http.createServer(async (q, r) => {
    let raw = ""; for await (const c of q) raw += c;
    got.push({ url: q.url, auth: q.headers.authorization, key: q.headers["api-key"], body: JSON.parse(raw) });
    r.setHeader("content-type", "application/json");
    r.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "hi" }, finish_reason: "stop" }] }));
  });
  await new Promise((f) => server.listen(0, "127.0.0.1", f));
  const p = { id: "custom", kind: "openai", label: "Custom", base: `http://127.0.0.1:${server.address().port}/v1/`, key: "k-1234567", model: "m", headers: {} };
  const image = [{ role: "user", content: [{ type: "image_url", image_url: { url: `data:image/png;base64,${SHOT.data}` } }, { type: "text", text: "hi" }] }];
  assert.equal(await job(p), "hi");
  assert.equal((await see(p)).text, "hi");
  assert.equal((await stream(p)).text, "hi");
  assert.equal((await agent(p)).text, "hi");
  const { tools: _tools, messages: _messages, ...rest } = got[3].body;
  assert.deepEqual([got[0].body, got[1].body, got[2].body, rest], [
    { model: "m", messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }], max_tokens: 300 },
    { model: "m", messages: image, max_tokens: 300 }, { model: "m", stream: true, messages: image, max_tokens: 300 }, { model: "m", tool_choice: "auto" }]);
  assert.ok(got.every((g) => g.url === "/v1/chat/completions" && g.auth === "Bearer k-1234567" && g.key === undefined));
  await job({ ...p, key: "" });
  assert.equal(got.at(-1).auth, undefined, "no key, no header");
  server.close(); server.closeAllConnections();
  ok("other servers get the same address, header and limit as before");
}

// ---------- 8. What it used this month, and the user's stop ----------
{
  forgetAzure();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-meter-")), usage = new Usage(dir);
  let limit = 0, counted = 0, bare = false; // bare: a gateway that leaves out what was used
  const my = await fakeAzure({ script: (turn, last, names) => (turn === 0 && names.length ? [{ name: "look" }] : "x".repeat(400)) });
  my.install();
  const toAzure = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const r = await toAzure(url, init);
    return bare ? new Response((await r.text()).replace(/"usage":\{[^}]*\}[^}]*\}/g, '"usage":null'), r) : r;
  };
  meterAzure({ stop: () => azureStop(usage, limit), count: (t) => { counted++; usage.count("azure", "Azure (plain)", t); } });
  const on = (model) => ({ id: "azure", kind: "openai", label: "Azure", base: V1, key: KEY, model });
  const row = () => usage.summary().rows.find((r) => r.key === "azure");
  const after = async (requests) => { for (let i = 0; i < 100 && counted < requests; i++) await new Promise((r) => setTimeout(r, 10)); return [counted, row()?.input, row()?.output]; };

  await job(on("plain")); await see(on("plain")); await stream(on("plain"));
  assert.deepEqual(await after(3), [3, 33, 21], "the small jobs count, a streamed one too");
  await agent(on("plain")); await agent(on("astra")); // two requests each, the second over the Responses API
  assert.deepEqual(await after(7), [7, 77, 49], "each of the agent's requests counts, on either of Azure's APIs");
  assert.equal(row().tasks, 0, "a request is no task: those are counted when they end");
  usage.add("azure", "Azure (plain)", {});
  assert.deepEqual([row().tasks, usage.tokens("azure")], [1, 126]);

  // No numbers in the answer: about four characters make a token, and a picture isn't counted as text.
  bare = true;
  const before = [row().input, row().output];
  await completeSee({ provider: on("plain"), prompt: "hi", image: { data: "A".repeat(400_000), type: "image/png" }, maxTokens: 300 });
  await after(8);
  assert.ok(row().input - before[0] > 900 && row().input - before[0] < 1500, `a picture is about a thousand tokens, not ${row().input - before[0]}`);
  assert.equal(row().output - before[1], 100);
  await stream(on("plain"));
  await after(9);
  assert.equal(row().output - before[1], 200, "a stream is counted by its words, not by what they come wrapped in");
  bare = false;

  // The stop: nothing is sent any more, by none of the four, and a task in progress ends there.
  limit = usage.tokens("azure") + 18; // what one request takes here, and the agent needs two
  let from = my.seen.length;
  await assert.rejects(agent(on("plain")), (e) => e.kind === "quota" && /^Azure stops at [\d,]+ tokens a month, as you set it, and \w+ is there\. Raise it on ghost:\/\/memory/.test(e.message));
  assert.equal(my.seen.length - from, 1, "it went on until the number was reached");
  from = my.seen.length;
  for (const ask of [agent, job, see, stream]) await assert.rejects(ask(on("plain")), { kind: "quota" });
  assert.equal(my.seen.length, from);
  assert.equal(await azureCheck({ base: V1, key: KEY, model: "plain" }), null, "a deployment can still be tested and saved");
  limit = 0;
  assert.equal((await agent(on("plain"))).end, "success", "without a limit it goes on");
  assert.equal(azureStop(usage, 10, new Date(2027, 0, 2)).includes("January"), true);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(new Usage(dir).tokens("azure"), usage.tokens("azure"), "kept over a restart");

  // Nobody else is metered.
  const all = counted;
  assert.equal(await complete({ provider: { id: "custom", kind: "openai", label: "Mine", base: "https://my-res.openai.azure.com/", key: KEY, model: "plain" }, prompt: "hi", maxTokens: 300 }), "x".repeat(400));
  assert.equal(await after(all + 1).then(([c]) => c), all);
  meterAzure(null);
  my.close();
  fs.rmSync(dir, { recursive: true, force: true });
  ok("every request to Azure counts, also with no numbers in the answer, and at the user's own stop none is sent");
}

// ---------- 9. Connecting it (electron/ai-providers.js) ----------
{
  forgetAzure();
  const my = await fakeAzure();
  my.install();
  const keys = new Map(), settings = {};
  const account = { getProviderKey: (id) => keys.get(id) ?? null, setProviderKey: (id, k) => keys.set(id, k), clearProviderKey: (id) => keys.delete(id) };
  const p = new AiProviders({ account, settings, saveSettings: () => {} });
  const refused = async (o, want) => { // → nothing saved, and nothing sent unless the request itself was refused
    const before = JSON.stringify([settings, [...keys]]), sent = my.seen.length;
    await assert.rejects(p.connect("azure", o), want, JSON.stringify({ ...o, key: undefined }));
    assert.equal(JSON.stringify([settings, [...keys]]), before);
    return my.seen.length - sent;
  };
  const hex = "0123456789abcdef0123456789abcdef";
  assert.equal(await refused({ base: "my-res", model: "luna" }, /Paste your Azure OpenAI API key/), 0);
  assert.equal(await refused({ key: KEY, model: "luna" }, /Enter your Azure resource's address/), 0);
  assert.equal(await refused({ key: KEY, base: "http://my-res.openai.azure.com", model: "luna" }, /https/), 0);
  assert.equal(await refused({ key: KEY, base: "my-res" }, /deployment's name/), 0);
  assert.equal(await refused({ key: KEY, base: hex, model: "luna" }, (e) => /looks like the key, not the address/.test(e.message) && !e.message.includes(hex)), 0);
  assert.equal(await refused({ key: KEY, base: "my-res", model: hex }, (e) => /looks like the key, not the deployment's name/.test(e.message) && !e.message.includes(hex)), 0);
  assert.equal(await refused({ key: "wrong-key-1", base: "my-res", model: "luna" }, { kind: "key" }), 1);
  assert.equal(await refused({ key: KEY, base: "my-res", model: "gone" }, { kind: "deployment" }), 1);
  assert.equal(await refused({ key: KEY, base: "my-res", model: "notools" }, { kind: "model" }), 1);
  keys.set("azure", KEY); // a key alone, its address lost: not connected, and it isn't sent to the next address typed
  assert.equal(p.connected("azure"), false);
  assert.equal(await refused({ base: "my-res", model: "luna" }, /saved key belongs to another address/), 0);
  keys.clear();

  assert.deepEqual(await p.connect("azure", { key: ` ${KEY} `, base: "my-res", model: "luna" }), { model: "luna", note: null });
  assert.deepEqual(settings.providers.azure, { model: "luna", models: ["luna"], base: V1 });
  assert.deepEqual([keys.get("azure"), p.connected("azure"), p.runtime("azure").label], [KEY, true, "Azure"]);
  assert.equal(JSON.stringify([settings, p.list()]).includes(KEY), false, "the key is neither in the settings nor in what the pages get");
  // Saving again with a blank key keeps it; a pasted target URI brings its deployment along, unless another name was typed.
  const uri = "https://my-res.cognitiveservices.azure.com/openai/deployments/astra/chat/completions?api-version=2025-01-01-preview";
  assert.equal((await p.connect("azure", { base: uri, model: "luna" })).model, "astra");
  assert.equal((await p.connect("azure", { base: uri, model: "plain" })).model, "plain");
  assert.deepEqual(settings.providers.azure.models, ["plain", "astra", "luna"], "the picker offers the deployments typed so far, never Azure's list of models");
  assert.equal(my.seen.some((s) => s.path === "/models"), false);
  assert.match((await p.connect("azure", { model: "full" })).note, /couldn't be tested/, "too busy to tell: saved, and said");
  assert.equal(p.model("azure"), "full");

  // Another address: Microsoft's own needs the key again, any other also the user's word, for that host alone.
  assert.equal(await refused({ base: "other-res", model: "luna" }, /saved key belongs to another address.*other-res\.openai\.azure\.com/), 0);
  const gw = { key: KEY, base: "https://gw.example.com/openai/v1", model: "luna" };
  assert.equal(await refused(gw, { kind: "unknown-host", host: "gw.example.com" }), 0);
  assert.equal(await refused({ ...gw, trust: "gw.example.org" }, { kind: "unknown-host" }), 0);
  my.install("gw.example.com");
  await p.connect("azure", { ...gw, trust: "gw.example.com" });
  assert.deepEqual(settings.providers.azure, { model: "luna", models: ["luna"], base: "https://gw.example.com/openai/v1", trusted: "gw.example.com" });
  assert.equal((await p.connect("azure", { base: "https://gw.example.com/openai/v1", model: "plain" })).model, "plain", "remembered");
  p.remove("azure");
  assert.deepEqual([settings.providers.azure, keys.size, p.connected("azure")], [undefined, 0, false]);
  my.close();

  // A custom server's key stays with its server too.
  const asked = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { asked.push([String(url), init.headers.authorization]); return Response.json({ data: [{ id: "m" }] }); };
  await p.connect("custom", { key: "k-1234567", base: "http://one.example/v1" });
  await p.connect("custom", { base: "http://one.example:81/v1" });
  await assert.rejects(p.connect("custom", { base: "http://two.example/v1" }), /saved key belongs to another address.*two\.example/);
  await p.connect("custom", { key: "k-7654321", base: "http://two.example/v1" });
  globalThis.fetch = real;
  assert.deepEqual(asked, [["http://one.example/v1/models", "Bearer k-1234567"], ["http://one.example:81/v1/models", "Bearer k-1234567"], ["http://two.example/v1/models", "Bearer k-7654321"]]);
  ok("connecting: checked once with a tiny message, nothing saved when it fails, and a key only ever goes to the address it was given for");
}
console.log(`${n} groups passed`);
