// End-to-end test of spaces and link routing rules in the real app (no model calls).
//   node test/e2e-spaces.js
// Creates a space, keeps tabs apart, switches by click and Ctrl+Alt+N, moves a tab from the
// palette, routes a target=_blank link into a space with a rule, then restarts the app and
// checks that the spaces and their tabs came back.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-spaces-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: true, sidebarAtStart: "open" }));

// Pages with a title from the path; /links has a target=_blank link into /routed/.
const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  const name = req.url.split("/").filter(Boolean).join(" ") || "root";
  res.end(`<!doctype html><title>${name} page</title><h1>${name}</h1>
    <a id="go" href="/routed/x" target="_blank" style="display:block;font-size:40px">routed link</a>
    <a id="plain" href="/plain" target="_blank" style="display:block;font-size:40px">plain link</a>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const appLog = [];
let app;
const launch = () => {
  fs.rmSync(portFile, { force: true });
  app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
    env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1" },
  });
  app.stderr.on("data", (d) => appLog.push(String(d)));
  app.stdout.on("data", (d) => appLog.push(String(d)));
};

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

let browser, ui;
const pageWhere = (test, ms) => until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => test(p.url())), ms);
// What the UI shows: the current space, the switcher and the strip's tab titles.
const view = () => ui.evaluate(() => ({
  space: document.body.dataset.space,
  tint: document.body.classList.contains("has-space-tint"),
  switcher: !document.getElementById("spaces").hidden,
  spaces: [...document.querySelectorAll("#spaces .gp-space[data-id]")].map((b) => ({ id: b.dataset.id, name: b.ariaLabel, on: b.classList.contains("is-on") })),
  tabs: [...document.querySelectorAll("#tabs .gp-tab:not(.is-leaving) .gp-tab-title")].map((t) => t.textContent),
}));
const has = (v, word) => v.tabs.some((t) => t.includes(word));
const go = async (url) => {
  await ui.click("#address");
  await ui.fill("#address", url);
  await ui.press("#address", "Enter");
};
const newTab = async (url) => {
  const n = (await view()).tabs.length;
  await ui.evaluate(() => window.api.send("tab:new"));
  await until(async () => (await view()).tabs.length > n);
  await go(url);
};
const keys = async (combo) => { await ui.click("#prompt").catch(() => {}); await ui.keyboard.press(combo); };
// Runs the palette's top match for `text`.
const palette = async (text) => {
  await keys("Control+k");
  const pal = await pageWhere((u) => u.endsWith("ui/palette.html"));
  if (!pal) return false;
  await until(() => pal.locator("#q").isVisible());
  await pal.fill("#q", text);
  // Enter once the top row is the command asked for.
  await until(async () => (await pal.locator("#list [role=option]").first().textContent()).includes(text), 5000);
  await sleep(150);
  await pal.press("#q", "Enter");
  return true;
};
const first = () => ui.evaluate(() => {
  const t = document.querySelector("#tabs .gp-tab:not(.is-leaving)");
  return t && { pinned: t.classList.contains("is-pinned"), title: t.querySelector(".gp-tab-title").textContent };
});
const connect = async () => {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await ui.locator("#tabs .gp-tab").count()) >= 1);
};

let work = null;
try {
  launch();
  await connect();
  let v = await view();
  check("one space at first: no switcher, no tint", !v.switcher && !v.tint && v.space === "home", JSON.stringify(v));

  // Home gets a page of its own.
  await go(`${web}/home`);
  check("Home shows its page", await until(async () => has(await view(), "home page")));

  // A new space: switched to, with a fresh tab, a switcher and its colour.
  await ui.evaluate(() => window.api.send("spaces:new", { name: "Work", emoji: "💼", color: "#3e63dd" }));
  v = await until(async () => { const x = await view(); return x.space !== "home" && x.switcher ? x : null; });
  check("New space switches to it", !!v, JSON.stringify(await view()));
  work = v?.space;
  check("…the switcher shows both spaces", v?.spaces.length === 2 && v.spaces.find((s) => s.on)?.name === "Work", JSON.stringify(v?.spaces));
  check("…the window takes its colour", !!v?.tint);
  check("…and Home's tabs are hidden", v && !has(v, "home page") && v.tabs.length === 1, JSON.stringify(v?.tabs));
  await go(`${web}/work`);
  check("Work shows its page", await until(async () => has(await view(), "work page")));

  // Ctrl+Alt+1 / Ctrl+Alt+2 jump between spaces.
  await keys("Control+Alt+1");
  v = await until(async () => { const x = await view(); return x.space === "home" ? x : null; });
  check("Ctrl+Alt+1 goes Home", !!v, JSON.stringify(await view()));
  check("…showing only Home's tabs", v && has(v, "home page") && !has(v, "work page"), JSON.stringify(v?.tabs));
  check("…without the tint", v && !v.tint);
  await keys("Control+Alt+2");
  check("Ctrl+Alt+2 goes to Work", await until(async () => { const x = await view(); return x.space === work && has(x, "work page"); }));

  // Clicking a space in the switcher.
  await ui.click("#spaces .gp-space[data-id=home]");
  check("clicking a space switches to it", await until(async () => (await view()).space === "home"));

  // Move a tab to Work from the palette.
  await newTab(`${web}/mover`);
  check("a second Home tab", await until(async () => has(await view(), "mover page")));
  check("the palette opens", await palette("Move tab to space"));
  v = await until(async () => { const x = await view(); return !has(x, "mover page") ? x : null; });
  check("Move tab to space takes it out of Home", !!v && has(v, "home page"), JSON.stringify(await view()));
  await keys("Control+Alt+2");
  check("…and it is in Work", await until(async () => { const x = await view(); return x.space === work && has(x, "mover page") && has(x, "work page"); }));

  // A routing rule: links to /routed/ open in Work.
  await keys("Control+Alt+1");
  await until(async () => (await view()).space === "home");
  await go("ghost://routing");
  const rp = await pageWhere((u) => u.startsWith("ghost://routing"));
  check("ghost://routing opens", !!rp);
  if (rp) {
    await rp.waitForSelector("#add-rule");
    await rp.fill("#add-rule input[name=pattern]", `${web.replace("http://", "")}/routed`);
    await rp.selectOption("#add-rule select[name=target]", "space");
    await rp.selectOption("#add-rule select[name=space]", work);
    await rp.click("#add-rule button[type=submit]");
    check("the rule is saved", await until(async () => (await rp.locator(".rule").count()) === 1));
  }
  await go(`${web}/links`);
  const links = await pageWhere((u) => u.endsWith("/links"));
  check("the links page loads", !!links);
  if (links) {
    await links.waitForSelector("#go");
    await links.click("#go");
    v = await until(async () => { const x = await view(); return x.space === work && has(x, "routed x page") ? x : null; });
    check("a target=_blank link with a rule opens in its space", !!v, JSON.stringify(await view()));
    // Without a rule, links stay in the space they came from.
    await keys("Control+Alt+1");
    await until(async () => (await view()).space === "home");
    await links.click("#plain");
    check("a link without a rule stays in its space", await until(async () => { const x = await view(); return x.space === "home" && has(x, "plain page"); }), JSON.stringify(await view()));
  }

  // Pin the plain page (the active tab): it moves to the front of Home's strip.
  await palette("Pin tab");
  check("a pinned tab goes first", await until(async () => { const f = await first(); return f?.pinned && f.title.includes("plain page"); }), JSON.stringify(await first()));

  // Restart: spaces, their tabs and the rule come back.
  // Close the window like a user (the session is saved as it closes), so the profile is free
  // for the next launch (one app per profile); kill it only if it hangs.
  await sleep(1200);
  const exited = new Promise((r) => (app.exitCode != null ? r() : app.once("exit", r)));
  await ui.evaluate(() => window.api.send("win:close")).catch(() => {});
  await browser.close().catch(() => {});
  if (!(await Promise.race([exited.then(() => true), sleep(15000)]))) { app.kill(); await exited; }
  await sleep(2500); // its helper processes let go of the profile
  launch();
  await connect();
  v = await until(async () => { const x = await view(); return x.switcher && x.spaces.length === 2 && x.tabs.length ? x : null; }, 20000);
  check("after a restart both spaces are back", !!v, JSON.stringify(await view()));
  v = await until(async () => { const x = await view(); return x.space === "home" && has(x, "plain page") && has(x, "links page") ? x : null; });
  check("…Home has its tabs", !!v, JSON.stringify(await view()));
  check("…and not Work's", v && !has(v, "work page") && !has(v, "mover page"), JSON.stringify(v?.tabs));
  check("…with its pinned tab still first", await until(async () => { const f = await first(); return f?.pinned && f.title.includes("plain page"); }), JSON.stringify(await first()));
  await keys("Control+Alt+2");
  v = await until(async () => { const x = await view(); return x.space === work && has(x, "work page") && has(x, "mover page") && has(x, "routed x page") ? x : null; });
  check("…Work has its three tabs", !!v, JSON.stringify(await view()));
  const rules = JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")).routingRules ?? [];
  check("…and the routing rule is kept", rules.length === 1 && rules[0].space === work, JSON.stringify(rules));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  app?.kill();
  server.close();
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll spaces checks passed");
  process.exit(failures ? 1 : 0);
}
