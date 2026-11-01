// End-to-end test of the real app's tab features, without model calls: sleeping tabs (and
// waking with their form state), pinned tabs, tab groups (made from the palette, renamed,
// folded) and both surviving a restart.
//   node test/e2e-tabs.js [--shots dir]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { readerScript } from "../src/reader.js";

const shotsIdx = process.argv.indexOf("--shots");
const shots = shotsIdx > 0 ? path.resolve(process.argv[shotsIdx + 1]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-tabs-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
// Tabs fall asleep after ~2 seconds here, checked twice a second.
// Tabs fall asleep fast; the sidebar starts open because these tests type into it (the app
// starts with it closed, as test/e2e-app.js also accounts for).
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ sleepAfter: 0.035, sidebarAtStart: "open" }));

const para = (i) => `<p>Paragraph ${i} of the long read. Kigali's hills catch the morning light while students walk to the Plus-STEM campus, talking about the design cycle, the inquiry statement they owe on Friday, and the robotics club that meets after lunch.</p>`;
const ARTICLE = `<!doctype html><title>Hills and Inquiry - The School Gazette</title><body>
  <nav><a href="/">Home</a> <a href="/news">News</a> <a href="/sport">Sport</a></nav><aside>Advertisement: buy shoes</aside>
  <article><h1>Hills and Inquiry</h1><p class="byline">By Ama Uwase</p>${Array.from({ length: 14 }, (_, i) => para(i + 1)).join("")}
  <img src="/x.png" onerror="document.body.dataset.pwned = 'img'"><script>document.body.dataset.pwned = (document.body.dataset.pwned || "") + "script";</script></article>
  <footer>Copyright The School Gazette</footer></body>`;
