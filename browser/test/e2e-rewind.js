// End-to-end test of Rewind & redo (electron/rewind.js) in the real app, with a scripted stand-in
// for the AI (an OpenAI-compatible server set up as "Ollama", like e2e-features.js):
//   a sidebar run's timeline is saved (steps, URLs, screenshots, the irreversible "Send" step locked) ·
//   the reply gets a Timeline button · ghost://runs/<id> shows the film strip with screenshots ·
//   ghost://runs lists it · "Redo from here" opens that step's page, restores the conversation and
//   seeds the next run with the steps so far · "Copy as skill" saves a skill · a background task
//   records a timeline too, with a Timeline button on its card.
//   node test/e2e-rewind.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-rewind-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
const agentDir = path.join(userData, "ghost-prime-agent");
const runsDir = path.join(agentDir, "runs");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open", planMode: "never" }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tasks = []; // what the fake agent was asked (the user message of each run)
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const PAGE = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body style="font:16px sans-serif;margin:0;padding:24px;min-height:2000px;background:#f3efe6">${body}</body></html>`;

let web = "";
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/a") { res.writeHead(200, { "content-type": "text/html" }); return res.end(PAGE("Page A", `<h1>Compose</h1><p>Write to Sam.</p><button style="font-size:20px" onclick="location.href='/b'">Send message</button>`)); }
  if (req.url === "/b") { res.writeHead(200, { "content-type": "text/html" }); return res.end(PAGE("Page B", `<h1 style="color:#a33">Message sent</h1><p>Sam will see it soon.</p>`)); }
  if (req.url === "/c") { res.writeHead(200, { "content-type": "text/html" }); return res.end(PAGE("Page C", `<h1>Somewhere else</h1>`)); }
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (!req.url.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body);
  const msgs = b.messages;
  if (!b.tools) return reply(res, { content: "ok" });
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
  if (!results.length) tasks.push(task);
  const last = String(results.at(-1)?.content ?? "");
  await sleep(150);
  if (/REWIND2/.test(task)) {
    if (results.length === 0) return reply(res, call("navigate", { url: `${web}/c` }));
    return reply(res, { content: "REWIND2 done: went somewhere else." });
  }
  if (/REWINDBG/.test(task)) {
    if (results.length === 0) return reply(res, call("navigate", { url: `${web}/c` }));
    if (results.length === 1) return reply(res, call("scroll", { deltaY: 300 }));
    return reply(res, { content: "Background rewind done." });
  }
  if (/REWIND1/.test(task)) {
    if (results.length === 0) return reply(res, call("navigate", { url: `${web}/a` }));
    if (results.length === 1) {
      const ref = last.match(/\[(e\d+)\] button "Send message"/)?.[1];
      return reply(res, ref ? call("click", { ref }) : { content: `no button in: ${last.slice(0, 300)}` });
    }
    if (results.length === 2) return reply(res, call("scroll", { deltaY: 400 }));
    if (results.length === 3) return reply(res, call("get_text", {}));
    return reply(res, { content: "REWIND1 done: the message is sent." });
  }
  return reply(res, { content: "Nothing scripted." });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
web = `http://127.0.0.1:${server.address().port}`;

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
const runs = () => (fs.existsSync(runsDir) ? fs.readdirSync(runsDir).map((id) => { try { return JSON.parse(fs.readFileSync(path.join(runsDir, id, "run.json"), "utf8")); } catch { return null; } }).filter(Boolean) : []);
const runWhere = (test) => until(async () => runs().find((r) => test(r) && r.finished), 20000);

