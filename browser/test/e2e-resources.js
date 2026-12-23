// End-to-end test of resource limits and hot tabs in the real app, plus renaming a tab by hand and
// downloads keeping their own names. An OpenAI-compatible server set up as a custom provider (as in
// e2e-features.js) stands in for the AI, so there are no real model calls.
//   node test/e2e-resources.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 800)}`); }
};

// ---------- The app ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-res-"));
const userData = path.join(dir, "profile");
const dlDir = path.join(dir, "dl");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, agentAuth: "custom", providers: { custom: { model: "fake-model" } },
  limits: { on: false, ramGb: 64, cpu: 100 } }));

const seen = []; // what the fake AI was sent
const ticks = { burn: 0, hog: 0 };
let hogLoads = 0;
const reply = (res, content) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] })); };
const PDF = Buffer.from("%PDF-1.4\n%fake\n");
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    const system = b.messages[0]?.content ?? "", user = b.messages.at(-1).content;
    seen.push({ system, user });
    return reply(res, "ok");
  }
  if (req.url.startsWith("/tick?")) { const k = new URL(req.url, "http://x").searchParams.get("k"); ticks[k] = (ticks[k] ?? 0) + 1; return res.end("ok"); }
  if (req.url.startsWith("/files/")) {
    const name = decodeURIComponent(req.url.split("/").at(-1));
    res.writeHead(200, { "content-type": name.endsWith(".jpg") ? "image/jpeg" : "application/pdf", "content-disposition": `attachment; filename="${name}"` });
    return res.end(PDF);
  }
  const burner = `const w = () => new Worker(URL.createObjectURL(new Blob(["for(;;){}"], { type: "text/javascript" })));`;
  const pages = {
    "/hog": () => { hogLoads++; return `<!doctype html><title>The Memory Hog Test Page - Big Allocations For Testing | Example Site</title><p id=ok>hog</p>
      <script>window.keep = []; for (let i = 0; i < 30; i++) { const a = new Uint8Array(10e6); a.fill(i + 1); keep.push(a); }
      setInterval(() => fetch("/tick?k=hog"), 300);</script>`; },
    "/burn": () => `<!doctype html><title>Inbox (3) - jes@example.com - Gmail</title><p>burn</p>
      <script>${burner} w(); w(); setInterval(() => fetch("/tick?k=burn"), 300);</script>`,
    "/report": () => `<!doctype html><title>Q3 Sales Summary - Acme Portal</title><a id=a href="/files/download">Get it</a> <a id=b href="/files/IMG_2931.jpg">Photo</a>`,
  };
  const p = pages[req.url];
  // no-store: a woken tab is restored from history, which Chromium may serve from its cache, and then no load would be counted here.
  res.writeHead(p ? 200 : 404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(p ? p() : "not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const ip = `http://127.0.0.1:${port}`, local = `http://localhost:${port}`; // two sites: two renderer processes

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_PERF: "1", GP_USER_DATA: userData, GP_DOWNLOADS: dlDir, GP_OFFLINE: "1", GP_NO_INTRO: "1",
    GP_CUSTOM_BASE: `${ip}/v1`, GP_LIMITS_TICK: "1000" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

let browser, ui, cdp;
const pages = () => browser.contexts().flatMap((c) => c.pages());
const connect = async () => {
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await until(async () => pages().find((p) => p.url().endsWith("ui/index.html")));
};
// Playwright on Windows sometimes misses pages made after it connected: reconnect if needed.
const pageWhere = async (test, ms = 6000) => {
  let p = await until(async () => pages().find((x) => test(x.url())), ms);
  if (!p) { await browser.close().catch(() => {}); await connect(); p = await until(async () => pages().find((x) => test(x.url())), ms); }
  return p;
};
const tab = (text) => ui.locator(".gp-tab:not(.is-leaving)", { hasText: text });
const stripText = () => ui.locator("#tabs").innerText();
const open = async (url, { fresh = true } = {}) => {
  await ui.mouse.move(4, 400);
  if (fresh) await ui.click("#new-tab");
  await ui.fill("#address", url);
  await ui.press("#address", "Enter");
};
const palette = async (query) => {
  await ui.click("#address");
  await ui.keyboard.press("Escape");
  await ui.keyboard.press("Control+k");
  const pal = await pageWhere((u) => u.endsWith("ui/palette.html"));
  await pal.fill("#q", query);
  // Click the row that says it (Enter would take whatever ranks first).
  const row = pal.locator(".pal-row", { hasText: query }).first();
  await until(() => row.isVisible());
  await row.dispatchEvent("mousedown");
};
// Ticks a page sends over `ms` with nobody attached (a debugging client keeps every tab running).
const measure = async (key, ms) => {
  await browser.close().catch(() => {});
  await sleep(1500);
  const a = ticks[key];
  await sleep(ms);
  const n = ticks[key] - a;
  await connect();
  return n;
};
const perfPage = () => pageWhere((u) => u.startsWith("ghost://performance"));
const limitsSaved = () => { try { return JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")).limits ?? {}; } catch { return {}; } };
// Fills in the form on ghost://performance and saves it; true once settings.json has it.
const saveLimits = async ({ on, ramGb, cpu }) => {
  const want = { ...limitsSaved(), ...(on != null && { on }), ...(ramGb != null && { ramGb }), ...(cpu != null && { cpu }) };
  const perf = await perfPage();
  await perf.waitForLoadState("domcontentloaded").catch(() => {});
  await perf.fill("input[name=ramGb]", String(want.ramGb));
  await perf.fill("input[name=cpu]", String(want.cpu));
  await perf.setChecked("input[name=on]", !!want.on);
  await perf.click("form.lim button[type=submit]");
  return until(async () => { const l = limitsSaved(); return l.on === !!want.on && l.ramGb === want.ramGb && l.cpu === want.cpu; }, 8000);
};

try {
  cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  await connect();
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);

  // Three tabs: the memory hog, the CPU burner (with Gmail's noisy title), and the report page.
  await ui.locator(".gp-tab").first().click();
  await open(`${local}/hog`, { fresh: false });
  await open(`${ip}/burn`);
  check("the pages load with their long titles", !!(await until(async () => /Memory Hog Test Page/.test(await stripText()) && /Inbox \(3\)/.test(await stripText()))), await stripText().catch(() => ""));
  await sleep(2500);
  check("tabs keep their page titles, and no title goes to the AI", /Inbox \(3\)/.test(await stripText()) && seen.length === 0, JSON.stringify(seen).slice(0, 300));

  // ---------- Renaming a tab by hand (the palette runs the same thing as the tab's "Rename tab…") ----------
  await tab("Inbox").click();
  await palette("Rename this tab");
  const box = ui.locator(".gp-tab-rename");
  check("Rename opens a box over the tab's title", !!(await until(() => box.isVisible())));
  await box.fill("My burner");
  await box.press("Enter");
  check("the typed name shows", !!(await until(async () => /My burner/.test(await stripText()))), await stripText());
  // The hover card (preview.js) shows the page's own title; the strip keeps it as the tab's description.
  const tip = await tab("My burner").evaluate((n) => n.title || n.getAttribute("aria-description"));
  check("hovering keeps the original title", /Inbox \(3\) - jes@example\.com - Gmail/.test(tip ?? ""), tip);
  await palette("Restore this tab's original name");
  check("Restore original name brings the page's own title back", !!(await until(async () => /Inbox \(3\)/.test(await stripText()) && !/My burner/.test(await stripText()))), await stripText());

  // ---------- Downloads keep their own names ----------
  await open(`${ip}/report`);
  const report = await pageWhere((u) => u.endsWith("/report"));
  await report.waitForLoadState("domcontentloaded");
  await report.click("#b");
  check("a download keeps the name it came with", !!(await until(async () => fs.existsSync(path.join(dlDir, "IMG_2931.jpg")), 15000)), fs.existsSync(dlDir) ? fs.readdirSync(dlDir).join(", ") : "no folder");
  await report.click("#b");
  check("the same again doesn't overwrite it", !!(await until(async () => fs.existsSync(path.join(dlDir, "IMG_2931 (1).jpg")), 15000)), fs.existsSync(dlDir) ? fs.readdirSync(dlDir).join(", ") : "");

  // ---------- Hot tabs page and the RAM limit ----------
  await open("ghost://performance");
  let perf = await perfPage();
  check("ghost://performance lists the tabs with CPU and memory", !!(await until(async () => /Memory Hog[\s\S]*% CPU · \d+/.test(await perf.locator("#tabs").innerText()))), await perf.locator("body").innerText().catch(() => ""));
  const hogMb = await perf.evaluate(() => [...document.querySelectorAll("#tabs .row")].find((r) => /Memory Hog/.test(r.textContent))?.querySelector(".meta").textContent);
  check("the hog's memory shows up (300 MB of arrays)", /([3-9]\d\d MB|GB)/.test(hogMb ?? ""), hogMb);
  check("the limits' form saves", await saveLimits({ on: true, ramGb: 0.25 }), JSON.stringify(limitsSaved()));
  check("over the RAM limit, the background tabs go to sleep", !!(await until(async () => (await ui.locator(".gp-tab.is-asleep", { hasText: "Memory Hog" }).count()) === 1, 15000)), appLog.join("").match(/\[limits\][^\n]*/g)?.join("\n"));
  check("…but never the tab on screen", (await ui.locator(".gp-tab.is-active.is-asleep").count()) === 0);
  check("the island says so", !!(await until(async () => /to sleep/i.test(await ui.locator("body").innerText()), 8000)));
  // (By default the music has a player of its own over the page, and the title bar has the island only while it has something to say.)
  const pill = () => ui.evaluate(() => ({ shown: document.getElementById("island").checkVisibility(), room: document.body.classList.contains("has-island"), says: document.getElementById("island").innerText }));
  check("…and leaves again, with no gap where it was", !!(await until(async () => { const p = await pill(); return !p.shown && !p.room; }, 20000)), JSON.stringify(await pill()));
  perf = await perfPage();
  check("the page shows them asleep", !!(await until(async () => /Memory Hog[^\n]*\n?[^\n]*asleep/.test(await perf.locator("#tabs").innerText()), 8000)), await perf.locator("#tabs").innerText().catch(() => ""));
  const hogTicks = await measure("hog", 2500);
  check("a sleeping tab runs nothing", hogTicks === 0, `${hogTicks} ticks`);
  perf = await perfPage();
  await saveLimits({ ramGb: 64 });
  await sleep(800);
  const loads = hogLoads;
  await tab("Memory Hog").click();
  check("opening a sleeping tab reloads it", !!(await until(async () => hogLoads > loads && (await ui.locator(".gp-tab.is-asleep", { hasText: "Memory Hog" }).count()) === 0)), `${hogLoads} loads`);

  // ---------- The CPU limit ----------
  await tab("Inbox").click(); // wakes the burner
  await until(async () => (await ui.locator(".gp-tab.is-asleep", { hasText: "Inbox" }).count()) === 0);
  await tab("performance").or(tab("Performance")).first().click();
  perf = await perfPage();
  await saveLimits({ cpu: 5 });
  await until(async () => /paused/.test(appLog.join("")), 15000);
  await sleep(500); // a tick that was under way still ends
  const burnTicks = await measure("burn", 3000);
  check("over the CPU limit, the busiest background tab is paused", burnTicks === 0 && /\[limits\] CPU over/.test(appLog.join("")), `${burnTicks} ticks; ${appLog.join("").match(/\[limits\][^\n]*/g)?.join(" | ")}`);
  perf = await perfPage();
  await saveLimits({ on: false, cpu: 100 });
  await tab("Inbox").click();
  const thawed = await measure("burn", 3500); // (a covered window throttles it to about 1/s)
  check("switching to it lets it run again", thawed >= 1, `${thawed} ticks`);

  // ---------- Kill hot tabs ----------
  await tab("performance").or(tab("Performance")).first().click();
  perf = await perfPage();
  await sleep(1500);
  await perf.click("#kill");
  check("Kill hot tabs puts the CPU burner to sleep", !!(await until(async () => (await ui.locator(".gp-tab.is-asleep", { hasText: "Inbox" }).count()) === 1, 10000)), await (await perfPage()).locator("body").innerText().catch(() => ""));
  perf = await perfPage();
  const before = await ui.locator(".gp-tab:not(.is-leaving)").count();
  await perf.locator("#tabs .row", { hasText: "Q3 Sales" }).locator("a", { hasText: "Close" }).click();
  check("Close on the page closes that tab", !!(await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === before - 1)));

  await palette("25-minute focus session");
  check("a timer counts down in the title bar", !!(await until(async () => { const p = await pill(); return p.shown && /2[45]:\d\d/.test(p.says); }, 6000)), JSON.stringify(await pill()));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
if (failures) console.log("   app log ([limits], [gaming]):", (appLog.join("").match(/\[(limits|gaming)\][^\n]*/g) ?? ["none"]).slice(0, 30).join("\n     "));
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll resource checks passed");
process.exit(failures ? 1 : 0);
