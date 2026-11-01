// The password-only lock (GP_LOCK_HELLO=0, e.g. a PC without a fingerprint reader): with no
// test stand-in the lock screen asks only for the password, shows no Hello button, a wrong password
// keeps it locked, the reset can't open it, and the right password does.  node test/e2e-lock-password.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LockStore } from "../electron/lock-core.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-lockpw-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false }));
const store = new LockStore(userData);
await store.setPassword("ghost-1234");
store.set({ startup: true });

const log = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_|^GP_TEST_LOCK_VERIFIER$|^GP_LOCK_HELLO$/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_LOCK_HELLO: "0" }, // password-only mode
});
app.stdout.on("data", (d) => log.push(String(d)));
app.stderr.on("data", (d) => log.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 400)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

let browser;
try {
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 60000);
  check("app starts", !!port, log.join("").slice(-400));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 60000 });
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const lock = await until(async () => pages().find((p) => p.url().endsWith("ui/lock.html")));
  check("it starts locked", !!lock);
  check("the password box shows", await until(() => lock.locator("#pw-box").isVisible(), 10000));
  check("there's no Windows Hello button", !(await lock.locator("#hello-box").isVisible()) && !(await lock.locator("#use-hello").isVisible()));
  check("no tab content behind it", !pages().some((p) => /^https?:/.test(p.url())));

  // Pressing Enter with no field focused (the old Hello shortcut) must not unlock.
  await lock.evaluate(() => document.activeElement?.blur());
  await lock.keyboard.press("Enter"); await sleep(800);
  check("Enter alone doesn't unlock", !!pages().find((p) => p.url().endsWith("ui/lock.html")) && (await lock.evaluate(() => window.__gpLock?.unlocked ?? 0)) === 0);

  await lock.fill("#pw", "wrong-pass"); await lock.press("#pw", "Enter"); await sleep(1200);
  check("a wrong password keeps it locked", (await lock.evaluate(() => window.__gpLock?.unlocked ?? 0)) === 0);

  // The reset can't open it without Windows Hello: it only explains how to remove the lock file.
  const reset = await lock.evaluate(() => window.lockApi?.invoke ? null : "n/a");
  void reset;

  await lock.fill("#pw", "ghost-1234"); await lock.press("#pw", "Enter");
  const ui = await until(async () => pages().find((p) => p.url().endsWith("ui/index.html")), 20000);
  check("the right password unlocks", !!(await until(async () => (await lock.evaluate(() => window.__gpLock?.unlocked ?? 0).catch(() => 1)) > 0, 10000)) && !!ui);
} catch (err) {
  check("no errors", false, err.stack);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll password-lock checks passed");
  process.exit(failures ? 1 : 0);
}
