// Show me's streaming, timed: a fake Anthropic Messages API streams a realistic GRS answer token by token
// (30–80 ms per chunk) and this records when each piece reaches the parser, through both Claude routes —
// the API key (src/llm-stream.js anthropicKey) and the Claude login (the Agent SDK's own CLI process,
// pointed at the fake API with ANTHROPIC_BASE_URL in a throwaway HOME). No network, no Electron, no cost.
//   node test/showme-timing.js            (SKIP_SDK=1: only the API-key route)
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../ui/ghost-render-core.js";
import { streamSee } from "../src/llm-stream.js";
import { ANSWER, chunks, delayOf } from "./fixtures/showme-stream-answer.js";

const GR = globalThis.GhostRenderCore;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let t0 = 0, firstSent = 0, lastSent = 0, reqs = [];
const server = http.createServer(async (req, res) => {
  let b = ""; for await (const c of req) b += c;
  let body = {}; try { body = JSON.parse(b); } catch {}
  reqs.push({ url: req.url, model: body.model, speed: body.speed, stream: body.stream, ms: Date.now() - t0 });
  if (!req.url.startsWith("/v1/messages") || req.url.includes("count_tokens")) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ input_tokens: 10 })); }
  if (!body.stream) { // a non-streaming side request (a title, a check): answer briefly
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ id: "m0", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }));
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { id: "m", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } });
  ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  const cs = chunks(ANSWER);
  for (let i = 0; i < cs.length; i++) {
    await sleep(delayOf(i));
    if (i === 0) firstSent = Date.now() - t0;
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: cs[i] } });
  }
  lastSent = Date.now() - t0;
  ev("content_block_stop", { index: 0 }); ev("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 400 } }); ev("message_stop", {});
  res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

async function run(label, opts) {
  const got = [], els = [];
  let speechAt = null;
  const parser = GR.createParser({ onElement: (e) => els.push({ t: e.t, ms: Date.now() - t0 }), onPartial: (p) => { if (speechAt == null && p.speech) speechAt = Date.now() - t0; } });
  t0 = Date.now(); reqs = [];
  const r = await streamSee({ system: "s", prompt: "p", maxTokens: 2500, ...opts, onText: (d) => { got.push(Date.now() - t0); parser.push(d); } });
  parser.end();
  const row = { route: label, firstSent, firstText: got[0] ?? null, textEvents: got.length, firstSpeech: speechAt, firstEl: els[0]?.ms ?? null, els: els.map((e) => `${e.t}@${e.ms}`).join(" "), lastSent, done: Date.now() - t0 };
  console.log(JSON.stringify(row));
  assert.equal(r.text, ANSWER, `${label}: the whole answer arrives`);
  return row;
}

try {
  process.env.ANTHROPIC_BASE_URL = base;
  const key = await run("api-key", { auth: "key", apiKey: "test-key", model: "claude-opus-5-5" });
  assert.ok(key.textEvents > 20, "API key: streamed in pieces");
  assert.ok(key.firstText - key.firstSent < 150, "API key: the first piece arrives as it's sent");
  if (!process.env.SKIP_SDK) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "gp-sdk-timing-"));
    const env = { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude"), ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "test-key",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1", DISABLE_AUTOUPDATER: "1" };
    try {
      const sdk = await run("agent-sdk", { auth: "login", env, model: "claude-opus-5-5" });
      console.log("agent-sdk requests:", JSON.stringify(reqs));
      assert.ok(sdk.textEvents > 20, `Agent SDK: streamed in pieces (got ${sdk.textEvents} text events)`);
      assert.ok(sdk.firstText - sdk.firstSent < 400, "Agent SDK: the first piece arrives as it's sent");
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  }
  console.log("showme-timing: all checks passed");
} finally { server.close(); }
