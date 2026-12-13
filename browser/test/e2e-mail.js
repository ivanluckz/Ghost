// End-to-end test of the built-in mail checker in the real app, against a FAKE Gmail served from this machine
// (test/fixtures/gmail-fixture.js). Never touches real Gmail or a real profile.
//   node test/e2e-mail.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { startGmailFixture, mail } from "./fixtures/gmail-fixture.js";
import { attachMain } from "./helpers/inspect-main.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-mail-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
const shots = process.env.GP_SHOTS || path.join(os.homedir(), "silly/cloud-previews");
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(shots, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false }));

const fx = await startGmailFixture();
const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["--inspect=0", "."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1",
    GP_MOTION_FAKE_PCT: "11", GP_MAIL_BASE: fx.base, GP_MAIL_FIRST_MS: "800", GP_MAIL_TICK_MS: "1500", GP_TEST_ON_BATTERY: "0" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

let browser, ui, main;
// A picture of the real window with the real panel where the app put it: the window's page, and the panel's own view laid on it
// at the view's bounds (the panel is a separate native view, so a screenshot of either page alone leaves the other out).
async function shootWindow(name, panelPage) {
  const bounds = await main("return S.mail.panel.view.getBounds();");
  const [cw] = await main("return S.win.getContentSize();");
  const base = path.join(dir, name);
  await ui.screenshot({ path: `${base}-ui.png` });
  await panelPage.screenshot({ path: `${base}-panel.png`, omitBackground: true });
  const py = `import sys, json\nfrom PIL import Image\nb = json.loads(sys.argv[4]); cw = float(sys.argv[5])\nui = Image.open(sys.argv[1]).convert("RGBA"); pn = Image.open(sys.argv[2]).convert("RGBA")\nk = ui.width / cw\nui.alpha_composite(pn, (round(b["x"] * k), round(b["y"] * k)))\nui.save(sys.argv[3])`;
  const r = spawnSync("python3", ["-c", py, `${base}-ui.png`, `${base}-panel.png`, path.join(shots, `${name}.png`), JSON.stringify(bounds), String(cw)], { encoding: "utf8" });
  if (r.status !== 0) { console.log("   (composite failed: " + String(r.stderr).slice(-200) + "; saving the panel alone)"); fs.copyFileSync(`${base}-panel.png`, path.join(shots, `${name}.png`)); }
  return bounds;
}
const pageWhere = (test) => until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => test(p.url())));
const badge = () => ui.evaluate(() => document.getElementById("mail-badge")?.textContent ?? "");

