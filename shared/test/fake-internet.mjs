// An internet that can go away, for the tests of shared/internet.js in the PC app and the browser. Claude is the REAL
// Agent SDK there, with a stand-in for its API on this computer: what the CLI does when a line breaks is its own
// business, and can change with an update. No login, no key, and nothing leaves the computer.
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * line.down: nothing answers any more; with line.silent there isn't even an error, a request just hangs. line.full: a
 * big request is on its way over a slow line, and until it is through nothing else gets an answer.
 * claude.script: what Claude's API answers, one entry per request. An entry is a list of parts: { text }, { use, args },
 * { text, open: true } for a sentence that isn't finished, { cut: "gone" } breaks the line there and leaves it down,
 * { cut: "short" } only breaks it. { status: 401 } refuses. A function gives such an entry, when it likes.
 * claude.asked: what the CLI sent.
 * others(url, init): answers what the app itself sends with fetch.
 */
export async function fakeInternet({ others } = {}) {
  const home = mkdtempSync(join(tmpdir(), "ghost-internet-"));
  for (const name of Object.keys(process.env)) if (/^(ANTHROPIC|CLAUDE|GHOST_(RUN|OFFLINE|ONLINE|BRAIN|CONTROL|MODEL)|GEMINI|AZURE)/.test(name)) delete process.env[name];
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), GHOST_STUB_DATA_DIR: join(home, "data"), ANTHROPIC_API_KEY: "test-key" });
  for (const name of ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "DISABLE_AUTOUPDATER", "DISABLE_TELEMETRY", "DISABLE_ERROR_REPORTING"]) process.env[name] = "1";
  Object.assign(process.env, { GHOST_ONLINE_CHECK_URL: "https://line.test/", GHOST_ONLINE_CHECK_SECONDS: "0.15" });

  const line = { down: false, silent: false, full: false };
  const claude = { asked: [], script: [] };
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const check = new URL(url).host === "line.test";
    if ((line.down && line.silent) || (line.full && check)) return new Promise((_, no) => init.signal?.addEventListener("abort", () => no(init.signal.reason), { once: true }));
    if (line.down) throw new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo EAI_AGAIN"), { code: "EAI_AGAIN" }) });
    if (check) return new Response(null, { status: 204 });
    return (await others?.(url, init)) ?? real(url, init);
  };

  const api = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    if (line.down) return void (line.silent || req.socket.destroy());
    if (!req.url.startsWith("/v1/messages") || req.url.includes("count_tokens")) return res.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":1}');
    const body = JSON.parse(raw);
    claude.asked.push(body);
    const next = claude.script.shift() ?? [{ text: "Nothing more." }];
    const parts = next instanceof Function ? await next() : next;
    if (parts.status) return res.writeHead(parts.status, { "content-type": "application/json", "x-should-retry": "false" }).end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "OAuth token has expired." } }));
    const send = (type, more) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    const id = `msg_${claude.asked.length}`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    send("message_start", { message: { id, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    for (const [index, p] of parts.entries()) {
      if (p.cut) {
        await wait(300);
        line.down = p.cut === "gone";
        return req.socket.destroy();
      }
      const block = p.use ? { type: "tool_use", id: `toolu_${id}_${index}`, name: p.use, input: {} } : { type: "text", text: "" };
      send("content_block_start", { index, content_block: block });
      send("content_block_delta", { index, delta: p.use ? { type: "input_json_delta", partial_json: JSON.stringify(p.args || {}) } : { type: "text_delta", text: p.text } });
      if (!p.open) send("content_block_stop", { index });
    }
    send("message_delta", { delta: { stop_reason: parts.some((p) => p.use) ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } });
    send("message_stop", {});
    res.end();
  });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${api.address().port}`;
  const close = () => {
    api.closeAllConnections();
    api.close();
    rmSync(home, { recursive: true, force: true });
  };
  return { line, claude, close };
}
