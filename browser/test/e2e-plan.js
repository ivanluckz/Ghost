// End-to-end test of plan preview & edit in the real app, with a scripted stand-in for the AI
// (an OpenAI-compatible server set up as a custom provider, like e2e-features.js), so no real model calls:
//   a long task gets an editable plan card · editing, deleting, dragging and adding steps · Run
//   sends the edited plan to the agent · the card ticks steps off as plan_progress comes in ·
//   "Never" skips the plan · simple questions never get one · a background task's plan waits in Tasks.
//   node test/e2e-plan.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-plan-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false }));

const PLANS = {
  PLANTASK: ["Open shop.example.com", "Search for widgets", "Compare the top three", "Note the delivery times", "Report the cheapest"],
  BGPLAN: ["Open the shop", "Compare the prices"],
};
const planCalls = []; // requests the fake planner was asked about
const tasks = []; // the tasks the fake agent was given
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (!req.url.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body);
  const msgs = b.messages;
  if (!b.tools) {
    // The planner (electron/plans.js): one call, JSON steps.
    const user = msgs.at(-1).content;
    if (/plans for a browser agent/.test(msgs[0]?.content ?? "")) {
      planCalls.push(user);
      const key = Object.keys(PLANS).find((k) => user.includes(k));
      return reply(res, { content: JSON.stringify({ steps: key ? PLANS[key] : [] }) });
    }
    return reply(res, { content: "ok" });
  }
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
  if (!results.length) tasks.push(task);
  const plan = task.match(/<approved_plan>[\s\S]*?<\/approved_plan>/)?.[0];
  if (plan) {
    const n = (plan.match(/^\d+\. /gm) ?? []).length;
    await sleep(900); // slow enough for the card to show where it is
    if (results.length < n) return reply(res, call("plan_progress", { step: results.length + 1, note: results.length === 0 ? "found it" : undefined }));
    return reply(res, { content: /BGPLAN/.test(task) ? "Background plan done" : "All steps done: the cheapest is $9." });
  }
  return reply(res, { content: /\?$/.test(task.trim()) ? "It's noon." : "Done without a plan." });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_CUSTOM_BASE: `${web}/v1` },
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
const stepTexts = (card) => card.locator(".gp-plan-txt").allTextContents();

