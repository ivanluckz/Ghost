// End-to-end test of Boosts and Make an app in the real app, with a scripted stand-in for the AI
// (an OpenAI-compatible server set up as a custom provider, as in e2e-features.js), so there are no real
// model calls: "Make this page…" from Ctrl+K with a live preview, discard and keep, boosts on
// every load, ghost://boosts on/off, the agent's boost_site · making an app on ghost://apps, its
// ghostApp storage on disk, its sandbox (CSP, no Node), changing and renaming it, the agent's
// make_app, and deleting.
//   node test/e2e-boosts.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-boosts-"));
const userData = path.join(dir, "profile");
const agentDir = path.join(userData, "ghost-prime-agent");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false }));

const seen = []; // the one-shot prompts the fake AI was sent
const hits = []; // every request the web server got
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

const APP = (web, extra = "") => `Here you go:\n\`\`\`html\n<!doctype html><html><head><title>Shift Tracker${extra ? " Pro" : ""}</title></head><body>
<h1>Shifts</h1><button id="add">Add shift</button><p id="count"></p>${extra}
<script>
  let n = ghostApp.get("shifts", 0);
  const show = () => { document.getElementById("count").textContent = n + " shifts"; };
  show();
  document.getElementById("add").onclick = () => { n++; ghostApp.set("shifts", n); show(); };
  document.body.dataset.node = typeof require + "," + typeof process;
  fetch("${web}/leak").then(() => { document.body.dataset.net = "open"; }, () => { document.body.dataset.net = "blocked"; });
</script></body></html>\n\`\`\``;

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  hits.push(req.url);
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    const msgs = b.messages;
    if (!b.tools) {
      const system = msgs[0]?.content ?? "", user = msgs.at(-1).content;
      seen.push({ system, user });
      if (/write "boosts"/.test(system)) {
        if (/serif/.test(user)) return reply(res, { content: JSON.stringify({ name: "Serif everywhere", css: "body { font-family: Georgia, serif !important; }", js: "" }) });
        return reply(res, { content: "```json\n" + JSON.stringify({ name: "Hide the promo", css: "#promo { display: none !important; }", js: "" }) + "\n```" });
      }
      if (/mini-apps/.test(system)) {
        if (/tip splitter/.test(user)) return reply(res, { content: "<!doctype html><html><head><title>Tip Splitter</title></head><body><h1 id=tips>Tips</h1></body></html>" });
        return reply(res, { content: APP(web, /Change it like this/.test(user) ? '<p id="weekly">Weekly total</p>' : "") });
      }
      return reply(res, { content: "ok" });
    }
    const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
    const task = msgs[at]?.content ?? "";
    const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
    const lastResult = results.at(-1)?.content ?? "";
    if (/^BOOST/.test(task)) return results.length ? reply(res, { content: lastResult })
      : reply(res, call("boost_site", { request: "underline headings", name: "Underlined", css: "h1 { text-decoration: underline !important; }", js: "document.body.dataset.boosted = 'yes';" }));
    if (/^MAKEAPP/.test(task)) return results.length ? reply(res, { content: lastResult }) : reply(res, call("make_app", { request: "a tip splitter" }));
    return reply(res, { content: "ok" });
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>Shop</title><body><header id="top" class="masthead">Shop</header>
    <h1>Welcome</h1><div id="promo" class="banner big">Buy now!</div><main id="main"><p>Things.</p></main></body>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1",
    GP_CUSTOM_BASE: `${web}/v1`, GP_TEST_OPEN_SHADOW: "1" },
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
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  // Playwright on Windows sometimes never attaches to a page made after it connected; a fresh
  // connection lists every page, so lookups fall back to one (as in e2e-features.js).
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
  check("the first tab is there", !!work);
  const norm = (u) => u.replace(/\/\?/, "?").replace(/\/$/, "");
  const go = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => norm(await work.evaluate(() => location.href)).startsWith(norm(url)));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    return work;
  };
  const promoShown = () => work.evaluate(() => getComputedStyle(document.getElementById("promo")).display !== "none");
  // The answer is in the chat of the tab that asked. When the agent opened a page in a tab of its own, the sidebar has
  // followed it there (every tab has its own chat): go back for the answer, then return to that page.
  const tabNow = () => ui.locator(".gp-tab:not(.is-leaving)").evaluateAll((all) => all.findIndex((t) => t.classList.contains("is-active")));
  const goTab = async (i) => { await ui.locator(".gp-tab:not(.is-leaving) .gp-tab-hit").nth(i).click(); await until(async () => (await tabNow()) === i, 20000); };
  const answer = async (asked, before) => {
    const now = await tabNow();
    if (now !== asked) { await goTab(asked); await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 40000); }
    const text = (await ui.locator(".gp-msg-agent").allTextContents()).slice(before).join("\n");
    if (now !== asked) await goTab(now);
    return text;
  };
  const ask = async (text) => {
    const before = await ui.locator(".gp-msg-agent").count(), asked = await tabNow();
    await ui.fill("#prompt", text);
    await ui.press("#prompt", "Enter");
    await until(async () => ui.evaluate(() => document.body.classList.contains("is-running")), 10000);
    await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 40000);
    return answer(asked, before);
  };

  // ---------- Boosts: "Make this page…" from the command palette ----------
  await go(`${web}/shop`);
  check("the page starts with its promo", await promoShown());
  await ui.click("#address");
  await ui.keyboard.press("Escape");
  await ui.keyboard.press("Control+k");
  const pal = await pageWhere((href) => href.endsWith("ui/palette.html"));
  check("Ctrl+K opens the palette", !!pal);
  await pal.fill("#q", "Boost this site");
  // Enter runs the selected row, so wait until the filtered list has it on top.
  check("the palette offers Boost this site…", !!(await until(async () => (await pal.textContent('#list [aria-selected="true"]')).includes("Boost this site"))), await pal.textContent("#list").catch(() => ""));
  await pal.press("#q", "Enter");
  const input = work.locator("#gpb-input");
  check("the boost panel opens on the page", !!(await until(() => input.isVisible())));
  await input.fill("hide the promo banner");
  await work.click("#gpb-make");
  check("the AI's boost shows as a preview", !!(await until(async () => (await work.locator("#gpb-result").isVisible()) && !(await promoShown()))),
    await work.locator("#gpb-status").textContent().catch(() => ""));
  check("the preview is named", (await work.textContent("#gpb-name")) === "Hide the promo");
  const sent = seen.find((s) => /write "boosts"/.test(s.system))?.user ?? "";
  check("the AI got the request and a DOM outline with real ids and classes", /hide the promo banner/.test(sent) && /div#promo\.banner\.big/.test(sent) && /header#top\.masthead/.test(sent), sent.slice(0, 600));
  await work.click("#gpb-discard");
  check("Discard takes the preview away", !!(await until(promoShown)));
  check("nothing was saved after discarding", !(readJson(path.join(agentDir, "boosts.json")) ?? []).length);

  await input.fill("hide the promo banner");
  await work.click("#gpb-make");
  await until(() => work.locator("#gpb-result").isVisible());
  await work.click("#gpb-keep");
  const saved = await until(async () => readJson(path.join(agentDir, "boosts.json"))?.[0]);
  check("Keep saves the boost for the site", saved?.host === "127.0.0.1" && /#promo/.test(saved?.css ?? ""), JSON.stringify(saved));
  check("the panel says it's kept", /Kept/.test(await work.textContent("#gpb-status")));
  await work.reload();
  await work.waitForLoadState("domcontentloaded");
  check("the boost is put in on every load", !!(await until(async () => !(await promoShown()))));

  // ---------- ghost://boosts: list, turn off and on ----------
  await go("ghost://boosts");
  check("ghost://boosts lists it under its site", (await work.textContent("body")).includes("Hide the promo") && (await work.textContent(".day")).includes("127.0.0.1"));
  await work.click(".boost .toggle");
  await until(async () => (await work.textContent(".boost .toggle")).trim() === "Off");
  check("a boost turns off", readJson(path.join(agentDir, "boosts.json"))?.[0]?.enabled === false);
  await go(`${web}/shop`);
  check("a boost that's off doesn't run", await until(promoShown, 4000));
  await go("ghost://boosts");
  await work.click(".boost .toggle");
  await until(async () => readJson(path.join(agentDir, "boosts.json"))?.[0]?.enabled === true);
  await go(`${web}/shop`);
  check("and back on, it runs again", !!(await until(async () => !(await promoShown()))));

  // ---------- The agent's boost_site ----------
  const r1 = await ask("BOOST underline the headings on this site");
  check("the agent saves a boost with boost_site", /Saved the boost "Underlined"/.test(r1), r1);
  await go(`${web}/shop?again`);
  check("the agent's CSS and JS run on the site", !!(await until(() => work.evaluate(() => document.body.dataset.boosted === "yes" && getComputedStyle(document.querySelector("h1")).textDecorationLine === "underline"))));

  // ---------- Make an app ----------
  await ui.keyboard.press("Control+k");
  await pal.fill("#q", "Make an app");
  check("the palette offers Make an app…", !!(await until(async () => (await pal.textContent("#list")).includes("Make an app"))));
  await pal.press("#q", "Escape");
  await go("ghost://apps");
  await work.fill("input[name=request]", "Build me a tracker for my shifts");
  await work.click("form[action='ghost://apps/make'] button");
  const appHref = await until(async () => { const h = await work.evaluate(() => location.href); return /^ghost:\/\/app-[a-f0-9]{10}\/$/.test(h) && h; });
  check("making an app opens it at ghost://app-<id>/", !!appHref);
  check("the app loads once it's made", !!(await until(() => work.locator("#add").isVisible(), 15000)));
  const id = appHref?.match(/app-([a-f0-9]{10})/)?.[1];
  check("the AI was asked for the app", seen.some((s) => /mini-apps/.test(s.system) && /tracker for my shifts/.test(s.user)));
  check("the app is named from its <title>", readJson(path.join(agentDir, "apps.json"))?.[0]?.name === "Shift Tracker");
  await work.click("#add");
  await work.click("#add");
  check("the app's own state works", (await work.textContent("#count")) === "2 shifts");
  const dataFile = path.join(agentDir, "apps", `${id}.data.json`);
  check("ghostApp.set saves to the app's own file", !!(await until(async () => readJson(dataFile)?.shifts === 2)), fs.existsSync(dataFile) ? fs.readFileSync(dataFile, "utf8") : "(no file)");
  await work.reload();
  await work.waitForLoadState("domcontentloaded");
  check("its data is there after a reload", !!(await until(async () => (await work.textContent("#count")) === "2 shifts")));
  check("the app has no Node", (await work.evaluate(() => document.body.dataset.node)) === "undefined,undefined");
  check("the app can't reach the network (CSP)", !!(await until(async () => (await work.evaluate(() => document.body.dataset.net)) === "blocked")) && !hits.includes("/leak"));
  const csp = await work.evaluate(async () => (await fetch(location.href).catch(() => null))?.headers.get("content-security-policy") ?? "");
  check("the app is served with a strict CSP", csp === "" || /default-src 'none'/.test(csp)); // its own fetch is blocked too, which is fine
  check("other pages don't get ghostApp", await (async () => { await go(`${web}/shop`); return work.evaluate(() => typeof window.ghostApp === "undefined"); })());

  // Change it with the AI, keeping its data; rename it.
  await go("ghost://apps");
  check("ghost://apps lists the app", (await work.textContent(".app .open")) === "Shift Tracker");
  await work.fill(".app form[action='ghost://apps/change'] input[name=request]", "add a weekly total");
  await work.click(".app form[action='ghost://apps/change'] button");
  check("changing it with the AI updates the app", !!(await until(async () => (await work.evaluate(() => location.href)).startsWith(appHref) && work.locator("#weekly").isVisible(), 15000)));
  check("the change got the current app to edit", seen.some((s) => /Change it like this: add a weekly total/.test(s.user) && /ghostApp\.get\("shifts"/.test(s.user)));
  check("the change keeps the app's data", !!(await until(async () => (await work.textContent("#count")) === "2 shifts")));
  await go("ghost://apps");
  await work.fill(".app form[action='ghost://apps/rename'] input[name=name]", "My shifts");
  await work.click(".app form[action='ghost://apps/rename'] button");
  check("an app can be renamed", !!(await until(async () => (await work.textContent(".app .open")) === "My shifts")));

  // The agent's make_app.
  const r2 = await ask("MAKEAPP make me a tip splitter");
  check("the agent makes an app with make_app", /Made the app "Tip Splitter"/.test(r2), r2);
  check("its app opens in a tab", !!(await pageWhere((h) => /^ghost:\/\/app-/.test(h) && !h.includes(id))));

  // Delete: the app and its data are gone.
  await go(`ghost://apps?confirm=${id}`);
  await work.click(".confirm .gp-btn-primary");
  await until(async () => !(readJson(path.join(agentDir, "apps.json")) ?? []).some((a) => a.id === id));
  check("deleting an app removes it and its data", !(readJson(path.join(agentDir, "apps.json")) ?? []).some((a) => a.id === id) && !fs.existsSync(dataFile) && !fs.existsSync(path.join(agentDir, "apps", `${id}.html`)));
} catch (err) {
  check("no errors", false, err.stack);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(600);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll boosts & apps checks passed");
process.exit(failures ? 1 : 0);
