// End-to-end test of what web pages can't do to the browser itself, in the real app: no site or mini app opens one of
// Ghost-Prime's own pages (ghost://, with buttons like "Remove all passwords"), none of these pages runs what's in its
// address, a link in a task's answer opens as a tab and never inside the UI, and a key meant for something else doesn't
// answer an approval card. No model.   node test/e2e-page-holes.js
import "./electron-stub.js"; // for the list of own pages below
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
const { INTERNAL_PAGES } = await import("../electron/internal.js");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-holes-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(path.join(userData, "ghost-prime-agent", "apps"), { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, planMode: "never", userscripts: true }));

const TARGET = "ghost://vault?confirm=all";
const SITE = `<!doctype html><title>A site</title>
  <a id="link" href="${TARGET}">x</a><a id="blank" target="_blank" href="${TARGET}">y</a>
  <form id="form" action="ghost://vault"><input name="confirm" value="all"></form>
  <button id="open" onclick="open('${TARGET}')">o</button>
  <button id="later" onclick="const w = open('about:blank'); w.location = '${TARGET}'">l</button>`;
const server = http.createServer((req, res) => {
  if (req.url === "/redirect") { res.writeHead(302, { location: TARGET }); return res.end(); }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(req.url === "/refresh" ? `<!doctype html><title>Refresh</title><meta http-equiv="refresh" content="0;url=${TARGET}">` : SITE);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

// A finished task and a mini app, as if from last time.
const JOB = { id: "j1", title: "Look it up", prompt: "Look it up", url: null, source: "sidebar", status: "done", created: Date.now(), started: Date.now(), finished: Date.now(), steps: [], error: null, pending: null, tabId: null, cost: null,
  text: `Here is [the answer](${web}/answer) and ${web}/bare. [Not this](javascript:alert(1)) or [a "quoted](${web}/q"onmouseover="alert(1)) one.` };
const APP = "0123456789";
const agentDir = path.join(userData, "ghost-prime-agent"); // electron/account.js
fs.writeFileSync(path.join(agentDir, "jobs.json"), JSON.stringify([JOB]));
fs.writeFileSync(path.join(agentDir, "apps.json"), JSON.stringify([{ id: APP, name: "Mine", prompt: "x", changes: [], status: "ready", at: Date.now(), updated: Date.now() }]));
fs.writeFileSync(path.join(agentDir, "apps", `${APP}.html`), SITE.replace("A site", "My app"));

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1" },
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
  work.setDefaultTimeout(4000);
  const go = (url) => work.goto(url, { timeout: 10000 }).catch(() => {});
  const at = () => work.evaluate(() => location.href).catch(() => work.url());
  const tabs = () => ui.locator(".gp-tab").count();
  // Every tab's address, from the strip's own state.
  const own = async () => { const out = []; for (const p of browser.contexts().flatMap((c) => c.pages())) { const u = await p.evaluate(() => location.href).catch(() => ""); if (/^ghost:\/\/(?!app-)/.test(u)) out.push(u); } return out; };

  // ---------- Nobody but Ghost-Prime opens its pages ----------
  // A click with the mouse: page.click() waits for the navigation that was stopped, and times out. (Chromium drops clicks until
  // a new page has been painted, which takes a while on a busy machine: again if it didn't arrive.)
  const clicked = () => work.evaluate(() => window.__clicked).catch(() => 1);
  const press = async (sel) => {
    const b = await work.locator(sel).boundingBox();
    for (let i = 0; i < 8 && !(await clicked()); i++) { await work.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await sleep(250); }
  };
  const WAYS = {
    "location": () => work.evaluate((t) => { location.href = t; }, TARGET), "a link": () => press("#link"), "a link to a new tab": () => press("#blank"),
    "a form": () => work.evaluate(() => document.getElementById("form").submit()), "window.open": () => press("#open"), "a new tab sent on": () => press("#later"),
  };
  for (const [who, url] of [["a website", `${web}/`], ["a mini app", `ghost://app-${APP}/`]]) {
    const got = [];
    await go(url);
    check(`${who} is open`, (await at()).startsWith(url), await at());
    for (const [way, act] of Object.entries(WAYS)) {
      await go(url);
      await work.evaluate(() => { window.__clicked = 0; addEventListener("click", () => window.__clicked++, true); });
      await act().catch(() => {});
      await sleep(700);
      const seen = await own(), missed = /link|open|tab/.test(way) && !(await clicked());
      if (seen.length || missed) got.push(`${way}: ${seen.join() || "the click didn't arrive"}`);
      for (const p of allPages()) if (/^ghost:\/\/(?!app-)/.test(p.url()) && p !== work) await p.close().catch(() => {});
    }
    if (who === "a website") for (const p of ["redirect", "refresh"]) { await go(`${web}/${p}`); await sleep(700); if ((await own()).length) got.push(p); }
    check(`${who} can't open Ghost-Prime's own pages (${Object.keys(WAYS).join(", ")}${who === "a website" ? ", a redirect, a refresh" : ""})`, !got.length, got.join("\n"));
  }
  while ((await tabs()) > 1) { const n = await tabs(); await ui.locator(".gp-tab .gp-tab-x, .gp-tab [aria-label^='Close']").last().click({ force: true }).catch(() => {}); await sleep(200); if ((await tabs()) === n) break; }
  await go("ghost://settings");
  await work.evaluate(() => { location.href = "ghost://library"; }); await sleep(700);
  check("…they do open each other", /^ghost:\/\/library/.test(await at()), await at());
  await ui.click("#new-tab").catch(() => {});
  const fresh = await pageWhere((href) => href.includes("newtab.html"));
  await fresh?.evaluate(() => { location.href = "ghost://bookmarks"; }).catch(() => {});
  check("…and so does the new-tab page", !!(await until(async () => (await own()).some((u) => /^ghost:\/\/bookmarks/.test(u)), 5000)), (await own()).join());

  // ---------- What's in an address isn't run by the page ----------
  const BAD = `"><img src=x onerror="window.__ran=1"><script>window.__ran=1</script>'`;
  const NAMES = ["id", "n", "v", "confirm", "edit", "url", "new", "remove", "print", "q", "name", "u", "type", "title", "text", "state", "run", "proposal", "pause", "origin", "on", "install", "i", "host", "fmt", "error", "consent", "code", "back", "add", "view", "retake", "focus"];
  const query = NAMES.map((n) => `${n}=${encodeURIComponent(BAD)}`).join("&"), ran = [], pages = [...new Set([...INTERNAL_PAGES, "hub", "exam", "apps", "boosts", "userscripts", "research", "meetings"])];
  let shown = 0;
  for (const url of [...pages.map((p) => `ghost://${p}?${query}`), ...["research", "meetings", "apps", "exam", "library"].map((p) => `ghost://${p}/${encodeURIComponent(BAD)}?${query}`)]) {
    await go(url);
    await sleep(60);
    const r = await work.evaluate(() => ({ ran: !!window.__ran, tag: !!document.querySelector('img[src="x"]'), text: document.body?.innerText.length ?? 0, at: location.href })).catch((e) => ({ err: e.message }));
    if (r.text > 20) shown++;
    if (r.ran || r.tag) ran.push(`${url.slice(0, 24)}…: ${JSON.stringify(r).slice(0, 160)}`);
  }
  check(`none of the ${pages.length} own pages runs or shows page code from its address`, !ran.length && shown > pages.length * 0.8, `${shown} shown\n${ran.join("\n")}`);

  // ---------- A task's answer in the drawer ----------
  await go(`${web}/`);
  await ui.click("#tasks-btn");
  const answer = ui.locator("#tasks-list .gp-task-out");
  const html = await until(() => answer.innerHTML(), 8000);
  const links = await answer.locator("a").evaluateAll((a) => a.map((x) => [x.getAttribute("href"), x.textContent, x.getAttributeNames().join(" ")]));
  check("a link in a task's answer is one link, to the web, with nothing else on it", links.length === 3 && links.every(([h, , names]) => h.startsWith(web) && names === "href data-href") && links[0][0] === `${web}/answer` && links[1][0].startsWith(`${web}/bare`), `${JSON.stringify(links)}\n${html}`);
  const before = await tabs(), uiAt = ui.url();
  await answer.locator("a").first().evaluate((a) => a.click()); // (Playwright's own click waits for a navigation that never comes when the window refuses it)
  check("…and opens as a tab, not in Ghost-Prime's own window", !!(await until(async () => (await tabs()) === before + 1 && !!(await find((h) => h === `${web}/answer`)), 8000)) && ui.url() === uiAt && (await ui.locator("#tasks-list").count()) === 1, `${await tabs()} tabs, ui at ${ui.url()}`);
  await ui.click("#tasks-btn");

  // ---------- A key that was meant for something else ----------
  const card = async (typed) => {
    await ui.evaluate((typed) => { document.querySelectorAll(".gp-approve").forEach((x) => x.remove()); const p = document.querySelector("#prompt"); p.value = typed; p.focus(); lastKeyAt = 0; window.__enter = 0; const t = Date.now(); addEventListener("keydown", () => { window.__enter ||= Date.now() - t; }, { capture: true, once: true }); window.__card = add(approvalCard({ id: `q${Math.random()}`, action: "Buy: a lamp", details: "" })); }, typed);
  };
  const open = () => ui.evaluate(() => window.__card.isConnected && !window.__card.dataset.resolved);
  let early = 0, held = null;
  for (let i = 0; i < 8 && held == null; i++) { // on a busy machine the key can take longer than that moment (0.7 s): again
    await card("");
    await ui.waitForFunction(() => document.activeElement?.closest(".gp-approve"), null, { timeout: 3000 }).catch(() => {});
    await ui.keyboard.press("Enter");
    early = await ui.evaluate(() => window.__enter);
    if (early && early < 650) held = await open();
  }
  check("Enter in the card's first moment doesn't approve it", held === true, `the key came after ${early} ms`);
  await sleep(900);
  await ui.keyboard.press("Enter");
  check("…a moment later it does", !(await open()));
  await card("a message I'm writing");
  await sleep(300);
  check("a card doesn't take the keys from a message being written", (await ui.evaluate(() => document.activeElement?.id)) === "prompt" && (await open()), await ui.evaluate(() => document.activeElement?.outerHTML.slice(0, 200)));

  // Last, because Playwright waits for the navigation that was stopped.
  await ui.evaluate((u) => { const a = Object.assign(document.createElement("a"), { href: u }); a.textContent = "stray"; document.body.append(a); a.click(); a.remove(); }, `${web}/`).catch(() => {});
  await sleep(500);
  check("no other link takes Ghost-Prime's own window to a website", ui.url() === uiAt && await ui.evaluate(() => !!document.querySelector("#tasks-list")).catch(() => false), ui.url());
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
console.log(failures ? `\n${failures} failed` : "\nAll page-hole e2e checks passed");
process.exit(failures ? 1 : 0);
