// End-to-end test of the agent's PLAN / AUTO / FULL modes (electron/agent-mode.js, ui/fx-mode.js) in the
// real app, with a scripted stand-in for the AI (an OpenAI-compatible server set up as "Ollama"):
//   the Mode row and Shift+Tab · the tag while it isn't Auto · the setting is saved · PLAN refuses a
//   click and the AI is told it's read-only · AUTO shows the approval card · FULL approves by itself and
//   says so in the sidebar · FULL still shows the card for a saved login.
//   node test/e2e-agent-mode.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-mode-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open", planMode: "never", showMeMuted: true }));

const tasks = []; // what the fake agent was asked, with the mode note in front
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const textOf = (m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""));

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (!req.url.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body);
  const msgs = b.messages;
  if (!b.tools) return reply(res, { content: "ok" });
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
  if (!results.length) tasks.push(task);
  const step = (name, args) => (results.length ? reply(res, { content: `RESULT ${textOf(results[0]).replace(/\s+/g, " ").slice(0, 200)}` }) : reply(res, call(name, args)));
  if (/TRYCLICK/.test(task)) return step("click", { ref: "e1" });
  if (/TRYAPPROVE/.test(task)) return step("request_approval", { action: "Place order for USB-C hub", details: "Price: $19" });
  if (/TRYMEMORY/.test(task)) return step("remember", { fact: "Likes aisle seats" });
  return reply(res, { content: "Hello." });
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
const pageWhere = (test) => until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => test(p.url())));
const isRunning = () => ui.evaluate(() => document.body.classList.contains("is-running"));
const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")).agentMode; } catch { return null; } };
const logText = () => ui.locator("#log").innerText();
async function ask(text) {
  await until(async () => !(await isRunning()), 20000);
  await ui.fill("#prompt", text);
  await ui.press("#prompt", "Enter");
}

try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  await until(async () => (await ui.locator("#mode-toggle").count()) > 0);

  // ---------- The switch ----------
  await ui.click("#composer-opts");
  check("the Mode row sits in the composer's options, on Auto", await until(() => ui.locator("#mode-toggle").isVisible()) && (await ui.textContent("#mode-toggle .gp-mode-v")) === "Auto", await ui.textContent("#mode-toggle"));
  check("no mode tag while it's Auto", await ui.locator("#tag-mode").isHidden());
  await ui.click("#mode-toggle");
  check("clicking the row goes to Full", (await ui.textContent("#mode-toggle .gp-mode-v")) === "Full");
  await ui.keyboard.press("Escape");
  check("…and the FULL tag shows in the composer row", await until(async () => (await ui.locator("#tag-mode").isVisible()) && (await ui.textContent("#tag-mode")) === "FULL"));
  await ui.focus("#prompt");
  await ui.keyboard.press("Shift+Tab");
  check("Shift+Tab in the composer goes on to Plan", (await ui.textContent("#tag-mode")) === "PLAN" && (await ui.evaluate(() => document.activeElement?.id)) === "prompt");
  check("the mode is saved", !!(await until(async () => saved() === "plan", 5000)), saved());

  // ---------- PLAN: only looks ----------
  await ask("TRYCLICK the Buy button");
  check("PLAN: the AI is told it's read-only", !!(await until(async () => tasks.find((t) => t.includes("TRYCLICK") && t.startsWith("PLAN mode is ON")), 15000)), tasks.at(-1)?.slice(0, 200));
  check("PLAN: the click is refused, not done", !!(await until(async () => /RESULT .*PLAN mode is on/.test(await logText()), 20000)), (await logText()).slice(-600));
  check("PLAN: no approval card", (await ui.locator("#log .gp-approve").count()) === 0);

  // ---------- AUTO: asks ----------
  await ui.click("#tag-mode");
  check("clicking the tag goes back to Auto", await until(async () => (await ui.locator("#tag-mode").isHidden()) && saved() === "auto", 5000));
  await ask("TRYAPPROVE the order");
  const card = ui.locator("#log .gp-approve").last();
  check("AUTO: the approval card shows", await until(() => card.isVisible(), 20000), (await logText()).slice(-400));
  check("AUTO: the AI gets no mode note", !!tasks.find((t) => t.includes("TRYAPPROVE") && !/mode is ON/.test(t)));
  await card.locator("button.gp-btn-primary").click();
  check("…and goes ahead once approved", !!(await until(async () => /RESULT Approved/.test(await logText()), 20000)), (await logText()).slice(-400));

  // ---------- FULL: doesn't ask, says so ----------
  await ui.focus("#prompt");
  await ui.keyboard.press("Shift+Tab");
  check("Shift+Tab from Auto is Full", (await ui.textContent("#tag-mode")) === "FULL");
  if (process.env.GP_SHOT) { // a look at the composer: GP_SHOT=<folder>
    const shot = async (name) => { const c = await ui.context().newCDPSession(ui); const { data } = await c.send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(process.env.GP_SHOT, name), Buffer.from(data, "base64")); await c.detach(); };
    await shot("mode-full-tag.png");
    await ui.click("#composer-opts"); await sleep(400); await shot("mode-options.png"); await ui.keyboard.press("Escape"); await ui.focus("#prompt");
  }
  const cardsBefore = await ui.locator("#log .gp-approve").count();
  await ask("TRYAPPROVE again please");
  check("FULL: the AI is told to be exact", !!(await until(async () => tasks.find((t) => t.includes("TRYAPPROVE again") && t.startsWith("FULL mode is ON")), 15000)));
  check("FULL: approved without a card", !!(await until(async () => /RESULT Approved/.test((await logText()).split("TRYAPPROVE again").at(-1)), 20000)) && (await ui.locator("#log .gp-approve").count()) === cardsBefore,
    (await logText()).slice(-500));
  check("FULL: the sidebar says what it approved", /Full mode approved: Place order for USB-C hub/.test(await logText()), (await logText()).slice(-500));

  // ---------- FULL still asks for memory ----------
  await ask("TRYMEMORY now");
  const mem = ui.locator("#log .gp-approve").last();
  check("FULL: a memory write still shows its card", await until(async () => (await ui.locator("#log .gp-approve").count()) > cardsBefore && (await mem.innerText()).includes("aisle seats"), 20000), (await logText()).slice(-400));
  await mem.locator("button.gp-btn-glass").click();
  check("…and declining it holds", !!(await until(async () => /RESULT The user declined/.test((await logText()).split("TRYMEMORY").at(-1)), 20000)), (await logText()).slice(-400));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(600);
  fs.rmSync(dir, { recursive: true, force: true });
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} check(s) failed` : "\nAll agent mode checks passed");
process.exit(failures ? 1 : 0);
