// End-to-end test of the agent pausing itself (pause_for: "wait 4 minutes, then carry on") in the real
// app, with a scripted stand-in AI (an OpenAI-compatible server set up as a custom provider):
//   a countdown card appears in the chat · when it ends the agent is told and carries on · Continue now
//   ends it early · Stop during a pause stops the run · "until" in the past means tomorrow, too far refuses.
//   node test/e2e-pause.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-pause-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false,agentMode: "auto" }));

// ---------- The fake AI: each task word picks a script ----------
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const results = {}; // task word → the tool results it got
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (!u.pathname.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body);
  if (!b.tools) return reply(res, { content: "ok" });
  const msgs = b.messages;
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const got = msgs.slice(at + 1).filter((m) => m.role === "tool").map((m) => String(m.content));
  const word = task.match(/PAUSE\w+/)?.[0] ?? "";
  results[word] = got;
  if (word === "PAUSESHORT") return got.length ? reply(res, { content: `Carried on. ${got.at(-1)}` }) : reply(res, call("pause_for", { seconds: 4, reason: "Waiting for the export to finish", then: "download the file" }));
  if (word === "PAUSESKIP" || word === "PAUSESTOP") return got.length ? reply(res, { content: `Carried on. ${got.at(-1)}` }) : reply(res, call("pause_for", { minutes: 10, reason: "Checking again in 10 minutes" }));
  if (word === "PAUSEFAR") return got.length ? reply(res, { content: `Answer: ${got.at(-1)}` }) : reply(res, call("pause_for", { minutes: 600, reason: "Much later" }));
  return reply(res, { content: "ok" });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_CUSTOM_BASE: `${web}/v1`, DISCORD_BOT_TOKEN: "" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900)}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000, step = 250) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); } return null; };

let browser;
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  const ui = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/index.html")));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  const ask = async (text) => { await ui.fill("#prompt", text); await ui.press("#prompt", "Enter"); };
  const agentText = async () => (await ui.locator(".gp-msg-agent").allTextContents()).join(" | ");
  const idle = () => until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running") || !!document.querySelector("#stop:not([hidden])"))), 20000);

  // 1. A short pause: the card counts down, then the agent is told and carries on.
  await ask("PAUSESHORT export my data");
  const card = ui.locator(".gp-timer").last();
  check("a countdown card appears in the chat", !!(await until(() => card.isVisible(), 10000)));
  check("…with what it's waiting for and what's next", /Waiting for the export to finish/.test(await card.textContent()) && /Then: download the file/.test(await card.textContent()), await card.textContent());
  check("…and the time left", /0:0[1-4]/.test(await ui.locator(".gp-timer-left").last().textContent()), await ui.locator(".gp-timer-left").last().textContent());
  if (process.env.GP_SHOT) await card.screenshot({ path: path.join(process.env.GP_SHOT, "pause-card.png") }).catch(() => {});
  check("when it ends the card says so", !!(await until(async () => /Waited · carrying on/.test(await card.textContent()), 10000)), await card.textContent());
  check("…and the agent carries on, told the wait is over", !!(await until(async () => /Carried on\. The wait is over \(0:0[3-5]\)/.test(await agentText()), 10000)), await agentText());
  check("…with what it planned to do next", /download the file/.test(results.PAUSESHORT?.at(-1) ?? ""), results.PAUSESHORT?.at(-1));
  await idle();

  // 2. Continue now ends a long pause early.
  await ask("PAUSESKIP check the price");
  const card2 = ui.locator(".gp-timer").last();
  await until(async () => /Checking again in 10 minutes/.test(await card2.textContent()), 10000);
  check("a 10-minute pause shows 10 minutes", /9:5\d|10:00/.test(await ui.locator(".gp-timer-left").last().textContent()), await ui.locator(".gp-timer-left").last().textContent());
  await card2.locator(".gp-timer-skip").click();
  check("Continue now ends it early", !!(await until(async () => /Ended early/.test(await card2.textContent()), 5000)), await card2.textContent());
  check("…and the agent carries on, told the user ended it", !!(await until(async () => /ended the wait early/.test(await agentText()), 10000)), await agentText());
  await idle();

  // 3. Stop during a pause stops the run.
  await ask("PAUSESTOP watch the inbox");
  const card3 = ui.locator(".gp-timer").last();
  await until(async () => (await ui.locator(".gp-timer").count()) >= 3 && !(await card3.getAttribute("data-resolved")), 10000);
  await sleep(500);
  await ui.keyboard.press("Escape");
  await ui.evaluate(() => document.querySelector("#stop")?.click());
  check("Stop during a pause ends it", !!(await until(async () => /Stopped/.test(await card3.textContent()), 8000)), await card3.textContent());
  check("…and the run stops (no carrying on)", !(/Carried on\.[^|]*stopped/i.test(await agentText())));
  await idle();

  // 4. Too far away: it's told to schedule it instead.
  await ask("PAUSEFAR do it tonight");
  check("a wait over 3 hours is refused with schedule_task instead", !!(await until(async () => /Answer: .*schedule_task/.test(await agentText()), 15000)), await agentText());

  check("no errors in the app log", !/Uncaught|TypeError|ReferenceError/.test(appLog.join("")), (appLog.join("").match(/(Uncaught|TypeError|ReferenceError)[^\n]*/) ?? [""])[0]);
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll pause checks passed");
process.exit(failures ? 1 : 0);
