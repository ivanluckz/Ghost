// End-to-end test of ghost://connectors in the real app, without model calls:
//   - the page opens, with the catalogue of popular servers (prefill only)
//   - an npx-based server from the catalogue: saving it shows the exact command and asks first,
//     and nothing runs until confirmed
//   - a custom local server (test/fixtures/mcp-echo-server.js, a tiny stdio MCP server): add it,
//     confirm its command, and "Test" connects and lists its two tools; switch one off
//   - its secrets aren't written in the clear; removing it works
//   node test/e2e-connectors.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const FIXTURE = path.resolve("test/fixtures/mcp-echo-server.js");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-connectors-e2e-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });

const appLog = [];
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...process.env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1" },
});
app.stderr.on("data", (d) => appLog.push(d.toString()));
app.stdout.on("data", (d) => appLog.push(d.toString()));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 800)}`); }
};
const until = async (fn, ms = 20000, step = 200) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return null;
};

let browser;
try {
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 60000);
  check("app starts", !!port, appLog.join("").slice(-800));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const allPages = () => browser.contexts().flatMap((c) => c.pages());
  const ui = await until(async () => allPages().find((p) => p.url().endsWith("ui/index.html")), 30000);
  check("UI window found", !!ui);

  await ui.fill("#address", "ghost://connectors");
  await ui.press("#address", "Enter");
  const page = await until(async () => {
    for (const p of allPages()) if ((await p.evaluate(() => location.href).catch(() => "")).startsWith("ghost://connectors")) return p;
    return null;
  }, 45000);
  check("ghost://connectors opens", !!page, `${(await Promise.all(allPages().map((p) => p.evaluate(() => location.href).catch(() => p.url())))).join(" | ")}\n${appLog.join("").slice(-1500)}`);
  // Playwright's page.url() can lag on Windows: wait on location.href instead.
  const at = (re) => until(async () => re.test(await page.evaluate(() => location.href)), 30000);
  const go = async (url) => { await page.evaluate((u) => { location.href = u; }, url); await page.waitForLoadState("domcontentloaded").catch(() => {}); };

  check("…with an empty list", await until(async () => (await page.locator(".fx-empty").count()) === 1));
  const cats = await page.locator(".cat").evaluateAll((els) => els.map((e) => e.dataset.catalog));
  check("…and the catalogue (filesystem, GitHub, Notion, Drive, Calendar, Slack, Brave, fetch)",
    ["filesystem", "github", "notion", "gdrive", "gcal", "slack", "brave", "fetch"].every((id) => cats.includes(id)), cats.join(","));
  check("…each with a docs link", (await page.locator('.cat a:has-text("Docs")').evaluateAll((as) => as.every((a) => /^https:\/\//.test(a.href)))) === true);

  // ---------- A catalogue entry only prefills ----------
  await page.locator('.cat[data-catalog="github"] a:has-text("Set up")').click();
  await at(/new=github/);
  check("Set up prefills the form (GitHub: HTTP address and header)",
    await until(async () => (await page.inputValue('input[name="url"]')) === "https://api.githubcopilot.com/mcp/" && /Authorization: Bearer/.test(await page.inputValue('textarea[name="headers"]'))));
  await page.locator('.cat[data-catalog="notion"] a:has-text("Set up")').click();
  await at(/new=notion/);
  check("…Notion: its npx command and env", await until(async () => (await page.inputValue('input[name="command"]')) === "npx"
    && /@notionhq\/notion-mcp-server/.test(await page.inputValue('textarea[name="args"]')) && /NOTION_TOKEN=/.test(await page.inputValue('textarea[name="env"]'))));
  await page.fill('textarea[name="env"]', "NOTION_TOKEN=ntn_fake_secret");
  await page.click('form button[type="submit"]');
  await at(/run=/);
  const cmd = await until(async () => page.locator(".confirm.run .cmd").textContent());
  check("saving an npx server shows the exact command before anything runs", /npx -y @notionhq\/notion-mcp-server/.test(cmd ?? "") && (process.platform !== "win32" || /^cmd \/c npx/.test(cmd)), cmd);
  check("…and warns that it downloads and runs a package", /downloads the package/.test(await page.locator(".confirm.run").textContent()));
  await page.click('.confirm.run a:has-text("Not now")');
  await at(/ghost:\/\/connectors\/?$/);
  check("not confirming leaves it saved but not started", await until(async () => /Not started yet/.test(await page.locator('.conn[data-name="Notion"]').textContent())));
  const notionId = await page.locator('.conn[data-name="Notion"]').getAttribute("data-id");

  // ---------- A custom local server: add, confirm, Test ----------
  await page.click("a.add");
  await at(/new=1/);
  await page.fill('input[name="name"]', "Echo Fixture");
  await page.fill('input[name="command"]', process.execPath);
  await page.fill('textarea[name="args"]', FIXTURE);
  await page.fill('textarea[name="env"]', "MCP_ECHO_NEED=ECHO_SECRET\nECHO_SECRET=e2e-s3cret");
  await page.click('form button[type="submit"]');
  await at(/run=/);
  check("the confirm card shows the fixture's command line", ((await page.locator(".confirm.run .cmd").textContent()) ?? "").includes("mcp-echo-server.js"));
  await page.click(".confirm.run a.allow");
  await at(/n=tested/);
  const card = page.locator('.conn[data-name="Echo Fixture"]');
  check("Test connects and reports Connected", await until(async () => (await card.locator('[data-status="connected"]').count()) === 1, 60000),
    await card.textContent().catch(() => ""));
  check("…with its tool count", (await card.locator(".n-tools").textContent()) === "2");
  const tools = await card.locator(".row.tool").evaluateAll((rows) => rows.map((r) => r.dataset.tool));
  check("…and lists its tools", tools.join(",") === "echo,add_numbers", tools.join(","));
  check("…and the server's own name", /echo-fixture 1\.2\.3/.test(await card.textContent()));
  check("connector calls ask by default", /asks you before each call/.test(await card.textContent()));

  await card.locator('.row.tool[data-tool="add_numbers"] a').click();
  await until(async () => (await page.locator('.conn[data-name="Echo Fixture"] .row.tool.off').count()) === 1);
  check("a tool can be switched off", (await page.locator('.conn[data-name="Echo Fixture"] .row.tool.off').getAttribute("data-tool")) === "add_numbers");

  const agentDir = path.join(userData, "ghost-prime-agent");
  const list = JSON.parse(fs.readFileSync(path.join(agentDir, "connectors.json"), "utf8"));
  const sec = fs.readFileSync(path.join(agentDir, "connectors-secrets.bin")).toString("latin1");
  check("the list is saved in the account folder, with no secrets", list.servers.length === 2 && !JSON.stringify(list).includes("e2e-s3cret") && !JSON.stringify(list).includes("ntn_fake"));
  check("secrets aren't written in the clear", !sec.includes("e2e-s3cret") && !sec.includes("ntn_fake_secret"));

  // Edit shows saved secrets masked, and Test again keeps working with them.
  const echoId = await card.getAttribute("data-id");
  await go(`ghost://connectors?edit=${echoId}`);
  check("editing masks saved secrets", await until(async () => /ECHO_SECRET=••••••/.test(await page.inputValue('textarea[name="env"]'))));
  await page.click('form button[type="submit"]');
  await at(/n=saved/);
  await page.locator(`.conn[data-id="${echoId}"] a.test`).click();
  await at(/n=tested/);
  check("…and saving unchanged keeps them (Test still connects)", await until(async () => (await page.locator(`.conn[data-id="${echoId}"] [data-status="connected"]`).count()) === 1, 60000));

  // ---------- Remove ----------
  await go(`ghost://connectors?remove=${notionId}`);
  await page.click('.confirm a:has-text("Remove")');
  await at(/n=removed/);
  check("removing a connector works", await until(async () => (await page.locator('.conn[data-name="Notion"]').count()) === 0 && (await page.locator(".conn").count()) === 1));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.message.split("\n")[0]}`);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  await Promise.race([new Promise((r) => app.once("exit", r)), new Promise((r) => setTimeout(r, 5000))]);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch {}
}
console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
process.exit(failures ? 1 : 0);
