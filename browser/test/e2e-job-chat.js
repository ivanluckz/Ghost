// End-to-end test of a background task's chat in the Tasks drawer, in the real app, with a scripted
// stand-in for the AI (an OpenAI-compatible server set up as "Ollama", like test/e2e-permissions.js),
// so there are no real model calls. One task: it says something and opens a page (both show in its
// chat), keeps working (a note typed in the chat reaches it with its next step), asks a question (the chat
// opens by itself and its box answers), wants approval to place an order (the chat shows what led up
// to it; a message sent instead declines the step and reaches the agent), finishes, and then takes a
// follow-up that carries on the same conversation.
//   node test/e2e-job-chat.js        (GP_SHOTS=<dir> keeps screenshots)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-jobchat-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
const shots = process.env.GP_SHOTS || null;
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open", planMode: "never" }));

const seen = []; // what the fake AI was sent: { task, last } per call
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args, content = "") => ({ content, tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const refOf = (snap, label) => snap.match(new RegExp(`\\[(e\\d+)\\][^\\n]*"${label}"`))?.[1];
let web = "";
// The fake AI holds a reply until the test has done its part (at most 30 s), so nothing depends on timing.
const gates = {};
const gate = (k) => new Promise((r) => { if (gates[k] === true) return r(); gates[k] = r; setTimeout(r, 30000); });
const open = (k) => { if (typeof gates[k] === "function") gates[k](); gates[k] = true; };

const SHOP = `<!doctype html><title>Test shop</title><h1>Cart</h1><p>USB hub · $24.99</p><button>Place order</button>`;

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/shop") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(SHOP); }
  if (!req.url.startsWith("/v1/")) { res.writeHead(404); return res.end("not found"); }
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  const b = JSON.parse(body);
  if (!b.tools) return reply(res, { content: "ok" }); // one-shot completions (titles…)
  const msgs = b.messages;
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const results = msgs.slice(at + 1).filter((m) => m.role === "tool").map((m) => String(m.content ?? ""));
  const last = results.at(-1) ?? "";
  seen.push({ task, last, n: results.length });
  if (task.startsWith("FOLLOW:")) { // the follow-up: the same conversation, so the first turn is still in it
    return reply(res, { content: `FOLLOWUP earlier=${msgs.some((m) => typeof m.content === "string" && m.content.includes("CHATBG"))}` });
  }
  if (task.includes("CHATBG")) {
    if (results.length === 0) return reply(res, call("navigate", { url: `${web}/shop` }, "Let me open the shop first."));
    if (results.length === 1) { await gate("note"); return reply(res, call("snapshot", {})); } // (the test sends a note while it thinks)
    if (results.length === 2) { await gate("closed"); return reply(res, call("ask_user", { question: "Which colour do you want: red or blue?" })); } // (the test closes the chat first)
    if (results.length === 3) return reply(res, call("snapshot", {}));
    if (results.length === 4) return reply(res, call("click", { ref: refOf(last, "Place order") }));
    return reply(res, { content: `RESULT declined=${/declined/i.test(last)} cheap=${/cheap one/.test(last)}` });
  }
  return reply(res, { content: "ok" });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_LOCK_HELLO: "0", DISCORD_BOT_TOKEN: "", GP_OLLAMA_BASE: `${web}/v1` },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000, step = 150) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};