let browser;
const connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  connections.push(browser);
  const allPages = () => connections.flatMap((x) => x.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test) => {
    let p = await until(() => find(test), 8000);
    for (let i = 0; !p && i < 2; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 6000); }
    return p;
  };
  const ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  const isRunning = () => ui.evaluate(() => document.body.classList.contains("is-running"));

  // ---------- A sidebar run ----------
  const prompt = "REWIND1: open the compose page and send the message";
  await ui.fill("#prompt", prompt);
  await ui.press("#prompt", "Enter");
  check("the run starts", await until(isRunning, 10000));
  // Clicking "Send message" asks first (an irreversible category).
  const approve = ui.locator(".gp-approve .gp-btn-primary").last();
  check("the Send step asks for approval", await until(() => approve.isVisible(), 20000), appLog.join("").slice(-800));
  await approve.click();
  await until(async () => !(await isRunning()), 30000);
  check("the agent replies", (await ui.locator(".gp-msg-agent").allTextContents()).some((t) => t.includes("REWIND1 done")));

  const r1 = await runWhere((r) => r.prompt.startsWith("REWIND1"));
  check("the run's timeline is saved", !!r1, JSON.stringify(runs().map((r) => r.prompt)));
  const names = r1?.steps.map((s) => s.name) ?? [];
  check("…with each step", JSON.stringify(names) === JSON.stringify(["navigate", "click", "scroll", "get_text"]), JSON.stringify(names));
  check("…its label, inputs and page", r1?.steps[0].label.startsWith("Opening") && r1.steps[0].input.url === `${web}/a` && r1.steps[0].url === `${web}/a` && r1.steps[0].title === "Page A",
    JSON.stringify(r1?.steps[0]));
  check("…a result summary and time", !!r1?.steps[3].result && /Message sent/.test(r1.steps[3].result) && r1.steps.every((s) => s.at > 0), r1?.steps[3].result);
  check("…the click described by its button", r1?.steps[1].target?.label === "Send message" && r1.steps[1].url === `${web}/b`, JSON.stringify(r1?.steps[1]));
  check("…marked irreversible (send)", r1?.steps[1].category === "send" && r1.steps[1].irreversible === true && !r1.steps[0].irreversible, JSON.stringify(r1?.steps[1]));
  const shots = (r1?.steps ?? []).filter((s) => s.shot);
  check("…with screenshots around page-changing steps", shots.length >= 3 && ["navigate", "click", "scroll"].every((n) => r1.steps.find((s) => s.name === n)?.shot), JSON.stringify(r1?.steps.map((s) => [s.name, s.shot])));
  const jpg = shots[0] && fs.readFileSync(path.join(runsDir, r1.id, shots[0].shot));
  check("…small JPEGs", !!jpg && jpg[0] === 0xff && jpg[1] === 0xd8 && jpg.length < 200_000, jpg?.length);

  // ---------- The Timeline button and ghost://runs/<id> ----------
  const tl = ui.locator(`.gp-rw-btn[data-run="${r1?.id}"]`);
  check("the reply has a Timeline button", await until(() => tl.isVisible(), 8000), await ui.locator("#log").innerHTML().then((h) => h.slice(-600)));
  await tl.click();
  const rp = await pageWhere((u) => u.startsWith(`ghost://runs/${r1?.id}`));
  check("it opens ghost://runs/<id>", !!rp);
  await rp?.waitForLoadState("domcontentloaded");
  check("the film strip shows every step", await until(async () => (await rp.locator(".rw-frame").count()) === 4), await rp?.content().then((h) => h.slice(0, 600)));
  const loaded = await until(async () => {
    const ws = await rp.locator(".rw-frame img").evaluateAll((imgs) => imgs.map((i) => (i.complete ? i.naturalWidth : 0)));
    return ws.length >= 3 && ws.every((w) => w > 100) ? ws : null;
  }, 10000);
  check("…with its screenshots", !!loaded, JSON.stringify(loaded));
  check("…and a lock on the Send step", (await rp.locator('.rw-frame[data-step="2"] .rw-lock').count()) === 1 && (await rp.locator('.rw-frame[data-step="1"] .rw-lock').count()) === 0);
  check("…and a note that it can't be undone", /can't undo/i.test(await rp.locator("body").innerText()));
  await rp.locator('.rw-frame[data-step="3"]').click();
  check("clicking a frame shows its details", await until(async () => (await rp.locator('.rw-step[data-step="3"]').isVisible()) && !(await rp.locator('.rw-step[data-step="4"]').isVisible())));
  await rp.locator("#rw-range").fill("1");
  check("the scrubber moves between steps", await until(() => rp.locator('.rw-step[data-step="1"]').isVisible()) && /Go to http/.test(await rp.locator('.rw-step[data-step="1"] h2').innerText()));

  // ---------- Copy as skill ----------
  await rp.locator('.rw-frame[data-step="3"]').click();
  await rp.locator('.rw-step[data-step="3"] .rw-skill').click();
  check("Copy as skill confirms", await until(async () => /Saved as the skill/.test(await rp.locator("body").innerText())));
  const skills = JSON.parse(fs.readFileSync(path.join(agentDir, "skills.json"), "utf8"));
  const sk = skills.find((s) => s.name.startsWith("REWIND1"));
  check("…and saves the steps so far as a skill", !!sk && sk.steps[0] === `Go to ${web}/a` && /Click “Send message”.*request_approval/.test(sk.steps[1]) && sk.steps.length === 3, JSON.stringify(sk));

  // ---------- The index ----------
  await rp.evaluate(() => { location.href = "ghost://runs"; });
  check("ghost://runs lists the run", await until(async () => (await rp.locator(`[data-run="${r1.id}"]`).count()) === 1 && /1 can't be undone/.test(await rp.locator("body").innerText())));
  await rp.evaluate((id) => { location.href = `ghost://runs/${id}?step=2`; }, r1.id);
  await until(() => rp.locator('.rw-step[data-step="2"]').isVisible());

  // ---------- Redo from here ----------
  const tabsBefore = await ui.locator(".gp-tab").count();
  await rp.locator('.rw-step[data-step="2"] .rw-redo').click();
  check("Redo from here opens a fresh tab", await until(async () => (await ui.locator(".gp-tab").count()) === tabsBefore + 1));
  check("…at that step's page", !!(await pageWhere((u) => u === `${web}/b`)));
  check("…restores the conversation up to that step", await until(async () => (await ui.locator("#log .gp-rw-note").count()) === 1)
    && (await ui.locator("#log .gp-msg-user").allTextContents()).some((t) => t.includes("REWIND1")) && !(await ui.locator("#log .gp-msg-agent").allTextContents()).some((t) => t.includes("REWIND1 done")),
    await ui.locator("#log").innerText());
  check("…says what wasn't undone", /sent, bought or deleted/.test(await ui.locator("#log .gp-rw-note").innerText()));
  check("…and puts the request back in the composer", (await ui.inputValue("#prompt")) === prompt, await ui.inputValue("#prompt"));
  await ui.fill("#prompt", "REWIND2: instead, go somewhere else");
  await ui.press("#prompt", "Enter");
  const sent = await until(async () => tasks.find((t) => t.includes("REWIND2")), 15000);
  check("the new run is seeded with the steps so far", !!sent && sent.includes("<rewind>") && sent.includes(`1. Go to ${web}/a`) && sent.includes("2. Click “Send message”") && !sent.includes("Scroll") && /NOT undone/.test(sent) && sent.trim().endsWith("REWIND2: instead, go somewhere else"), sent);
  await until(async () => !(await isRunning()), 30000);
  const r2 = await runWhere((r) => r.prompt.startsWith("REWIND2"));
  check("…and records its own timeline, linked to the first", r2?.seededFrom?.runId === r1.id && r2.seededFrom.step === 2 && r2.steps.length === 1, JSON.stringify(r2?.seededFrom));

  // ---------- A background task ----------
  await ui.evaluate(() => window.api.send("jobs:start", { prompt: "REWINDBG: look somewhere in the background" }));
  const rb = await runWhere((r) => r.prompt.startsWith("REWINDBG"));
  check("a background task records a timeline", rb?.source === "background" && rb.steps.length === 2 && rb.id === `r-${rb.jobId}`, JSON.stringify(rb && { source: rb.source, steps: rb.steps.length }));
  await ui.click("#tasks-btn");
  const jt = ui.locator(".gp-task .gp-task-timeline").first();
  check("…with a Timeline button on its card", await until(() => jt.isVisible(), 10000), await ui.locator("#tasks").innerHTML().catch(() => ""));
  await jt.click();
  const bp = await pageWhere((u) => u.startsWith(`ghost://runs/${rb?.id}`));
  check("…that opens its timeline", !!bp && await until(async () => (await bp.locator(".rw-frame").count()) === 2));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  for (const c of connections) await c.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} check(s) failed` : "\nAll rewind checks passed");
process.exit(failures ? 1 : 0);
