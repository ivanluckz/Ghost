// End-to-end test of Ghost tricks (the "everyday AI" in electron/everyday.js) in the real app, with a
// scripted stand-in for the AI (an OpenAI-compatible server set up as a custom provider), so there
// are no real model calls: teaching a trick in plain words, saving its card, running it by phrase
// (tabs open, a focus timer starts, a tab is muted, ghost events) and ghost://tricks listing it.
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
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false,planMode: "never" }));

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
          { type: "animation", name: "hype" }] }) });
      }
      return reply(res, { content: "{}" });
    }
    return reply(res, { content: "ok" });
  }
  const pages = {
    "/work": "<!doctype html><title>Work page</title><h1>Work</h1>",
  };
  const p = pages[req.url.split("?")[0]];
  res.writeHead(p ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  res.end(p ?? "not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
web = `http://127.0.0.1:${server.address().port}`;

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
let appLog = [];
let app = null;
const launch = () => {
  appLog = [];
  try { fs.rmSync(portFile, { force: true }); } catch {}
  app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
    env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1",
      GP_CUSTOM_BASE: `${web}/v1`, GP_TEST_GHOST_EVENTS: "1" },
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
  launch();
  const c = await connect();
  check("app starts", !!c, log().slice(-600));
  const ui = await c.pageWhere((h) => h.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);

  // ---------- Teach a trick in plain words ----------
  await ui.mouse.move(4, 400);
  await ui.fill("#prompt", "teach a trick: when I say lock in: open the work page, start a 0.1 minute focus timer, mute this site, and wave");
  await ui.press("#prompt", "Enter");
  const card = ui.locator(".gp-trick").last();
  check("the AI's draft shows as a card", await until(() => card.isVisible(), 15000), await ui.locator("#log").innerText());
  check("…drafted with the trick prompt", seen.some((b) => /Ghost-Prime "trick"/.test(b.messages[0]?.content ?? "")));
  const steps = await card.locator("li").allTextContents();
  check("…listing its steps in words", steps.length === 4 && /Open 127\.0\.0\.1/.test(steps[0]) && /0\.1-minute focus/.test(steps[1]) && /Mute 127\.0\.0\.1/.test(steps[2]), JSON.stringify(steps));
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
  check("…says what it did, without asking the agent", await until(async () => /Lock in[\s\S]*opened 1 tab[\s\S]*focus session: 0\.1 min[\s\S]*muted 127\.0\.0\.1/.test(await ui.locator("#log").innerText())),
    (await ui.locator("#log").innerText()).slice(-600));
  check("…and tells the buddy (ghost-events trick + animation)", /\[ghost-events\] trick \{"name":"Lock in","animation":"hype"/.test(log()) && /\[ghost-events\] animation \{"name":"hype","trick":"Lock in"\}/.test(log()), log().match(/\[ghost-events\][^\n]*/g)?.join("\n"));
  check("…and no agent run for the phrase", !seen.some((b) => b.tools && JSON.stringify(b.messages).includes("lock in please")));

  // ---------- ghost://tricks lists it ----------
  const work = await c.pageWhere((h) => h.startsWith(`${web}/work`));
  await work.goto("ghost://tricks").catch(() => {}); // as from the address bar: a site's own script can't open these pages
  await until(async () => (await work.evaluate(() => location.href)).startsWith("ghost://tricks"));
  await work.waitForLoadState("domcontentloaded").catch(() => {});
  const tl = await work.locator("#list").innerText();
  check("ghost://tricks shows the starters and the new trick", /Grind mode/.test(tl) && /Game time/.test(tl) && /Wind down/.test(tl) && /Code mode/.test(tl) && /Lock in[\s\S]*ran 1×/.test(tl), tl.slice(0, 600));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  await quit().catch(() => {});
  server.close();
  await sleep(600);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
const full = allLogs.join("\n");
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${full.slice(-5000)}`);
const uncaught = full.match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll everyday checks passed");
process.exit(failures ? 1 : 0);
