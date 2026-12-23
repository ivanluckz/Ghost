// End-to-end test of a task that loses the internet halfway, in the real app with a scripted stand-in for the AI
// (src/internet.js, src/wait-steps.js): the sidebar shows it waiting, what you type meanwhile is queued, it goes on by
// itself where it was, and Stop ends the waiting. The AIs one by one: test/internet.js.
//   node test/e2e-internet.js        SHOTS=<folder> also takes a picture while it waits
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-internet-"));
const userData = path.join(dir, "profile");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false, planMode: "never", agentMode: "auto", sidebarOpen: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };

// The internet: the AI and the place the app asks whether there is any. While it's down both hang up.
let down = false;
const asked = []; // the conversations the AI was sent
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  const json = (data) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
  if (u.pathname === "/page") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><title>p</title><p>page</p>"); } // a page of this computer
  if (down) return req.socket.destroy();
  if (u.pathname === "/line") { res.writeHead(204); return res.end(); }
  if (u.pathname === "/v1/models") return json({ data: [{ id: "fake-model" }] });
  const b = JSON.parse(body || "{}");
  const reply = (message) => json({ choices: [{ message: { role: "assistant", ...message } }] });
  if (!b.tools) return reply({ content: "ok" });
  asked.push(b.messages);
  const at = b.messages.findLastIndex((m) => m.role === "user" && !/^\[Note from Ghost-Prime/.test(m.content));
  const opened = b.messages.slice(at + 1).some((m) => m.role === "tool");
  if (/^open/.test(b.messages[at].content) && !opened) {
    down = true; // right after this answer
    return reply({ content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "navigate", arguments: JSON.stringify({ url: `${web}/page?n=1` }) } }] });
  }
  return reply({ content: `DONE ${b.messages[at].content}` });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, GP_USER_DATA: userData, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_LOCK_HELLO: "0", GP_CUSTOM_BASE: `${web}/v1`, DISCORD_BOT_TOKEN: "",
    GHOST_ONLINE_CHECK_URL: `${web}/line`, GHOST_ONLINE_CHECK_SECONDS: "0.5" },
});
const log = [];
app.stderr.on("data", (d) => log.push(String(d)));
let browser = null;
try {
  const portFile = path.join(userData, "DevToolsActivePort");
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const ui = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/index.html")));
  check("app starts", !!ui, log.join("").slice(-500));
  await until(async () => (await ui.locator("#prompt").count()) > 0);
  await sleep(1200);
  await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), `${web}/page?n=start`);
  await sleep(1500);
  const running = () => ui.evaluate(() => document.body.classList.contains("is-running"));
  const type = async (text) => { await ui.fill("#prompt", text); await ui.press("#prompt", "Enter"); };
  const rows = () => ui.locator(".gp-step").evaluateAll((l) => l.map((e) => `${e.classList.contains("is-run") ? "…" : e.classList.contains("is-done") ? "✓" : "✗"} ${e.querySelector(".gp-step-txt").textContent.trim()}`));
  const text = () => ui.locator(".gp-msg-agent").allInnerTexts().then((l) => l.join(" | "));

  await type("open the page");
  check("gone halfway: the sidebar shows that it waits for the internet", !!(await until(async () => (await rows()).at(-1) === "… Waiting for the internet", 30000)), JSON.stringify(await rows()));
  check("…and the task is still running, with no error", (await running()) && !(await ui.locator(".gp-note-err").count()));
  await type("and then this");
  check("what you type meanwhile is queued", (await ui.locator("#msg-queue .gp-queue-item").count()) === 1);
  if (process.env.SHOTS) { await sleep(700); await ui.screenshot({ path: path.join(process.env.SHOTS, "browser-waiting.png") }); }
  const before = asked.length;
  await sleep(1500);
  check("nothing is sent while there is none", asked.length === before);
  down = false;
  check("back online it goes on by itself", !!(await until(async () => /DONE open the page/.test(await text()), 15000)), await text());
  const opened = asked.at(before)?.filter((m) => m.role === "tool").length;
  check("…where it was: the page isn't opened a second time", (await rows()).filter((r) => /Opening/.test(r)).length === 1 && opened === 1, JSON.stringify(await rows()));
  check("…and the AI knows how long it took", /no internet from/.test(JSON.stringify(asked[before])));
  check("the waiting ends with a tick", (await rows()).includes("✓ Waiting for the internet"), JSON.stringify(await rows()));
  check("the queued message goes after it", !!(await until(async () => /DONE and then this/.test(await text()), 15000)), await text());
  await until(async () => !(await running()), 10000);

  const sent = asked.length;
  down = true;
  await type("never mind");
  await until(async () => (await rows()).at(-1) === "… Waiting for the internet", 15000);
  await ui.click("#send"); // empty box: Stop
  check("Stop ends the waiting", !!(await until(async () => !(await running()), 10000)) && (await rows()).at(-1) === "✗ Waiting for the internet", JSON.stringify(await rows()));
  down = false;
  await sleep(2500);
  check("…and nothing goes out later", asked.length === sent);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(500);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
console.log(failures ? `\n${failures} failed` : "\nAll passed");
process.exit(failures ? 1 : 0);
