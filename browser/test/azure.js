// Azure AI: the rules all apps share (src/azure.js) and the browser's own ways of asking, against a stand-in
// resource on this computer (shared/test/fake-azure.mjs). It shows that the documented rules are followed, not
// that a live resource agrees. No network and no key needed.
import assert from "node:assert/strict";
import { fakeAzure, KEY, HOST } from "../../shared/test/fake-azure.mjs";
import { azureAddress, azureChat, azureCheck, azureWait, forgetAzure } from "../src/azure.js";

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
assert.deepEqual([await check("missing"), await check("plain", "nope"), await check("notools"), await check("embed"), await check("strict")], ["deployment", "key", "model", "model", "filter"]);
assert.match(await check("full"), /couldn't be tested/);
ok("Save finds a wrong key, name or kind of model, and lets a busy resource through with a note");

az.close();
console.log(`${n} groups passed`);
