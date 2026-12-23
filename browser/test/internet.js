// No internet in the middle of a run (src/internet.js, src/wait-steps.js): it waits, shows that as a step, and goes on
// where it was, on every kind of AI. Claude is the REAL Agent SDK, with a stand-in for its API (shared/test/
// fake-internet.mjs), as in pc-app/scripts/smoke-internet.mjs. No network, no login, no key.
import assert from "node:assert/strict";
import { z } from "zod";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { fakeInternet } from "../../shared/test/fake-internet.mjs";

const asked = []; // what the OpenAI-style and the Gemini server were sent
let script = [];
const { line, claude, close } = await fakeInternet({
  others(url, init) {
    const host = new URL(url).hostname;
    if (!["api.example.com", "generativelanguage.googleapis.com", "near.local"].includes(host)) return;
    const next = script.shift();
    asked.push(JSON.parse(init.body));
    return next instanceof Function ? next(init) : Response.json(next);
  },
});
const { waitMinutes } = await import("../src/internet.js");
const { runAgent } = await import("../src/runner.js");
const { runOpenAI } = await import("../src/openai-runner.js");
const { runGemini } = await import("../src/gemini-runner.js");

let used = 0;
const look = async () => { used++; return { content: [{ type: "text", text: "Two tabs are open." }] }; };
const tools = [{ name: "tabs", description: "Lists the tabs", inputSchema: { action: z.string().optional() }, handler: look }];
const server = createSdkMcpServer({ name: "browser", tools: [tool("tabs", "Lists the tabs", { action: z.string().optional() }, look)] });

const chat = (text, use) => ({ choices: [{ finish_reason: use ? "tool_calls" : "stop", message: { role: "assistant", content: text, ...(use ? { tool_calls: [{ id: "c1", type: "function", function: { name: use, arguments: "{}" } }] } : {}) } }] });
const gem = (text, use) => ({ candidates: [{ content: { role: "model", parts: [...(text ? [{ text }] : []), ...(use ? [{ functionCall: { name: use, args: {} } }] : [])] } }] });
const cut = () => { throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }); };
const gone = () => { line.down = true; return cut(); };

const AIS = {
  claude: { side: claude, run: (o) => runAgent({ ...o, prompt: "Which tabs are open?", server, toolNames: ["mcp__browser__tabs"] }) },
  openai: { run: (o) => runOpenAI({ ...o, prompt: "Which tabs are open?", history: [], tools, key: "k", base: o.base ?? "https://api.example.com/v1", model: "m", label: "Example" }) },
  gemini: { run: (o) => runGemini({ ...o, prompt: "Which tabs are open?", history: [], tools, key: "k" }) },
};
/** Runs it to the end; the internet comes back a moment after it began to wait, unless stop. */
async function run(ai, answers, { stop, back = 600, ...more } = {}) {
  used = 0;
  const { side = { asked }, run: go } = AIS[ai];
  side.asked.length = 0;
  if (side === claude) claude.script = [...answers]; else script = [...answers];
  const abortController = new AbortController();
  const events = [];
  let timer;
  const onEvent = (e) => {
    events.push(e);
    if (e.type === "tool_start" && e.input?.text === "the internet") timer = setTimeout(() => (stop ? abortController.abort() : Object.assign(line, { down: false, silent: false })), back);
  };
  const error = await go({ ...more, onEvent, abortController }).then(() => null, (e) => e);
  clearTimeout(timer);
  Object.assign(line, { down: false, silent: false });
  const waits = events.filter((e) => e.type === "tool_start" && e.name === "wait").map((e) => ({ text: e.input.text, ended: events.find((x) => x.type === "tool_end" && x.id === e.id) }));
  return { events, waits, error, used, asked: side.asked.map((b) => JSON.stringify(b)), said: events.filter((e) => e.type === "text").map((e) => e.text).join("|"),
    end: events.at(-1), errors: events.filter((e) => /error/.test(e.type)) };
}
const waited = (r) => r.waits.length === 1 && r.waits[0].text === "the internet" && r.waits[0].ended?.isError === false;
const fine = (r) => !r.error && !r.errors.length && r.end.type === "result" && r.end.subtype === "success";

assert.equal(waitMinutes({}), 720);
assert.equal(waitMinutes({ GP_OFFLINE: "1" }), 0, "the browser's tests never look at the real internet");

