// End-to-end test of the "everyday AI" features in the real app, with a scripted stand-in for the
// AI (an OpenAI-compatible server set up as "Ollama"), so there are no real model calls:
//   the daily check-in (once after start, only lines with data, a click opens its target, not
//   again the same day, "Show it now") · teaching a trick in plain words, saving its card,
//   running it by phrase (tabs open, a focus timer starts, a tab is muted, do-not-disturb, ghost
//   events) · the together journal (a finished task and a focus session) · personality changes
//   the style hint the AI gets.
//   node test/e2e-everyday.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-everyday-"));
const userData = path.join(dir, "profile");
const agentDir = path.join(userData, "ghost-prime-agent");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(agentDir, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open", planMode: "never" }));

const seen = []; // what the fake AI was sent
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
let web = "";
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    seen.push(b);
    const sys = String(b.messages[0]?.content ?? "");
    if (!b.tools) {
      if (/Ghost-Prime "trick"/.test(sys)) {
        return reply(res, { content: JSON.stringify({ name: "Lock in", phrases: ["lock in"], steps: [
          { type: "open", urls: [`${web}/work`] }, { type: "timer", minutes: 0.1, kind: "focus" }, { type: "mute", target: "127.0.0.1", on: true },
          { type: "dnd", on: true }, { type: "animation", name: "hype" }] }) });
      }
      if (/Ghost-Prime's little ghost/.test(sys)) return reply(res, { content: /Hype/.test(sys) ? "Let's go, that's done! 🔥" : /coach/i.test(sys) ? "Done. Next small step." : "nice, good to see you." });
      return reply(res, { content: "{}" });
    }
    const msgs = b.messages;
    const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
    const task = msgs[at]?.content ?? "";
    if (/BACKGROUND JOB/.test(task)) { await new Promise((r) => setTimeout(r, 1200)); return reply(res, { content: "Background result: 42" }); }
    return reply(res, { content: "ok" });
  }
  const pages = {
    "/work": "<!doctype html><title>Work page</title><h1>Work</h1>",
    "/deal": "<!doctype html><title>Deal page</title><h1>Hollow Knight, half price</h1>",
  };
  const p = pages[req.url.split("?")[0]];
  res.writeHead(p ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  res.end(p ?? "not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
web = `http://127.0.0.1:${server.address().port}`;

// What there is to say at the first check-in: a task that finished an hour ago, and a game deal in
// the sidekick's cache. Nothing is due, no messages, no Ghost Mode recap.
const hourAgo = Date.now() - 3600_000;
fs.writeFileSync(path.join(agentDir, "jobs.json"), JSON.stringify([{ id: "job-seed-1", title: "Find three free Python courses", prompt: "Find three free Python courses", url: null, source: "sidebar",
  status: "done", created: hourAgo - 60_000, started: hourAgo - 50_000, finished: hourAgo, steps: [], text: "Here they are.", error: null, pending: null, tabId: null, cost: null }]));
const utcDay = new Date().toISOString().slice(0, 10);
fs.writeFileSync(path.join(userData, "sidekick-intel.json"), JSON.stringify({ "hollow knight": { day: utcDay, game: "Hollow Knight", patches: [], deals: [{ title: "Hollow Knight 50% off", url: `${web}/deal`, host: "127.0.0.1" }] } }));

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
let appLog = [];
let app = null;
const launch = () => {
  appLog = [];
  try { fs.rmSync(portFile, { force: true }); } catch {}
  app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
    env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1",
      GP_OLLAMA_BASE: `${web}/v1`, GP_TEST_GHOST_EVENTS: "1", GP_TEST_CHECKIN_DELAY: "2500" },
  });
  app.stderr.on("data", (d) => appLog.push(String(d)));
  app.stdout.on("data", (d) => appLog.push(String(d)));
};
const allLogs = [];

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000, step = 200) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};
const log = () => appLog.join("");

let connections = [];
async function connect() {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  if (!cdp) return null;
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test, ms = 6000) => {
    let p = await until(() => find(test), ms);
    for (let i = 0; !p && i < 2; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 4000); }
    return p;
  };
  return { cdp, pageWhere };
}
async function quit() {
  for (const b of connections) await b.close().catch(() => {});
  connections = [];
  allLogs.push(log());
  if (app && app.exitCode === null) { const gone = new Promise((r) => app.once("exit", r)); app.kill(); await Promise.race([gone, sleep(5000)]); }
  await sleep(800);
}

