// End-to-end test of the Shadow agent (electron/shadow.js) in the real app, with local pages and a
// scripted stand-in for the AI (an OpenAI-compatible server set up as "Ollama", like e2e-features.js):
//   a long form → "I can fill this form" · two tabs with different prices → "Cheaper on your other tab"
//   · a failed checkout → "This checkout failed — retry?" · one offer per page · N per hour ·
//   two dismissals mute a detector on a site · gaming mode and the off switch keep it quiet ·
//   a tap starts a task · no page text reaches the AI before a tap · ghost://shadow's log and rate.
//   node test/e2e-shadow.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-shadow-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(path.join(userData, "ghost-prime-agent"), { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false,
  sidebarAtStart: "open", // the Tasks button is in the sidebar, which starts closed by default
  shadow: { perHour: 4, where: "island" } })); // the island chip (offers on the ghost buddy: test/e2e-ghost-drop.js)
fs.writeFileSync(path.join(userData, "ghost-prime-agent", "GHOST.md"), "# Ghost-Prime memory\n\n## Instructions\n\n## Notes\n- My name is Jo Tester\n- Email: jo@example.test\n- I live at 1 Main Street, 10115 Berlin, Germany\n- Phone +49 30 1234567\n");

const seen = []; // what the fake AI was sent
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const words = (n) => Array.from({ length: n }, (_, i) => ["river", "stone", "garden", "history", "people", "market", "winter", "light"][i % 8]).join(" ");
const article = `<!doctype html><title>The long read</title><article><h1>The long read</h1>${Array.from({ length: 12 }, () => `<p>${words(150)}.</p>`).join("")}</article>`;
const shop = (name, price) => `<!doctype html><title>${name}</title><script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "Product", name: "Acme Trail Runner 2", offers: { "@type": "Offer", price, priceCurrency: "EUR" } })}</script>
  <h1>Acme Trail Runner 2</h1><p class=price>€${price}</p><button>Add to cart</button>`;
