// End-to-end test of "Lock Ghost-Prime" in the real app (no model calls). Windows Hello can't be
// automated, so GP_TEST_LOCK_VERIFIER stands in for the PowerShell verifier (electron/lock.js).
//   node test/e2e-lock.js
// Run 1 (no Windows Hello): starts locked with no tab and no page loaded, the password flow, the
// backoff, unlock → greeting + voice, tabs restored, background tasks held then released.
// Run 2 (Hello says no, then yes): stays locked on "no", unlocks on "yes", Ctrl+Alt+L locks again,
// and a setting changed on ghost://settings lands in lock.json.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { hashSecret } from "../electron/lock-core.js";

const PASSWORD = "open-sesame-42";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-lock-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });

// A page only the restored tab opens: any request to it means a page loaded behind the lock.
let hits = 0;
const server = http.createServer((req, res) => {
  if (req.url.startsWith("/secret")) hits++;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end("<!doctype html><title>Secret page</title><h1>Secret page</h1>");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const secretUrl = `http://127.0.0.1:${server.address().port}/secret`;

fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: true,ghostBuddy: { on: false } }));
fs.writeFileSync(path.join(userData, "session.json"), JSON.stringify({ tabs: [{ entries: [{ url: secretUrl, title: "Secret page" }], index: 0 }], active: 0 }));
fs.writeFileSync(path.join(userData, "lock.json"), JSON.stringify({ v: 1, startup: true, password: await hashSecret(PASSWORD) }));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));

async function launch(verifier) {
  try { fs.rmSync(portFile); } catch {}
  const log = [];
  const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
    env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_LOCK_VERIFIER: verifier },
  });
  app.stderr.on("data", (d) => log.push(String(d)));
  app.stdout.on("data", (d) => log.push(String(d)));
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  if (!cdp) throw new Error(`the app didn't start: ${log.join("").slice(-800)}`);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  const pageWhere = (test, ms) => until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => test(p.url())), ms);
  return { app, browser, log, pageWhere };
}
const stop = async (run) => {
  await run?.browser?.close().catch(() => {});
  if (run?.app && run.app.exitCode === null) {
    const gone = new Promise((r) => run.app.once("exit", r));
    run.app.kill(); // our own child only
    await Promise.race([gone, sleep(5000)]);
  }
};
const lockState = (lk) => lk.evaluate(() => window.gpLock.invoke("lock:state"));