const server = http.createServer((req, res) => {
  if (req.url === "/file.txt") { res.writeHead(200, { "content-type": "text/plain", "content-disposition": 'attachment; filename="lesson-plan.txt"' }); return res.end("plan"); }
  res.writeHead(200, { "content-type": "text/html" });
  if (req.url === "/article") return res.end(ARTICLE);
  const n = req.url.slice(1);
  res.end(`<!doctype html><title>Page ${n}</title><h1>Page ${n}</h1><input id="f">`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

let app;
const appLog = [];
const launch = () => {
  fs.rmSync(portFile, { force: true });
  app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
    env: { ...process.env, GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_SLEEP_CHECK_MS: "500" },
  });
  app.stderr.on("data", (d) => appLog.push(d.toString()));
};

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 800)}`); }
};
const until = async (fn, ms = 20000, step = 150) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return null;
};
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }).catch(() => {}); };

async function connect() {
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const allPages = () => browser.contexts().flatMap((c) => c.pages());
  const ui = await until(async () => allPages().find((p) => p.url().endsWith("ui/index.html")));
  // The tab list as main.js sends it (ids, pinned, groups).
  await ui.evaluate(() => window.api.on("tabs", (d) => { window.__tabs = d; }));
  return { browser, allPages, ui };
}
// Playwright's cached page.url() can lag behind a navigation it attached to late; ask the page.
const liveUrl = (p) => (p.isClosed() ? Promise.resolve("") : p.evaluate(() => location.href).catch(() => p.url()));
async function pageAt(allPages, test) {
  for (const p of allPages()) if (!p.isClosed() && test(await liveUrl(p))) return p;
  return null;
}
const titles = (ui) => ui.locator("#tabs .gp-tab:not(.is-leaving) .gp-tab-title").allTextContents();

let browser;
try {
  launch();
  let allPages, ui;
  ({ browser, allPages, ui } = await connect());
  check("app starts", !!ui, appLog.join("").slice(-500));
  const errors = [];
  ui.on("pageerror", (e) => errors.push(e.message));

  // Three pages, one per tab.
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  await new Promise((r) => setTimeout(r, 500));
  await ui.fill("#address", `${web}/1`);
  await ui.press("#address", "Enter");
  const p1 = await until(async () => allPages().find((p) => p.url() === `${web}/1`));
  await p1.fill("#f", "kept while asleep");
  for (const n of [2, 3]) {
    await ui.click("#prompt");
    await ui.keyboard.press("Control+t");
    await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === n);
    await ui.fill("#address", `${web}/${n}`);
    await ui.press("#address", "Enter");
    await until(async () => allPages().find((p) => p.url() === `${web}/${n}`));
  }
  check("three tabs open", (await titles(ui)).join("|") === "Page 1|Page 2|Page 3", (await titles(ui)).join("|"));

  // ---------- Sleeping tabs ----------
  check("tabs you aren't looking at fall asleep", await until(async () => (await ui.locator(".gp-tab.is-asleep").count()) === 2, 15000));
  check("…their pages are let go of", await until(async () => p1.isClosed()));
  check("…but they keep their titles", (await titles(ui)).join("|") === "Page 1|Page 2|Page 3", (await titles(ui)).join("|"));
  await shot(ui, "tabs-asleep");
  await ui.locator(".gp-tab", { hasText: "Page 1" }).click();
  const woken = await until(() => pageAt(allPages, (u) => u === `${web}/1`));
  check("opening one wakes it", !!woken && !(await ui.locator(".gp-tab", { hasText: "Page 1" }).getAttribute("class")).includes("is-asleep"));
  check("…with what was typed into the page", await until(async () => (await woken.inputValue("#f")) === "kept while asleep"));

  // ---------- Pinned tabs ----------
  const idOf = (title) => ui.evaluate((t) => window.__tabs.list.find((x) => x.title === t)?.id, title);
  await ui.evaluate((id) => window.api.send("tab:pin", id), await idOf("Page 3"));
  check("pinning moves the tab first", await until(async () => (await ui.locator("#tabs .gp-tab").first().getAttribute("class")).includes("is-pinned")));
  check("…as an icon, without its title", !(await ui.locator("#tabs .gp-tab.is-pinned .gp-tab-title").isVisible()));

  // ---------- Groups: made from the palette, renamed in place, folded ----------
  await ui.locator(".gp-tab", { hasText: "Page 2" }).click();
  await ui.click("#prompt");
  await ui.keyboard.press("Control+k");
  const pal = await until(async () => allPages().find((p) => p.url().endsWith("ui/palette.html")));
  await until(async () => pal.locator("input").isVisible());
  await pal.locator("input").fill("new group");
  await until(async () => (await pal.locator("text=Add this tab to a new group").count()) > 0);
  await pal.keyboard.press("Enter");
  check("the palette puts a tab in a new group", await until(async () => (await ui.locator(".gp-tgroup").count()) === 1));
  check("…and its tab carries the group's colour", (await ui.locator(".gp-tab.in-group").count()) === 1);
  await ui.locator(".gp-tgroup").dblclick();
  const field = ui.locator(".gp-tgroup-input");
  check("double-clicking the header renames it", await until(async () => field.isVisible()));
  await field.fill("School");
  await field.press("Enter");
  check("…to the new name", await until(async () => (await ui.locator(".gp-tgroup-name").textContent()) === "School"));
  await shot(ui, "tabs-group");
  await ui.locator(".gp-tgroup").click();
  check("clicking it folds the group", await until(async () => (await ui.locator(".gp-tgroup.is-collapsed").count()) === 1));
  check("…hiding its tab and switching away from it", await until(async () => (await ui.locator(".gp-tab.is-folded").count()) === 1 && !(await ui.locator(".gp-tab.is-active").textContent()).includes("Page 2")));
  check("…with a count on the header", (await ui.locator(".gp-tgroup-count").textContent()) === "1");
  await ui.locator(".gp-tgroup").click();
  check("clicking again unfolds it", await until(async () => (await ui.locator(".gp-tab.is-folded").count()) === 0));

  // ---------- Vertical tabs show the same ----------
  await ui.click("#prompt");
  await ui.keyboard.press("Control+Shift+Comma");
  await until(async () => ui.evaluate(() => document.body.classList.contains("tabs-vertical")));
  await new Promise((r) => setTimeout(r, 500));
  await shot(ui, "tabs-vertical-groups");
  check("vertical tabs: the group header spans the panel", await until(async () => (await ui.locator(".gp-tgroup").boundingBox()).width > 150));

  // ---------- Reader mode ----------
  await ui.click("#prompt");
  await ui.keyboard.press("Control+t");
  await ui.fill("#address", `${web}/article`);
  await ui.press("#address", "Enter");
  const art = await until(() => pageAt(allPages, (u) => u === `${web}/article`));
  check("an article page shows the reader button", await until(async () => ui.locator("#reader").isVisible()));
  const parsed = await art.evaluate(readerScript("parse"));
  check("the agent's read_article gets the article without the clutter",
    parsed?.title?.startsWith("Hills and Inquiry") && parsed.text.includes("Paragraph 14") && !parsed.text.includes("Advertisement") && !parsed.text.includes("Copyright"), JSON.stringify(parsed)?.slice(0, 300));
  await ui.click("#reader");
  const rd = await until(() => pageAt(allPages, (u) => u.startsWith("ghost://reader")));
  check("the reader button opens the article view in the tab", !!rd);
  check("…with the title, byline and text", await until(async () => (await rd.locator("h1.title").textContent()).startsWith("Hills and Inquiry") && (await rd.locator("main > article").textContent()).includes("Paragraph 14")));
  check("…and none of the page's menus or ads", !(await rd.locator("body").textContent()).includes("Advertisement"));
  await new Promise((r) => setTimeout(r, 500));
  check("…and no script from the article runs", !(await rd.evaluate(() => document.body.dataset.pwned)), await rd.evaluate(() => document.body.dataset.pwned));
  check("…while the book stays lit", (await ui.locator("#reader").getAttribute("class")).includes("is-on"));
  await rd.click("#bigger");
  check("its text-size control works", await until(async () => (await rd.evaluate(() => getComputedStyle(document.body).getPropertyValue("--rd-size").trim())) === "20px"));
  await shot(rd, "reader-page");
  await ui.click("#reader");
  check("pressing it again goes back to the page", await until(async () => (await ui.inputValue("#address").catch(() => "")).includes("/article") || !!allPages().find((p) => !p.isClosed() && p.url() === `${web}/article`)));

  // ---------- The ghost companion on the new-tab page ----------
  await ui.click("#prompt");
  await ui.keyboard.press("Control+t");
  const nt = await until(async () => {
    for (const p of allPages()) if (!p.isClosed() && p.url().includes("ui/newtab.html") && (await p.evaluate(() => !!window.gpCompanion && !document.hidden).catch(() => false))) return p;
    return null;
  });
  check("the new-tab page has the ghost companion", !!nt && await until(async () => nt.locator(".ntc").isVisible()));
  const box = await nt.locator(".ntc-ghost").boundingBox();
  await nt.mouse.move(box.x + 400, box.y - 300);
  check("its eyes follow the pointer", await until(async () => parseFloat(await nt.evaluate(() => getComputedStyle(document.querySelector(".ntc")).getPropertyValue("--ex"))) > 0.5));
  await nt.evaluate(() => { const r = window.gpCompanion.react; window.__reacts = []; window.gpCompanion.react = (k, i) => { window.__reacts.push(k); return r(k, i); }; });
  await nt.locator(".ntc-ghost").click();
  check("clicking it gets a tip", await until(async () => (await nt.locator(".ntc.is-talking .ntc-bubble").textContent()).length > 10));
  await nt.evaluate(() => window.gpCompanion.react("working"));
  check("it looks busy while Ghost-Prime works", await until(async () => (await nt.locator(".ntc").getAttribute("class")).includes("is-working")));
  await nt.evaluate(() => window.gpCompanion.react("done"));
  check("…and celebrates when it's done", await until(async () => (await nt.locator(".ntc").getAttribute("class")).includes("is-happy")));
  await shot(nt, "companion-happy");
  // A real download in another tab: main.js tells the open new-tab page.
  const ntTab = await ui.evaluate(() => window.__tabs.list.find((t) => t.active)?.id);
  await ui.click("#prompt");
  await ui.keyboard.press("Control+t");
  await ui.fill("#address", `${web}/file.txt`);
  await ui.press("#address", "Enter");
  check("a finished download makes it peek out with the file", await until(async () => (await nt.evaluate(() => window.__reacts)).includes("download")));
  check("…saying what arrived", await until(async () => (await nt.locator(".ntc-bubble").textContent()).includes("lesson-plan.txt")));
  await ui.evaluate((id) => window.api.send("tab:activate", id), ntTab);
  await nt.evaluate(() => window.gpCompanion.react("download", { name: "lesson-plan.txt" }));
  await new Promise((r) => setTimeout(r, 500));
  await shot(nt, "companion-download");

  // ---------- A restart brings back pinned tabs and groups ----------
  await new Promise((r) => setTimeout(r, 1600)); // the session is saved a second after the last change
  check("no errors in the UI", errors.length === 0, errors.join("\n"));
  await browser.close().catch(() => {});
  app.kill();
  await new Promise((r) => app.once("exit", r));
  launch();
  ({ browser, allPages, ui } = await connect());
  check("after a restart, the pinned tab is still pinned and first", await until(async () => (await ui.locator("#tabs .gp-tab").first().getAttribute("class")).includes("is-pinned")));
  check("…and the group is back with its name", await until(async () => (await ui.locator(".gp-tgroup-name").textContent()) === "School"));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.message.split("\n")[0]}`);
} finally {
  await browser?.close().catch(() => {});
  app?.kill();
  await Promise.race([new Promise((r) => app?.once("exit", r)), new Promise((r) => setTimeout(r, 5000))]);
  server.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
process.exit(failures ? 1 : 0);
