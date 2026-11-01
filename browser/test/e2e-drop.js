// End-to-end test of Drop (send to phone) in the real app, with this script as the phone (no model calls).
//   node test/e2e-drop.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-drop-"));
const userData = path.join(dir, "profile");
const dl = path.join(dir, "dl");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(dl, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, sidebarAtStart: "open" }));

// A page to send to the phone.
const server = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end("<!doctype html><title>Recipe for soup</title><p>Soup."); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
// Drop on loopback in the test, so no firewall prompt; uploads capped at 1 MB to test the limit.
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: dl, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_DROP_HOST: "127.0.0.1", GP_DROP_MAX_MB: "1" },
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
const UA = "Mozilla/5.0 (Linux; Android 14; SM-A055F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";

// A raw request (fetch can't set Host).
const raw = (url, { method = "GET", headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const u = new URL(url);
  const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, (res) => {
    const chunks = []; res.on("data", (c) => chunks.push(c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
  });
  req.on("error", reject);
  req.end(body);
});

let browser, ui;
const pageWhere = (test) => until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => test(p.url())));
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 45000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);

  // Off by default: ghost://drop offers to turn it on, and nothing listens. (The first tab, driven directly.)
  const page = await pageWhere((u) => u.includes("newtab.html"));
  await page.goto("ghost://drop");
  check("ghost://drop opens", page.url().startsWith("ghost://drop"), page.url());
  check("Drop is off by default", (await page.textContent("body")).includes("Drop is off"));
  await page.click('a[href*="ghost://drop/enable"]');
  const pair = await until(() => page.getAttribute(".qr[data-pair]", "data-pair"));
  check("turning it on shows a pairing QR code", !!pair && (await page.locator(".qr svg path").count()) === 1, pair);
  const base = new URL(pair).origin;
  const code = new URL(pair).searchParams.get("c");
  check("…on the address it was told to use", base.startsWith("http://127.0.0.1:"), base);

  // Without a paired phone's token, nothing.
  check("no token: the page is refused", (await fetch(`${base}/`)).status === 401);
  check("no token: the API is refused", (await fetch(`${base}/api/items`)).status === 401);
  check("a wrong token is refused", (await fetch(`${base}/api/items`, { headers: { authorization: "Bearer not-the-token" } })).status === 401);
  check("a wrong cookie is refused", (await fetch(`${base}/api/items`, { headers: { cookie: "gpdrop=guess" } })).status === 401);
  check("a wrong pairing code is refused", (await fetch(`${base}/pair?c=${code.slice(0, -2)}xx`, { redirect: "manual" })).status === 403);
  check("another Host name is refused (DNS rebinding)", (await raw(`${base}/api/items`, { headers: { host: `evil.example:${new URL(base).port}` } })).status === 421);

  // Pair: the code gives a cookie, once.
  const pr = await fetch(pair, { redirect: "manual", headers: { "user-agent": UA } });
  const cookie = (pr.headers.get("set-cookie") ?? "").split(";")[0];
  check("the pairing code pairs the phone", pr.status === 303 && cookie.startsWith("gpdrop="), `${pr.status} ${cookie}`);
  check("…with an HttpOnly, SameSite cookie", /HttpOnly/i.test(pr.headers.get("set-cookie")) && /SameSite=Strict/i.test(pr.headers.get("set-cookie")));
  check("a used pairing code doesn't work again", (await fetch(pair, { redirect: "manual" })).status === 403);
  const phone = (p, o = {}) => fetch(`${base}${p}`, { ...o, headers: { cookie, "user-agent": UA, ...(o.headers ?? {}) } });
  check("the paired phone gets its page", (await (await phone("/")).text()).includes("Ghost-Prime Drop"));
  const bearer = cookie.slice("gpdrop=".length);
  check("the token works as a Bearer header too", (await fetch(`${base}/api/items`, { headers: { authorization: `Bearer ${bearer}` } })).status === 200);
  await page.reload();
  check("ghost://drop lists the paired phone", await until(async () => (await page.textContent("body")).includes("Android phone")));

  // The island's "Send tab to phone": the phone gets the tab.
  await page.goto(`${web}/soup`);
  await sleep(800); // the tab's title reaches the main process
  await ui.click("#prompt").catch(() => {});
  await ui.keyboard.press("Alt+i");
  const panel = await pageWhere((u) => u.endsWith("ui/island-panel.html"));
  check("the island offers Send tab to phone", await until(() => panel.locator("#drop-send").isVisible()));
  await panel.locator("#drop-send").dispatchEvent("click"); // may sit below the fold when the island has a lot on
  const got = await until(async () => { const j = await (await phone("/api/items")).json(); return j.items.find((x) => x.kind === "link" && x.url.startsWith(web)); });
  check("the phone receives the sent tab", !!got && got.title === "Recipe for soup", JSON.stringify(got));
  check("the island says it was sent", await until(async () => (await ui.textContent("#isl-title")) === "Sent to your phone"), await ui.textContent("#isl-title"));

  // ghost://drop's form sends text.
  await page.goto("ghost://drop");
  await page.fill('input[name="text"]', "Buy leeks");
  await page.click('form[action="ghost://drop/send-text"] button[type=submit]');
  check("text from ghost://drop reaches the phone", await until(async () => (await (await phone("/api/items")).json()).items.some((x) => x.kind === "text" && x.text === "Buy leeks")));

  // The phone sends text back: it pops on the island.
  const post = (p, body, headers = {}) => phone(p, { method: "POST", body, headers: { "x-gp-drop": "1", ...headers } });
  check("a POST without Drop's header is refused", (await phone("/api/send", { method: "POST", body: JSON.stringify({ text: "x" }) })).status === 403);
  check("a POST from another origin is refused", (await post("/api/send", JSON.stringify({ text: "x" }), { origin: "http://evil.example" })).status === 403);
  const sent = await post("/api/send", JSON.stringify({ text: "Hello from the phone" }), { "content-type": "application/json" });
  check("the phone sends text", sent.status === 200);
  check("…and it pops on the island", await until(async () => (await ui.textContent("#isl-title")) === "From Android phone" && (await ui.textContent("#isl-artist")).includes("Hello from the phone"), 20000),
    `${await ui.textContent("#isl-title")} | ${await ui.textContent("#isl-artist")}`);
  check("a link from the phone is a link", (await (await post("/api/send", JSON.stringify({ text: "https://example.com/menu" }))).json()).ok
    && (await (await phone("/api/items")).json()).items.some((x) => x.dir === "in" && x.kind === "link" && x.url === "https://example.com/menu"));
  check("too much JSON is refused", (await post("/api/send", JSON.stringify({ text: "x".repeat(70_000) }))).status === 413);

  // Files land in Downloads, with safe names only.
  const up = async (name, data) => post(`/api/upload?name=${encodeURIComponent(name)}`, data, { "content-type": "application/octet-stream" });
  // What the island is told to pop (pops queue up behind each other, so the pill may still show an earlier one).
  await ui.evaluate(() => { window.__drops = []; window.api.on("island:message", (m) => window.__drops.push(m)); });
  const popped = (text) => until(() => ui.evaluate((t) => window.__drops.some((m) => m.label === "Drop" && m.preview.includes(t)), text), 10000);
  const r1 = await up("notes.txt", "shopping list");
  check("the phone sends a file", r1.status === 200 && fs.readFileSync(path.join(dl, "notes.txt"), "utf8") === "shopping list");
  check("…and it pops on the island", await popped("notes.txt"));
  const r2 = await (await up("../../escape.txt", "nope")).json();
  check("a ../ name stays in Downloads", r2.name === "escape.txt" && fs.existsSync(path.join(dl, "escape.txt")) && !fs.existsSync(path.join(dir, "escape.txt")) && !fs.existsSync(path.join(path.dirname(dir), "escape.txt")), JSON.stringify(r2));
  const r3 = await (await up("..\\..\\win.txt", "nope")).json();
  check("a ..\\ name stays in Downloads", r3.name === "win.txt" && fs.existsSync(path.join(dl, "win.txt")), JSON.stringify(r3));
  const r4 = await (await up("CON", "x")).json(), r5 = await (await up(".bashrc", "x")).json(), r6 = await (await up("notes.txt", "again")).json();
  check("reserved and hidden names are made safe", r4.name === "_CON" && r5.name === "bashrc", `${r4.name} ${r5.name}`);
  check("an existing file isn't overwritten", r6.name === "notes (1).txt" && fs.readFileSync(path.join(dl, "notes.txt"), "utf8") === "shopping list", r6.name);
  const big = await up("big.bin", Buffer.alloc(1024 * 1024 + 10, 7)).catch((e) => ({ status: `error ${e.message}` }));
  check("a file over the size limit is refused", big.status === 413, big.status);
  check("…and leaves nothing behind", !fs.existsSync(path.join(dl, "big.bin")) && !fs.readdirSync(dl).some((f) => f.endsWith(".part")), fs.readdirSync(dl).join(", "));
  const items = (await (await phone("/api/items")).json()).items;
  const fileItem = items.find((x) => x.name === "notes.txt");
  check("the phone can download a file back", fileItem && (await (await phone(`/api/file/${fileItem.id}`)).text()) === "shopping list");
  check("items don't reveal paths on the PC", !JSON.stringify(items).includes(dl.replace(/\\/g, "\\\\")) && !items.some((x) => "file" in x));

  // The island lists what came in, with its actions.
  await post("/api/send", JSON.stringify({ text: "https://example.com/late" }));
  await ui.keyboard.press("Escape").catch(() => {});
  await sleep(400);
  await ui.click("#prompt").catch(() => {});
  await ui.keyboard.press("Alt+i");
  check("the island lists items from the phone", await until(async () => (await panel.locator(".ip-drop-item").count()) >= 2));
  check("…a link with Open", await until(async () => (await panel.locator('.ip-drop-item button:text("Open")').count()) >= 1));
  check("…a file with Show in folder", await until(async () => (await panel.locator('.ip-drop-item button:text("Show in folder")').count()) >= 1));
  const tabsBefore = await ui.locator(".gp-tab").count();
  await panel.locator('.ip-drop-item button:text("Open")').first().dispatchEvent("click");
  check("Open makes a tab of the phone's link", await until(async () => (await ui.locator(".gp-tab").count()) > tabsBefore));

  // The phone's own page, in a tab acting as a second phone: it pairs, lists items and sends text.
  // (Open made the phone's link the active tab, so this drives the ghost://drop tab directly.)
  await page.goto("ghost://drop");
  const pair2 = await until(() => page.getAttribute(".qr[data-pair]", "data-pair"));
  check("a new pairing code after the first was used", !!pair2 && pair2 !== pair);
  await page.goto(pair2);
  const mobile = page.url() === `${base}/` ? page : null;
  check("the phone page opens after pairing", !!mobile, page.url());
  check("…and lists what was sent", await until(async () => (await mobile.locator("#list li").count()) >= 3));
  await mobile.fill("#text", "Typed on the phone page");
  await mobile.click("#compose button[type=submit]");
  check("…and sends text to the PC", await popped("Typed on the phone page"));

  // Revoke and off.
  await page.goto("ghost://drop");
  check("both phones are listed", await until(async () => (await page.locator('a[href*="ghost://drop/revoke?"]').count()) === 2), (await page.textContent("body").catch(() => "")).split("Paired phones")[1]?.slice(0, 400));
  await page.locator('a[href*="ghost://drop/revoke?"]').first().click();
  await page.waitForLoadState();
  check("a revoked phone is refused", await until(async () => (await phone("/api/items")).status === 401));
  await page.click('a[href*="ghost://drop/disable"]');
  await page.waitForLoadState();
  check("turning it off stops the server", await until(async () => { try { await fetch(`${base}/api/items`, { signal: AbortSignal.timeout(2000) }); return false; } catch { return true; } }));
  const saved = JSON.parse(fs.readFileSync(path.join(userData, "drop.json"), "utf8"));
  check("paired phones are saved as hashes, not tokens", saved.devices.length === 1 && !JSON.stringify(saved).includes(bearer));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll drop checks passed");
  process.exit(failures ? 1 : 0);
}