let run;
try {
  // ---------- Run 1: no Windows Hello → the password ----------
  run = await launch("unavailable");
  const ui = await run.pageWhere((u) => u.endsWith("ui/index.html"));
  const lk = await run.pageWhere((u) => u.endsWith("ui/lock.html"));
  check("the lock screen is up at startup", !!lk && (await until(async () => (await lockState(lk))?.locked)));
  check("…it says Ghost-Prime is locked", (await lk.textContent("h1")) === "Ghost-Prime is locked");
  await sleep(1500); // time for anything that would wrongly open the restored tab
  check("no tab exists behind it", (await ui.locator(".gp-tab").count()) === 0);
  check("the restored page isn't loaded (no request to it)", hits === 0, `hits=${hits}`);
  check("no page with tab content anywhere", !(await run.pageWhere((u) => u.includes("/secret"), 300)));
  check("background tasks are held while locked", (await lockState(lk)).tasksHeld === true);
  check("without Windows Hello it asks for the password", !!(await until(() => lk.evaluate(() => window.__gpLock.mode === "password" && !document.getElementById("pw-box").hidden))));

  // Wrong passwords: the 3rd one starts the backoff.
  for (let i = 0; i < 3; i++) {
    await lk.fill("#pw", `wrong-${i}`);
    await lk.evaluate(() => { window.__gpLock.status = ""; }); // so the wait below sees this try's answer, not the last one's
    await lk.press("#pw", "Enter");
    await until(() => lk.evaluate(() => /not the password|Too many wrong tries/i.test(window.__gpLock.status)), 8000);
    await sleep(150);
  }
  check("a wrong password keeps it locked", (await lockState(lk)).locked === true);
  check("after 3 wrong tries it says to wait", /Too many wrong tries/.test(await lk.textContent("#status")), await lk.textContent("#status"));
  check("…and the button waits too", await lk.locator("#pw-go").isDisabled());
  const early = await lk.evaluate((pw) => window.gpLock.invoke("lock:password", pw), PASSWORD);
  check("even the right password is refused during the backoff", !early.ok && early.retryIn > 0, JSON.stringify(early));
  await until(async () => !(await lk.locator("#pw-go").isDisabled()), 6000);
  await lk.fill("#pw", PASSWORD);
  await lk.press("#pw", "Enter");
  check("the right password unlocks", !!(await until(async () => !(await lockState(lk)).locked, 8000)));
  check("the greeting shows", !!(await until(() => lk.evaluate(() => window.__gpLock.greeted === "Welcome, strongest of today" && /strongest of today/i.test(document.getElementById("greet").textContent)))));
  check("…and is spoken", (await lk.evaluate(() => window.__gpLock.spoken)) === "Welcome, strongest of today");
  check("the restored tab opens after unlocking", !!(await until(async () => (await ui.locator(".gp-tab").count()) >= 1)) && !!(await run.pageWhere((u) => u.includes("/secret"), 10000)));
  check("…and its page loads now", !!(await until(async () => hits > 0, 8000)));
  check("background tasks run again after unlocking", (await lockState(lk)).tasksHeld === false);
  await stop(run);

  // ---------- Run 2: Windows Hello says no, then yes ----------
  run = await launch("deny,ok");
  const ui2 = await run.pageWhere((u) => u.endsWith("ui/index.html"));
  const lk2 = await run.pageWhere((u) => u.endsWith("ui/lock.html"));
  check("locked again on the next start", !!lk2 && (await until(async () => (await lockState(lk2))?.locked)));
  check("Windows Hello is offered first", !(await lk2.locator("#hello-box").isHidden()));
  check("it asks Windows Hello once by itself, and a 'no' keeps it locked",
    !!(await until(() => lk2.evaluate(() => /didn't verify/.test(window.__gpLock.status)), 8000)) && (await lockState(lk2)).locked, await lk2.evaluate(() => window.__gpLock.status));
  check("still no tab after a 'no'", (await ui2.locator(".gp-tab").count()) === 0);
  await lk2.click("#hello");
  check("a 'yes' from Windows Hello unlocks", !!(await until(async () => !(await lockState(lk2)).locked, 8000)));
  check("…with the greeting", !!(await until(() => lk2.evaluate(() => window.__gpLock.unlocked === 1 && !!window.__gpLock.greeted))));
  const tab = await run.pageWhere((u) => u.includes("/secret"), 10000);
  check("the tab is back", !!tab);
  await until(() => lk2.evaluate(() => document.body.classList.contains("is-gone")), 5000);
  await sleep(1200); // the lock view hides after the greeting

  // Lock now (Ctrl+Alt+L): the lock screen comes back and the page is hidden behind it.
  await ui2.click("#address");
  await ui2.keyboard.press("Control+Alt+l");
  check("Ctrl+Alt+L locks again", !!(await until(async () => (await lockState(lk2)).locked, 5000)));
  check("…the lock screen shows again", !!(await until(() => lk2.evaluate(() => !document.body.classList.contains("is-open") && document.visibilityState === "visible"), 5000)));
  check("…the page behind it is hidden", !!(await until(async () => (await lockState(lk2)).tabsShown === 0, 5000)), JSON.stringify(await lockState(lk2)));
  check("…and background tasks hold again", (await lockState(lk2)).tasksHeld === true);
  check("Lock now doesn't ask Windows Hello by itself", !(await lockState(lk2)).verifying);
  // Every tab goes silent while locked (the tab strip shows it muted).
  const tabMuted = () => ui2.evaluate(() => [...document.querySelectorAll(".gp-tab .gp-tab-audio")].map((a) => !a.hidden && a.dataset.state === "true"));
  check("tabs are muted while locked", !!(await until(async () => { const m = await tabMuted(); return m.length >= 1 && m.every(Boolean); }, 5000)), JSON.stringify(await tabMuted().catch(() => null)));
  // A link from another app (a second launch with a URL) doesn't open over the lock: it waits for the unlock.
  const fromOther = `${secretUrl}?from=other-app`;
  const second = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), [".", fromOther], {
    env: { ...env, GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1" } });
  await Promise.race([new Promise((r) => second.once("exit", r)), sleep(15000)]);
  if (second.exitCode === null) second.kill(); // our own child only
  await sleep(800);
  const early2 = !!(await run.pageWhere((u) => u.includes("from=other-app"), 1500));
  check("a link from another app doesn't open while locked", !early2, JSON.stringify(await lockState(lk2).catch(() => null)));
  await lk2.click("#hello");
  check("unlocking again works", !!(await until(async () => !(await lockState(lk2)).locked, 8000)) && (await lk2.evaluate(() => window.__gpLock.unlocked)) === 2);
  check("…and the page is visible again", !!(await until(async () => (await lockState(lk2)).tabsShown >= 1, 6000)));
  check("…then the link from the other app opens", !!(await run.pageWhere((u) => u.includes("from=other-app"), 10000)));
  check("…and the tabs' sound is back as it was (not muted)", !!(await until(async () => { const m = await tabMuted(); return m.every((x) => !x); }, 5000)), JSON.stringify(await tabMuted().catch(() => null)));

  // Settings persist: the hub's "Lock after idle" goes to lock.json.
  await sleep(3200);
  await ui2.fill("#address", "ghost://settings#privacy");
  await ui2.press("#address", "Enter");
  const hub = await run.pageWhere((u) => u.startsWith("ghost://settings"), 10000);
  await until(() => hub.locator('.hs-sel[data-id="lockIdle"]').isVisible(), 8000);
  await hub.waitForLoadState("load").catch(() => {});
  await sleep(300);
  check("the hub lists the lock's settings", (await hub.locator('[data-id="lockStartup"]').count()) === 1 && (await hub.locator('.hs-sw[data-id="lockStartup"][aria-checked="true"]').count()) === 1);
  await hub.selectOption('.hs-sel[data-id="lockIdle"]', "5");
  const saved = await until(async () => { const j = JSON.parse(fs.readFileSync(path.join(userData, "lock.json"), "utf8")); return j.idleMinutes === 5 ? j : null; }, 5000);
  const diag = saved ? "" : await hub.evaluate(async () => { const t = new URL(document.querySelector('.hs-sw[data-id="lockStartup"]').href).searchParams.get("t"); return fetch("ghost://settings/set?json=1&id=lockIdle&v=5&t=" + t).then((r) => r.text()); }).catch((e) => e.message);
  check("a changed setting is saved in lock.json", !!saved, `${diag} ${await hub.textContent(".hs-saved").catch(() => "")} ${fs.readFileSync(path.join(userData, "lock.json"), "utf8").replace(/"(salt|hash)": "[^"]*"/g, "")}`);
  check("lock.json holds a hash, never the password", !fs.readFileSync(path.join(userData, "lock.json"), "utf8").includes(PASSWORD));
  // ghost://lock answers.
  await ui2.fill("#address", "ghost://lock");
  await ui2.press("#address", "Enter");
  const lp = await run.pageWhere((u) => u.startsWith("ghost://lock"), 8000);
  check("ghost://lock shows the lock's page", !!lp && !!(await until(async () => (await lp.textContent("h1")).includes("Lock Ghost-Prime"))));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
  if (run?.log) console.log(run.log.join("").slice(-1500));
} finally {
  if (failures && run?.log) console.log(run.log.join("").split("\n").filter((l) => l.includes("[lock]") || l.includes("    at ")).slice(-40).join("\n"));
  await stop(run);
  server.close();
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch {}
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll lock checks passed");
  process.exit(failures ? 1 : 0);
}
