// Show me's Claude requests (src/llm-stream.js): how much each model thinks before drawing, the default (Opus 5.5
// at low effort, normal speed, Haiku if Opus fails), and the opt-in Opus fast mode with its fall-back to normal
// speed, and the browser's small jobs (src/llm.js, src/llm-vision.js), against a fake Anthropic API — on the API-key route and on the Claude login's route (the Agent SDK's own
// process, pointed at the fake API in a throwaway HOME). No network, no Electron, no cost.
//   node test/visual-claude.js
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { streamSee, FAST_MODE_MODEL, VISUAL_MODEL, HAIKU_MODEL } from "../src/llm-stream.js";
import { claudeQuick, complete } from "../src/llm.js";
import { completeSee } from "../src/llm-vision.js";
import { claudeProblem, runAgent } from "../src/runner.js";

const off = { thinking: { type: "disabled" }, effort: "low" };
assert.deepEqual(claudeQuick("claude-haiku-5-5"), off, "Haiku: thinking off, and low effort for the Agent SDK, which lets it think all the same");
assert.deepEqual(claudeQuick(undefined), off, "the default small model is Haiku");
assert.deepEqual(claudeQuick("claude-haiku-4-5"), { thinking: { type: "disabled" } }, "Haiku 4.5 knows no effort (a 400)");
for (const m of ["claude-opus-5-6", "claude-sonnet-5-6", "claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-opus-5", "claude-opus-4-8"])
  assert.deepEqual(claudeQuick(m), { effort: "low" }, `${m}: low effort (it refuses thinking off)`);
