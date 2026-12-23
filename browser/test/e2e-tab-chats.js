// End-to-end test of parallel sidebar chats, one per tab (electron/tab-chats.js, agent-run.js, ui/app.js), in the
// real app with a scripted stand-in for the AI (an OpenAI-compatible server set up as a custom provider):
//   a slow run in tab 1 and another in tab 2 go on at the same time · each tab shows its own log · an
//   approval from the background tab's run waits there (the tab gets a "needs you" dot) and shows when you go
//   back · Stop in one tab leaves the other running · over the limit (GP_TAB_RUNS=2 here) a third tab's request
//   is queued and starts when one ends · each run only ever navigated its own tab · a follow-up in a tab
//   continues that tab's own conversation · closing a tab stops its run.
//   node test/e2e-tab-chats.js        (GP_SHOT=<folder> also saves screenshots of two tabs working)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-tabchats-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false,planMode: "never", showMeMuted: true, agentMode: "auto" }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const calls = []; // { who, n, at, history }: each model call for a tool-using task
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
let web = "";

// Each task: navigate its own pages (who=A, B…) one step per model call, slowly, then finish.
//   SLOWA: 30 steps · SLOWB: 3 steps, an approval, then 40 more (stopped by the test) · QUICKC: 2 steps
//   SLOWD: 60 steps (its tab is closed) · HELLO…: a plain answer, after reporting what it remembers.
const PLAN = { A: { steps: 30 }, B: { steps: 43, approvalAt: 3 }, C: { steps: 2 }, D: { steps: 60 } };
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/page") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end(`<!doctype html><title>${u.searchParams.get("who")}-${u.searchParams.get("n")}</title><p>Page ${u.searchParams.get("who")} ${u.searchParams.get("n")}</p>`);
  }
  if (u.pathname === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (!u.pathname.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body);
  const msgs = b.messages;
  if (!b.tools) return reply(res, { content: "ok" });
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const history = msgs.slice(0, at).map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
  const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
  const n = results.length;
  if (/HELLO/.test(task)) {
    calls.push({ who: "H", n, at: Date.now(), task, history });
    return reply(res, { content: `Hello. I remember: ${["SLOWA", "SLOWB", "QUICKC"].filter((w) => history.includes(w)).join(",") || "nothing"}` });
  }
  const who = (task.match(/SLOW([A-D])|QUICK([A-D])/) ?? []).slice(1).find(Boolean);
  if (!who) return reply(res, { content: "Hello." });
  const rec = { who, n, at: Date.now(), done: null };
  calls.push(rec);
  await sleep(450); // a slow AI: the runs overlap
  rec.done = Date.now();
  const p = PLAN[who];
  if (p.approvalAt != null && n === p.approvalAt) return reply(res, call("request_approval", { action: `Place order ${who}`, details: "Price: $19" }));
  if (n >= p.steps + (p.approvalAt != null ? 1 : 0)) return reply(res, { content: `DONE ${who}` });
  return reply(res, call("navigate", { url: `${web}/page?who=${who}&n=${n}` }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_CUSTOM_BASE: `${web}/v1`, GP_TAB_RUNS: "2", DISCORD_BOT_TOKEN: "" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
// (On a busy machine a step of the agent takes ten seconds instead of one. Every wait goes on as soon as it's there.)
const until = async (fn, ms = 15000) => { const end = Date.now() + Math.max(ms, 60000); while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };

let browser, ui;
const pageWhere = (test) => until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => test(p.url())));
const logText = () => ui.locator("#log").innerText();
const isRunning = () => ui.evaluate(() => document.body.classList.contains("is-running"));
// The strip's tabs, in order: { url, cls } (the url is the second line of the tooltip).
const strip = () => ui.evaluate(() => [...document.querySelectorAll(".gp-tab:not(.is-leaving)")].map((n) => ({ url: (n.title.split("\n")[1] ?? ""), cls: n.className })));
const tabNode = (i) => ui.locator(".gp-tab:not(.is-leaving)").nth(i);
const showTab = async (i) => { await tabNode(i).locator(".gp-tab-hit").click(); await sleep(350); };
async function ask(text) {
  await ui.fill("#prompt", text);
  await ui.press("#prompt", "Enter");
}
const callsOf = (who) => calls.filter((c) => c.who === who);
const shot = async (name) => {
  if (!process.env.GP_SHOT) return;
  fs.mkdirSync(process.env.GP_SHOT, { recursive: true });
  const c = await ui.context().newCDPSession(ui);
  const { data } = await c.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(process.env.GP_SHOT, name), Buffer.from(data, "base64"));
  await c.detach();
};