try {
  // ---------- First start: the daily check-in ----------
  launch();
  let c = await connect();
  check("app starts", !!c, log().slice(-600));
  const ui = await c.pageWhere((h) => h.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  const ip = await c.pageWhere((h) => h.endsWith("ui/island-panel.html"), 15000);
  check("the check-in opens the island by itself after start", !!ip && await until(() => ip.locator("#checkin:not([hidden]) #checkin-lines").isVisible(), 15000),
    `${await ip?.evaluate(() => JSON.stringify({ w: innerWidth, h: innerHeight, vis: document.visibilityState, box: document.getElementById("checkin").getBoundingClientRect(), hidden: document.getElementById("checkin").hidden, panel: document.getElementById("panel").getBoundingClientRect(), cls: document.body.className })).catch((e) => e.message)}\n${log().slice(-800)}`);
  const ids = await ip.locator("#checkin [data-line]").evaluateAll((els) => els.map((e) => e.dataset.line));
  check("…with only the lines that have data (a finished task, a deal)", ids.join() === "done,deal", ids.join());
  const txt = await ip.locator("#checkin").innerText();
  check("…saying what they are", /Finished: “Find three free Python courses”/.test(txt) && /Deal for Hollow Knight: Hollow Knight 50% off/.test(txt), txt);
  check("…under a line in the ghost's voice", (await ip.locator("#checkin-title").textContent()).length > 3);
  check("…and nothing made up for empty sources", !/Due |message|While you were away|Watcher/.test(txt), txt);
  check("the buddy hears about it (ghost-events checkin)", /\[ghost-events\] checkin \{"lines":\[\{"id":"done"/.test(log()));
  await ip.locator("#checkin [data-line=deal]").click();
  check("clicking a line opens what it's about (the deal's page)", await until(async () => (await ui.locator(".gp-tab", { hasText: "Deal page" }).count()) > 0), JSON.stringify(await ui.locator(".gp-tab").allTextContents()));

  // ---------- Teach a trick in plain words ----------
  await ui.mouse.move(4, 400);
  await ui.fill("#prompt", "teach a trick: when I say lock in: open the work page, start a 0.1 minute focus timer, mute this site, dnd on, and wave");
  await ui.press("#prompt", "Enter");
  const card = ui.locator(".gp-trick").last();
  check("the AI's draft shows as a card", await until(() => card.isVisible(), 15000), await ui.locator("#log").innerText());
  check("…drafted with the trick prompt", seen.some((b) => /Ghost-Prime "trick"/.test(b.messages[0]?.content ?? "")));
  const steps = await card.locator("li").allTextContents();
  check("…listing its steps in words", steps.length === 5 && /Open 127\.0\.0\.1/.test(steps[0]) && /0\.1-minute focus/.test(steps[1]) && /Mute 127\.0\.0\.1/.test(steps[2]), JSON.stringify(steps));
  check("…with the phrase filled in", (await card.locator("input[name=phrases]").inputValue()) === "lock in");
  await card.locator("button", { hasText: "Save" }).click();
  check("Save keeps it", await until(async () => /Saved: Lock in/.test(await card.innerText())));

  // ---------- Run it by its phrase ----------
  const tabsBefore = await ui.locator(".gp-tab").count();
  await ui.fill("#prompt", "ok ghost, lock in please");
  await ui.press("#prompt", "Enter");
  check("saying the phrase opens its tab", await until(async () => (await ui.locator(".gp-tab", { hasText: "Work page" }).count()) > 0) && (await ui.locator(".gp-tab").count()) > tabsBefore);
  check("…starts the focus timer on the island", await until(async () => /is-timer/.test(await ui.evaluate(() => document.getElementById("island").className))));
  check("…mutes the site's tabs", await until(async () => (await ui.locator(".gp-tab .gp-tab-audio.is-muted").count()) >= 1));
  check("…says what it did, without asking the agent", await until(async () => /Lock in[\s\S]*opened 1 tab[\s\S]*focus session: 0\.1 min[\s\S]*muted 127\.0\.0\.1[\s\S]*do-not-disturb on/.test(await ui.locator("#log").innerText())),
    (await ui.locator("#log").innerText()).slice(-600));
  check("…and tells the buddy (ghost-events trick + animation)", /\[ghost-events\] trick \{"name":"Lock in","animation":"hype"/.test(log()) && /\[ghost-events\] animation \{"name":"hype","trick":"Lock in"\}/.test(log()), log().match(/\[ghost-events\][^\n]*/g)?.join("\n"));
  check("…and no agent run for the phrase", !seen.some((b) => b.tools && JSON.stringify(b.messages).includes("lock in please")));
  check("do-not-disturb is on in the settings", await until(async () => JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")).messages?.dnd === true, 5000));

  // ---------- The journal: a focus session and a finished task ----------
  check("the 6-second focus session ends (it's in the journal)", await until(async () => /\[ghost-events\] celebrate \{"kind":"focus"/.test(log()), 20000), log().match(/\[ghost-events\][^\n]*/g)?.join("\n"));
  await ui.fill("#prompt", "BACKGROUND JOB: work something out");
  await ui.press("#prompt", "Alt+Enter");
  check("a finished background task is celebrated too", await until(async () => /\[ghost-events\] celebrate \{"kind":"task","title":"BACKGROUND JOB: work something out"/.test(log()), 25000));
  const work = await c.pageWhere((h) => h.startsWith(`${web}/work`));
  await work.evaluate(() => { location.href = "ghost://together"; });
  await until(async () => (await work.evaluate(() => location.href)).startsWith("ghost://together"));
  await work.waitForLoadState("domcontentloaded").catch(() => {});
  const jt = await work.locator("#journal").innerText();
  check("ghost://together lists the focus session and the task", /Focus session/i.test(jt) && /Task finished[\s\S]*BACKGROUND JOB/i.test(jt) && /Trick learned[\s\S]*Lock in/i.test(jt), jt);
  check("…with a streak of one day", (await work.locator("#streak-now").textContent()) === "1");

  // ---------- Personality changes the style the AI is given ----------
  await work.selectOption("#p-style", "hype");
  await work.click("#p-try");
  check("Hype: the AI is told to be a hype-man", await until(async () => seen.some((b) => /Personality: Hype: energetic/.test(b.messages[0]?.content ?? ""))));
  check("…and its line is shown", await until(async () => /Let's go, that's done!/.test(await work.locator("#p-out").textContent())));
  await work.selectOption("#p-style", "coach");
  await work.click("#p-try");
  check("Strict study coach gets a different hint", await until(async () => seen.some((b) => /Personality: Strict study coach/.test(b.messages[0]?.content ?? ""))));
  check("…and a different line", await until(async () => /Done\. Next small step\./.test(await work.locator("#p-out").textContent())));
  check("every line request carries the strict style guide", seen.filter((b) => /little ghost/.test(b.messages[0]?.content ?? "")).every((b) => /Never guilt-trip/.test(b.messages[0].content) && /Never invent numbers/.test(b.messages[0].content)));

  // ---------- ghost://tricks lists it ----------
  await work.evaluate(() => { location.href = "ghost://tricks"; });
  await until(async () => (await work.evaluate(() => location.href)).startsWith("ghost://tricks"));
  await work.waitForLoadState("domcontentloaded").catch(() => {});
  const tl = await work.locator("#list").innerText();
  check("ghost://tricks shows the starters and the new trick", /Grind mode/.test(tl) && /Game time/.test(tl) && /Wind down/.test(tl) && /Code mode/.test(tl) && /Lock in[\s\S]*ran 1×/.test(tl), tl.slice(0, 600));
  await quit();

  // ---------- Second start, same day: no check-in ----------
  launch();
  c = await connect();
  check("the app starts again", !!c);
  const ui2 = await c.pageWhere((h) => h.endsWith("ui/index.html"));
  await until(async () => (await ui2.locator(".gp-tab").count()) >= 1);
  await sleep(6000);
  check("the check-in doesn't show again the same day", !/\[ghost-events\] checkin/.test(log()), log().match(/\[ghost-events\][^\n]*/g)?.join("\n"));
  const tab = await c.pageWhere((h) => h.includes("newtab.html"));
  await tab.evaluate(() => { location.href = "ghost://together"; });
  await until(async () => (await tab.evaluate(() => location.href)).startsWith("ghost://together"));
  await tab.waitForLoadState("domcontentloaded").catch(() => {});
  check("the journal survived the restart", /Focus session/i.test(await tab.locator("#journal").innerText()));
  await tab.locator("a", { hasText: "Show it now" }).click();
  const ip2 = await c.pageWhere((h) => h.endsWith("ui/island-panel.html"), 15000);
  check("“Show it now” brings it back on demand", !!ip2 && await until(() => ip2.locator("#checkin:not([hidden])").isVisible(), 15000) && /\[ghost-events\] checkin/.test(log()));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  await quit().catch(() => {});
  server.close();
  await sleep(600);
  fs.rmSync(dir, { recursive: true, force: true });
}
const full = allLogs.join("\n");
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${full.slice(-5000)}`);
const uncaught = full.match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll everyday checks passed");
process.exit(failures ? 1 : 0);
