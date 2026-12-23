// End-to-end test of the real Electron app: launches it, drives the UI over CDP
// (address bar, tabs), and with --agent sends Claude a small real task.
//   node test/e2e-app.js [--agent] [--shots dir]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import http from "node:http";

const withAgent = process.argv.includes("--agent");
// --isolation: give the app an invalid key and check Anthropic rejects it, which
// proves the agent uses Ghost-Prime's key and not your Claude login.
// --isolation-token does the same with a fake Claude login token (claude setup-token mode).
const isolationToken = process.argv.includes("--isolation-token");
const isolation = process.argv.includes("--isolation") || isolationToken;
const FAKE_KEY = "sk-ant-api03-ghost-prime-isolation-test-not-a-real-key";
const FAKE_TOKEN = "sk-ant-oat01-ghost-prime-isolation-test-not-a-real-token";
if (withAgent && !process.env.GP_API_KEY) console.log("NOTE --agent without GP_API_KEY runs on this computer's Claude Code login.");
const shotsIdx = process.argv.indexOf("--shots");
const shots = shotsIdx > 0 ? path.resolve(process.argv[shotsIdx + 1]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-e2e-"));
// A throwaway profile and downloads folder, so tests never touch your real ones.
const userData = path.join(dir, "profile");
const downloadsDir = path.join(dir, "downloads");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({}));

