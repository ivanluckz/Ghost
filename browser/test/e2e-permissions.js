// End-to-end test of the agent's permission rules in the real app, with a scripted stand-in for the
// AI (an OpenAI-compatible server set up as "Ollama", like test/e2e-features.js), so there are no
// real model calls: allow (an ordinary click runs), ask (an approval card naming the rule; Deny
// stops it, Approve runs it, "Always allow on this site" saves a rule), block (refused, the model
// is told why), ghost://permissions (editing a default, the site rules and the log), and a
// background task's approval waiting in the Tasks drawer.
//   node test/e2e-permissions.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-perm-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open", planMode: "never" }));
// One rule to start with: deleting things on the test site is blocked.
fs.writeFileSync(path.join(userData, "permissions.json"), JSON.stringify({ rules: [{ site: "127.0.0.1", category: "delete", policy: "block" }] }));

const hits = []; // what the shop page did
const toolResults = []; // every tool result the fake AI was sent: [task, text]
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const refOf = (snap, label) => snap.match(new RegExp(`\\[(e\\d+)\\][^\\n]*"${label}"`))?.[1];
let web = "";

const SHOP = `<!doctype html><title>Test shop</title><h1>Cart</h1>
  <button onclick="fetch('/hit?what=next')">Next</button>
  <button onclick="fetch('/hit?what=order')">Place order</button>
  <button onclick="fetch('/hit?what=delete')">Delete account</button>
  <form action="/hit"><input name="what" placeholder="Message"><button>Go</button></form>`;

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/hit") { hits.push(u.searchParams.get("what")); res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><title>Done</title>ok"); }
  if (u.pathname === "/shop") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(SHOP); }
  if (!req.url.startsWith("/v1/")) { res.writeHead(404); return res.end("not found"); }
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  const b = JSON.parse(body);
  if (!b.tools) return reply(res, { content: "ok" }); // one-shot completions (titles, names)
  const msgs = b.messages;
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const results = msgs.slice(at + 1).filter((m) => m.role === "tool").map((m) => String(m.content ?? ""));
  const last = results.at(-1) ?? "";
  if (results.length) toolResults.push([task, last]);
  // Each task: open the shop, then do one thing to it, then report what the tool said.
  const plan = {
    "ALLOW-NEXT": (snap) => call("click", { ref: refOf(snap, "Next") }),
    "ASK-ORDER": (snap) => call("click", { ref: refOf(snap, "Place order") }),
    "BLOCK-DELETE": (snap) => call("click", { ref: refOf(snap, "Delete account") }),
    "SUBMIT-FORM": (snap) => call("type", { ref: refOf(snap, "Message"), text: "hello", submit: true }),
  };
  const key = Object.keys(plan).find((k) => task.includes(k));
  if (key) {
    if (!results.length) return reply(res, call("navigate", { url: `${web}/shop` }));
    if (results.length === 1) return reply(res, plan[key](last));
    return reply(res, { content: `RESULT ${key}: ${last.replace(/\s+/g, " ").slice(0, 400)}` });
  }
  if (task.includes("START-BG")) {
    return results.length ? reply(res, { content: "Started it." }) : reply(res, call("run_in_background", { task: "BG-ORDER", title: "Order in background", url: `${web}/shop` }));
  }
  if (task.includes("BG-ORDER")) {
    if (!results.length) return reply(res, call("snapshot", {}));
    if (results.length === 1) return reply(res, call("click", { ref: refOf(last, "Place order") }));
    return reply(res, { content: "Background order done." });
  }
  return reply(res, { content: "ok" });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000, step = 200) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};
const count = (what) => hits.filter((h) => h === what).length;