// Every 200 ms: which "who" each tab's page belongs to. A run must only ever navigate its own tab.
const seen = new Map(); // tab index -> Set of who
let watching = true;
const watcher = (async () => {
  while (watching) {
    try {
      const tabs = await strip();
      tabs.forEach((t, i) => { const w = t.url.match(/who=([A-D])/)?.[1]; if (w) { if (!seen.has(i)) seen.set(i, new Set()); seen.get(i).add(w); } });
    } catch {}
    await sleep(200);
  }
})();

const t0 = Date.now();
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  await until(async () => (await ui.locator("#prompt").count()) > 0);

  // ---------- Tab 1: a slow run ----------
  await ask("SLOWA go through the A pages");
  check("tab 1's run starts", !!(await until(async () => callsOf("A").length >= 1, 15000)) && await isRunning());

  // ---------- Tab 2: another slow run, at the same time ----------
  await ui.click("#new-tab");
  await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === 2);
  await sleep(400);
  check("a new tab shows the empty sidebar, not tab 1's chat", !(await logText()).includes("SLOWA") && !(await isRunning()) && (await ui.locator("#log #empty").count()) === 1, (await logText()).slice(0, 300));
  const bStart = Date.now();
  await ask("SLOWB go through the B pages");
  check("tab 2's run starts while tab 1's goes on", !!(await until(async () => callsOf("B").length >= 1, 15000)) && callsOf("A").at(-1).n < PLAN.A.steps);
  await until(async () => callsOf("B").length >= 2 && callsOf("A").filter((c) => c.at > bStart).length >= 2, 15000);
  check("both runs progress at the same time", callsOf("A").filter((c) => c.at > bStart).length >= 2 && callsOf("B").length >= 2,
    `A after B started: ${callsOf("A").filter((c) => c.at > bStart).length}, B: ${callsOf("B").length}`);
  check("tab 2's sidebar shows its own log", (await logText()).includes("SLOWB") && !(await logText()).includes("SLOWA"), (await logText()).slice(0, 300));
  const s2 = await strip();
  check("the strip shows both tabs working", /\bis-agent\b/.test(s2[0]?.cls) && /\bis-agent\b/.test(s2[1]?.cls), s2.map((t) => t.cls).join(" | "));
  await shot("two-tabs-tab2.png");

  // ---------- Back to tab 1: its log; tab 2's approval waits there ----------
  await showTab(0);
  check("switching back shows tab 1's own log", !!(await until(async () => (await logText()).includes("SLOWA") && !(await logText()).includes("SLOWB"), 5000)), (await logText()).slice(0, 300));
  check("…and it is still running there", await isRunning());
  await shot("two-tabs-tab1.png");
  check("tab 2's run asks for approval (in the background)", !!(await until(async () => callsOf("B").some((c) => c.n >= PLAN.B.approvalAt), 20000)));
  check("tab 2 gets the needs-you dot", !!(await until(async () => /\bneeds-you\b/.test((await strip())[1]?.cls ?? ""), 8000)), (await strip()).map((t) => t.cls).join(" | "));
  check("the approval card isn't in tab 1's sidebar", (await ui.locator("#log .gp-approve").count()) === 0);
  await shot("tab2-needs-you.png");
  const aBefore = callsOf("A").length;
  check("tab 1's run keeps going while tab 2 waits", !!(await until(async () => callsOf("A").length >= aBefore + 2, 10000)), `A calls: ${callsOf("A").map((c) => `${c.n}@${c.at - t0}`).join(",")}`);

  await showTab(1);
  const card = ui.locator("#log .gp-approve:not([data-resolved])").last();
  check("going back to tab 2 shows the approval card", await until(() => card.isVisible(), 5000), (await logText()).slice(-400));
  await card.locator("button.gp-btn-primary").click();
  check("approved, tab 2's run carries on", !!(await until(async () => callsOf("B").some((c) => c.n >= PLAN.B.approvalAt + 2), 15000)));
  check("…and the dot goes", !!(await until(async () => !/\bneeds-you\b/.test((await strip())[1]?.cls ?? ""), 5000)));

  // ---------- Over the limit (2 here): tab 3 is queued ----------
  await ui.click("#new-tab");
  await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === 3);
  await sleep(400);
  await ask("QUICKC a quick one");
  check("a third run waits: queued", !!(await until(async () => /Queued:/.test(await logText()), 5000)) && callsOf("C").length === 0, (await logText()).slice(-300));
  check("…shown on its tab and in the status", /\bchat-queued\b/.test((await strip())[2]?.cls ?? "") && /Queued/.test(await ui.textContent("#sb-status")), `${(await strip())[2]?.cls} / ${await ui.textContent("#sb-status")}`);

  // ---------- Stop in tab 2: tab 1 goes on, tab 3 starts ----------
  await showTab(1);
  check("tab 2 is running", await isRunning());
  await ui.click("#send"); // the send button is Stop while it runs
  const stopAt = Date.now();
  check("Stop ends tab 2's run", !!(await until(async () => /Stopped by you/.test(await logText()) && !(await isRunning()), 10000)), (await logText()).slice(-300));
  check("…but not tab 1's", !!(await until(async () => callsOf("A").some((c) => c.at > stopAt + 500), 8000)), `A's last call ${Date.now() - (callsOf("A").at(-1)?.at ?? 0)} ms ago`);
  check("…and no more steps in tab 2", !callsOf("B").some((c) => c.at > stopAt + 900), callsOf("B").map((c) => c.n).join(","));
  check("the queued run in tab 3 starts once there's room", !!(await until(async () => callsOf("C").length >= 1, 10000)));
  check("…and finishes there (a done dot on its tab)", !!(await until(async () => /\bchat-done\b/.test((await strip())[2]?.cls ?? ""), 15000)), (await strip()).map((t) => t.cls).join(" | "));

  // ---------- Tab 1 finishes; follow-ups continue each tab's own conversation ----------
  await showTab(0);
  check("tab 1's run finishes", !!(await until(async () => /DONE A/.test(await logText()) && !(await isRunning()), 180000)), `${(await logText()).slice(-300)}\nA calls: ${callsOf("A").map((c) => `${c.n}@${c.at - t0}${c.done ? "" : "(no reply)"}`).join(",")} now ${Date.now() - t0}`);
  await ask("HELLO again, tab 1");
  check("a follow-up in tab 1 continues tab 1's conversation", !!(await until(async () => /I remember: SLOWA\b/.test(await logText()), 10000)), (await logText()).slice(-300));
  await showTab(1);
  await ask("HELLO again, tab 2");
  check("…and one in tab 2 continues tab 2's", !!(await until(async () => /I remember: SLOWB\b/.test(await logText()), 10000)), (await logText()).slice(-300));
  await showTab(2);
  check("tab 3's log has its finished run", /DONE C/.test(await logText()) && !/\bchat-done\b/.test((await strip())[2]?.cls ?? ""), (await logText()).slice(-300));

  // ---------- Each run only acted on its own tab ----------
  const own = [...seen.entries()].map(([i, set]) => `tab ${i + 1}: ${[...set].join(",")}`).join(" · ");
  check("each run navigated only its own tab", seen.get(0)?.size === 1 && seen.get(0).has("A") && seen.get(1)?.size === 1 && seen.get(1).has("B") && seen.get(2)?.size === 1 && seen.get(2).has("C"), own);

  // ---------- Closing a tab stops its run ----------
  await ask("SLOWD a long one");
  check("tab 3's new run starts", !!(await until(async () => callsOf("D").length >= 2, 15000)));
  await tabNode(2).locator(".gp-tab-x").click({ force: true });
  const closedAt = Date.now();
  await sleep(2500);
  check("closing its tab stops it", !callsOf("D").some((c) => c.at > closedAt + 900), callsOf("D").map((c) => c.n).join(","));
  check("…and the sidebar shows the tab that came up", !(await logText()).includes("SLOWD"), (await logText()).slice(0, 200));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  watching = false;
  await watcher;
  await browser?.close().catch(() => {});
  await new Promise((done) => { app.once("exit", done); app.kill(); setTimeout(() => app.kill("SIGKILL"), 8000).unref(); }); // it still writes while it closes
  server.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} check(s) failed` : "\nAll tab chat checks passed");
process.exit(failures ? 1 : 0);
