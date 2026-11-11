// End-to-end test of ghost://studio (electron/studio.js, ui/studio.*) in the real app, on a throwaway git
// project, with a scripted stand-in for the AI (an OpenAI-compatible server set up as "Ollama"):
//   the page opens the project · the tree · Monaco opens a file · edit + Ctrl+S saves it to disk ·
//   search · git shows the change · a real terminal runs a command · paths can't leave the project ·
//   requests need the token · the agent reads with studio_read and writes only after approval · Ask Ghost.
//   node test/e2e-studio.js
import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-studio-"));
const userData = path.join(dir, "profile");
const proj = path.join(dir, "proj");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(path.join(proj, "src"), { recursive: true });
fs.writeFileSync(path.join(proj, "README.md"), "# Demo\n");
fs.writeFileSync(path.join(proj, "src", "app.js"), "export function add(a, b) {\n  return a + b;\n}\n// NEEDLE_42\n");
fs.writeFileSync(path.join(dir, "outside.txt"), "secret outside the project");
const gitq = (...a) => execFileSync("git", ["-C", proj, ...a], { stdio: "ignore" });
gitq("init", "-q"); gitq("-c", "user.email=t@t", "-c", "user.name=t", "add", "-A"); gitq("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open", planMode: "never", showMeMuted: true, studio: { recent: [proj], last: proj } }));

const tasks = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const textOf = (m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""));
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (!req.url.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body);
  if (!b.tools) return reply(res, { content: "ok" });
  const msgs = b.messages;
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
  if (!results.length) tasks.push(task);
  if (/READIT/.test(task)) return results.length ? reply(res, { content: `RESULT ${textOf(results[0]).replace(/\s+/g, " ").slice(0, 300)}` }) : reply(res, call("studio_read", { path: "src/app.js" }));
  if (/WRITEIT/.test(task)) return results.length ? reply(res, { content: `RESULT ${textOf(results[0]).replace(/\s+/g, " ").slice(0, 200)}` }) : reply(res, call("studio_write", { path: "notes/todo.md", content: "- written by the agent\n" }));
  return reply(res, { content: "Looked at it." });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_OLLAMA_BASE: `${web}/v1` },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };

let browser, ui;
const pages = () => browser.contexts().flatMap((c) => c.pages());
const pageWhere = (test) => until(async () => pages().find((p) => test(p.url())));
const logText = () => ui.locator("#log").innerText();