let browser, connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  connections = [browser];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test) => {
    let p = await until(() => find(test), 8000);
    for (let i = 0; !p && i < 2; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1, 20000);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  const go = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => (await work.evaluate(() => location.href)).replace(/\/\?/, "?").replace(/\/$/, "").startsWith(url.replace(/\/$/, "")));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    return work;
  };
  const running = () => ui.evaluate(() => document.body.classList.contains("is-running"));
  const send = async (text) => {
    await ui.fill("#prompt", text);
    await ui.press("#prompt", "Enter");
    await until(running, 10000);
  };
  const reply = async (key) => {
    await until(async () => !(await running()), 40000);
    return (await ui.locator(".gp-msg-agent").allTextContents()).filter((t) => t.includes(`RESULT ${key}`)).at(-1) ?? "";
  };
  const card = () => ui.locator(".gp-approve:not([data-resolved])").last();
  const sidebarOpen = await ui.evaluate(() => document.body.classList.contains("sidebar-open") || !!document.querySelector("#prompt")?.offsetParent);
  if (!sidebarOpen) await ui.keyboard.press("Control+e");

  // ---------- allow: an ordinary click just runs ----------
  await go(`${web}/shop`);
  await send("ALLOW-NEXT");
  const r1 = await reply("ALLOW-NEXT");
  check("allow: the click ran", await until(async () => count("next") === 1), JSON.stringify(hits));
  check("allow: no approval card", (await ui.locator(".gp-approve").count()) === 0, r1);

  // ---------- ask: Place order shows a card with the rule; Deny stops it ----------
  await send("ASK-ORDER");
  check("ask: an approval card appears", await until(async () => (await card().count()) > 0, 20000));
  const text1 = await card().innerText().catch(() => "");
  check("ask: the card names the action and the rule", /Purchases & payments/.test(text1) && /Rule/.test(text1) && /every site: ask/.test(text1), text1);
  check("ask: an irreversible step doesn't offer 'Always allow'", (await card().locator("button", { hasText: "Always allow on this site" }).count()) === 0);
  await card().locator("button", { hasText: "Deny" }).click();
  const r2 = await reply("ASK-ORDER");
  check("ask: denied → nothing was ordered", count("order") === 0, JSON.stringify(hits));
  check("ask: the model is told it was declined", /declined/.test(r2), r2);

  // ...and Approve runs it.
  await send("ASK-ORDER");
  check("ask again: the card comes back", await until(async () => (await card().count()) > 0, 20000));
  await card().locator("button", { hasText: "Approve · always ask" }).click();
  await reply("ASK-ORDER");
  check("ask: approved → the order went through", await until(async () => count("order") === 1), JSON.stringify(hits));

  // ---------- block: refused, no card, the model is told why ----------
  const cardsBefore = await ui.locator(".gp-approve").count();
  await send("BLOCK-DELETE");
  const r3 = await reply("BLOCK-DELETE");
  check("block: nothing was deleted", count("delete") === 0, JSON.stringify(hits));
  check("block: no approval card", (await ui.locator(".gp-approve").count()) === cardsBefore);
  check("block: the model is told the rule blocked it", /Blocked by the user's permission rules/.test(r3) && /Delete or change records on 127\.0\.0\.1: block/.test(r3), r3);

  // ---------- ghost://permissions: make form submits ask everywhere ----------
  const pp = await go("ghost://permissions");
  check("ghost://permissions lists the site's rule", await until(async () => (await pp.locator('.card[data-site="127.0.0.1"]').count()) > 0));
  await pp.locator('#defaults .perm[data-category="submit"] a', { hasText: "Ask" }).click();
  check("a default can be changed on the page", await until(async () => (await pp.locator('#defaults .perm[data-category="submit"] a.on').innerText()) === "Ask"));

  // A submit now asks; "Always allow on this site" approves and saves a rule.
  await go(`${web}/shop`);
  await send("SUBMIT-FORM");
  check("submit: the card appears with 'Always allow on this site'", await until(async () => (await card().locator("button", { hasText: "Always allow on this site" }).count()) > 0, 20000),
    await card().innerText().catch(() => ""));
  await card().locator("button", { hasText: "Always allow on this site" }).click();
  await reply("SUBMIT-FORM");
  check("submit: approved → the form was sent", await until(async () => count("hello") === 1), JSON.stringify(hits));
  const cards2 = await ui.locator(".gp-approve").count();
  await go(`${web}/shop`);
  await send("SUBMIT-FORM");
  await reply("SUBMIT-FORM");
  check("submit again: allowed on this site now, no card", (await ui.locator(".gp-approve").count()) === cards2 && (await until(async () => count("hello") === 2)), JSON.stringify(hits));

  // The log and the saved rules.
  const pp2 = await go("ghost://permissions");
  const logText = await pp2.locator("#log").innerText();
  check("the log shows the block, the decline and the approvals", /block/i.test(logText) && /declined/i.test(logText) && /approved/i.test(logText), logText);
  const siteCard = await pp2.locator('.card[data-site="127.0.0.1"]').innerText();
  check("the page shows the site's saved 'allow' for forms", /Submit forms/.test(siteCard), siteCard);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, "permissions.json"), "utf8"));
  check("rules are saved to permissions.json", saved.rules.some((r) => r.site === "127.0.0.1" && r.category === "submit" && r.policy === "allow"), JSON.stringify(saved.rules));

  // ---------- A background task waits for approval in the Tasks drawer ----------
  await send("START-BG");
  await until(async () => !(await running()), 30000);
  await ui.click("#tasks-btn");
  const task = ui.locator(".gp-task", { hasText: "Order in background" });
  // (A task that needs you opens its chat, where the request is the last line: "Needs your OK".)
  check("background: its approval waits in the Tasks drawer", await until(async () => /Needs your OK[\s\S]*Purchases & payments/i.test(await task.innerText()), 40000),
    await ui.locator("#tasks-list").innerText().catch(() => ""));
  check("background: nothing ordered before approving", count("order") === 1);
  await task.locator("button", { hasText: /^Approve$/ }).click();
  // (A hidden background tab has a 0×0 viewport, so whether the page's own click handler fires
  // there isn't this test's business: the click went ahead, and the job finished.)
  check("background: approved → the click went ahead and the task finished", await until(async () => /Background order done/.test(await task.innerText()), 30000)
    && toolResults.filter(([t]) => /BG-ORDER/.test(t)).length >= 2 && !/declined|Blocked/.test(toolResults.filter(([t]) => /BG-ORDER/.test(t)).at(-1)[1]),
    `${JSON.stringify(hits)}\n${toolResults.filter(([t]) => /BG-ORDER/.test(t)).map(([, r]) => r.slice(0, 300)).join("\n---\n")}\n${await ui.locator("#tasks-list").innerText().catch(() => "")}`);
  check("background: the log records the job's approval", await until(async () => JSON.parse(fs.readFileSync(path.join(userData, "permissions.json"), "utf8")).log
    .some((e) => e.source === "background task" && e.category === "purchase" && e.decision === "approved"), 5000));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
console.log(failures ? `\n${failures} failed` : "\nAll permission e2e checks passed");
process.exit(failures ? 1 : 0);