try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  check("app starts", !!cdp, appLog.join("").slice(-500));
  main = await attachMain(appLog);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);

  // 1. The first hidden check reads both fake accounts: 2 + 1 unread.
  check("the mail button is in the toolbar", await until(() => ui.locator("#mail-btn").isVisible()));
  check("the badge shows the unread total (3)", !!(await until(async () => (await badge()) === "3")), await badge());
  check("the button's name says so", (await ui.getAttribute("#mail-btn", "aria-label")).includes("3 unread"), await ui.getAttribute("#mail-btn", "aria-label"));
  check("both accounts were asked for", fx.hits.some((h) => h.includes("/mail/u/0/")) && fx.hits.some((h) => h.includes("/mail/u/1/")), JSON.stringify(fx.hits.slice(-6)));

  // 2. The popup lists them per account.
  await ui.click("#mail-btn");
  const panel = await pageWhere((u) => u.endsWith("ui/mail-panel.html"));
  check("the popup opens", !!panel);
  check("the button says it is expanded", (await ui.getAttribute("#mail-btn", "aria-expanded")) === "true");
  check("it shows three rows", !!(await until(async () => (await panel.locator(".mp-row").count()) === 3)), await panel.locator(".mp-row").count());
  check("it groups by account", (await panel.locator(".mp-acct").count()) === 2);
  const text = await panel.locator("#mp-body").innerText();
  check("senders and subjects are there", text.includes("Grace Hopper") && text.includes("Compiler notes") && text.includes("Payroll"), text);
  await sleep(700); // let the entrance settle
  const bounds = await shootWindow("mail-popup", panel);
  const btn = await ui.locator("#mail-btn").boundingBox();
  check("the panel sits under the button, right edge near the button's", bounds.y >= btn.y + btn.height - 2 && bounds.y <= btn.y + btn.height + 12 && Math.abs(bounds.x + bounds.width - (btn.x + btn.width)) < 40, `panel ${JSON.stringify(bounds)} button ${JSON.stringify(btn)}`);

  // 3. A new mail arrives in the fake inbox; the refresh button brings it in and the badge counts up.
  fx.state.accounts[0].unread.unshift(mail("18c2a0f0a1b2c3ff", "Katherine Johnson", "kj@example.test", "Trajectory check", "Numbers are back"));
  await panel.click("#mp-refresh");
  check("a new row arrives while the popup is open", !!(await until(async () => (await panel.locator(".mp-row").count()) === 4)), await panel.locator(".mp-row").count());
  check("the badge ticks up to 4", !!(await until(async () => (await badge()) === "4")), await badge());

  // 4. Keyboard: arrow keys move through the list, Escape closes and the button gets focus back.
  await panel.locator(".mp-row").first().focus();
  await panel.keyboard.press("ArrowDown");
  check("ArrowDown moves to the next mail", await panel.evaluate(() => document.activeElement?.classList.contains("mp-row") && document.activeElement !== document.querySelector(".mp-row")));
  await panel.keyboard.press("Escape");
  check("Escape closes the popup", !!(await until(async () => (await ui.getAttribute("#mail-btn", "aria-expanded")) === "false")));

  // 5. Inbox zero: every unread mail gone.
  for (const a of fx.state.accounts) { a.read.push(...a.unread); a.unread = []; }
  await ui.click("#mail-btn");
  const p2 = await pageWhere((u) => u.endsWith("ui/mail-panel.html"));
  await p2.click("#mp-refresh");
  check("inbox zero is told in words (header and card)", !!(await until(async () => (await p2.locator("#mp-sum").innerText()) === "Nothing unread")), await p2.locator("#mp-sum").innerText());
  check("the card says Inbox zero", (await p2.locator(".mp-zero h4").first().innerText()) === "Inbox zero");
  check("the badge empties", !!(await until(async () => (await badge()) === "")), await badge());
  await sleep(900);
  await shootWindow("mail-zero", p2);
  await p2.keyboard.press("Escape");

  // 6. Signed out: one calm state with one button.
  fx.state.signedOut = true;
  await ui.click("#mail-btn");
  const p3 = await pageWhere((u) => u.endsWith("ui/mail-panel.html"));
  await p3.click("#mp-refresh");
  check("signed out shows the sign-in button", !!(await until(async () => (await p3.locator(".mp-btn.primary").first().innerText()) === "Open Gmail to sign in")));
  await p3.keyboard.press("Escape");

  // 7. Motion (Settings → Motion): the level reaches the roots as classes, the mail panel follows, and Auto reads memory.
  //    GP_MOTION_FAKE_PCT=11 pretends 11 % of memory is free.
  const bodyHas = (page, c) => page.evaluate((k) => document.body.classList.contains(k), c);
  check("full is the default: no motion classes on the UI root", !(await bodyHas(ui, "gp-rm")) && !(await bodyHas(ui, "gp-calm")));
  await ui.fill("#address", "ghost://settings");
  await ui.press("#address", "Enter");
  const hub = await pageWhere((u) => u.startsWith("ghost://settings"));
  check("the settings page opens", !!hub);
  await hub.waitForSelector('.hs-seg[data-id="motion"] button', { timeout: 15000 }).catch(() => {});
  const segTexts = (await hub.locator('.hs-seg[data-id="motion"] button').allTextContents()).map((t) => t.trim()).join();
  check("Motion is a four-way choice", segTexts === "Full,Calm,Still,Auto", segTexts);
  await hub.click('.hs-seg[data-id="motion"] button[data-v="still"]');
  check("Still puts .gp-rm on the UI root", !!(await until(() => bodyHas(ui, "gp-rm"))));
  check("the line under it says so", !!(await until(async () => (await hub.locator('.hs-note[data-id="motion"]').innerText()).startsWith("Still"))), await hub.locator('.hs-note[data-id="motion"]').innerText());
  await ui.click("#mail-btn");
  const pm = await pageWhere((u) => u.endsWith("ui/mail-panel.html"));
  check("the mail panel follows: .gp-rm on its root", !!(await until(() => bodyHas(pm, "gp-rm"))));
  await pm.keyboard.press("Escape");
  await hub.click('.hs-seg[data-id="motion"] button[data-v="calm"]');
  check("Calm puts .gp-calm on the UI root and takes .gp-rm off", !!(await until(async () => (await bodyHas(ui, "gp-calm")) && !(await bodyHas(ui, "gp-rm")))));
  await hub.click('.hs-seg[data-id="motion"] button[data-v="auto"]');
  check("Auto at 11 % free memory is calm", !!(await until(async () => (await bodyHas(ui, "gp-calm")) && !(await bodyHas(ui, "gp-rm")))));
  check("…and says why", !!(await until(async () => (await hub.locator('.hs-note[data-id="motion"]').innerText()) === "Auto: calm, 11 % memory free")), await hub.locator('.hs-note[data-id="motion"]').innerText());
  await hub.locator('.hs-row:has(.hs-seg[data-id="motion"])').screenshot({ path: path.join(shots, "motion-setting.png") });
  await hub.click('.hs-seg[data-id="motion"] button[data-v="full"]');
  check("Full takes both classes off", !!(await until(async () => !(await bodyHas(ui, "gp-calm")) && !(await bodyHas(ui, "gp-rm")))));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
  console.log("--- app log (tail) ---\n" + appLog.join("").split("\n").filter((l) => /mail|error|crash|gone|exit/i.test(l)).slice(-12).join("\n"));
} finally {
  main?.close();
  await browser?.close().catch(() => {});
  app.kill();
  await fx.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
