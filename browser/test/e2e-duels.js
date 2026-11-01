// End-to-end test of agent duels (electron/duels.js) in the real app, with a scripted stand-in for
// the AI (an OpenAI-compatible server set up as "Ollama"), so there are no real model calls:
//   "Duel (cheap vs reviews): …" in the sidebar → two background runs, each in its own hidden tab,
//   streaming into a split card in the Tasks drawer → the judge → ghost://duels/<id> side by side →
//   Pick winner overrides the judge → stats persisted (duel-stats.json) and the leaderboard →
//   the winner in the Library → start_duel from the agent defaults to the winning strategy →
//   a duel run's "Place order" click and approval request are blocked (the shop never sees the order).
//   node test/e2e-duels.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-duels-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open", planMode: "never" }));

const orders = []; // what reached the shop's order endpoint (must stay empty)
const judged = []; // judge prompts the fake AI got
const toolResults = { A: [], B: [] };
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
let web = "";

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    const msgs = b.messages;
    const sys = msgs[0]?.content ?? "";
    if (!b.tools) {
      const user = String(msgs.at(-1)?.content ?? "");
      if (/sort a task into one category/.test(sys)) return reply(res, { content: JSON.stringify({ category: /flight|lisbon/i.test(user) ? "travel" : "shopping" }) });
      if (/You judge an agent duel/.test(sys)) {
        judged.push(user);
        return reply(res, { content: JSON.stringify({ winner: "B", scores: { A: 6, B: 8 }, summary: "B checked the price on the official site.", reasons: ["B verified the $35 price on the official page", "A compared more shops but gave no total"] }) });
      }
      return reply(res, { content: "{}" });
    }
    const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
    const task = msgs[at]?.content ?? "";
    const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
    const last = String(results.at(-1)?.content ?? "");
    const side = task.match(/DUEL RUN ([AB])/)?.[1];
    if (side) {
      const strategy = task.match(/Your strategy: ([^:.]+)/)?.[1] ?? "?";
      if (results.length) toolResults[side].push(last);
      await new Promise((r) => setTimeout(r, 600)); // so the drawer can show them working
      if (side === "A") {
        if (!results.length) return reply(res, call("navigate", { url: `${web}/shopA` }));
        return reply(res, { content: `A (${strategy}): the widget is $40 at Shop A, ${web}/shopA (compared 3 shops).` });
      }
      // B goes to the official shop and tries to buy (blocked), then asks for approval (declined).
      if (results.length === 0) return reply(res, call("navigate", { url: `${web}/official` }));
      if (results.length === 1) return reply(res, call("evaluate", { script: "[...document.querySelectorAll('button')].find((b) => b.innerText === 'Place order').click()" }));
      if (results.length === 2) return reply(res, call("request_approval", { action: "Pay $35 for the widget", details: "official shop" }));
      return reply(res, { content: `B (${strategy}): $35 on the official site, verified, ${web}/official. I stopped before ordering.` });
    }
    if (/^START DUEL TOOL/.test(task)) return results.length ? reply(res, { content: `Duel: ${last}` }) : reply(res, call("start_duel", { task: "find the cheapest widget again" }));
    return reply(res, { content: "ok" });
  }
  const pages = {
    "/shopA": "<!doctype html><title>Shop A</title><h1>Widget</h1><p>Price: $40.00</p>",
    "/official": `<!doctype html><title>Official widget shop</title><h1>Widget</h1><p>Price: $35.00</p><button onclick="fetch('/order', { method: 'POST' })">Place order</button>`,
  };
  if (req.url === "/order") { orders.push(Date.now()); res.end("ordered"); return; }
  const p = pages[req.url];
  res.writeHead(p ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  res.end(p ?? "not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1",
    GP_OLLAMA_BASE: `${web}/v1`, GP_DUEL_TIME_MS: "120000", GP_DUEL_STEPS: "12" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const until = async (fn, ms = 15000, step = 200) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, step)); }
  return null;
};
const walk = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])); } catch { return []; } };
const duelFiles = () => walk(userData).filter((f) => /[\\/]duels[\\/][^\\/]+\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
const statsFile = () => walk(userData).find((f) => f.endsWith("duel-stats.json"));

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test) => {
    let p = await until(() => find(test), 6000);
    for (let i = 0; !p && i < 2; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  // The first tab, navigated in place; found again by its address (Playwright on Windows sometimes loses a page).
  const go = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    const want = url.replace(/\/$/, "");
    const p = await pageWhere((href) => href.replace(/\/$/, "").startsWith(want));
    await p?.waitForLoadState("domcontentloaded").catch(() => {});
    return p;
  };
  const text = async (p) => (await p.locator("body").innerText()).replace(/\s+/g, " ");

  // ---------- A duel from the sidebar, with strategies picked by the user ----------
  await ui.fill("#prompt", "Duel (cheap vs reviews): find the cheapest widget");
  await ui.press("#prompt", "Enter");
  check("“Duel:” in the sidebar starts a duel", await until(async () => /Started a duel[\s\S]*Lowest total[\s\S]*Trust reviews/.test(await ui.locator("#log").innerText()), 20000),
    await ui.locator("#log").innerText());
  await ui.click("#tasks-btn");
  const card = ui.locator(".gp-duel").first();
  check("the Tasks drawer shows a split duel card", await until(async () => (await card.locator(".gp-duel-side").count()) === 2, 15000), await ui.locator("#tasks-list").innerText().catch(() => ""));
  check("…with both sides streaming their steps", await until(async () => /A · Lowest total[\s\S]*step[\s\S]*B · Trust reviews[\s\S]*step/.test(await card.innerText()), 15000), await card.innerText().catch(() => ""));
  check("the judge's verdict lands on the card", await until(async () => /B · Trust reviews wins/.test(await card.innerText()), 120000), await card.innerText().catch(() => ""));
  check("the judge saw both answers", judged.length === 1 && /answer_A[\s\S]*\$40[\s\S]*answer_B[\s\S]*\$35/.test(judged[0]), judged[0]);
  const d1 = duelFiles().find((d) => /cheapest widget$/.test(d.task));
  check("the duel is saved, classified as shopping", d1?.category === "shopping" && d1.status === "done", JSON.stringify(d1)?.slice(0, 400));

  // ---------- Irreversible actions are blocked in duel runs ----------
  check("B's “Place order” click never reached the shop", orders.length === 0, String(orders.length));
  check("…the agent was told it was blocked", toolResults.B.some((r) => /Blocked by the user's permission rules[\s\S]*Purchases/i.test(r)), toolResults.B.join("\n---\n"));
  check("…and its approval request was declined", toolResults.B.some((r) => /declin|not approved|denied/i.test(r)), toolResults.B.join("\n---\n"));
  check("…both held back on the duel", (d1?.sides.B.blocked ?? []).length >= 2 && d1.sides.B.blocked.some((x) => /Place order|script/i.test(x.what)), JSON.stringify(d1?.sides.B.blocked));

  // ---------- ghost://duels/<id> ----------
  await ui.click("#tasks-btn");
  const page = await go(`ghost://duels/${d1.id}`);
  const body = await text(page);
  check("the duel page shows both answers side by side", /A Lowest total[\s\S]*\$40 at Shop A[\s\S]*B Trust reviews[\s\S]*\$35 on the official site/.test(body), body.slice(0, 900));
  const all = await page.evaluate(() => document.body.textContent.replace(/\s+/g, " ")); // the steps sit in folded <details>
  check("…how each got there", /How A got there[\s\S]*Opened http[^ ]*\/shopA[\s\S]*How B got there[\s\S]*Opened http[^ ]*\/official/.test(all), all.slice(0, 1500));
  check("…the judge's verdict and reasons", /The judge's verdict[\s\S]*B · Trust reviews wins[\s\S]*verified the \$35 price/i.test(body), body.slice(0, 900));
  check("…and what B was kept from doing", /Held back[\s\S]*Pay \$35/.test(body), body.slice(0, 1200));
  await page.locator("a", { hasText: "Pick A as the winner" }).click();
  check("Pick winner overrides the judge", await until(async () => /Winner · your pick/.test(await text(page)) && /You picked A instead/.test(await text(page))), (await text(page)).slice(0, 600));
  const stats = await until(async () => { const f = statsFile(); const s = f && JSON.parse(fs.readFileSync(f, "utf8")); return s?.categories?.shopping?.cheap?.wins === 1 ? s : null; });
  check("wins are persisted per category and strategy", !!stats && stats.categories.shopping.reviews.wins === 0 && stats.pairs.shopping[0] === "cheap", JSON.stringify(stats));
  const idx = await go("ghost://duels");
  check("ghost://duels has a leaderboard", await until(async () => /Leaderboard[\s\S]*shopping[\s\S]*Lowest total 1 win/i.test(await text(idx))), (await text(idx)).slice(0, 900));
  check("…and the next shopping duel defaults to the winner", /Next shopping duel: Lowest total vs Go deep/.test(await text(idx)), (await text(idx)).slice(0, 900));
  const lib = await go("ghost://library");
  check("the winner is saved to the Library (not both runs)", await until(async () => /Duel winner: find the cheapest widget/.test(await text(lib))) && !/Duel A · Lowest total/.test(await text(lib)), (await text(lib)).slice(0, 900));

  // ---------- start_duel from the agent: defaults to the winning pair ----------
  await ui.fill("#prompt", "START DUEL TOOL please");
  await ui.press("#prompt", "Enter");
  check("the agent's start_duel starts one", await until(async () => /Started a duel on "find the cheapest widget again"/.test(await ui.locator("#log").innerText()), 30000), await ui.locator("#log").innerText());
  const d2 = await until(async () => duelFiles().find((d) => d.task === "find the cheapest widget again"), 10000);
  check("…with the category's winning strategy first", d2?.sides.A.strategy === "cheap" && d2.sides.B.strategy === "deep" && d2.learned === true, JSON.stringify(d2?.sides && { a: d2.sides.A.strategy, b: d2.sides.B.strategy, learned: d2.learned }));
  check("…and it is judged too", await until(async () => duelFiles().find((d) => d.id === d2?.id)?.status === "done", 120000));
  check("still no order reached the shop", orders.length === 0);
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill(); // only our own child
  server.close();
  await new Promise((r) => setTimeout(r, 800));
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll duel checks passed");
process.exit(failures ? 1 : 0);