try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  await ui.mouse.move(4, 400);
  await ui.locator(".gp-tab").first().click();
  await ui.fill("#address", "ghost://studio");
  await ui.press("#address", "Enter");
  const st = await pageWhere((u) => u.startsWith("ghost://studio"));
  check("ghost://studio opens in a tab", !!st);
  await st.waitForLoadState("domcontentloaded");

  // ---------- The project and the tree ----------
  check("it opens the last project", await until(async () => (await st.textContent("#project-name")) === proj), await st.textContent("#project-name").catch(() => ""));
  check("the tree lists the project's files (not .git)", await until(async () => { const t = await st.locator("#tree").innerText(); return t.includes("README.md") && t.includes("src") && !t.includes(".git"); }), await st.locator("#tree").innerText().catch(() => ""));

  // ---------- Monaco ----------
  check("the Monaco editor loads", await until(() => st.evaluate(() => !!window.monaco?.editor?.getEditors?.().length), 30000), appLog.join("").slice(-600));
  await st.locator('.st-row-item[data-path="src"]').click();
  await until(async () => (await st.locator('.st-row-item[data-path="src/app.js"]').count()) > 0);
  await st.locator('.st-row-item[data-path="src/app.js"]').click();
  check("clicking a file opens it in a tab", await until(async () => (await st.evaluate(() => window.monaco.editor.getModels().map((m) => m.getValue()).join("\n"))).includes("NEEDLE_42")));
  check("…with its name on the tab", (await st.locator(".st-tab[aria-selected=true]").innerText()).includes("app.js"));

  // ---------- Edit and save with Ctrl+S ----------
  await st.click("#editor .view-lines");
  await st.keyboard.press("Control+End");
  await st.keyboard.type("// edited in Studio\n");
  check("an edit marks the tab unsaved", await until(async () => (await st.locator(".st-tab.is-dirty").count()) === 1));
  await st.keyboard.press("Control+s");
  check("Ctrl+S saves the file to disk (not the browser's Save page)", await until(async () => fs.readFileSync(path.join(proj, "src", "app.js"), "utf8").includes("// edited in Studio")), fs.readFileSync(path.join(proj, "src", "app.js"), "utf8"));
  check("…and the tab is clean again", await until(async () => (await st.locator(".st-tab.is-dirty").count()) === 0));

  // ---------- Search and git ----------
  await st.click('.st-side-tabs [data-pane="search"]');
  await st.fill("#search-q", "needle_42");
  await st.press("#search-q", "Enter");
  check("search finds the line", await until(async () => (await st.locator("#search-hits").innerText()).includes("src/app.js:4")), await st.locator("#search-note").innerText().catch(() => ""));
  await st.click('.st-side-tabs [data-pane="git"]');
  check("git shows the branch and the changed file", await until(async () => { const t = await st.locator("#pane-git").innerText(); return /On (master|main)/.test(t) && t.includes("src/app.js"); }), await st.locator("#pane-git").innerText().catch(() => ""));

  // ---------- Terminal ----------
  await st.click("#term-btn");
  check("the terminal opens", await until(() => st.locator("#term-box .xterm").isVisible(), 10000));
  await sleep(800);
  await st.click("#term-box .xterm");
  await st.keyboard.type("echo STUDIO_OK_$((40+2)) && pwd\n");
  const termText = () => st.evaluate(() => { const t = [...window.__studio.terms.values()][0]; if (!t) return ""; const b = t.xterm.buffer.active; let s = ""; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) ?? "") + "\n"; return s; });
  check("a command runs in a real shell", await until(async () => (await termText()).includes("STUDIO_OK_42"), 15000), await termText());
  check("…in the project folder", (await termText()).includes(proj));

  // ---------- Safety ----------
  const escape = await st.evaluate(() => window.__studio.api("read", { path: "../outside.txt" }).then((r) => JSON.stringify(r), (e) => `error: ${e.message}`));
  check("a path outside the project is refused", /^error: Not in the project/.test(escape), escape);
  fs.symlinkSync(path.join(dir, "outside.txt"), path.join(proj, "link.txt"));
  const viaLink = await st.evaluate(() => window.__studio.api("read", { path: "link.txt" }).then((r) => JSON.stringify(r), (e) => `error: ${e.message}`));
  check("…also through a symlink", /^error: Not in the project/.test(viaLink), viaLink);
  fs.rmSync(path.join(proj, "link.txt"));
  const noToken = await st.evaluate(() => fetch("ghost://studio/read?path=README.md").then((r) => r.text()));
  check("a request without the token gets no file", !noToken.includes("# Demo"), noToken.slice(0, 200));

  // ---------- The agent ----------
  await ui.fill("#prompt", "READIT please");
  await ui.press("#prompt", "Enter");
  check("the agent reads the open project with studio_read", await until(async () => /RESULT .*src\/app\.js.*NEEDLE_42/.test(await logText()), 20000), (await logText()).slice(-500));
  await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 15000);
  await ui.fill("#prompt", "WRITEIT now");
  await ui.press("#prompt", "Enter");
  const card = ui.locator("#log .gp-approve").last();
  check("studio_write asks first", await until(() => card.isVisible(), 20000) && (await card.innerText()).includes("notes/todo.md"), (await logText()).slice(-400));
  check("…and nothing is written yet", !fs.existsSync(path.join(proj, "notes", "todo.md")));
  await card.locator("button.gp-btn-primary").click();
  check("…then writes the file once approved", await until(async () => fs.existsSync(path.join(proj, "notes", "todo.md")), 15000));
  await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 15000);

  // ---------- Ask Ghost ----------
  await st.bringToFront();
  await st.click("#ask-btn");
  await st.fill("#ask-q", "What does add do?");
  await st.click("#ask-go");
  check("Ask Ghost sends the question to the sidebar with the project", !!(await until(async () => tasks.find((t) => t.includes("What does add do?") && t.includes("Asked from Ghost Studio") && t.includes(proj)), 20000)), tasks.at(-1)?.slice(0, 300));

  if (process.env.GP_SHOT) { const c = await st.context().newCDPSession(st); const { data } = await c.send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(process.env.GP_SHOT, "studio.png"), Buffer.from(data, "base64")); await c.detach(); }
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  fs.rmSync(dir, { recursive: true, force: true });
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} check(s) failed` : "\nAll Studio checks passed");
process.exit(failures ? 1 : 0);