try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  // Plan and Background live in the composer's options popover (#composer-opts).
  const opts = async () => { if (!(await ui.locator("#plan-toggle").isVisible())) await ui.click("#composer-opts"); };
  await until(async () => (await ui.locator("#plan-toggle").count()) > 0);
  await opts();
  check("the Plan option sits in the composer's options, on auto", await until(() => ui.locator("#plan-toggle").isVisible()) && (await ui.textContent("#plan-toggle")).includes("auto"), await ui.textContent("#plan-toggle"));
  await ui.keyboard.press("Escape");
  check("Escape closes the options", await until(async () => !(await ui.locator("#plan-toggle").isVisible())));

  // ---------- A long task: the plan card ----------
  const long = "PLANTASK: go to shop.example.com, search for widgets, compare the top three and then report the cheapest";
  await ui.fill("#prompt", long);
  await ui.press("#prompt", "Enter");
  const card = ui.locator("#log .gp-plan").last();
  check("a long task shows its plan first", await until(() => card.isVisible()), appLog.join("").slice(-600));
  check("…with the planner's steps", JSON.stringify(await stepTexts(card)) === JSON.stringify(PLANS.PLANTASK), JSON.stringify(await stepTexts(card)));
  check("…and nothing runs yet", !(await isRunning()) && !tasks.some((t) => t.includes("PLANTASK")));

  // Edit step 2, delete step 4, drag the last step to the top, add a step and move it up with Alt+↑.
  await card.locator(".gp-plan-txt").nth(1).fill("Search for blue widgets");
  await card.locator(".gp-plan-step").nth(3).hover();
  await card.locator(".gp-plan-step").nth(3).locator(".gp-plan-del").click();
  check("editing and deleting a step", JSON.stringify(await stepTexts(card)) === JSON.stringify(["Open shop.example.com", "Search for blue widgets", "Compare the top three", "Report the cheapest"]),
    JSON.stringify(await stepTexts(card)));
  await card.locator(".gp-plan-grip").nth(3).dragTo(card.locator(".gp-plan-step").nth(0), { targetPosition: { x: 20, y: 3 } });
  check("dragging a step reorders the plan", (await stepTexts(card))[0] === "Report the cheapest", JSON.stringify(await stepTexts(card)));
  check("…and renumbers it", JSON.stringify(await card.locator(".gp-plan-n").allTextContents()) === JSON.stringify(["1", "2", "3", "4"]));
  await card.locator(".gp-plan-add").click();
  await ui.keyboard.type("Email me the link");
  await ui.keyboard.press("Alt+ArrowUp");
  const edited = ["Report the cheapest", "Open shop.example.com", "Search for blue widgets", "Email me the link", "Compare the top three"];
  check("adding a step, and Alt+↑ moves it", JSON.stringify(await stepTexts(card)) === JSON.stringify(edited), JSON.stringify(await stepTexts(card)));

  // Run: the agent gets the edited plan, and the card follows its progress.
  await card.locator(".gp-plan-run").click();
  check("Run plan starts the task", await until(isRunning, 10000));
  const sent = await until(async () => tasks.find((t) => t.includes("PLANTASK")), 10000);
  check("the agent receives the edited plan", !!sent && sent.includes(`<approved_plan>`) && sent.includes(edited.map((s, i) => `${i + 1}. ${s}`).join("\n")), sent);
  check("…with the request as typed", !!sent && sent.startsWith(long), sent?.slice(0, 200));
  const midway = await until(async () => {
    const done = await card.locator(".gp-plan-step.is-done").count();
    const cur = await card.locator(".gp-plan-step").evaluateAll((rows) => rows.findIndex((r) => r.classList.contains("is-current")));
    return done >= 1 && done < 5 && cur === done ? { done, cur } : null;
  }, 15000);
  check("progress ticks steps off and lights the current one", !!midway, JSON.stringify(midway));
  check("…with the agent's note", (await card.locator(".gp-plan-note").first().textContent()) === "found it");
  await until(async () => !(await isRunning()), 30000);
  check("when it's done every step is ticked", (await card.locator(".gp-plan-step.is-done").count()) === 5, await card.innerHTML());
  check("…and the card says so", (await card.locator(".gp-kicker").textContent()) === "Plan complete", await card.locator(".gp-kicker").textContent());
  check("the agent's reply follows", (await ui.locator(".gp-msg-agent").allTextContents()).some((t) => t.includes("cheapest is $9")));

  // ---------- Cancel ----------
  await ui.fill("#prompt", long.replace("PLANTASK", "PLANTASK again"));
  await ui.press("#prompt", "Enter");
  const card2 = ui.locator("#log .gp-plan:not(.is-running)").last();
  check("another long task shows a plan", await until(() => card2.isVisible()));
  await card2.locator(".gp-plan-cancel").click();
  check("Cancel drops it and nothing runs", await until(async () => (await ui.locator("#log .gp-resolved", { hasText: "Plan cancelled" }).count()) === 1)
    && !tasks.some((t) => t.includes("PLANTASK again")));

  // ---------- Never: no plan ----------
  await opts();
  await ui.click("#plan-toggle"); // auto → always
  await ui.click("#plan-toggle"); // always → never
  check("the chip switches to off for this message", (await ui.textContent("#plan-toggle")).includes("off"));
  check("…and a tag by the prompt says so", (await ui.textContent("#tag-plan")) === "Plan: off" && await ui.locator("#tag-plan").isVisible());
  const plannedBefore = planCalls.length, cardsBefore = await ui.locator("#log .gp-plan").count();
  await ui.fill("#prompt", long.replace("PLANTASK", "PLANTASK never"));
  await ui.press("#prompt", "Enter");
  const plain = await until(async () => tasks.find((t) => t.includes("PLANTASK never")), 10000);
  check('"Never" runs the task straight away', !!plain && !plain.includes("<approved_plan>"), plain);
  check("…without asking the planner or showing a card", planCalls.length === plannedBefore && (await ui.locator("#log .gp-plan").count()) === cardsBefore);
  await until(async () => !(await isRunning()), 15000);
  check("…and the chip goes back to the default", (await ui.textContent("#plan-toggle")).includes("auto") && !(await ui.locator("#tag-plan").isVisible()));

  // ---------- Always: still no plan for a simple question ----------
  await opts();
  await ui.click("#plan-toggle"); // auto → always
  check("the chip can force a plan", (await ui.textContent("#plan-toggle")).includes("on"));
  await ui.fill("#prompt", "What time is it?");
  await ui.press("#prompt", "Enter");
  check("a simple question never gets a plan", !!(await until(async () => tasks.find((t) => t === "What time is it?" || t.endsWith("What time is it?")), 10000))
    && planCalls.length === plannedBefore && (await ui.locator("#log .gp-plan").count()) === cardsBefore);
  await until(async () => !(await isRunning()), 15000);

  // ---------- A background task: the plan waits in Tasks ----------
  await opts();
  await ui.click("#bg-toggle");
  check("Background on shows a tag by the prompt", await until(() => ui.locator("#tag-bg").isVisible()));
  await ui.fill("#prompt", "BGPLAN: open shop.example.com, find the widget price, then compare it with gadgets.example.org");
  await ui.press("#prompt", "Enter");
  const bgCard = ui.locator("#plan-tasks .gp-plan");
  check("a background task's plan shows in the Tasks drawer", await until(() => bgCard.isVisible()) && await ui.locator("#tasks").isVisible());
  check("…and the job waits for it", !tasks.some((t) => t.includes("BGPLAN")));
  await bgCard.locator(".gp-plan-txt").nth(1).fill("Compare the prices with gadgets.example.org");
  await bgCard.locator(".gp-plan-run").click();
  const bgSent = await until(async () => tasks.find((t) => t.includes("BGPLAN")), 15000);
  check("Start runs it with the edited plan", !!bgSent && bgSent.includes("2. Compare the prices with gadgets.example.org"), bgSent);
  const jobPlan = ui.locator(".gp-task .gp-plan-job").first();
  check("the job's card shows its plan", await until(() => jobPlan.isVisible(), 10000));
  check("…ticked off as it goes", await until(async () => (await jobPlan.locator(".gp-plan-step.is-done").count()) === 2, 30000), await jobPlan.innerHTML().catch(() => ""));
  check("…and the job finishes", await until(async () => (await ui.locator(".gp-task.is-done", { hasText: "Background plan done" }).count()) > 0, 15000));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  await new Promise((done) => { app.once("exit", done); app.kill(); setTimeout(() => app.kill("SIGKILL"), 8000).unref(); }); // it still writes while it closes
  server.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} check(s) failed` : "\nAll plan checks passed");
process.exit(failures ? 1 : 0);