// A small local web server: history only records http(s) pages, and permission
// prompts and downloads need a real origin.
const server = http.createServer((req, res) => {
  if (req.url === "/signin") { // stands in for accounts.google.com
    res.writeHead(200, { "content-type": "text/html" });
    const hints = Object.keys(req.headers).filter((h) => h.startsWith("sec-ch-ua"));
    return res.end(`<!doctype html><title>Sign in</title><pre id="ua">${req.headers["user-agent"]}</pre><pre id="hints">${hints.join(",")}</pre>`);
  }
  if (req.url === "/site") { // a typical site: white body, white wide wrapper, a small coloured card
    res.writeHead(200, { "content-type": "text/html" });
    return res.end(`<!doctype html><title>site</title><style>body{margin:0;background:#fff;font:16px sans-serif;color:#222}
      .wrap{max-width:none;margin:0 auto;padding:40px;background:#fff;min-height:100vh}
      .card{width:180px;height:90px;background:rgb(30,90,220);color:#fff;padding:10px}</style>
      <div class="wrap"><h1>Store</h1><p>Some article text that should stay readable.</p><div class="card">Card</div></div>`);
  }
  if (req.url === "/dark" || req.url === "/plain") {
    res.writeHead(200, { "content-type": "text/html" });
    const css = req.url === "/dark" ? "@media (prefers-color-scheme: dark) { body { background: rgb(10, 20, 30); } }" : "";
    return res.end(`<!doctype html><title>${req.url.slice(1)}</title><style>html,body{margin:0;height:100%;background:#fff}${css}</style><p>text</p>`);
  }
  if (req.url === "/login") { // a sign-in form, for the Vault
    res.writeHead(200, { "content-type": "text/html" });
    return res.end(`<!doctype html><title>GP Login</title><form action="/welcome" method="post">
      <input id="user" name="username" autocomplete="username"><input id="pass" type="password" name="password"><button id="go">Sign in</button></form>`);
  }
  if (req.url === "/framer") { // a site that tries to frame a ghost:// page (clickjacking)
    res.writeHead(200, { "content-type": "text/html" });
    return res.end('<!doctype html><title>Framer</title><iframe id="f" src="ghost://vault?confirm=all" width="600" height="400"></iframe>');
  }
  if (req.url === "/welcome") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end("<!doctype html><title>Welcome</title><p>signed in</p>");
  }
  if (req.url === "/file.txt") {
    res.writeHead(200, { "content-type": "text/plain", "content-disposition": 'attachment; filename="ghost-test.txt"' });
    return res.end("downloaded by the e2e test");
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(`<!doctype html><title>GP Basics Page</title><h1>Hello basics</h1><p>needle haystack needle</p>
    <a id="dl" href="/file.txt">Download file</a>
    <button id="notify" onclick="Notification.requestPermission().then((r) => this.textContent = r)">Notify</button>
    <button id="beep" onclick="const c = new AudioContext(); const o = c.createOscillator(); const g = c.createGain(); g.gain.value = 0.05; o.connect(g).connect(c.destination); o.start(); window.__osc = o;">Beep</button>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;
fs.writeFileSync(path.join(dir, "page.html"),
  `<!doctype html><title>Ghost Test Page</title><h1>Hello from the e2e test</h1><button onclick="this.textContent='clicked'">Press me</button>`);
const testUrl = pathToFileURL(path.join(dir, "page.html")).href;
const vaultFile = path.join(dir, "passwords.csv"); // stands in for the import/export file dialogs

const appLog = [];
const launch = () => spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...process.env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: downloadsDir, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1" /* the tests type into the sidebar */, GP_TEST_SIGNIN_HOST: "localhost", GP_TEST_VAULT_FILE: vaultFile,
    ...(isolationToken ? { GP_LOGIN_TOKEN: FAKE_TOKEN } : isolation ? { GP_API_KEY: FAKE_KEY } : {}) },
});
let app = launch();
app.stderr.on("data", (d) => appLog.push(d.toString()));
app.stdout.on("data", (d) => appLog.push(d.toString()));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 800)}`); }
};
const until = async (fn, ms = 15000, step = 200) => {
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
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  check("app starts and opens its debugging port", !!port, appLog.join("").slice(-800));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const allPages = () => browser.contexts().flatMap((c) => c.pages());
  // A tab that navigated away from the new-tab page: Playwright's cached p.url() can lag, so ask the page too.
  const livePage = async (url) => { for (const p of allPages()) if (p.url() === url || (await p.evaluate(() => location.href).catch(() => "")) === url) return p; return null; };

  const ui = await until(async () => allPages().find((p) => p.url().endsWith("ui/index.html")));
  check("UI window found", !!ui);
  const errors = [];
  ui.on("pageerror", (e) => errors.push(e.message));
  ui.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  check("a tab is rendered", await until(async () => (await ui.locator(".gp-tab").count()) >= 1));

  await ui.fill("#address", testUrl);
  await ui.press("#address", "Enter");
  const tabPage = await until(async () => allPages().find((p) => p.url() === testUrl));
  check("address bar navigates the tab", !!tabPage);
  check("tab title updates in the strip",
    await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "Ghost Test Page"));
  check("back button enabled after navigating", await until(async () => !(await ui.locator("#back").isDisabled())));

  // Locator clicks wait for animation frames; they hang if the tab is throttled. (A frame takes a second or more on a busy machine that draws without a graphics chip.)
  let locatorClick = "ok";
  await tabPage.locator("h1").click({ timeout: 20000 }).catch((e) => (locatorClick = e.message.split("\n")[0]));
  check("Playwright locator click works in a tab", locatorClick === "ok", locatorClick);

  await ui.click("#new-tab");
  check("new tab button opens a second tab", await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === 2));
  await ui.locator(".gp-tab.is-active .gp-tab-x").click();
  check("closing a tab returns to one", await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === 1));
  check("remaining tab is the test page",
    await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "Ghost Test Page"));

  // Shortcuts are handled in the main process (the window is frameless, no menu bar).
  await ui.click("#prompt");
  await ui.keyboard.press("Control+t");
  check("Ctrl+T opens a tab", await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === 2));
  await ui.keyboard.press("Control+w");
  check("Ctrl+W closes it", await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === 1));
  await ui.keyboard.press("Control+e");
  check("Ctrl+E toggles the sidebar", await until(async () => ui.evaluate(() => document.body.classList.contains("sb-closed"))));
  await ui.keyboard.press("Control+e");
  await until(async () => ui.evaluate(() => !document.body.classList.contains("sb-closed")));

  // ---------- Browser basics, in their own tab ----------
  await ui.click("#prompt");
  await ui.keyboard.press("Control+t");
  await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === 2);
  await ui.fill("#address", `${web}/basics`);
  await ui.press("#address", "Enter");
  const basics = await until(async () => livePage(`${web}/basics`));
  check("basics page opens in a new tab", !!basics);
  await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "GP Basics Page");

  // Google refuses sign-in for browsers that look embedded or automated.
  const id = await basics.evaluate(async () => ({
    ua: navigator.userAgent,
    brands: navigator.userAgentData.brands.map((b) => b.brand),
    webdriver: navigator.webdriver,
  }));
  check("user agent has no Electron/app tokens", !/Electron|Ghost-?Prime/i.test(id.ua) && /Chrome\/\d+/.test(id.ua), id.ua);
  check("brand hints include Google Chrome", id.brands.includes("Google Chrome"), id.brands.join(", "));
  check("navigator.webdriver is false", id.webdriver === false, String(id.webdriver));

  // Google sign-in: identifies as Firefox there only (server + page), Chrome elsewhere.
  await ui.fill("#address", `${web.replace("127.0.0.1", "localhost")}/signin`);
  await ui.press("#address", "Enter");
  const signin = await until(async () => allPages().find((p) => p.url().includes("localhost") && p.url().endsWith("/signin")));
  await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "Sign in");
  const seen = signin && await signin.evaluate(() => ({ server: document.getElementById("ua").textContent, hints: document.getElementById("hints").textContent, page: navigator.userAgent }));
  check("sign-in page: server sees Firefox", /Firefox\/\d+/.test(seen?.server ?? ""), seen?.server);
  check("sign-in page: no Chrome client hints sent", seen?.hints === "", seen?.hints);
  const tells = await signin.evaluate(() => ({ vendor: navigator.vendor, productSub: navigator.productSub, oscpu: navigator.oscpu,
    uaData: "userAgentData" in navigator, chrome: "chrome" in window }));
  check("sign-in page: no Chromium tells (vendor, productSub, userAgentData, window.chrome)",
    tells.vendor === "" && tells.productSub === "20100101" && !!tells.oscpu && !tells.uaData && !tells.chrome, JSON.stringify(tells));
  check("sign-in page: page scripts see Firefox", /Firefox\/\d+/.test(seen?.page ?? ""), seen?.page);
  await ui.fill("#address", `${web}/basics`);
  await ui.press("#address", "Enter");
  await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "GP Basics Page");
  const after = await (await until(async () => livePage(`${web}/basics`))).evaluate(() => navigator.userAgent);
  check("other sites switch back to Chrome", /Chrome\/\d+/.test(after) && !/Firefox/.test(after), after);
  const back = await (await until(async () => livePage(`${web}/basics`))).evaluate(() => ({ vendor: navigator.vendor, uaData: "userAgentData" in navigator }));
  check("other sites get normal Chrome properties back", back.vendor === "Google Inc." && back.uaData, JSON.stringify(back));

  // Find in page.
  await ui.click("#prompt");
  await ui.keyboard.press("Control+f");
  check("Ctrl+F opens the find bar", await until(async () => ui.locator(".gp-find").isVisible()));
  await ui.locator(".gp-find input").fill("needle");
  check("find counts matches", await until(async () => (await ui.locator(".gp-find-count").textContent()) === "1 of 2"),
    await ui.locator(".gp-find-count").textContent().catch(() => ""));
  await ui.locator(".gp-find input").press("Enter");
  check("Enter moves to the next match", await until(async () => (await ui.locator(".gp-find-count").textContent()) === "2 of 2"));
  await ui.locator(".gp-find input").press("Escape");
  check("Esc closes the find bar", await until(async () => (await ui.locator(".gp-find").count()) === 0));

  // Bookmarks.
  await ui.click("#star");
  check("star bookmarks the page", await until(async () => ui.locator("#star.is-on").count()));
  await ui.click("#prompt");
  await ui.keyboard.press("Control+Shift+o");
  const bookmarksPage = await until(async () => allPages().find((p) => p.url().startsWith("ghost://bookmarks")));
  check("Ctrl+Shift+O opens the bookmarks page", !!bookmarksPage);
  check("bookmark is listed", await until(async () => (await bookmarksPage.locator("body").innerText()).includes("GP Basics Page")));
  await ui.keyboard.press("Control+w");

  // History and address-bar autocomplete.
  await ui.click("#prompt");
  await ui.keyboard.press("Control+h");
  const historyPage = await until(async () => allPages().find((p) => p.url().startsWith("ghost://history")));
  check("Ctrl+H opens the history page", !!historyPage);
  check("visit is in history", await until(async () => (await historyPage.locator("body").innerText()).includes("GP Basics Page")));
  check("history page uses the Ghost-Prime theme", await historyPage.evaluate(() => getComputedStyle(document.body).getPropertyValue("--gp-accent").trim() !== ""));
  await ui.click("#address");
  await ui.locator("#address").pressSequentially("127.0.0");
  check("address bar autocompletes from history", await until(async () => (await ui.inputValue("#address")).startsWith("127.0.0.1:")),
    await ui.inputValue("#address"));
  await ui.locator("#address").press("Escape");

  // Suggestion dropdown: its own view above the page, driven from the address bar.
  await ui.click("#address");
  await ui.locator("#address").fill("");
  await ui.locator("#address").pressSequentially("basics");
  const popup = await until(async () => allPages().find((p) => p.url().endsWith("ui/suggest.html")));
  check("suggestion dropdown exists", !!popup);
  const rows = await until(async () => {
    const t = await popup.locator(".row").allTextContents();
    return t.length >= 2 ? t : null;
  });
  // The basics page is open in another tab, so it's offered as "Switch to tab"
  // (which replaces the duplicate history entry, like Chrome).
  check("dropdown lists the search and the matching page", !!rows && /basics/i.test(rows[0]) && rows.some((r) => r.includes("GP Basics Page")), JSON.stringify(rows));
  const histIndex = rows ? rows.findIndex((r) => r.includes("GP Basics Page")) : -1;
  for (let i = 0; i <= histIndex; i++) await ui.locator("#address").press("ArrowDown");
  check("arrow keys fill the address bar", (await ui.inputValue("#address")) === `${web}/basics`, await ui.inputValue("#address"));
  if (shots) await popup.screenshot({ path: path.join(shots, "suggestions.png") });
  check("selected row is highlighted", await until(async () => (await popup.locator(".row.sel").textContent().catch(() => "")).includes("GP Basics Page")));
  await ui.locator("#address").press("Enter");
  check("Enter opens the suggestion", await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "GP Basics Page"));
  check("…by switching to the open tab, not loading it again", (await ui.locator(".gp-tab:not(.is-leaving)").count()) === 3);
  check("dropdown closes after picking", await until(async () => popup.evaluate(() => document.querySelectorAll(".row").length === 0)));

  await ui.locator(".gp-tab", { hasText: "History" }).locator(".gp-tab-x").click();
  await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === 2);

  await ui.click("#star");
  check("star again removes the bookmark", await until(async () => !(await ui.locator("#star.is-on").count())));

  // Zoom indicator.
  await ui.click("#prompt");
  await ui.keyboard.press("Control+=");
  check("zoom shows in the address bar", await until(async () => (await ui.locator("#zoom:not([hidden])").textContent().catch(() => "")) === "110%"));
  await ui.click("#zoom");
  check("clicking the zoom chip resets it", await until(async () => ui.locator("#zoom[hidden]").count()));

  // Site permissions are asked, not silently granted.
  await basics.click("#notify");
  check("permission prompt appears", await until(async () => (await ui.locator(".gp-bar.is-alert").textContent().catch(() => "")).includes("wants to show notifications")));
  await ui.locator(".gp-bar.is-alert button", { hasText: "Block" }).click();
  check("blocking denies the site", await until(async () => (await basics.locator("#notify").textContent()) === "denied"));
  check("prompt goes away", await until(async () => (await ui.locator(".gp-bar.is-alert").count()) === 0));

  // Downloads.
  await basics.click("#dl");
  check("download bar appears", await until(async () => (await ui.locator(".gp-bar").textContent().catch(() => "")).includes("ghost-test.txt downloaded")));
  check("downloaded file is saved", fs.existsSync(path.join(downloadsDir, "ghost-test.txt")));
  check("downloads button shows", await until(async () => ui.locator("#dl:not([hidden])").count()));
  await ui.locator(".gp-bar button[aria-label='Dismiss']").click().catch(() => {});

  // Screenshot: saved to Downloads and copied.
  await ui.click("#prompt");
  await ui.keyboard.press("Control+Shift+s");
  check("Ctrl+Shift+S takes a screenshot", await until(async () => (await ui.locator(".gp-bar").allTextContents()).some((t) => t.includes("Screenshot saved"))));
  check("screenshot PNG is in Downloads", fs.readdirSync(downloadsDir).some((f) => /^Screenshot .*\.png$/.test(f)), fs.readdirSync(downloadsDir).join(", "));

  // ---------- Vault: saving and filling passwords ----------
  await ui.click("#prompt");
  await ui.keyboard.press("Control+t");
  await ui.fill("#address", `${web}/login`);
  await ui.press("#address", "Enter");
  const login = await until(async () => livePage(`${web}/login`));
  check("login page opens", !!login);
  check("page scripts can't reach the Vault script", await login.evaluate(() => typeof require === "undefined" && typeof ipcRenderer === "undefined"));
  const signIn = async (pass) => {
    await login.fill("#user", "alice@example.com");
    await login.fill("#pass", pass);
    await login.click("#go");
    await until(async () => login.url() === `${web}/welcome`);
  };
  const offer = () => ui.locator(".gp-vault-offer");
  await signIn("hunter2-secret");
  check("signing in offers to save the password", await until(async () => (await offer().textContent().catch(() => "")).includes("alice@example.com")),
    await ui.locator("#bars").textContent());
  await offer().locator("button", { hasText: "Save to Vault" }).click();
  check("saving closes the offer", await until(async () => (await offer().count()) === 0));
  check("the Vault file is written", await until(async () => fs.existsSync(path.join(userData, "vault.bin"))));

  await login.goto(`${web}/login`);
  await login.focus("#user");
  check("clicking the sign-in field shows the Vault menu", await until(async () => login.evaluate(() => !!document.querySelector("ghost-prime-vault"))));
  await login.waitForFunction(() => performance.getEntriesByType("paint").length > 0); // Chromium drops keys until a new page has been painted
  // The page itself can fire keydown events at its field: they must not pick a login (it would read the password).
  await login.evaluate(() => {
    const f = document.querySelector("#user");
    for (const key of ["ArrowDown", "Enter"]) f.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await ui.waitForTimeout(400);
  check("the page's own synthetic keys don't fill the password", (await login.inputValue("#pass")) === "", await login.inputValue("#pass"));
  await login.keyboard.press("ArrowDown");
  await login.keyboard.press("Enter");
  check("picking the saved login fills username and password",
    await until(async () => (await login.inputValue("#user")) === "alice@example.com" && (await login.inputValue("#pass")) === "hunter2-secret"),
    `${await login.inputValue("#user")} / ${await login.inputValue("#pass")}`);
  check("the menu closes after filling", await login.evaluate(() => !document.querySelector("ghost-prime-vault")));
  await login.click("#go");
  await until(async () => login.url() === `${web}/welcome`);
  await ui.waitForTimeout(800);
  check("signing in with the saved password doesn't ask again", (await offer().count()) === 0);

  await login.goto(`${web}/login`);
  await signIn("hunter3-changed");
  check("a new password offers an update", await until(async () => (await offer().textContent().catch(() => "")).includes("Update the saved password")));
  await offer().locator("button", { hasText: "Update" }).click();
  check("updating closes the offer", await until(async () => (await offer().count()) === 0));

  // A website can't put a ghost:// page in a frame (its buttons would be one hidden click away).
  await login.goto(`${web}/framer`);
  await ui.waitForTimeout(1500);
  let framedText = "";
  for (const f of login.frames()) if (f !== login.mainFrame()) framedText += await f.evaluate(() => document.body?.innerText ?? "").catch(() => "");
  check("a website can't frame a ghost:// page", !/Vault|saved password/i.test(framedText), framedText.slice(0, 200));

  await ui.click("#prompt");
  const openTabs = await ui.locator(".gp-tab:not(.is-leaving)").count();
  await ui.keyboard.press("Control+t");
  // Wait for the new tab before typing, as the basics step does (the tab opens a beat after the key).
  await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === openTabs + 1);
  await ui.fill("#address", "ghost://vault");
  await ui.press("#address", "Enter");
  const vaultPg = await until(async () => allPages().find((p) => p.url().startsWith("ghost://vault")));
  const vaultText = async () => (await allPages().find((p) => p.url().startsWith("ghost://vault"))?.locator("body").innerText()) ?? "";
  check("the Vault page lists the login", await until(async () => (await vaultText()).includes("alice@example.com")));
  check("…with the password hidden", !(await vaultText()).includes("hunter3-changed"));
  if ((await vaultText()).includes("encrypted with your system keychain")) {
    check("the Vault file is encrypted", !fs.readFileSync(path.join(userData, "vault.bin"), "utf8").includes("hunter3-changed"));
  } else console.log("NOTE no system keychain here, so the Vault file isn't encrypted (the page says so)");
  await vaultPg.locator("a", { hasText: "Show" }).first().click();
  check("Show reveals it", await until(async () => (await vaultText()).includes("hunter3-changed")));

  await vaultPg.goto("ghost://vault?confirm=export");
  await vaultPg.locator(".confirm a", { hasText: "Export" }).click();
  check("export confirms", await until(async () => (await vaultText()).includes("Exported to")));
  const csv = fs.existsSync(vaultFile) ? fs.readFileSync(vaultFile, "utf8") : "";
  check("export is Google Password Manager's CSV", csv.startsWith("name,url,username,password,note\n") && csv.includes(`127.0.0.1,${web}/login,alice@example.com,hunter3-changed,`), csv);

  fs.writeFileSync(vaultFile, "\uFEFFname,url,username,password,note\r\n" +
    'github.com,https://github.com/login,octo,"pa,ss""word","line one\nline two"\r\n' +
    `127.0.0.1,${web}/login,alice@example.com,hunter3-changed,\r\n`);
  await vaultPg.locator("a", { hasText: "Import" }).click();
  check("import reports what it did", await until(async () => /Imported 1 password, skipped 1/.test(await vaultText())), await vaultText());
  check("imported login is listed", (await vaultText()).includes("github.com") && (await vaultText()).includes("octo"));
  await vaultPg.locator(".row", { hasText: "octo" }).locator("a", { hasText: "Show" }).click();
  check("quoted commas and quotes survive import", await until(async () => (await vaultText()).includes('pa,ss"word')));
  // localhost is a different site from 127.0.0.1: none of its logins may be offered there.
  await login.goto(`${web.replace("127.0.0.1", "localhost")}/login`);
  await login.focus("#pass");
  await ui.waitForTimeout(800);
  check("another site's logins aren't offered", await login.evaluate(() => !document.querySelector("ghost-prime-vault")));
  await ui.click("#prompt");
  await ui.keyboard.press("Control+w");
  await ui.keyboard.press("Control+w");
  await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "GP Basics Page");

  // Switch-to-tab suggestions: the test page tab is open in the background.
  await ui.click("#address");
  await ui.locator("#address").fill("");
  await ui.locator("#address").pressSequentially("Ghost Test");
  const pop = await until(async () => allPages().find((p) => p.url().endsWith("ui/suggest.html")));
  const tabRows = await until(async () => {
    const t = await pop.locator(".row").allTextContents();
    return t.some((r) => r.includes("Switch to tab")) ? t : null;
  });
  check("address bar suggests switching to an open tab", !!tabRows, JSON.stringify(tabRows));
  const ti = tabRows ? tabRows.findIndex((r) => r.includes("Switch to tab")) : 0;
  for (let i = 0; i <= ti; i++) await ui.locator("#address").press("ArrowDown");
  await ui.locator("#address").press("Enter");
  check("Enter switches to that tab", await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "Ghost Test Page"));
  check("…without opening a new one", (await ui.locator(".gp-tab:not(.is-leaving)").count()) === 2);
  await ui.locator(".gp-tab", { hasText: "GP Basics Page" }).locator(".gp-tab-hit").click();
  await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "GP Basics Page");

  // Audio indicator (needs Chromium to see an audio output; reported, not required).
  await basics.click("#beep");
  const audible = await until(async () => ui.locator(".gp-tab.is-active .gp-tab-audio:not([hidden])").count(), 6000);
  if (audible) {
    check("playing tab shows a speaker", true);
    // A plain click opens the tab's volume slider (ui/fx-volume.js); Ctrl+click mutes.
    await ui.locator(".gp-tab.is-active .gp-tab-audio").click();
    check("clicking the speaker opens the tab's volume slider", await until(async () => ui.locator(".gp-tab.is-active .gp-tab-vol").count()));
    await ui.keyboard.press("Escape");
    await ui.locator(".gp-tab.is-active .gp-tab-audio").click({ modifiers: ["Control"] });
    check("Ctrl+clicking the speaker mutes the tab", await until(async () => ui.locator(".gp-tab.is-active .gp-tab-audio.is-muted").count()));
  } else console.log("NOTE no audio output in this environment; tab audio indicator not exercised");
  await basics.evaluate(() => window.__osc?.stop());

  // Dark mode for websites (default "match theme"; the app starts on Night).
  const openTab = async (route) => {
    await ui.click("#prompt");
    await ui.keyboard.press("Control+t");
    await ui.fill("#address", `${web}${route}`);
    await ui.press("#address", "Enter");
    const pg = await until(async () => allPages().find((p) => p.url() === `${web}${route}`));
    await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === route.slice(1));
    return pg;
  };
  // Brightness of a pixel in a screenshot of the tab, decoded by the UI page's canvas.
  const luma = async (pg) => {
    const b64 = (await pg.screenshot({ type: "png" })).toString("base64");
    return ui.evaluate(async (data) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const [r, g, b] = ctx.getImageData(Math.floor(img.width / 2), Math.floor(img.height * 0.8), 1, 1).data;
      return Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }, b64);
  };
  const darkPg = await openTab("/dark");
  check("match theme: sites with a dark theme use it", await until(async () => (await darkPg.evaluate(() => getComputedStyle(document.body).backgroundColor)) === "rgb(10, 20, 30)"),
    await darkPg.evaluate(() => getComputedStyle(document.body).backgroundColor));
  const plainPg = await openTab("/plain");
  check("match theme: sites without one stay as designed", (await luma(plainPg)) > 200);
  await ui.evaluate(() => window.api.send("darkpages:set", "force"));
  check("force dark: every site renders dark", await until(async () => (await luma(plainPg)) < 80), `luma ${await luma(plainPg)}`);
  if (shots) await plainPg.screenshot({ path: path.join(shots, "force-dark.png") });
  await ui.evaluate(() => window.api.send("darkpages:set", "off"));
  check("off: sites look as designed", await until(async () => (await luma(plainPg)) > 200 && !(await plainPg.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches))));
  check("off: dark-theme sites go light too", await until(async () => (await darkPg.evaluate(() => getComputedStyle(document.body).backgroundColor)) === "rgb(255, 255, 255)"));
  check("setting is saved", JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")).darkPages === "off");
  await ui.evaluate(() => window.api.send("darkpages:set", "match"));

  // Ghost backdrop: our gradient behind websites.
  const sitePg = await openTab("/site");
  const pixel = async (pg, fx, fy) => {
    const b64 = (await pg.screenshot({ type: "png" })).toString("base64");
    return ui.evaluate(async ([data, x, y]) => {
      const img = new Image(); img.src = `data:image/png;base64,${data}`; await img.decode();
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(Math.floor(img.width * x), Math.floor(img.height * y), 1, 1).data].slice(0, 3);
    }, [b64, fx, fy]);
  };
  check("backdrop off: site looks as designed", (await pixel(sitePg, 0.5, 0.85)).every((v) => v > 230));
  await ui.evaluate(() => window.api.send("backdrop:set", true));
  check("backdrop on: the page shows the dark gradient", await until(async () => { const [r, g, b] = await pixel(sitePg, 0.5, 0.85); return r < 60 && g < 60 && b < 60; }),
    JSON.stringify(await pixel(sitePg, 0.5, 0.85)));
  check("backdrop on: red glow at the top left", await until(async () => { const [r, g, b] = await pixel(sitePg, 0.03, 0.03); return r > g + 15 && r > b + 15; }),
    JSON.stringify(await pixel(sitePg, 0.03, 0.03)));
  const card = await sitePg.evaluate(() => getComputedStyle(document.querySelector(".card")).backgroundColor);
  check("backdrop on: small cards keep their own colour", card === "rgb(30, 90, 220)", card);
  if (shots) await sitePg.screenshot({ path: path.join(shots, "backdrop.png") });
  await ui.evaluate(() => window.api.send("backdrop:set", false));
  check("backdrop off again: site restored", await until(async () => (await pixel(sitePg, 0.5, 0.85)).every((v) => v > 230)));
  check("backdrop setting is saved", JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")).backdrop === false);

  await ui.click("#prompt");
  await ui.keyboard.press("Control+w");
  await ui.keyboard.press("Control+w");
  await ui.keyboard.press("Control+w");
  await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "GP Basics Page");

  // Reopen closed tab.
  await ui.click("#prompt");
  await ui.keyboard.press("Control+w");
  await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "Ghost Test Page");
  await ui.keyboard.press("Control+Shift+t");
  check("Ctrl+Shift+T reopens the closed tab", await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "GP Basics Page"));
  await ui.click("#prompt");
  await ui.keyboard.press("Control+w");
  await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "Ghost Test Page");

  // Vertical tabs: Edge's Ctrl+Shift+, toggles; the page moves right; collapse to a rail.
  const pageLeft = () => ui.evaluate(() => document.getElementById("page").getBoundingClientRect().left);
  const leftBefore = await pageLeft();
  await ui.click("#prompt");
  await ui.keyboard.press("Control+Shift+Comma");
  check("Ctrl+Shift+, turns on vertical tabs", await until(async () => ui.evaluate(() => document.body.classList.contains("tabs-vertical"))));
  check("tabs move into the side panel", await until(async () => ui.evaluate(() => !!document.querySelector("#vtabs-slot #tabs .gp-tab"))));
  check("page shifts right of the panel", await until(async () => (await pageLeft()) > leftBefore + 200), `${leftBefore} -> ${await pageLeft()}`);
  await ui.click("#vt-collapse");
  check("panel collapses to an icon rail", await until(async () => ui.evaluate(() => document.body.classList.contains("vt-collapsed") && document.getElementById("vtabs").offsetWidth < 70)));
  check("setting is saved", await until(async () => {
    const st = JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"));
    return st.verticalTabs === true && st.verticalTabsCollapsed === true;
  }));
  if (shots) await ui.screenshot({ path: path.join(shots, "vertical-collapsed.png") });
  await ui.click("#vt-collapse");
  await ui.waitForTimeout(400);
  if (shots) await ui.screenshot({ path: path.join(shots, "vertical.png") });
  await ui.keyboard.press("Control+Shift+Comma");
  check("toggling again restores the top strip", await until(async () => ui.evaluate(() => !document.body.classList.contains("tabs-vertical") && !!document.querySelector(".gp-tabs #tabs"))));
  check("page moves back", await until(async () => Math.abs((await pageLeft()) - leftBefore) < 2));

  await ui.click("#toggle-sidebar");
  check("sidebar toggles closed", await until(async () => ui.evaluate(() => document.body.classList.contains("sb-closed"))));
  await ui.click("#toggle-sidebar");
  await ui.waitForTimeout(400);

  if (shots) await ui.screenshot({ path: path.join(shots, "app-ui.png") });

  // ---------- Ghost-Prime's own account and memory ----------
  if (!process.env.GP_API_KEY && !isolation) {
    await ui.fill("#prompt", "hello");
    await ui.press("#prompt", "Enter");
    check("without a key, the sidebar asks for Ghost-Prime's own key", await until(async () => ui.locator(".gp-setup").isVisible()));
    check("setup card says it's separate from your Claude account", (await ui.locator(".gp-setup").textContent()).includes("separate from Claude Code"));
    await ui.fill("#setup-key", "not-a-key");
    await ui.press("#setup-key", "Enter");
    check("a malformed key is rejected", await until(async () => (await ui.locator(".gp-setup-err").textContent()).includes("doesn't look like")));
    check("nothing ran without a key", !(await ui.evaluate(() => document.body.classList.contains("is-running"))));

    // No key at all: run on this computer's Claude Code login instead (stopped right away).
    await ui.locator(".gp-setup-login").click();
    check("'Use my Claude Code login' starts the task without a key", await until(async () => ui.evaluate(() => document.body.classList.contains("is-running")), 20000));
    await ui.focus("#prompt"); // the button that was clicked is gone, and Esc stops a run from the sidebar
    await ui.keyboard.press("Escape");
    await until(async () => ui.evaluate(() => !document.body.classList.contains("is-running")), 30000);
    check("login choice is saved", JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")).agentAuth === "login");
    check("setup card shows the login choice", await until(async () => (await ui.locator(".gp-resolved").allTextContents()).some((t) => t.includes("Using your Claude Code login"))));
    await ui.click("#new-chat");
  }
  await ui.click("#prompt");
  await ui.keyboard.press("Control+t");
  await ui.fill("#address", "ghost://memory");
  await ui.press("#address", "Enter");
  const memPage = await until(async () => allPages().find((p) => p.url().startsWith("ghost://memory")));
  check("memory page opens", !!memPage && (await memPage.locator("body").innerText()).includes("GHOST.md"));
  if (!process.env.GP_API_KEY && !isolation) check("memory page shows the login mode", (await memPage.locator("body").innerText()).includes("Using your Claude Code login"));
  else check("memory page shows its separate Claude Code home", (await memPage.locator("body").innerText()).includes(path.join(userData, "ghost-prime-agent", "claude")));
  const ta = memPage.locator("textarea[name=content]");
  await ta.fill(`${await ta.inputValue()}- Test fact from e2e\n`);
  await memPage.locator("button", { hasText: "Save memory" }).click();
  check("memory saves to GHOST.md", await until(async () => fs.readFileSync(path.join(userData, "ghost-prime-agent", "GHOST.md"), "utf8").includes("Test fact from e2e")));
  check("save confirmation shows", await until(async () => (await (allPages().find((p) => p.url().startsWith("ghost://memory")))?.locator("body").innerText())?.includes("Memory saved.")));
  await ui.click("#prompt");
  await ui.keyboard.press("Control+w");
  await until(async () => (await ui.locator(".gp-tab.is-active .gp-tab-title").textContent()) === "Ghost Test Page");

  // Chat history: the "hello" task from the setup check is saved and can be reopened.
  if (!process.env.GP_API_KEY && !isolation) {
    await ui.click("#chat-history");
    check("chat history lists the earlier chat", await until(async () => (await ui.locator(".gp-chat-row").allTextContents()).some((t) => t.includes("hello"))));
    await ui.locator(".gp-chat-open", { hasText: "hello" }).first().click();
    check("reopening a chat redraws it", await until(async () => (await ui.locator(".gp-msg-user").allTextContents()).includes("hello")));
    check("…and says whether Ghost-Prime continues it", await until(async () => (await ui.locator(".gp-note-line").allTextContents()).some((t) => /remembers this conversation|starts fresh/.test(t))));
    await ui.click("#new-chat");
  }

  if (isolation) {
    await ui.fill("#prompt", "Say hi.");
    await ui.press("#prompt", "Enter");
    const err = await until(async () => {
      const t = await ui.locator(".gp-note-err").allTextContents();
      return t.length ? t.join(" ") : null;
    }, 90000, 1000);
    check(`isolation: the agent used Ghost-Prime's (invalid) ${isolationToken ? "login token" : "key"}, so Anthropic rejected it`,
      !!err && (isolationToken ? /login token was rejected/i : /API key was rejected/i).test(err), err ?? "no error shown");
    const reply = await ui.locator(".gp-msg-agent").count();
    const ownHome = path.join(userData, "ghost-prime-agent", "claude");
    check("isolation: Claude Code wrote its config into Ghost-Prime's own folder", fs.readdirSync(ownHome).length > 0, `${ownHome} is empty`);
    check("isolation: no reply came from your Claude login", reply === 0, `${reply} replies: ${(await ui.locator(".gp-msg-agent").allTextContents()).join(" | ")} || errors: ${err}`);
  }

  if (withAgent) {
    await ui.fill("#prompt", "Click the 'Press me' button on the current page, then tell me the page title and what the button says now. Be brief.");
    await ui.press("#prompt", "Enter");
    check("agent run starts (UI shows working state)", await until(async () => ui.evaluate(() => document.body.classList.contains("is-running")), 20000));
    if (shots) {
      await ui.waitForTimeout(6000);
      await ui.screenshot({ path: path.join(shots, "app-working.png") });
    }
    const done = await until(async () => ui.evaluate(() => !document.body.classList.contains("is-running") && document.querySelectorAll(".gp-msg-agent").length > 0), 180000, 1000);
    const reply = await ui.evaluate(() => [...document.querySelectorAll(".gp-msg-agent")].map((m) => m.textContent).join("\n"));
    const errorsShown = await ui.evaluate(() => [...document.querySelectorAll(".gp-note-err")].map((m) => m.textContent).join("\n"));
    check("agent finishes with a reply", !!done && reply.length > 0, errorsShown || reply);
    check("agent reply mentions the page title", /Ghost Test Page/i.test(reply), reply);
    const clicked = await tabPage.evaluate(() => document.querySelector("button").textContent);
    check("agent actually clicked the button in the tab", clicked === "clicked", clicked);
    const stepCount = await ui.locator(".gp-step").count();
    check("tool steps were shown in the sidebar", stepCount > 0, stepCount);
    console.log(`\nAgent reply:\n${reply}\n`);
    if (shots) await ui.screenshot({ path: path.join(shots, "app-done.png") });
  }

  check("no UI errors", errors.length === 0, errors.join("\n"));

  // Closing the window must shut the app down cleanly (tabs close after the window).
  const tabsBefore = await ui.locator(".gp-tab:not(.is-leaving) .gp-tab-title").allTextContents();
  const activeBefore = await ui.locator(".gp-tab.is-active .gp-tab-title").textContent();
  const exited = new Promise((r) => app.once("exit", () => r(true)));
  await ui.click("#win-close").catch(() => {});
  check("closing the window exits the app", await Promise.race([exited, new Promise((r) => setTimeout(() => r(false), 15000))]));
  const log = appLog.join("");
  check("no main-process errors on close", !/JavaScript error occurred|Uncaught Exception|TypeError/.test(log),
    (log.match(/.*(JavaScript error occurred|Uncaught Exception|TypeError).*/) ?? [""])[0]);

  // ---------- Restart on the same profile: tabs (with history) and chats come back ----------
  await browser.close().catch(() => {});
  fs.rmSync(portFile, { force: true });
  app = launch();
  app.stderr.on("data", (d) => appLog.push(d.toString()));
  app.stdout.on("data", (d) => appLog.push(d.toString()));
  const port2 = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port2}`);
  const ui2 = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/index.html")));
  const tabsAfter = await until(async () => {
    const t = await ui2.locator(".gp-tab:not(.is-leaving) .gp-tab-title").allTextContents();
    return t.length === tabsBefore.length && t.every((x, i) => x === tabsBefore[i]) ? t : null;
  }, 20000);
  check("after restart: the same tabs are back", !!tabsAfter, `before ${JSON.stringify(tabsBefore)} after ${JSON.stringify(await ui2.locator(".gp-tab .gp-tab-title").allTextContents())}`);
  check("after restart: the same tab is active", await until(async () => (await ui2.locator(".gp-tab.is-active .gp-tab-title").textContent()) === activeBefore));
  await ui2.locator(".gp-tab", { hasText: "Ghost Test Page" }).first().locator(".gp-tab-hit").click();
  check("after restart: back/forward history is restored", await until(async () => !(await ui2.locator("#back").isDisabled())));
  if (!process.env.GP_API_KEY && !isolation) {
    await ui2.click("#chat-history");
    check("after restart: chat history is still there", await until(async () => (await ui2.locator(".gp-chat-row").allTextContents()).some((t) => t.includes("hello"))));
  }
  await ui2.click("#address"); // the chat history panel may be covering the prompt
  await ui2.keyboard.press("Control+t");
  await ui2.fill("#address", "ghost://vault");
  await ui2.press("#address", "Enter");
  check("after restart: the Vault still has its passwords", await until(async () => {
    const t = await browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().startsWith("ghost://vault"))?.locator("body").innerText();
    return t?.includes("alice@example.com") && t.includes("octo") && t.includes("2 passwords saved");
  }));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.message}`);
  console.log(`   app log (last lines):\n${appLog.join("").trim().split("\n").slice(-15).map((l) => `   ${l.slice(0, 200)}`).join("\n")}`);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  await new Promise((r) => setTimeout(r, 500)); // let the app release its profile files
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
const uncaught = appLog.join("").match(/Uncaught[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL uncaught errors in app log:\n   ${uncaught.join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll e2e checks passed");
process.exit(failures ? 1 : 0);