let browser, connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  connections = [browser];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const ui = await until(() => find((href) => href.endsWith("ui/index.html")), 20000);
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1, 20000);
  const sidebarOpen = await ui.evaluate(() => !!document.querySelector("#prompt")?.offsetParent);
  if (!sidebarOpen) await ui.keyboard.press("Control+e");
  const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await ui.screenshot({ path: path.join(shots, `${name}.png`) }).catch(() => {}); } };

  // ---------- Start a background task and open its chat ----------
  await ui.evaluate((p) => window.api.send("jobs:start", { prompt: p }), "CHATBG: buy me the USB hub from the shop");
  await ui.click("#tasks-btn");
  const card = ui.locator(".gp-task", { hasText: "CHATBG" });
  await until(async () => (await card.count()) === 1, 10000);
  const log = card.locator(".gp-tchat-log");
  const box = card.locator(".gp-tchat-input");
  await card.locator("button.gp-task-chat-btn").click();
  check("Chat opens the task's chat", await until(async () => (await log.count()) === 1 && /CHATBG: buy me the USB hub/.test(await log.innerText()), 8000),
    await card.innerText().catch(() => ""));
  check("its words and its step show in the chat", await until(async () => { const t = await log.innerText(); return /Let me open the shop first\./.test(t) && /Opening\s*127\.0\.0\.1/.test(t); }, 20000),
    await log.innerText().catch(() => ""));
  check("while it works, its current step shows in the card", /Opening/.test(await card.locator(".gp-task-head").innerText()), await card.innerText().catch(() => ""));

  // ---------- A note while it runs ----------
  check("the box says it's a message to the running task", (await box.getAttribute("placeholder")) === "Message this task…");
  await box.fill("use the express option");
  await box.press("Enter");
  check("the note shows as waiting for its next step", await until(async () => /It'll read this at its next step[\s\S]*use the express option/.test(await log.innerText()), 5000),
    await log.innerText().catch(() => ""));
  open("note");
  check("the note reached the agent with its next step, marked as the user's", await until(async () => seen.some((s) => s.n === 2 && /A message from the user/.test(s.last) && /use the express option/.test(s.last)), 20000),
    seen.map((s) => `${s.n}: ${s.last.slice(-300)}`).join("\n---\n"));
  check("…and the chat no longer says it's waiting", await until(async () => !/It'll read this at its next step/.test(await log.innerText()), 8000), await log.innerText().catch(() => ""));
  check("the note sits between the steps before and after it", await until(async () => /Opening\s*127\.0\.0\.1[\s\S]*use the express option[\s\S]*Reading the page/.test(await log.innerText()), 8000),
    await log.innerText().catch(() => ""));
  check("a single step is a plain line (nothing to unfold)", (await log.locator(".gp-tchat-steps.is-one").count()) >= 1 && (await log.locator("button.gp-tchat-steps-head").count()) === 0);
  await card.locator("button.gp-task-chat-btn").click(); // close it: asking should open it again by itself
  check("Hide chat closes it", await until(async () => (await log.count()) === 0, 4000));
  open("closed");

  // ---------- A question: the chat opens by itself; its box answers ----------
  check("when it asks, the chat opens by itself with the question in context", await until(async () => (await card.locator(".gp-tchat-ask.is-current").count()) === 1
    && /Which colour do you want: red or blue\?/.test(await card.locator(".gp-tchat-ask.is-current").innerText()) && /Let me open the shop first/.test(await log.innerText()), 20000),
    await card.innerText().catch(() => ""));
  check("the box becomes the answer box (no second answer field)", (await box.getAttribute("placeholder")) === "Your answer" && (await card.locator(".gp-task-ask").count()) === 0);
  await shot("job-chat-question");
  await box.fill("blue");
  await box.press("Enter");
  check("the answer reached the agent", await until(async () => seen.some((s) => s.n === 3 && /User replied: blue/.test(s.last)), 15000));

  // ---------- An approval: what led up to it, and "do this instead" ----------
  check("the approval request is the chat's last line, with Approve and Deny under it", await until(async () => /Needs your OK[\s\S]*Place order/i.test(await card.locator(".gp-tchat-ask.is-approval.is-current").innerText())
    && (await card.locator("button", { hasText: /^Approve$/ }).count()) === 1, 25000), await card.innerText().catch(() => ""));
  check("…after what it said, did and was told", /Let me open the shop first[\s\S]*blue[\s\S]*Needs your OK/i.test(await log.innerText()), await log.innerText().catch(() => ""));
  check("the box offers to tell it what to do instead", (await box.getAttribute("placeholder")) === "Or tell it what to do instead…");
  // Several steps in a row fold into one line (the latest, and how many); a click unfolds them.
  const fold = log.locator("button.gp-tchat-steps-head", { hasText: "2 steps" });
  check("two steps in a row fold into one line", /Clicking/.test(await fold.innerText().catch(() => "")), await log.innerText().catch(() => ""));
  await shot("job-chat-approval");
  await fold.click();
  check("…which unfolds to both", await until(async () => /Reading the page[\s\S]*Clicking/.test(await log.locator(".gp-tchat-steps.is-open ol").innerText()), 5000),
    await log.innerText().catch(() => ""));
  check("…and stays unfolded when the drawer redraws", (await ui.evaluate(() => { window.api.send("tasks:get"); return new Promise((r) => setTimeout(r, 600)); }), (await log.locator(".gp-tchat-steps.is-open ol li").count()) === 2));
  await box.fill("Get the cheap one instead");
  await box.press("Enter");
  check("sending it declined the step and the agent got the message", await until(async () => seen.some((s) => s.n === 5 && /declined/i.test(s.last) && /Get the cheap one instead/.test(s.last)), 15000),
    seen.filter((s) => s.n >= 4).map((s) => `${s.n}: ${s.last.slice(-400)}`).join("\n---\n"));
  check("the task finished with that and the chat shows its reply", await until(async () => /RESULT declined=true cheap=true/.test(await log.innerText()) && /Done/.test(await card.locator(".gp-task-head").innerText()), 15000),
    await card.innerText().catch(() => ""));
  check("the chat shows what you said instead of approving", /Declined that step and said this instead[\s\S]*Get the cheap one instead/.test(await log.innerText()));

  // ---------- A follow-up: the same conversation ----------
  check("once it's done, the box asks for a follow-up", (await box.getAttribute("placeholder")) === "Ask a follow-up…");
  await box.fill("FOLLOW: what about shipping?");
  await box.press("Enter");
  check("the follow-up carries on the same conversation", await until(async () => /FOLLOWUP earlier=true/.test(await log.innerText()), 20000), await log.innerText().catch(() => ""));
  check("…in the same card, done again", await until(async () => /Done/.test(await card.locator(".gp-task-head").innerText()), 8000) && (await ui.locator(".gp-task", { hasText: "CHATBG" }).count()) === 1);
  await shot("job-chat-followup");

  // ---------- Saved ----------
  await sleep(800);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, "ghost-prime-agent", "jobs.json"), "utf8")).find((j) => j.prompt.includes("CHATBG"));
  check("jobs.json keeps the chat, with the answer saved as dots", saved?.chat?.some((m) => m.text === "Get the cheap one instead") && saved.chat.find((m) => m.answer)?.text === "••••••" && !JSON.stringify(saved.chat).includes("\"blue\""),
    JSON.stringify(saved?.chat ?? null).slice(0, 800));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
console.log(failures ? `\n${failures} failed` : "\nAll job chat e2e checks passed");
process.exit(failures ? 1 : 0);
