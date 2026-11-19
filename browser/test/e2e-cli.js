// End-to-end test of the ghost CLI (../cli) driving this browser (electron/cli-server.js, cli-setup.js) in the
// real app, with a scripted stand-in for the AI. Its own socket folder and appData, so it never touches
// the user's real browser or CLI files:
//   the connection file and owner-only socket/token · a wrong token is refused · ghost status · ghost open
//   (a file → Studio on that project and file) · ghost browse · ghost ask streams the run · approvals:
//   declined without a terminal, allowed with --yes · ghost stop.
//   node test/e2e-cli.js
import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-cli-"));
const userData = path.join(dir, "profile"), appData = path.join(dir, "appData"), run = path.join(dir, "run"), proj = path.join(dir, "proj");
for (const d of [userData, appData, run, path.join(proj, "src")]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
fs.writeFileSync(path.join(proj, "src", "app.js"), "export const add = (a, b) => a + b;\n// NEEDLE_7\n");
execFileSync("git", ["-C", proj, "init", "-q"]);
const portFile = path.join(userData, "DevToolsActivePort");
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open", planMode: "never", showMeMuted: true }));
const GHOST = path.resolve("../cli/bin/ghost");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const textOf = (m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""));
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (req.url === "/page") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<title>CLI page</title><h1>hi</h1>"); }
  if (!req.url.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body);
  if (!b.tools) return reply(res, { content: "ok" });
  const msgs = b.messages;
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
  if (/READIT/.test(task)) return results.length ? reply(res, { content: `RESULT ${textOf(results[0]).replace(/\s+/g, " ").slice(0, 200)}` }) : reply(res, call("studio_read", { path: "src/app.js" }));
  if (/WRITEIT/.test(task)) return results.length ? reply(res, { content: `RESULT ${textOf(results[0]).replace(/\s+/g, " ").slice(0, 120)}` }) : reply(res, call("studio_write", { path: "notes.md", content: "from the CLI\n" }));
  return reply(res, { content: "Hello from the browser." });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_OLLAMA_BASE: `${web}/v1`, GP_MCP_APPDATA: appData, GP_CLI_SOCK_DIR: run },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

// The real CLI, pointed at this test's appData (XDG_CONFIG_HOME) and with no Ghost Studio around.
const ghost = (args, { input = "" } = {}) => new Promise((resolve) => {
  const p = spawn(process.execPath, [GHOST, ...args], { env: { ...env, XDG_CONFIG_HOME: appData, XDG_RUNTIME_DIR: run, HOME: dir, GHOST_SOCK: "", GHOST_TOKEN_FILE: "" } });
  let out = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  p.stdin.end(input);
  const t = setTimeout(() => p.kill(), 40000);
  p.on("close", (code) => { clearTimeout(t); resolve({ code, out }); });
});

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };

let browser;
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  const pages = () => browser.contexts().flatMap((c) => c.pages());

  // ---------- The connection ----------
  const connFile = path.join(appData, "Ghost-Prime Link", "browser-cli.json");
  const conn = await until(async () => fs.existsSync(connFile) && JSON.parse(fs.readFileSync(connFile, "utf8")), 15000);
  check("the browser writes its CLI connection file", !!conn && conn.sock.startsWith(run) && conn.pid > 0, JSON.stringify(conn));
  const mode = (p) => fs.statSync(p).mode & 0o777;
  check("…owner-only: the file, the token and the socket", !!conn && mode(connFile) === 0o600 && mode(conn.tokenFile) === 0o600 && mode(conn.sock) === 0o600, conn && [mode(connFile), mode(conn.tokenFile), mode(conn.sock)].map((m) => m.toString(8)).join(" "));
  const wrong = await new Promise((resolve) => {
    const s = net.connect(conn.sock, () => s.write(JSON.stringify({ type: "hello", token: "nope", protocol: 1 }) + "\n"));
    let got = ""; s.on("data", (d) => (got += d)); s.on("close", () => resolve(got)); s.on("error", () => resolve(got));
  });
  check("a wrong token is refused", /bad token/.test(wrong) && !/ready/.test(wrong), wrong);

  // ---------- status, open, browse ----------
  const st = await ghost(["status", "--json"]);
  const sj = (() => { try { return JSON.parse(st.out); } catch { return null; } })();
  check("ghost status sees the browser", sj?.browser?.version && sj.browser.agent?.status === "idle", st.out);
  const op = await ghost(["open", `${path.join(proj, "src", "app.js")}:2`, "--browser"]);
  check("ghost open <file:line> answers", op.code === 0 && /opened file/.test(op.out), op.out);
  const studio = await until(async () => pages().find((p) => p.url().startsWith("ghost://studio")), 15000);
  check("…Studio opens on that file's project", !!studio && (await until(async () => (await studio.textContent("#project-name")) === proj)), studio && (await studio.textContent("#project-name").catch(() => "")));
  check("…with the file open", !!(await until(async () => (await studio.evaluate(() => window.__studio?.current)) === "src/app.js", 30000)));
  const br = await ghost(["browse", `${web}/page`, "--browser"]);
  check("ghost browse opens a tab", br.code === 0 && !!(await until(async () => pages().find((p) => p.url() === `${web}/page`))), br.out);

  // ---------- ask ----------
  const a1 = await ghost(["ask", "READIT the file", "--browser"]);
  check("ghost ask streams the run: the step and the answer", a1.code === 0 && /▸ studio_read/.test(a1.out) && /RESULT .*NEEDLE_7/.test(a1.out) && /— done/.test(a1.out), a1.out);
  const a2 = await ghost(["ask", "WRITEIT now", "--browser"]);
  check("an approval with no terminal to answer it is declined", /┌ STUDIO: Create notes\.md/.test(a2.out) && /✗ declined/.test(a2.out) && !fs.existsSync(path.join(proj, "notes.md")), a2.out);
  const a3 = await ghost(["ask", "WRITEIT again", "--browser", "--yes"]);
  check("--yes allows it, and the file is written", /✓ allowed/.test(a3.out) && fs.existsSync(path.join(proj, "notes.md")), a3.out);
  const sp = await ghost(["stop", "--browser"]);
  check("ghost stop answers", sp.code === 0 && /stopped/.test(sp.out), sp.out);
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  // The app may still be writing its profile as it exits: retry, and never let cleanup fail the run.
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} check(s) failed` : "\nAll CLI checks passed");
process.exit(failures ? 1 : 0);