const SAY = { claude: (t) => [{ text: t }], openai: (t) => chat(t), gemini: (t) => gem(t) };
const USE = { claude: () => [{ use: "mcp__browser__tabs" }], openai: () => chat("", "tabs"), gemini: () => gem("", "tabs") };
const BREAK = { claude: [{ text: "There ", open: true }, { cut: "gone" }], openai: gone, gemini: gone };
let r;
for (const ai of Object.keys(AIS)) {
  r = await run(ai, [USE[ai](), SAY[ai]("Two.")]);
  assert.ok(fine(r) && r.said === "Two." && !r.waits.length && r.used === 1, `${ai}: with internet nothing changes ${JSON.stringify([r.error?.message, r])}`);

  line.down = true;
  r = await run(ai, [SAY[ai]("Two.")]);
  assert.ok(fine(r) && waited(r) && r.said === "Two.", `${ai}: none at the start: it waits, shows that, and then answers ${JSON.stringify([r.error?.message, r])}`);
  assert.match(r.asked[0], /Which tabs are open\?/);
  assert.match(r.asked[0], /no internet from \d\d:\d\d until now/, `${ai}: and the AI hears how long it took`);

  r = await run(ai, [USE[ai](), BREAK[ai], USE[ai](), SAY[ai]("Two.")]);
  assert.ok(fine(r) && waited(r) && r.said === "Two." && r.used === 2, `${ai}: gone halfway: it goes on, and its tools still work ${JSON.stringify([r.error?.message, r])}`);
  assert.match(r.asked.at(-1), /Two tabs are open/, `${ai}: with what it had found out`);

  line.down = line.silent = true;
  r = await run(ai, [SAY[ai]("Two.")], { back: 2000 }); // (shorter would count as a false alarm, and the next look takes longer)
  assert.ok(fine(r) && waited(r), `${ai}: a line that is dead without an error is noticed too ${JSON.stringify([r.error?.message, r])}`);

  line.down = true;
  r = await run(ai, [], { stop: true });
  assert.ok(!r.error && r.end.subtype === "stopped" && r.asked.length === 0, `${ai}: Stop ends the waiting ${JSON.stringify([r.error?.message, r])}`);

  process.env.GHOST_OFFLINE_WAIT_MINUTES = "0.01";
  line.down = true;
  r = await run(ai, [], { back: 4000 });
  assert.ok(r.error?.kind === "offline" && /^There was no internet for \d+ s, so I stopped waiting/.test(r.error.message), `${ai}: it doesn't wait for ever ${JSON.stringify([r, r.error?.message])}`);
  delete process.env.GHOST_OFFLINE_WAIT_MINUTES;
  console.log(`ok: ${ai}`);
}

// A break of a moment.
for (const ai of ["openai", "gemini"]) {
  r = await run(ai, [cut, SAY[ai]("Two.")]);
  assert.ok(fine(r) && r.said === "Two." && !r.waits.length, `${ai}: a line that broke for a moment gets another try ${JSON.stringify([r.error?.message, r])}`);
  r = await run(ai, [cut, cut, SAY[ai]("Two.")]);
  assert.match(r.error?.message, /^Couldn't reach (Example|Gemini)\. Are you online/, `${ai}: twice is not a moment`);
}
// Claude Code asks again by itself then. The browser called that an error, and with "If an AI fails" on, the next AI
// did the whole task once more.
r = await run("claude", [[{ text: "Looking." }, { use: "mcp__browser__tabs" }, { cut: "short" }], [{ text: "Two." }]]);
assert.ok(fine(r) && r.said.endsWith("Two."), `claude: cut off right after a tool call isn't an error ${JSON.stringify([r.error?.message, r])}`);
r = await run("claude", [{ status: 401 }]);
assert.deepEqual([r.errors.length, r.errors[0]?.type, r.errors[0]?.code, r.waits.length], [1, "api_error", "authentication_failed", 0], `claude: a refusal is one ${JSON.stringify([r.error?.message, r])}`);

// A server in the same network has nothing to do with the internet.
delete process.env.GHOST_ONLINE_CHECK_URL;
r = await run("openai", [cut], { base: "http://near.local:1234/v1" });
assert.ok(r.error && !r.waits.length && r.asked.length === 1, `a server nearby is asked once, without waiting ${JSON.stringify([r.error?.message, r])}`);

close();
console.log("All internet checks passed");
process.exit(0);
