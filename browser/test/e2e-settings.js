// End-to-end test of the Settings hub (ghost://settings, electron/settings-hub.js) in the real app (no model calls):
//   the hub opens with its sections · search filters them · a switch and a choice persist to settings.json ·
//   ghost://hub is an alias · a sub-page keeps the chrome · a sub-page's token action still works.
//   node test/e2e-settings.js          (GP_SHOTS=<dir> keeps screenshots of the hub there)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-settings-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
const shots = process.env.GP_SHOTS || path.join(os.tmpdir(), "gp-settings-shots");
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(shots, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false }));
const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")); } catch { return {}; } };

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

const connections = [];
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
  const work = await pageWhere((href) => href.includes("newtab.html"));
  const href = () => work.evaluate(() => location.href);
  const go = async (url, expect = url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => (await href()).startsWith(expect));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
  };
  const visibleRows = () => work.evaluate(() => [...document.querySelectorAll(".hs-row")].filter((r) => r.offsetParent).map((r) => r.querySelector("b").textContent));

  // ---------- The hub ----------
  await go("ghost://settings");
  check("ghost://settings opens the hub", await until(async () => (await work.locator("h1").first().innerText()).startsWith("Settings")));
  const groups = await work.locator(".hs-group h2").allInnerTexts();
  check("it lists the seven sections", groups.length === 7 && ["General", "AI & agent", "Privacy & safety", "Browsing", "Media & island", "Messages & phone", "Performance"].every((g) => groups.includes(g)), groups.join(", "));
  check("the sidebar groups every page", (await work.locator(".gp-side-group").count()) === 7 && (await work.locator(".gp-side a.it").count()) >= 24);
  check("rows show cheap state (counts)", /\d+ (page|bookmark|skill|password)s?/.test(await work.locator(".hs-group").first().innerText() + await work.locator("#browsing").innerText()));
  await work.setViewportSize?.({ width: 1280, height: 860 }).catch(() => {});
  await work.screenshot({ path: path.join(shots, "settings-hub-night.png") });
  await work.screenshot({ path: path.join(shots, "settings-hub-night-full.png"), fullPage: true });

  // Search filters the rows (and the sidebar), across sections.
  await work.fill("#gp-side-q", "tidy");
  const tidy = await visibleRows();
  check("search filters entries by title", tidy.includes("Tidy tab names") && tidy.length < 6 && !tidy.includes("Theme"), tidy.join(" | "));
  await work.fill("#gp-side-q", "ollama");
  const oll = await visibleRows();
  check("search matches descriptions and keywords", oll.includes("Local AI") && oll.includes("AI provider & account"), oll.join(" | "));
  check("sections without a match hide", (await work.locator(".hs-group:not([hidden])").count()) < 7);
  await work.fill("#gp-side-q", "zzqqxx");
  check("no match says so", await work.locator(".hs-none").isVisible());
  await work.fill("#gp-side-q", "");
  check("clearing the search shows everything again", (await work.locator(".hs-group:not([hidden])").count()) === 7);

  // ---------- Switches persist ----------
  const sw = (id) => work.locator(`.hs-sw[data-id="${id}"]`).first();
  check("mini windows start on", (await sw("miniWindows").getAttribute("aria-checked")) === "true");
  await sw("miniWindows").click();
  check("turning mini windows off flips the switch", await until(async () => (await sw("miniWindows").getAttribute("aria-checked")) === "false"));
  check("…and saves settings.miniWindows = false", await until(async () => saved().miniWindows === false));
  await sw("tidyTabs").click();
  check("tidy tab names saves settings.tidyTabs (same function as the palette)", await until(async () => saved().tidyTabs === true));
  check("every copy of that switch updates (General and Performance)", await until(async () => (await work.locator('.hs-sw[data-id="tidyTabs"][aria-checked="true"]').count()) === 2));
  await work.selectOption('.hs-sel[data-id="planMode"]', "never");
  check("plan preview choice saves settings.planMode", await until(async () => saved().planMode === "never"));
  await work.reload();
  check("switches show the saved state after a reload", (await sw("miniWindows").getAttribute("aria-checked")) === "false" && (await work.inputValue('.hs-sel[data-id="planMode"]')) === "never");
  check("private mode waits for a local model", (await sw("localPrivate").getAttribute("aria-disabled")) === "true");
  const forged = await work.evaluate(() => fetch("ghost://settings/set?json=1&id=miniWindows&v=1&t=nope").then((r) => r.url));
  check("a switch without the token does nothing", saved().miniWindows === false && !forged.includes("json"), forged);

  // ---------- ghost://hub, and sub-pages in the same chrome ----------
  await go("ghost://hub", "ghost://settings");
  check("ghost://hub is an alias for ghost://settings", (await href()).startsWith("ghost://settings"));
  await work.click('a.hs-row[href="ghost://memory"]');
  await until(async () => (await href()).startsWith("ghost://memory"));
  check("opening a sub-page keeps the sidebar", (await work.locator(".gp-side a.it[aria-current=page]").getAttribute("href")) === "ghost://memory");
  const crumb = await work.locator(".gp-crumb").innerText();
  check("…with a breadcrumb back to Settings", /Settings[\s\S]*AI & agent[\s\S]*AI provider & account/.test(crumb), crumb);
  // A token-protected form on the sub-page still works.
  await work.fill("textarea[name=content]", "# Ghost-Prime memory\n- likes the settings hub");
  await work.click("button:has-text('Save memory')");
  check("the sub-page's token action still works", await until(async () => (await href()).includes("n=saved")));
  check("…and saved the file", await until(async () => {
    const f = fs.readdirSync(userData, { recursive: true }).find((p) => String(p).endsWith("GHOST.md"));
    return f && fs.readFileSync(path.join(userData, f), "utf8").includes("likes the settings hub");
  }));
  check("the page after the action keeps the chrome", (await work.locator(".gp-side").count()) === 1 && (await work.locator(".gp-crumb a.back").count()) === 1);
  // Module pages get the same chrome too.
  for (const p of ["boosts", "permissions", "triggers", "local-ai", "history"]) {
    await go(`ghost://${p}`);
    const ok = await until(async () => (await work.locator(`.gp-side a.it[aria-current=page][href="ghost://${p}"]`).count()) === 1 && (await work.locator(".gp-crumb").count()) === 1);
    check(`ghost://${p} is in the Settings chrome`, !!ok);
  }
  // Every page the sidebar lists opens (no "Not found"), inside the chrome.
  const listed = await work.evaluate(() => [...document.querySelectorAll(".gp-side a.it")].map((a) => a.getAttribute("href")));
  const broken = [];
  // ghost://studio is listed too but is a full-page editor with its own layout (electron/studio.js): it only has to load.
  const STANDALONE = new Set(["ghost://studio"]);
  for (const h of listed) {
    await go(h);
    const ok = STANDALONE.has(h)
      ? await until(async () => (await href()).startsWith(h) && !/not found/i.test(await work.locator("body").innerText()), 6000)
      : await until(async () => (await work.locator(".gp-side").count()) === 1 && !/not found/i.test(await work.locator("h1").first().innerText()), 6000);
    if (!ok) broken.push(h);
  }
  check(`every sidebar page opens (${listed.length})`, listed.length >= 30 && broken.length === 0, `broken: ${broken.join(", ")}`);
  // Sidebar search on a sub-page filters its links; the breadcrumb goes back to the hub.
  await work.fill("#gp-side-q", "vault");
  const left = await until(async () => { const l = await work.locator(".gp-side a.it:visible").allInnerTexts(); return l.length < 5 && l; });
  check("the sidebar search filters its links", left && left.length === 1 && left[0] === "Vault", left);
  await work.click(".gp-crumb a.back");
  check("the breadcrumb goes back to the hub", await until(async () => (await href()).startsWith("ghost://settings")));

  // Day theme through the hub (the same setTheme as the menu); the hub re-skins.
  await work.selectOption('.hs-sel[data-id="theme"]', "day");
  check("theme choice saves settings.theme", await until(async () => saved().theme === "day"));
  await until(async () => work.evaluate(() => document.body.classList.contains("theme-day")));
  await sleep(600);
  await work.screenshot({ path: path.join(shots, "settings-hub-day.png") });
  await go("ghost://skills");
  await work.screenshot({ path: path.join(shots, "settings-skills-day.png") });
  console.log(`   screenshots: ${shots}`);
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll settings checks passed");
process.exit(failures ? 1 : 0);
