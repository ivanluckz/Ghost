// Show me's Claude requests (src/llm-stream.js): how much each model thinks before drawing, and Opus fast mode
// with its fall-back to normal speed, against a fake Anthropic API. No network, no Electron.
//   node test/visual-claude.js
import assert from "node:assert/strict";
import http from "node:http";
import { claudeQuick, streamSee, FAST_MODE_MODEL } from "../src/llm-stream.js";

assert.deepEqual(claudeQuick("claude-haiku-5-5"), { thinking: { type: "disabled" } }, "Haiku: thinking off");
assert.deepEqual(claudeQuick(undefined), { thinking: { type: "disabled" } }, "the default visual model is Haiku");
for (const m of ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-opus-5", "claude-opus-4-8"])
  assert.deepEqual(claudeQuick(m), { effort: "low" }, `${m}: low effort (it refuses thinking off)`);
assert.deepEqual(claudeQuick("claude-sonnet-4-5"), {}, "older models that don't think unless asked: nothing");
assert.equal(FAST_MODE_MODEL, "claude-opus-5-5");

// A fake Messages API that records each body and streams one line back; rejectFast: fast mode → 429.
const bodies = [];
let rejectFast = false;
const server = http.createServer(async (req, res) => {
  let b = ""; for await (const c of req) b += c;
  const body = JSON.parse(b); bodies.push(body);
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
  await ask({ model: "claude-opus-5-5" });
  assert.equal(bodies.at(-1).thinking, undefined, "Opus 5.5: no 'thinking off' (it's a 400 there)"); assert.deepEqual(bodies.at(-1).output_config, { effort: "low" });
  await ask({ model: FAST_MODE_MODEL, fast: true });
  assert.equal(bodies.at(-1).speed, "fast", "Best: fast mode on Opus"); assert.deepEqual(bodies.at(-1).output_config, { effort: "low" });
  rejectFast = true; const before = bodies.length;
  r = await ask({ model: FAST_MODE_MODEL, fast: true });
  assert.ok(r.text.includes("scene"), "a fast-mode refusal still draws");
  assert.equal(bodies.at(-1).speed, undefined, "…by asking again at normal speed");
  assert.ok(bodies.slice(before).some((b) => b.speed === "fast"), "…after trying fast first");
  console.log("visual-claude: all checks passed");
} finally { server.close(); }
