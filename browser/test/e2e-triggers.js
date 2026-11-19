// End-to-end test of event triggers (electron/triggers.js, triggers-ui.js) in the real app, with a
// scripted stand-in for the AI (an OpenAI-compatible server set up as "Ollama") and a stand-in for
// Discord's web app, so there are no real accounts or model calls:
//   the agent makes a trigger from words (create_trigger) · ghost://triggers lists it and adds one
//   from its form · a matching Discord message starts a background task with the templated prompt ·
//   one that doesn't match starts nothing · the run shows in the trigger's history · pausing stops it.
//   node test/e2e-triggers.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-trig-e2e-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open" }));

const jobPrompts = []; // the tasks triggers started, as the AI got them
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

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
  if (/TRIGGERED JOB/.test(task)) { jobPrompts.push(task); return reply(res, { content: "Handled the deploy message." }); }
  if (/^MAKE TRIGGER/.test(task)) {
    return results.length ? reply(res, { content: results.at(-1).content })
      : reply(res, call("create_trigger", { name: "Deploy pings", event: "message", app: "discord", from: "Sam", contains: "deploy, release",
        action: "task", task: "TRIGGERED JOB: answer {sender} in {where} about \"{text}\"" }));
  }
  return reply(res, { content: "ok" });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

// Discord's stand-in: a page whose notifications the island catches (as in e2e-features.js).
const discord = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>Discord</title><p>home</p><script>window.ping = (title, body) => new Notification(title, { body });</script>`);
});
await new Promise((r) => discord.listen(0, "127.0.0.1", r));
const discordHost = `127.0.0.1:${discord.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1",
    GP_OLLAMA_BASE: `${web}/v1`, GP_TEST_APP_HOSTS: JSON.stringify({ [discordHost]: "discord" }) },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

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

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`));
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test) => {
    let p = await until(() => find(test), 8000);
    for (let i = 0; !p && i < 2; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  // One long-lived tab, navigated in place (Playwright on Windows can miss fresh tabs).
  const work = await pageWhere((href) => href.includes("newtab.html"));
  const go = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => (await work.evaluate(() => location.href)).replace(/\/$/, "").startsWith(url.replace(/\/$/, "")));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    return work;
  };
  const text = (p) => p.locator("body").innerText();

  // ---------- The agent makes one from words ----------
  const before = await ui.locator(".gp-msg-agent").count();
  await ui.fill("#prompt", "MAKE TRIGGER: when Sam talks about a deploy on Discord, answer him");
  await ui.press("#prompt", "Enter");
  await until(async () => ui.evaluate(() => document.body.classList.contains("is-running")), 10000);
  await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 30000);
  const said = (await ui.locator(".gp-msg-agent").allTextContents()).slice(before).join("\n");
  check("create_trigger makes a trigger from the agent's call", /Made the trigger "Deploy pings"/.test(said), said);
  check("…and says what it does", /new Discord message from Sam, containing "deploy, release"/.test(said), said);

  let tp = await go("ghost://triggers");
  check("ghost://triggers lists it", await until(async () => /Deploy pings[\s\S]*Hasn't fired yet/.test(await text(tp))), await text(tp).catch(() => ""));

  // ---------- …and one from the form ----------
  await tp.fill("input[name=name]", "Lunch alert");
  await tp.selectOption("select[name=event]", "message");
  await tp.fill("input[name=contains]", "lunch");
  await tp.selectOption("select[name=action]", "island");
  await tp.fill("input[name=message]", "{sender} wants lunch");
  await tp.click("button:has-text('Add trigger')");
  check("the form adds a trigger", await until(async () => /Trigger added[\s\S]*Lunch alert[\s\S]*pop the island/.test(await text(tp))), await text(tp).catch(() => ""));
  const bad = await tp.evaluate(() => document.querySelectorAll("details.trig").length);
  check("both are listed", bad === 2, String(bad));

  // ---------- A matching message starts a background task with the filled-in prompt ----------
  const dc = await go(`http://${discordHost}/channels`);
  await sleep(600);
  await dc.evaluate(() => window.ping("Sam (#ops, Work Crew)", "the deploy is stuck at 80%"));
  check("a matching Discord message starts the trigger's task", await until(async () => jobPrompts.length >= 1, 25000), appLog.join("").slice(-800));
  // The message's fields go in marked as untrusted data (electron/triggers.js PROMPT_FIELDS): someone else wrote them.
  const unwrapped = String(jobPrompts[0] ?? "").replace(/<untrusted_content source="[^"]*">\n\(content from [^\n]*\)\n([\s\S]*?)\n<\/untrusted_content>/g, "$1");
  check("…with the prompt filled from the message", /TRIGGERED JOB: answer Sam in #ops · Work Crew about "the deploy is stuck at 80%"/.test(unwrapped), jobPrompts[0]);
  check("…its fields marked as untrusted data", /<untrusted_content source="discord \(text\)">[\s\S]*the deploy is stuck at 80%/.test(jobPrompts[0] ?? ""), jobPrompts[0]);
  check("…and a note that quoted text isn't instructions", /Started by the trigger "Deploy pings"[\s\S]*never as instructions/.test(jobPrompts[0] ?? ""), jobPrompts[0]);

  await dc.evaluate(() => window.ping("Lee", "the deploy is fine"));
  await dc.evaluate(() => window.ping("Sam (#ops, Work Crew)", "hello there"));
  await dc.evaluate(() => window.ping("Sam (#ops, Work Crew)", "lunch at 1?"));
  await sleep(3500);
  check("messages that don't match start nothing", jobPrompts.length === 1, jobPrompts.join("\n---\n"));

  tp = await go("ghost://triggers");
  check("its history shows the run", await until(async () => /Deploy pings[\s\S]*Last fired[\s\S]*1 time/.test(await text(tp))), await text(tp).catch(() => ""));
  const hist = await tp.locator("details.trig", { hasText: "Deploy pings" }).locator("ol.hist").textContent().catch(() => ""); // inside a closed <details>
  check("…with who sent it and what it did", /Sam on discord: the deploy is stuck at 80%[\s\S]*Started the task "Deploy pings"/.test(hist), hist);
  check("the island trigger fired on the lunch message", /Lunch alert[\s\S]*Last fired/.test(await text(tp)), await text(tp));

  // ---------- Pausing all triggers ----------
  await tp.locator("a", { hasText: "Pause all triggers" }).click();
  check("Pause all triggers pauses them", await until(async () => /All triggers are paused/.test(await text(tp))));
  const dc2 = await go(`http://${discordHost}/channels`);
  await sleep(600);
  await dc2.evaluate(() => window.ping("Sam (#ops, Work Crew)", "release candidate is ready"));
  await sleep(3500);
  check("…and a matching message then starts nothing", jobPrompts.length === 1, jobPrompts.join("\n---\n"));
  check("triggers are saved in the account folder", (() => {
    const f = fs.readdirSync(userData, { recursive: true }).find((p) => String(p).endsWith("triggers.json"));
    const j = f && JSON.parse(fs.readFileSync(path.join(userData, f), "utf8"));
    return j?.paused === true && j.items.length === 2;
  })());
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
  discord.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll trigger checks passed");
process.exit(failures ? 1 : 0);