const pages = {
  "/form": `<!doctype html><title>Sign up</title><h1>Create your account</h1><form>
    <label>First name <input name=first_name></label><label>Last name <input name=last_name></label>
    <label>Email <input type=email name=email></label><label>Phone <input type=tel name=phone></label>
    <label>Street address <input name=address1></label><label>City <input name=city></label>
    <label>Postcode <input name=zip></label><label>Country <input name=country></label>
    <p>SHADOWSECRET form text</p><button>Create account</button></form>`,
  "/shop-a": shop("Acme Trail Runner 2 — Shop A", 49),
  "/shop-b": shop("Acme Trail Runner 2 — Shop B", 61),
  "/checkout": `<!doctype html><title>Checkout</title><h1>Checkout</h1><div role=alert>Payment failed: your card was declined.</div><button>Pay now</button>`,
  "/article": article,
};

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    seen.push(b);
    if (!b.tools) return reply(res, { content: "{}" }); // other one-shot features aren't under test
    return reply(res, { content: "ok, compared." });
  }
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/missing") { res.writeHead(404, { "content-type": "text/html" }); return res.end("<!doctype html><title>404 Not Found</title><h1>Not found</h1>"); }
  const p = pages[u.pathname];
  res.writeHead(p ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  res.end(p ?? "not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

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
const until = async (fn, ms = 15000, step = 200) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, step)); }
  return null;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let browser, connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  connections = [browser];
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
  const nav = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
  };
  const go = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await nav(url);
    const want = url.replace(/\/\?/, "?").replace(/\/$/, "");
    await until(async () => (await work.evaluate(() => location.href)).replace(/\/\?/, "?").replace(/\/$/, "").startsWith(want));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    return work;
  };
  const open = async (url, title) => {
    await ui.mouse.move(4, 400);
    await ui.click("#new-tab");
    await nav(url);
    return until(async () => (await ui.locator(".gp-tab", { hasText: title }).count()) > 0);
  };
  const chip = ui.locator("#shadow-chip");
  const chipText = async () => ((await chip.isVisible().catch(() => false)) ? (await chip.locator(".gp-shadow-text").textContent()) : null);
  const chipSays = (re, ms = 12000) => until(async () => re.test((await chipText()) ?? ""), ms);
  const noChipFor = async (ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await chipText()) return false; await wait(250); } return true; };
  const dismiss = async () => { await chip.locator(".gp-shadow-x").click(); return until(async () => !(await chip.isVisible())); };
  const shadowPage = async () => { const p = await go("ghost://shadow"); await wait(300); return (await p.locator("body").innerText()).replace(/\s+/g, " "); };

  // ---------- A long form with fields memory knows ----------
  await go(`${web}/form`);
  check("a long form offers \"I can fill this form\"", await chipSays(/^I can fill this form$/), await chipText());
  const geo = await ui.evaluate(() => { const r = document.getElementById("shadow-chip").getBoundingClientRect(), h = document.querySelector("header.gp-tabs").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, ht: h.top, hb: h.bottom }; });
  check("…in a chip in the title bar, by the island", geo.top >= geo.ht && geo.bottom <= geo.hb + 1, JSON.stringify(geo));
  check("no page text went to an AI before a tap", !JSON.stringify(seen).includes("SHADOWSECRET"));
  check("dismissing hides the chip", await dismiss());

  await go(`${web}/form?b`);
  check("the same kind of offer comes back on another page", await chipSays(/I can fill this form/));
  await dismiss();
  await go(`${web}/form?c`);
  check("after two dismissals in a row it stops offering forms on that site", await noChipFor(6000), await chipText());
  const learned = await shadowPage();
  check("ghost://shadow lists what it learned, with Offer again", /Learned.*Forms 127\.0\.0\.1 Offer again/.test(learned), learned.slice(0, 900));

  // ---------- Two tabs with different prices; a tap starts a task ----------
  await open(`${web}/shop-a`, "Shop A");
  await wait(2500);
  await open(`${web}/shop-b`, "Shop B");
  check("the dearer tab offers \"Cheaper on your other tab: €12 less\"", await chipSays(/^Cheaper on your other tab: €12 less$/), await chipText());
  await chip.locator(".gp-shadow-go").click();
  check("tapping hides the chip", await until(async () => !(await chip.isVisible())));
  await ui.click("#tasks-btn");
  check("…and starts a task in the Tasks drawer", await until(async () => /Compare prices for Acme Trail Runner 2/.test(await ui.locator("#tasks-list").innerText()), 15000),
    await ui.locator("#tasks-list").innerText().catch(() => ""));
  check("…which the AI gets as a normal agent task", await until(async () => seen.some((b) => b.tools && JSON.stringify(b.messages).includes("Compare two offers")), 20000));
  await ui.click("#tasks-btn");

  // ---------- An error page; one offer per page; N per hour ----------
  await go(`${web}/checkout`);
  check("a failed payment offers \"This checkout failed — retry?\"", await chipSays(/^This checkout failed — retry\?$/), await chipText());
  await work.reload();
  check("one offer per page: reloading it doesn't offer again", await noChipFor(5000), await chipText());
  await go(`${web}/article`);
  check("the hourly limit (4) holds: a long article stays quiet", await noChipFor(6000), await chipText());
  const capped = await shadowPage();
  check("ghost://shadow says 4 of 4 this hour", /4 of 4 this hour/.test(capped), capped.slice(0, 400));
  const sp = work;
  await sp.fill("input[name=perHour]", "10");
  await sp.click("button:has-text('Save')");
  await until(async () => /Saved/.test(await sp.locator("body").innerText()));
  await go(`${web}/article?b`);
  check("with room again, a long article offers \"Long article — summary?\"", await chipSays(/^Long article — summary\?$/), await chipText());

  // ---------- Gaming mode and the off switch keep it quiet ----------
  await ui.evaluate(() => window.api.send("gaming:set", { on: true }));
  check("gaming mode hides the chip", await until(async () => !(await chip.isVisible())));
  await go(`${web}/missing`);
  check("…and offers nothing while it's on", await noChipFor(5000), await chipText());
  await ui.evaluate(() => window.api.send("gaming:set", { on: false }));
  await shadowPage();
  await sp.locator("input[name=on]").uncheck();
  await sp.click("button:has-text('Save')");
  await until(async () => /Saved/.test(await sp.locator("body").innerText()));
  await go(`${web}/missing?b`);
  check("the global switch turns it off", await noChipFor(5000), await chipText());

  // ---------- The log and the accept rate ----------
  const log = await shadowPage();
  check("ghost://shadow shows the accept rate", /Taken 1 of 5 offers \(20%\)/.test(log), log.slice(0, 900));
  check("…and the log, with outcomes", /Cheaper on your other tab: €12 less.*accepted/.test(log) && /dismissed/.test(log), log.slice(0, 1500));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections ?? [browser]) await b?.close().catch(() => {});
  app.kill();
  server.close();
  await wait(800);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll Shadow agent checks passed");
process.exit(failures ? 1 : 0);
