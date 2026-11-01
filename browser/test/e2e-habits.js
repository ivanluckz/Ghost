// End-to-end test of Habit autopilot (electron/habits.js, src/habits.js) in the real app, with local
// pages standing in for dashboards and a sheet, and a test clock (GP_HABITS_CLOCK_FILE) so three
// "Mondays at 9:00" pass in a minute. No AI and no network:
//   off by default (nothing logged) · turned on from ghost://habits · a site added to the action
//   allowlist · three Monday runs → the island offers once · a fourth run doesn't offer again ·
//   the review form's edited steps become a skill plus a weekly schedule.
//   node test/e2e-habits.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-habits-e2e-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
const clockFile = path.join(dir, "clock.txt");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false }));
fs.writeFileSync(clockFile, "0");

const site = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  const name = req.url.slice(1) || "home";
  res.end(name === "sheet"
    ? `<!doctype html><title>Numbers sheet</title><label>Revenue <input id="rev" name="revenue"></label>`
    : `<!doctype html><title>Dashboard ${name}</title><h1>${name}</h1><p>Total: 1,234</p>`);
});
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const host = `127.0.0.1:${site.address().port}`;
const web = `http://${host}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1",
    GP_HABITS_CLOCK_FILE: clockFile, GP_HABITS_SCAN_MS: "1500" },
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
const findFile = (name) => { const f = fs.readdirSync(userData, { recursive: true }).find((p) => String(p).endsWith(name)); return f ? path.join(userData, f) : null; };
const readJson = (name) => { try { return JSON.parse(fs.readFileSync(findFile(name), "utf8")); } catch { return null; } };
const setClock = (d) => fs.writeFileSync(clockFile, String(d.getTime()));

let connections = [];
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
  const go = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => (await work.evaluate(() => location.href)).replace(/\/$/, "").startsWith(url.replace(/\/$/, "")));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    return work;
  };
  const text = (p) => p.locator("body").innerText();

  // ---------- Off by default: nothing is logged ----------
  setClock(new Date(2026, 8, 28, 9, 0));
  await go(`${web}/dash1`);
  await sleep(1500);
  check("off by default: nothing logged", !(readJson("habits.json")?.events?.length));
  let hp = await go("ghost://habits");
  check("ghost://habits explains it and is off", await until(async () => /Off: nothing is logged[\s\S]*on this device only[\s\S]*deleted after 30 days/.test(await text(hp))), await text(hp).catch(() => ""));

  // ---------- Turn it on, allow the sheet's site for actions ----------
  await hp.locator("a", { hasText: "Turn on Habit autopilot" }).click();
  check("turned on", await until(async () => /Habit autopilot is on/.test(await text(hp))), await text(hp).catch(() => ""));
  await hp.fill("input[name=host]", host);
  await hp.click("button:has-text('Allow')");
  check("allowlist takes a site", await until(async () => new RegExp(`Action capture allowlist[\\s\\S]*${host.replace(/\./g, "\\.")}`, "i").test(await text(hp))), await text(hp).catch(() => ""));

  // ---------- Three Mondays at about 9:00 ----------
  const run = async (day, min) => {
    setClock(new Date(2026, 9, day, 9, min));
    for (const p of ["dash1", "dash2", "dash3"]) { await go(`${web}/${p}`); await sleep(250); }
    const sh = await go(`${web}/sheet`);
    await sh.waitForSelector("#rev");
    await sleep(300);
    await sh.click("#rev");
    await sh.keyboard.type("1234");
    await sh.keyboard.press("Enter");
    await sleep(500);
  };
  const popped = () => ui.evaluate(() => /You do this every Monday/.test(document.body.innerText));
  await run(5, 0);
  await run(12, 5);
  check("no offer after two runs", !(await until(popped, 2500)));
  await run(19, 2);
  check("the island offers after the third run", !!(await until(popped, 15000, 100)), appLog.join("").slice(-600));
  let st = await until(async () => { const j = readJson("habits.json"); return Object.values(j?.patterns ?? {}).some((p) => p.status === "offered") && j; }, 5000);
  const offered = Object.values(st?.patterns ?? {}).find((p) => p.status === "offered");
  check("…a weekly Monday pattern with the four sites and the recorded typing", offered?.kind === "weekly" && offered.days.join() === "1" && offered.sites.length === 4
    && Object.values(offered.actions ?? {}).flat().some((s) => s.kind === "type" && s.value === "1234"), JSON.stringify(offered)?.slice(0, 800));
  check("raw events were logged with the test clock", st?.events?.some((e) => e.kind === "visit" && new Date(e.t).getDate() === 19));

  // ---------- A fourth run doesn't offer again ----------
  await until(async () => !(await popped()), 15000);
  await run(26, 0);
  check("a fourth run doesn't offer again", !(await until(popped, 5000, 100)));
  st = readJson("habits.json");
  check("…the pattern stays offered once", Object.values(st.patterns).filter((p) => p.status === "offered").length === 1
    && Object.values(st.patterns).find((p) => p.id === offered?.id)?.offeredAt === offered?.offeredAt);

  // ---------- Review and accept ----------
  hp = await go("ghost://habits");
  check("ghost://habits lists it with its confidence", await until(async () => /Mondays ~09:0\d: opens 4 sites[\s\S]*% confidence[\s\S]*Offered/.test(await text(hp))), await text(hp).catch(() => ""));
  await hp.locator("a", { hasText: "Set it up…" }).first().click();
  await until(async () => (await hp.locator("#habit-accept").count()) > 0);
  const steps = await hp.inputValue("textarea[name=steps]");
  check("the review shows the inferred steps", /Open http:\/\/127\.0\.0\.1:\d+\/dash1[\s\S]*\/sheet[\s\S]*Type "1234"/.test(steps), steps);
  await hp.fill("input[name=name]", "Monday dashboards");
  await hp.fill("textarea[name=steps]", `${steps}\nTell me the totals`);
  await hp.click("#habit-accept");
  check("accepting says it's done", await until(async () => /saved the skill “Monday dashboards”/.test(await text(hp))), await text(hp).catch(() => ""));
  const skill = (readJson("skills.json") ?? []).find((s) => s.name === "Monday dashboards");
  check("…a skill from the recorded actions", skill?.source === "shown" && skill.steps.some((l) => /Type "1234"/.test(l)) && skill.steps.at(-1) === "Tell me the totals", JSON.stringify(skill));
  const sched = (readJson("schedules.json") ?? []).find((s) => s.title === "Monday dashboards");
  check("…and a weekly Monday schedule at ~9:00 that runs it", sched?.when.every === "week" && sched.when.days.join() === "1" && /^09:0\d$/.test(sched.when.at) && /Run my skill "Monday dashboards"/.test(sched.prompt), JSON.stringify(sched));
  check("the routine is marked set up", !!(await until(async () => Object.values(readJson("habits.json").patterns).find((p) => p.id === offered?.id)?.status === "accepted", 5000)));

  // ---------- Delete all ----------
  hp = await go("ghost://habits?confirm=all");
  await hp.locator(".confirm a", { hasText: "Delete all" }).click();
  check("delete all clears the events and routines", await until(async () => { const j = readJson("habits.json"); return j && !j.events.length && !Object.keys(j.patterns).length; }));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  site.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll habit autopilot checks passed");
process.exit(failures ? 1 : 0);
