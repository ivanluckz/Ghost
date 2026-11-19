// End-to-end test of profiles in the real app, without model calls: adding a profile opens it
// in its own window and process, its cookies are its own, its window says which profile it is,
// and Ghost-Prime's account stays shared.
//   node test/e2e-profiles.js [--shots dir]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const shotsIdx = process.argv.indexOf("--shots");
const shots = shotsIdx > 0 ? path.resolve(process.argv[shotsIdx + 1]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-profiles-"));
const base = path.join(dir, "data");

// A page that shows the cookie it was sent, and sets one when asked.
const server = http.createServer((req, res) => {
  const headers = { "content-type": "text/html" };
  if (req.url.startsWith("/set")) headers["set-cookie"] = "who=personal; Max-Age=3600; Path=/";
  res.writeHead(200, headers);
  res.end(`<!doctype html><title>Cookie</title><pre id="c">${req.headers.cookie ?? "none"}</pre>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...process.env, GP_USER_DATA: base, GP_OFFLINE: "1", GP_NO_INTRO: "1" },
});
const appLog = [];
app.stderr.on("data", (d) => appLog.push(d.toString()));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 800)}`); }
};
const until = async (fn, ms = 25000, step = 200) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return null;
};
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }).catch(() => {}); };
async function attach(userData) {
  const portFile = path.join(userData, "DevToolsActivePort");
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  if (!port) return {};
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const allPages = () => browser.contexts().flatMap((c) => c.pages());
  const ui = await until(async () => allPages().find((p) => p.url().endsWith("ui/index.html")));
  return { browser, allPages, ui };
}
async function go(ui, allPages, url) {
  await ui.fill("#address", url);
  await ui.press("#address", "Enter");
  return until(async () => allPages().find((p) => !p.isClosed() && p.url().startsWith(url)));
}

const opened = [];
try {
  const a = await attach(base);
  check("the first profile starts in the base folder", !!a.ui, appLog.join("").slice(-500));
  opened.push(a);
  check("its chip shows the default profile, Personal", await until(async () => (await a.ui.locator("#profile-initial").textContent()) === "P"));
  await until(async () => (await a.ui.locator(".gp-tab").count()) >= 1);
  const set = await go(a.ui, a.allPages, `${web}/set`);
  check("Personal gets a cookie", await until(async () => (await (await go(a.ui, a.allPages, `${web}/read`)).locator("#c").textContent()).includes("who=personal")));

  // Add "School" from ghost://profiles: it opens in its own window.
  const pp = await go(a.ui, a.allPages, "ghost://profiles");
  check("ghost://profiles lists the profiles", await until(async () => (await pp.locator(".pf").count()) === 1));
  await pp.locator(".add input[name=name]").fill("School");
  await pp.locator(".add label[title=cyan]").click();
  await pp.locator(".add button[type=submit]").click();
  check("adding one lists it", await until(async () => (await pp.locator(".pf").count()) === 2));
  const list = JSON.parse(fs.readFileSync(path.join(base, "profiles.json"), "utf8"));
  const school = list.profiles.find((p) => p.name === "School");
  check("…in profiles.json, in cyan", school?.color === "cyan", JSON.stringify(list));
  const b = await attach(path.join(base, "Profiles", school.id));
  check("…and opens it in its own window, with its own data folder", !!b.ui);
  opened.push(b);
  check("the new window's chip shows School", await until(async () => (await b.ui.locator("#profile-initial").textContent()) === "S" && (await b.ui.locator("#profile-btn").getAttribute("data-color")) === "cyan"));
  await until(async () => (await b.ui.locator(".gp-tab").count()) >= 1);
  const read = await go(b.ui, b.allPages, `${web}/read`);
  check("School doesn't see Personal's cookies", await until(async () => (await read.locator("#c").textContent()) === "none"), await read.locator("#c").textContent().catch(() => ""));
  check("each profile has its own chats (School's are in its own folder, Personal's in the base)", fs.existsSync(path.join(base, "Profiles", school.id, "chats")) && fs.existsSync(path.join(base, "chats")) && !fs.existsSync(path.join(base, "ghost-prime-agent", "chats")));
  check("Ghost-Prime's account is shared (one folder, in the base)", fs.existsSync(path.join(base, "ghost-prime-agent")) && !fs.existsSync(path.join(base, "Profiles", school.id, "ghost-prime-agent")));
  await shot(b.ui, "profile-school");
  // Opening School again from Personal brings up its window rather than a second copy.
  await pp.reload();
  await pp.locator(".pf", { hasText: "School" }).locator("a", { hasText: "Open" }).click();
  await new Promise((r) => setTimeout(r, 4000));
  const { execSync } = await import("node:child_process");
  // Main processes only (Chromium's helpers carry --type=…).
  const copies = execSync("ps -eo args").toString().split("\n").filter((l) => l.includes(`--profile=${school.id}`) && /electron/.test(l.split(" ")[0]) && !l.includes("--type=")).length;
  check("opening an open profile again doesn't start a second copy", copies === 1, copies);
  void set;
} catch (err) {
  failures++;
  console.log(`FAIL ${err.message.split("\n")[0]}`);
} finally {
  // Each window closes its own app.
  for (const o of opened.reverse()) {
    await o.ui?.evaluate(() => window.api.send("win:close")).catch(() => {});
    await o.browser?.close().catch(() => {});
  }
  app.kill();
  await Promise.race([new Promise((r) => app.once("exit", r)), new Promise((r) => setTimeout(r, 5000))]);
  server.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
process.exit(failures ? 1 : 0);