assert.deepEqual(claudeQuick("claude-sonnet-4-5"), {}, "older models that don't think unless asked: nothing");
assert.equal(FAST_MODE_MODEL, "claude-opus-5-5");
for (const [e, auth, want] of [
  [{ code: "authentication_failed", said: "Failed to authenticate." }, "key", /API key was rejected/], [{ code: "authentication_failed" }, "token", /setup-token/], [{ code: "authentication_failed" }, "login", /Run `claude`/],
  [{ code: "rate_limit", said: "API Error: Request rejected (429)" }, "key", /too many requests/], [{ code: "billing_error", said: "Credit balance is too low" }, "key", /billing problem/],
  [{ code: "billing_error", said: "Your subscription has ended" }, "login", /^Claude couldn't answer: Your subscription has ended$/], [{ code: "server_error" }, "login", /server_error/],
  [{ code: "model_not_found", said: "There's an issue with the selected model (x)." }, "login", /issue with the selected model/],
]) assert.match(claudeProblem(e, auth), want, JSON.stringify(e));
assert.equal(VISUAL_MODEL, "claude-opus-5-5", "the default visual model is Opus 5.5");
assert.equal(HAIKU_MODEL, "claude-haiku-5-5");
// The settings → request mapping (electron/agent-run.js visualClaude; read as text: it imports Electron).
const run = fs.readFileSync(new URL("../electron/agent-run.js", import.meta.url), "utf8");
assert.match(run, /: \{ model: VISUAL_MODEL, fallback: HAIKU_MODEL \};/, "auto (unset): Opus 5.5, normal speed, Haiku as the fall-back");
assert.match(run, /=== "fast" \? \{ model: FAST_MODE_MODEL, fast: true/, "fast: opt-in Opus fast mode");
assert.match(run, /=== "haiku" \? \{ model: HAIKU_MODEL \}/, "haiku: the cheapest");

// A fake Messages API that records each body and streams one line back; rejectFast: fast mode → 429.
const bodies = [];
let rejectFast = false, rejectOpus = false, usedUp = false;
const server = http.createServer(async (req, res) => {
  let b = ""; for await (const c of req) b += c;
  const body = JSON.parse(b); bodies.push(body);
  if (usedUp) {
    const soon = String(Math.floor(Date.now() / 1000) + 7200), h = "anthropic-ratelimit-unified-";
    res.writeHead(429, { "content-type": "application/json", "x-should-retry": "false", [`${h}status`]: "rejected", [`${h}reset`]: soon, [`${h}representative-claim`]: "five_hour",
      [`${h}overage-status`]: "rejected", [`${h}overage-disabled-reason`]: "org_level_disabled" });
    return res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "This request would exceed your account's rate limit." } }));
  }
  if (rejectOpus && /opus/.test(body.model)) { res.writeHead(404, { "content-type": "application/json" }); return res.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: `model: ${body.model}` } })); }
  if (!body.stream) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ id: "m0", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } })); } // (the CLI's side requests)
  if (rejectFast && body.speed === "fast") { res.writeHead(429, { "content-type": "application/json", "retry-after": "0" }); return res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "fast mode limit" } })); }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { id: "m", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } });
  ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: '{"t":"scene","title":"ok"}\n' } });
  ev("content_block_stop", { index: 0 }); ev("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }); ev("message_stop", {});
  res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
const ask = (o) => streamSee({ system: "s", prompt: "p", auth: "key", apiKey: "test-key", maxTokens: 500, ...o });
try {
  let r = await ask({});
  assert.equal(r.text.trim(), '{"t":"scene","title":"ok"}');
  assert.equal(bodies.at(-1).model, "claude-haiku-5-5"); assert.deepEqual(bodies.at(-1).thinking, { type: "disabled" }); assert.equal(bodies.at(-1).speed, undefined);
  // The small jobs: Haiku thinks unless told not to, and that counts against their small answer limit.
  const picture = { data: "aGk=", type: "image/png" };
  const least = (b) => [b.model, b.thinking?.type, b.output_config?.effort, b.max_tokens].join(" ");
  assert.equal(await complete({ prompt: "p", auth: "key", apiKey: "test-key", maxTokens: 300 }), "ok");
  assert.equal(least(bodies.at(-1)), "claude-haiku-5-5 disabled low 300", "a small job: no thinking");
  assert.equal((await completeSee({ prompt: "p", image: picture, auth: "key", apiKey: "test-key", maxTokens: 300 })).saw, true);
  assert.equal(least(bodies.at(-1)), "claude-haiku-5-5 disabled low 300", "…and one that looks at a picture");
  await complete({ prompt: "p", auth: "key", apiKey: "test-key", model: "claude-opus-5-6", maxTokens: 300 });
  assert.equal(least(bodies.at(-1)), "claude-opus-5-6  low 300", "Opus: low effort instead");
  await ask({ model: "claude-opus-5-5" });
  assert.equal(bodies.at(-1).thinking, undefined, "Opus 5.5: no 'thinking off' (it's a 400 there)"); assert.deepEqual(bodies.at(-1).output_config, { effort: "low" });
  await ask({ model: FAST_MODE_MODEL, fast: true });
  assert.equal(bodies.at(-1).speed, "fast", "Best: fast mode on Opus"); assert.deepEqual(bodies.at(-1).output_config, { effort: "low" });
  rejectFast = true; const before = bodies.length;
  r = await ask({ model: FAST_MODE_MODEL, fast: true });
  assert.ok(r.text.includes("scene"), "a fast-mode refusal still draws");
  assert.equal(bodies.at(-1).speed, undefined, "…by asking again at normal speed");
  assert.ok(bodies.slice(before).some((b) => b.speed === "fast"), "…after trying fast first");
  rejectFast = false;
  // The default: Opus 5.5, low effort, normal speed; Haiku when Opus fails.
  r = await ask({ model: VISUAL_MODEL, fallback: HAIKU_MODEL });
  assert.equal(bodies.at(-1).model, "claude-opus-5-5"); assert.equal(bodies.at(-1).speed, undefined, "the default never uses fast mode"); assert.deepEqual(bodies.at(-1).output_config, { effort: "low" });
  rejectOpus = true;
  r = await ask({ model: VISUAL_MODEL, fallback: HAIKU_MODEL });
  assert.ok(r.text.includes("scene") && r.model === HAIKU_MODEL, "Opus failing: Haiku draws instead");
  assert.equal(bodies.at(-1).model, "claude-haiku-5-5"); assert.deepEqual(bodies.at(-1).thinking, { type: "disabled" });
  rejectOpus = false;

  // The Claude login (the Agent SDK's CLI, at the fake API).
  if (!process.env.SKIP_SDK) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "gp-visual-sdk-"));
    const env = { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude"), ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY: "test-key",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1", DISABLE_AUTOUPDATER: "1" };
    const sdk = (o) => streamSee({ system: "s", prompt: "p", auth: "login", env, maxTokens: 500, ...o });
    const streamed = () => bodies.filter((b) => b.stream);
    try {
      let n = streamed().length;
      for (const job of [() => complete({ prompt: "p", auth: "login", env }), () => completeSee({ prompt: "p", image: picture, auth: "login", env })]) {
        await job();
        const small = streamed().slice(n);
        n = streamed().length;
        assert.ok(small.length && small.every((b) => b.model === "claude-haiku-5-5" && b.output_config?.effort === "low"), `SDK: a small job thinks as little as it can ${JSON.stringify(small.map((b) => [b.model, b.thinking, b.output_config]))}`);
      }
      r = await sdk({ model: VISUAL_MODEL, fallback: HAIKU_MODEL });
      let b = streamed().slice(n);
      assert.ok(r.text.includes("scene"), "SDK: the default draws");
      assert.equal(b[0]?.model, "claude-opus-5-5", "SDK: the default asks Opus 5.5"); assert.equal(b[0]?.speed, undefined, "SDK: …at normal speed");
      n = streamed().length; rejectFast = true;
      r = await sdk({ model: FAST_MODE_MODEL, fast: true, fallback: HAIKU_MODEL });
      b = streamed().slice(n);
      assert.ok(r.text.includes("scene") && r.model === FAST_MODE_MODEL && !r.fast, `SDK: fast mode refused → Opus at normal speed ${JSON.stringify({ fast: r.fast, model: r.model, text: r.text.slice(0, 80), b: b.map((x) => [x.model, x.speed]) })}`);
      assert.equal(b[0]?.speed, "fast", "SDK: …after trying fast mode first"); assert.equal(b.at(-1)?.speed, undefined);
      rejectFast = false; rejectOpus = true; n = streamed().length;
      r = await sdk({ model: VISUAL_MODEL, fallback: HAIKU_MODEL });
      b = streamed().slice(n);
      assert.ok(r.text.includes("scene") && r.model === HAIKU_MODEL, `SDK: Opus failing → Haiku ${JSON.stringify({ text: r.text.slice(0, 200), model: r.model, b: b.map((x) => [x.model, x.speed]) })}`);
      assert.equal(b.at(-1)?.model, "claude-haiku-5-5");
      rejectOpus = false;
      // The allowance of the Claude login is used up. Claude Code says when it is back, and that is what the user reads, once.
      usedUp = true;
      const mine = { ...env, ANTHROPIC_API_KEY: undefined, CLAUDE_CODE_OAUTH_TOKEN: "test-token" }, events = [];
      await runAgent({ prompt: "p", server: createSdkMcpServer({ name: "browser", tools: [] }), toolNames: [], env: mine, onEvent: (e) => events.push(e) });
      assert.deepEqual(events.map((e) => [e.type, e.code]), [["api_error", "rate_limit"]], `one report, no "done" after it ${JSON.stringify(events)}`);
      assert.match(claudeProblem(events[0], "login"), /^You've hit your 5-hour limit · resets .*pick another AI/, "…with the time it is back");
      await assert.rejects(complete({ prompt: "p", auth: "login", env: mine }), /couldn't answer: You've hit your 5-hour limit/, "…small jobs too");
      usedUp = false;
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  }
  console.log("visual-claude: all checks passed");
} finally { server.close(); }
