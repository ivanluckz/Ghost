// End-to-end test of the Library (ghost://library) in the real app, with a scripted stand-in for the
// AI (an OpenAI-compatible server set up as a custom provider, as in e2e-features.js), so there are no real
// model calls: the agent's save_to_library, "Save to library" on a reply, a background task's
// result, a file the agent downloaded; then the page's search, filters, preview, sorting, export,
// pin, "Continue with Ghost-Prime" and delete.
//   node test/e2e-library.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-lib-e2e-"));
const userData = path.join(dir, "profile");
const dlDir = path.join(dir, "dl");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false }));

const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
let sawTool = false;

const REPORT = "## Lisbon trip summary\n\nThe **cheapest** stay is Mar Hotel.\n\n- Fly on Friday\n- Book the pool";
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    if (!b.tools) return reply(res, { content: "ok" });
    sawTool ||= b.tools.some((t) => t.function?.name === "save_to_library");
    const msgs = b.messages;
    const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
    const task = msgs[at]?.content ?? "";
    const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
    const lastResult = results.at(-1)?.content ?? "";
    if (/^SAVE TABLE/.test(task)) return results.length ? reply(res, { content: `Done. ${lastResult}` })
      : reply(res, call("save_to_library", { kind: "table", title: "Lisbon hotels", columns: ["Hotel", "Price", "Pool"],
        rows: [["Casa Azul", 120, "rooftop"], ["Mar Hotel", 95, "none"], ["Sol Palace", 210, "indoor"]], tags: ["travel", "lisbon"] }));
    if (/^REPORT/.test(task)) return reply(res, { content: REPORT });
    if (/^DOWNLOAD/.test(task)) {
      if (!results.length) return reply(res, call("evaluate", { script: "document.getElementById('dl').click(); return 'clicked'" }));
      if (results.length === 1) return reply(res, call("wait", { seconds: 1.5 }));
      return reply(res, { content: "Downloaded the prices file." });
    }
    if (/BACKGROUND JOB/.test(task)) { await new Promise((r) => setTimeout(r, 1000)); return reply(res, { content: "Background result: flights from London start at £48." }); }
    return reply(res, { content: "ok" });
  }
  if (req.url === "/prices.csv") { res.writeHead(200, { "content-type": "text/csv", "content-disposition": 'attachment; filename="lisbon prices.csv"' }); return res.end("hotel,price\nCasa Azul,120\n"); }
  const pages = {
    "/hotels": "<!doctype html><title>Lisbon hotels</title><h1>Hotels</h1><p>Casa Azul, Mar Hotel, Sol Palace.</p>",
    "/dl": "<!doctype html><title>Prices</title><a id=dl href='/prices.csv'>Download prices</a>",
  };
  const p = pages[req.url];
  res.writeHead(p ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  res.end(p ?? "not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: dlDir, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_CUSTOM_BASE: `${web}/v1` },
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
const libFile = path.join(userData, "ghost-prime-agent", "library.json");
const saved = () => { try { return JSON.parse(fs.readFileSync(libFile, "utf8")); } catch { return []; } };

let browser, connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  check("app starts", !!cdp, appLog.join("").slice(-600));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  connections = [browser];
  // Playwright on Windows sometimes never attaches to a fresh tab; a new connection lists every page.
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test) => {
    let p = await until(() => find(test), 6000);
    for (let i = 0; !p && i < 2; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  const go = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    const norm = (u) => u.replace(/\/\?/, "?").replace(/\/$/, "").replace(/#.*$/, "");
    await until(async () => norm(await work.evaluate(() => location.href)).startsWith(norm(url)));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    return work;
  };
  const ask = async (text) => {
    const before = await ui.locator(".gp-msg-agent").count();
    await ui.fill("#prompt", text);
    await ui.press("#prompt", "Enter");
    await until(async () => ui.evaluate(() => document.body.classList.contains("is-running")), 10000);
    await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 30000);
    return (await ui.locator(".gp-msg-agent").allTextContents()).slice(before).join("\n");
  };

  // ---------- The agent saves a table ----------
  await go(`${web}/hotels`);
  const tableReply = await ask("SAVE TABLE of these hotels");
  check("the agent is offered save_to_library", sawTool);
  check("save_to_library saves the table", /Saved "Lisbon hotels" to the library as a table \(3 rows\)/.test(tableReply), tableReply);
  const table = saved().find((x) => x.title === "Lisbon hotels");
  check("…with its rows, source chat and site", table?.rows?.length === 3 && table.source.kind === "chat" && !!table.source.id && table.sites.includes("127.0.0.1"), JSON.stringify(table));

  // ---------- "Save to library" on a reply ----------
  await ask("REPORT on the trip");
  const last = ui.locator(".gp-msg-agent").last();
  await last.hover();
  const btn = last.locator(".gp-lib-save");
  check("a reply has a Save to library button", await until(() => btn.isVisible(), 5000));
  await btn.click();
  check("…which saves the reply's Markdown", !!(await until(async () => saved().find((x) => x.content === REPORT), 5000)), JSON.stringify(saved().map((x) => x.title)));
  check("…titled from its heading, and shows it's saved", saved().some((x) => x.title === "Lisbon trip summary") && await btn.evaluate((n) => n.classList.contains("is-saved")));

  // ---------- A file the agent downloads ----------
  await go(`${web}/dl`);
  await ask("DOWNLOAD the prices");
  const file = await until(async () => saved().find((x) => x.kind === "file"), 15000);
  check("a file the agent downloaded goes in the library", file?.file?.name === "lisbon prices.csv" && fs.existsSync(file.file.path),
    `${JSON.stringify(saved().map((x) => [x.kind, x.title]))}\n${fs.existsSync(dlDir) ? fs.readdirSync(dlDir).join(", ") : "(no downloads)"}`);

  // ---------- A background task's result ----------
  await ui.fill("#prompt", "BACKGROUND JOB: find flights");
  await ui.press("#prompt", "Alt+Enter");
  const job = await until(async () => saved().find((x) => x.source.kind === "job"), 25000);
  check("a finished background task's result is saved", /flights from London start at £48/.test(job?.content ?? ""), JSON.stringify(saved().map((x) => [x.kind, x.title, x.source.kind])));

  // ---------- ghost://library ----------
  const lib = await go("ghost://library");
  const text = async () => (await lib.locator("body").innerText()).replace(/\s+/g, " ");
  check("ghost://library lists everything", await until(async () => /Lisbon hotels/.test(await text()) && /Lisbon trip summary/.test(await text()) && /lisbon prices\.csv/.test(await text()) && /find flights/i.test(await text())), await text());
  check("…as cards with their kind", (await lib.locator(".lib-item").count()) === 4 && (await lib.locator(".lib-item[data-kind=table] .lib-mini").count()) === 1);
  check("filters offer kinds, sources and tags", /Table\s*1/.test(await lib.locator(".lib-filters").innerText()) && /Background task/.test(await lib.locator(".lib-filters").innerText()) && /#lisbon/.test(await lib.locator(".lib-filters").innerText()));

  await lib.fill("input[name=q]", "rooftop");
  await lib.press("input[name=q]", "Enter");
  check("full-text search finds a table by a cell", await until(async () => (await lib.locator(".lib-item").count()) === 1 && /Lisbon hotels/.test(await lib.locator(".lib-item").innerText())));
  await go("ghost://library?kind=report");
  check("the kind filter shows only reports", await until(async () => (await lib.locator(".lib-item").count()) === 2 && (await lib.locator(".lib-item[data-kind=report]").count()) === 2));
  await go("ghost://library?source=chat");
  check("the source filter shows the chat's items", await until(async () => (await lib.locator(".lib-item").count()) === 3));
  await go("ghost://library?tag=travel");
  check("the tag filter", await until(async () => (await lib.locator(".lib-item").count()) === 1));

  // Preview: a sortable table.
  await go(`ghost://library?open=${table.id}`);
  check("opening an item shows the whole table", await until(async () => (await lib.locator("#open .lib-table tbody tr").count()) === 3));
  const firstCol = () => lib.locator("#open .lib-table tbody tr td:first-child").allTextContents();
  await lib.locator("#open .lib-table th", { hasText: "Price" }).click();
  check("clicking a heading sorts by it (as numbers)", (await firstCol()).join() === "Mar Hotel,Casa Azul,Sol Palace", (await firstCol()).join());
  await lib.locator("#open .lib-table th", { hasText: "Price" }).click();
  check("…and again reverses it", (await firstCol()).join() === "Sol Palace,Casa Azul,Mar Hotel", (await firstCol()).join());

  // Export: CSV and Excel land in Downloads.
  await lib.locator("#open a[data-fmt=csv]").click();
  const csvFile = await until(async () => fs.readdirSync(dlDir).find((f) => /^Lisbon hotels.*\.csv$/.test(f)), 10000);
  const csv = csvFile ? fs.readFileSync(path.join(dlDir, csvFile), "utf8") : "";
  check("Export CSV downloads the table", /^﻿?Hotel,Price,Pool\r\nCasa Azul,120,rooftop/.test(csv), `${fs.readdirSync(dlDir).join(", ")}\n${csv}`);
  await lib.locator("#open a[data-fmt=xlsx]").click();
  const xlsx = await until(async () => fs.readdirSync(dlDir).find((f) => /^Lisbon hotels.*\.xlsx$/.test(f)), 10000);
  check("Export Excel downloads a workbook", !!xlsx && fs.readFileSync(path.join(dlDir, xlsx)).readUInt32LE(0) === 0x04034b50, fs.readdirSync(dlDir).join(", "));
  check("…and those exports aren't saved as agent files", saved().filter((x) => x.kind === "file").length === 1);

  // Copy, pin.
  await lib.locator("#open [data-act=copy]").click();
  check("Copy says so", await until(async () => /Copied to the clipboard/.test(await text())));
  await lib.locator("#open [data-act=pin]").click();
  check("Pin pins it (first, starred)", await until(async () => saved().find((x) => x.id === table.id)?.pinned === true)
    && await until(async () => (await lib.locator(".lib-item").first().getAttribute("data-id")) === table.id && /★/.test(await lib.locator(".lib-item").first().innerText())));

  // Report preview renders Markdown.
  const report = saved().find((x) => x.title === "Lisbon trip summary");
  await go(`ghost://library?open=${report.id}`);
  check("a report renders as Markdown", await until(async () => (await lib.locator("#open .lib-md h3").textContent()) === "Lisbon trip summary"
    && (await lib.locator("#open .lib-md strong").textContent()) === "cheapest" && (await lib.locator("#open .lib-md li").count()) === 2));

  // Continue with Ghost-Prime: the sidebar gets the item as context.
  await lib.locator("#open [data-act=continue]").click();
  check("Continue with Ghost-Prime puts the item in the composer", await until(async () => /Continue from "Lisbon trip summary" in my library[\s\S]*cheapest/.test(await ui.inputValue("#prompt"))),
    await ui.inputValue("#prompt"));
  await ui.fill("#prompt", "");

  // Delete (after a confirm).
  await go(`ghost://library?open=${report.id}`);
  await lib.locator("#open [data-act=delete]").click();
  await until(async () => lib.locator(".confirm").isVisible());
  await lib.locator(".confirm a", { hasText: "Delete" }).click();
  check("Delete removes it", await until(async () => !saved().some((x) => x.id === report.id) && (await lib.locator(".lib-item").count()) === 3));
  check("the Library is in the internal pages' nav", (await lib.locator("nav.links a[href='ghost://library']").count()) === 1);
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections ?? [browser]) await b?.close().catch(() => {});
  const exited = new Promise((r) => app.once("exit", r));
  app.kill();
  server.close();
  await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
  await new Promise((r) => setTimeout(r, 600));
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {} // a helper process can hold the cache a little longer
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll library checks passed");
process.exit(failures ? 1 : 0);
