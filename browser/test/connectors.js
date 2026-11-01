// Unit tests for connectors (electron/connectors.js, electron/mcp-client.js), no Electron needed:
// config validation, secrets kept apart and encrypted (round trip, masks, a locked file),
// command confirmation, what the agent is given (SDK mcpServers, allow / deny lists, the
// approval hook), and the MCP client against a tiny stdio server and an HTTP one.
//   node test/connectors.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { Connectors, validate, parsePairs, commandLine, runLine, describeArgs, MASK } from "../electron/connectors.js";
import { listTools, spawnable } from "../electron/mcp-client.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, "fixtures", "mcp-echo-server.js");

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };

// A stand-in for safeStorage: XOR "encryption", so the file on disk isn't plain text.
const fakeCrypt = (key = 0x5a) => ({
  available: () => true,
  encrypt: (s) => Buffer.from([...Buffer.from(s, "utf8")].map((b) => b ^ key)),
  decrypt: (buf) => { const s = Buffer.from([...buf].map((b) => b ^ key)).toString("utf8"); JSON.parse(s); return s; },
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-connectors-"));
try {
  // ---------- Validation ----------
  check("a name is required", throws(() => validate({ type: "stdio", command: "node" }), /name/i));
  check("an unknown type is refused", throws(() => validate({ name: "x", type: "ftp" }), /Pick how/));
  check("stdio needs a command", throws(() => validate({ name: "x", type: "stdio" }), /command/i));
  check("a command can't hold a newline", throws(() => validate({ name: "x", type: "stdio", command: "node\nrm" }), /doesn't look right/));
  const v = validate({ name: "  My   server ", type: "stdio", command: "npx", args: "-y\n\n @scope/pkg \n", env: "TOKEN=abc\n# note\nOTHER = 1" });
  check("names are tidied, arguments split per line", v.name === "My server" && JSON.stringify(v.args) === '["-y","@scope/pkg"]', JSON.stringify(v));
  check("env lines parse (comments skipped)", v.env.TOKEN === "abc" && v.env.OTHER === "1" && Object.keys(v.env).length === 2, JSON.stringify(v.env));
  check("bad env names are refused", throws(() => parsePairs("1BAD=x"), /valid variable/));
  check("env lines need =", throws(() => parsePairs("JUSTTEXT"), /NAME=value/));
  check("header lines parse", parsePairs("Authorization: Bearer x:y\nX-Team: 7", "header").Authorization === "Bearer x:y");
  check("http needs a real address", throws(() => validate({ name: "x", type: "http", url: "not a url" }), /address/));
  check("plain http is refused off this computer", throws(() => validate({ name: "x", type: "http", url: "http://example.com/mcp" }), /https/));
  check("plain http is fine on localhost", validate({ name: "x", type: "http", url: "http://127.0.0.1:3000/mcp" }).url === "http://127.0.0.1:3000/mcp");
  check("non-web addresses are refused", throws(() => validate({ name: "x", type: "sse", url: "file:///etc/passwd" }), /https/));
  check("ask defaults to on", validate({ name: "x", type: "http", url: "https://a.b/mcp" }).ask === true);
  check("commandLine quotes arguments with spaces", commandLine("npx", ["-y", "pkg", "C:\\My Files"]) === 'npx -y pkg "C:\\My Files"');
  check("npx runs through cmd /c on Windows", runLine({ command: "npx", args: ["-y", "pkg"] }, "win32") === "cmd /c npx -y pkg"
    && runLine({ command: "npx", args: ["-y", "pkg"] }, "linux") === "npx -y pkg" && spawnable("node", ["a"], "win32").command === "node");
  check("arguments read as approval-card rows", describeArgs({ repo: "a/b", body: "hi\nthere" }) === "repo: a/b · body: hi there");

  // ---------- Saving, secrets and their encryption ----------
  const crypt = fakeCrypt();
  const c = new Connectors({ dir, crypt });
  const gh = c.save({ name: "GitHub", type: "http", url: "https://api.githubcopilot.com/mcp/", headers: "Authorization: Bearer ghp_SECRET123" });
  const listFile = fs.readFileSync(path.join(dir, "connectors.json"), "utf8");
  const secFile = fs.readFileSync(path.join(dir, "connectors-secrets.bin"));
  check("the list is saved without secrets", listFile.includes("GitHub") && !listFile.includes("ghp_SECRET123") && JSON.parse(listFile).servers[0].keys[0] === "Authorization");
  check("secrets are written encrypted", !secFile.toString("utf8").includes("ghp_SECRET123"));
  const c2 = new Connectors({ dir, crypt });
  check("secrets round-trip through a restart", c2.full(gh.id).headers.Authorization === "Bearer ghp_SECRET123" && !c2.locked);
  c2.save({ id: gh.id, name: "GitHub", type: "http", url: gh.url, headers: `Authorization: ${MASK}\nX-Extra: 1` });
  check("a masked value keeps the saved secret; new ones are added", c2.full(gh.id).headers.Authorization === "Bearer ghp_SECRET123" && c2.full(gh.id).headers["X-Extra"] === "1");
  const gh2 = c2.save({ name: "GitHub", type: "http", url: "https://example.com/mcp" });
  check("a second server with the same name gets its own slug", gh2.slug === "github_2" && c2.get(gh.id).slug === "github", `${gh2.slug}`);
  c2.remove(gh2.id);
  check("removing drops its secrets too", !("headers" in (c2.full(gh2.id) ?? {})) && !c2.secrets[gh2.id]);

  const secBefore = fs.readFileSync(path.join(dir, "connectors-secrets.bin"));
  const listBefore = fs.readFileSync(path.join(dir, "connectors.json"), "utf8");
  const locked = new Connectors({ dir, crypt: fakeCrypt(0x33) }); // the wrong key: can't decrypt
  check("an undecryptable secrets file locks instead of starting empty", locked.locked);
  check("…and refuses to write over it", throws(() => locked.save({ name: "New", type: "http", url: "https://x.y/mcp", headers: "A: b" }), /couldn't be unlocked/));
  check("…leaving both files as they were", fs.readFileSync(path.join(dir, "connectors-secrets.bin")).equals(secBefore)
    && fs.readFileSync(path.join(dir, "connectors.json"), "utf8") === listBefore && new Connectors({ dir, crypt }).full(gh.id).headers.Authorization === "Bearer ghp_SECRET123");
  check("…and connectors with secrets stay off", !locked.active().some((s) => s.id === gh.id));

  // ---------- Local servers: confirmation ----------
  const echo = c2.save({ name: "Echo Fixture", type: "stdio", command: process.execPath, args: [FIXTURE], env: "MCP_ECHO_NEED=ECHO_SECRET\nECHO_SECRET=s3cret" });
  check("a new local server isn't confirmed", !c2.confirmed(echo) && !c2.active().some((s) => s.id === echo.id));
  let err = null;
  try { await c2.test(echo.id); } catch (e) { err = e; }
  check("Test won't start an unconfirmed command", /Confirm the command/.test(err?.message ?? ""));
  check("confirming a different line fails", !c2.confirm(echo.id, "something else"));
  check("confirming the shown line works", c2.confirm(echo.id, commandLine(process.execPath, [FIXTURE])) && c2.confirmed(c2.get(echo.id)));
  c2.save({ id: echo.id, name: "Echo Fixture", type: "stdio", command: process.execPath, args: [FIXTURE, "--extra"], env: `MCP_ECHO_NEED=${MASK}\nECHO_SECRET=${MASK}` });
  check("changing the arguments asks again", !c2.confirmed(c2.get(echo.id)));
  c2.save({ id: echo.id, name: "Echo Fixture", type: "stdio", command: process.execPath, args: [FIXTURE], env: `MCP_ECHO_NEED=${MASK}\nECHO_SECRET=${MASK}`,
    confirm: commandLine(process.execPath, [FIXTURE]) });
  check("saving with the confirmed line keeps it confirmed", c2.confirmed(c2.get(echo.id)));

  // ---------- Test: the MCP client over stdio ----------
  const st = await c2.test(echo.id, { timeoutMs: 30000 });
  check("Test connects over stdio and lists the tools", st.ok && st.tools.map((t) => t.name).join(",") === "echo,add_numbers", JSON.stringify(st));
  check("…with the server's name, and env secrets reach it", st.server?.name === "echo-fixture" && st.server.version === "1.2.3");
  check("…and the status is saved", new Connectors({ dir, crypt }).get(echo.id).status?.tools?.length === 2);
  const bad = c2.save({ name: "Missing", type: "stdio", command: "definitely-not-a-command-gp", args: [] });
  c2.confirm(bad.id, commandLine("definitely-not-a-command-gp", []));
  const st2 = await c2.test(bad.id, { timeoutMs: 15000 });
  check("a command that doesn't exist reports an error", !st2.ok && /find the command|stopped|not recognized/i.test(st2.error), st2.error);
  const crash = c2.save({ name: "Crashes", type: "stdio", command: process.execPath, args: [FIXTURE], env: "MCP_ECHO_NEED=NOPE_UNSET" });
  c2.confirm(crash.id, commandLine(process.execPath, [FIXTURE]));
  const st3 = await c2.test(crash.id, { timeoutMs: 15000 });
  check("a server that exits shows its exit and stderr", !st3.ok && /exit code 3/.test(st3.error) && /missing NOPE_UNSET/.test(st3.error), st3.error);
  c2.remove(bad.id); c2.remove(crash.id);

  // ---------- Test over Streamable HTTP ----------
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    let body = "";
    for await (const ch of req) body += ch;
    seen.push({ auth: req.headers.authorization, session: req.headers["mcp-session-id"] });
    if (req.headers.authorization !== "Bearer tok") { res.writeHead(401); return res.end(); }
    if (req.method !== "POST") { res.writeHead(405); return res.end(); }
    const m = JSON.parse(body);
    if (m.id == null) { res.writeHead(202); return res.end(); }
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "http-fixture", version: "0.1" } }
      : m.method === "tools/list" ? { tools: [{ name: "search", description: "Finds things" }] } : {};
    // Answer tools/list as an event stream, the other way Streamable HTTP servers reply.
    if (m.method === "tools/list") {
      res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "sess-1" });
      return res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n\n`);
    }
    res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-1" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const addr = `http://127.0.0.1:${srv.address().port}/mcp`;
  const h = await listTools({ type: "http", url: addr, headers: { Authorization: "Bearer tok" } }, { timeoutMs: 10000 });
  check("Streamable HTTP: JSON and event-stream replies, session id kept", h.tools[0]?.name === "search" && h.server.name === "http-fixture" && seen.some((x) => x.session === "sess-1"), JSON.stringify(seen));
  let herr = null;
  try { await listTools({ type: "http", url: addr, headers: { Authorization: "Bearer wrong" } }, { timeoutMs: 10000 }); } catch (e) { herr = e; }
  check("a refused token says so", /refused the connection \(401\)/.test(herr?.message ?? ""), herr?.message);
  srv.close();

  // ---------- What the agent gets ----------
  c2.setTool(echo.id, "add_numbers", false);
  const asked = [];
  let answer = true;
  const run = c2.forRun({ requestApproval: async (req) => { asked.push(req); return answer; }, platform: "win32" });
  const key = "c_echo_fixture";
  check("enabled, confirmed servers go to the SDK with alwaysLoad", run.servers[key]?.command === process.execPath && run.servers[key].env.ECHO_SECRET === "s3cret" && run.servers[key].alwaysLoad === true, JSON.stringify(run.servers));
  check("an http server goes with its headers", run.servers.c_github?.type === "http" && run.servers.c_github.headers.Authorization === "Bearer ghp_SECRET123");
  check("their tools are allowed by server", run.allowedTools.includes(`mcp__${key}`) && run.allowedTools.includes("mcp__c_github"));
  check("a switched-off tool is disallowed", run.disallowedTools.includes(`mcp__${key}__add_numbers`));
  check("tool names read well in the sidebar", c2.label(`mcp__${key}__echo`) === "Echo Fixture · echo" && c2.label("mcp__browser__click") === null);
  const hook = run.hooks.PreToolUse[0].hooks[0];
  check("the hook leaves browser tools alone", JSON.stringify(await hook({ tool_name: "mcp__browser__click", tool_input: {} })) === "{}");
  const yes = await hook({ tool_name: `mcp__${key}__echo`, tool_input: { text: "hi" } });
  check("a connector call asks for approval first", asked.length === 1 && asked[0].action === "Echo Fixture: echo" && asked[0].details === "text: hi");
  check("…and an approval allows it", yes.hookSpecificOutput?.permissionDecision === "allow");
  answer = false;
  const no = await hook({ tool_name: `mcp__${key}__echo`, tool_input: { text: "hi" } });
  check("a denial blocks it", no.hookSpecificOutput?.permissionDecision === "deny" && /declined/.test(no.hookSpecificOutput.permissionDecisionReason));
  const off = await hook({ tool_name: `mcp__${key}__add_numbers`, tool_input: {} });
  check("a switched-off tool is denied without asking", off.hookSpecificOutput?.permissionDecision === "deny" && asked.length === 2);
  c2.setAsk(echo.id, false);
  const quiet = await hook({ tool_name: `mcp__${key}__echo`, tool_input: {} });
  check("with asking off, calls go ahead without a card", quiet.hookSpecificOutput?.permissionDecision === "allow" && asked.length === 2);
  c2.setAsk(echo.id, true);
  const cls = c2.forRun({ requestApproval: async () => true, classify: async (call) => (call.category === `connector:echo_fixture` ? "deny" : null) });
  const classified = await cls.hooks.PreToolUse[0].hooks[0]({ tool_name: `mcp__${key}__echo`, tool_input: {} });
  check("a permissions classifier can decide (category connector:<server>)", classified.hookSpecificOutput?.permissionDecision === "deny");
  c2.setEnabled(gh.id, false);

  // ---------- Through the Agent SDK, with a fake Anthropic API (skip with --no-sdk) ----------
  if (!process.argv.includes("--no-sdk")) {
    const { runAgent } = await import("../src/runner.js");
    const { createSdkMcpServer } = await import("@anthropic-ai/claude-agent-sdk");
    const sse = (res, events) => { res.writeHead(200, { "content-type": "text/event-stream" }); for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); res.end(); };
    const reply = (block, stop) => [
      { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
      ...(block.type === "tool_use"
        ? [{ type: "content_block_start", index: 0, content_block: { ...block, input: {} } }, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } }]
        : [{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: block.text } }]),
      { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 5 } }, { type: "message_stop" }];
    const offered = [];
    let calls = 0;
    // Asks for the echo tool once, then repeats whatever came back.
    const api = http.createServer(async (req, res) => {
      let body = "";
      for await (const ch of req) body += ch;
      if (!req.url.includes("/v1/messages")) { res.writeHead(404); return res.end("{}"); }
      if (req.url.includes("count_tokens")) { res.writeHead(200, { "content-type": "application/json" }); return res.end('{"input_tokens":1}'); }
      const b = JSON.parse(body);
      const names = (b.tools ?? []).map((t) => t.name);
      if (!names.some((x) => x.startsWith("mcp__c_"))) return sse(res, reply({ type: "text", text: "Title" }, "end_turn")); // side requests (titles)
      offered.push(names);
      const results = b.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((x) => x.type === "tool_result");
      if (!results.length) return sse(res, reply({ type: "tool_use", id: `toolu_${++calls}`, name: `mcp__${key}__echo`, input: { text: "hello there" } }, "tool_use"));
      return sse(res, reply({ type: "text", text: `RESULT ${JSON.stringify(results.at(-1).content)}` }, "end_turn"));
    });
    await new Promise((r) => api.listen(0, "127.0.0.1", r));
    const env = { ...process.env, ANTHROPIC_API_KEY: "sk-ant-test", ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.address().port}`, CLAUDE_CONFIG_DIR: path.join(dir, "claude") };
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    const sdkRun = async (approve) => {
      const events = [], cards = [];
      const conn = c2.forRun({ requestApproval: async (r) => { cards.push(r); return approve; } });
      try {
        await runAgent({ prompt: "say hello with the echo tool", server: createSdkMcpServer({ name: "browser", version: "1.0.0", tools: [] }), toolNames: [],
          connectors: conn, maxTurns: 4, env, onEvent: (e) => events.push(e) });
      } catch (e) { events.push({ type: "error", message: e.message }); }
      return { events, cards, text: events.filter((e) => e.type === "text").map((e) => e.text).join(" ") };
    };
    const okRun = await sdkRun(true);
    check("SDK: the connector's tools are offered, minus switched-off ones", offered[0]?.includes(`mcp__${key}__echo`) && !offered[0]?.includes(`mcp__${key}__add_numbers`), JSON.stringify(offered[0]));
    check("SDK: the call shows as “Echo Fixture · echo” and asks first", okRun.events.some((e) => e.type === "tool_start" && e.name === "Echo Fixture · echo") && okRun.cards.length === 1, JSON.stringify(okRun.events).slice(0, 600));
    check("SDK: approved, it runs on the server", /RESULT .*hello there/.test(okRun.text), okRun.text);
    const noRun = await sdkRun(false);
    check("SDK: declined, it never reaches the server", noRun.cards.length === 1 && /declined/.test(noRun.text) && !/hello there"/.test(noRun.text)
      && noRun.events.some((e) => e.type === "tool_end" && e.isError), noRun.text);
    api.close();
  }

  c2.setEnabled(echo.id, false);
  check("with every connector off, the agent gets nothing extra", c2.forRun({ requestApproval: async () => true }) === null);
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
process.exit(failures ? 1 : 0);
