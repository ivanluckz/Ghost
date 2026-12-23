// End-to-end test of the real app's newer parts, without model calls:
//   - another AI provider: the setup card's provider chips, connecting "OpenAI" (a fake
//     OpenAI-compatible server on localhost), and a task that runs on it with a real tool call
//   - the model chip and ghost://memory's provider list
//   - Azure (shared/test/fake-azure.mjs): its forms, a task on it, a prompt its filter blocks, and that it's never a stand-in
//   - switching the AI while a chat runs, and websites kept out of ghost://
//   - Chrome extensions: one loaded on start from settings, its content script in a tab,
//     the toolbar's puzzle button and ghost://extensions
//   - the delight layer (ui/fx-delight.js)
//   node test/e2e-extras.js [--shots dir]
import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fakeAzure, KEY as AZURE_KEY } from "../../shared/test/fake-azure.mjs";

const shotsIdx = process.argv.indexOf("--shots");
const shots = shotsIdx > 0 ? path.resolve(process.argv[shotsIdx + 1]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-extras-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });

// A web page for the agent to open, and a fake provider that drives it there.
const chats = [];
let failOpenai = false; // the fallback test makes OpenAI's key stop working
let azureBlocks = false; // …and later Azure's content filter blocks every prompt
let hold = null; // …and OpenAI's answer waits for this
const azure = await fakeAzure({ script: (turn, last, names) => (turn === 0 && names.includes("navigate") ? [{ name: "navigate", args: { url: `${web}/target` } }] : "Azure says: Target reached.") });
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const json = (data, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
  if (req.url.startsWith("/v1/")) {
    const auth = req.headers.authorization;
    if (auth !== "Bearer sk-test-key-123" && auth !== "Bearer mistral-test-key-1") return json({ error: { message: "bad key" } }, 401);
    if (failOpenai && auth === "Bearer sk-test-key-123" && req.url !== "/v1/models") return json({ error: { message: "key revoked" } }, 401);
    if (req.url === "/v1/models") return json({ data: [{ id: "gpt-5" }, { id: "gpt-4o" }, { id: "text-embedding-3-small" }] });
    const b = JSON.parse(body);
    chats.push(b);
    await hold;
    const last = b.messages.at(-1);
    if (last.role === "user" && typeof last.content === "string") {
      return json({ usage: { prompt_tokens: 1200, completion_tokens: 40 }, choices: [{ message: { role: "assistant", content: "Opening the page.",
        tool_calls: [{ id: "call_1", type: "function", function: { name: "navigate", arguments: JSON.stringify({ url: `${web}/target` }) } }] } }] });
    }
    return json({ usage: { prompt_tokens: 1500, completion_tokens: 20 }, choices: [{ message: { role: "assistant", content: "All done: the page says Target reached." } }] });
  }
  if (req.url.startsWith("/azure/")) {
    const r = await fetch(`${azure.base}${req.url.slice(6)}`, { method: "POST", headers: { "content-type": "application/json", "api-key": req.headers["api-key"] ?? "" }, body: azureBlocks ? body.replace('"model":"astra"', '"model":"strict"') : body });
    res.writeHead(r.status, { "content-type": "application/json" });
    return res.end(await r.text());
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(req.url === "/target" ? "<!doctype html><title>GP Target</title><h1>Target reached</h1>" : "<!doctype html><title>GP Home</title><p>home</p>");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

// An unpacked extension the app loads on start, as if added earlier.
const extDir = path.join(dir, "ext");
fs.mkdirSync(extDir, { recursive: true });
fs.writeFileSync(path.join(extDir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "GP E2E Extension", version: "0.1",
  action: { default_popup: "popup.html" }, content_scripts: [{ matches: ["<all_urls>"], js: ["cs.js"] }] }));
fs.writeFileSync(path.join(extDir, "cs.js"), 'document.documentElement.dataset.gpExt = "on";');
fs.writeFileSync(path.join(extDir, "popup.html"), "<p>popup</p>");
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ extensions: [{ id: "pending", path: extDir, enabled: true, source: "unpacked" }] }));

const appLog = [];
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...process.env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1",
    GP_OPENAI_BASE: `${web}/v1`, GP_MISTRAL_BASE: `${web}/v1`, GP_AZURE_BASE: `${web}/azure` },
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
// Playwright's mouse is synthetic; the real X pointer stays put, and Chromium reports the real
// one whenever native views change under it. Where possible (an X display with libX11), move
// the real pointer too, so the tab peek sees what a person's pointer would do. (XSync, not XFlush: it waits until
// the X server has moved it. A program that ends right after a flush now and then took the move with it.)
const warp = (x, y) => {
  if (!process.env.DISPLAY) return;
  try {
    execFileSync("python3", ["-c", `import ctypes as c
x = c.cdll.LoadLibrary("libX11.so.6"); x.XOpenDisplay.restype = c.c_void_p; x.XDefaultRootWindow.restype = c.c_ulong
d = x.XOpenDisplay(None); x.XWarpPointer(c.c_void_p(d), c.c_ulong(0), c.c_ulong(x.XDefaultRootWindow(c.c_void_p(d))), 0, 0, 0, 0, ${Math.round(x)}, ${Math.round(y)}); x.XSync(c.c_void_p(d), 0)`], { stdio: "ignore" });
  } catch {}
};
const moveTo = async (page, x, y) => {
  const [sx, sy] = await page.evaluate(() => [screenX, screenY]);
  warp(sx + x, sy + y);
  await page.mouse.move(x, y);
};
// Playwright's cached page.url() can lag behind a navigation it attached to late; ask the page.
const liveUrl = (p) => (p.isClosed() ? Promise.resolve("") : p.evaluate(() => location.href).catch(() => p.url()));
async function pageAt(allPages, test) {
  for (const p of allPages()) if (!p.isClosed() && test(await liveUrl(p))) return p;
  return null;
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }).catch(() => {}); };

let browser;
try {
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!port, appLog.join("").slice(-800));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const allPages = () => browser.contexts().flatMap((c) => c.pages());
  const ui = await until(() => pageAt(allPages, (u) => u.endsWith("ui/index.html")));
  check("UI window found", !!ui);
  const errors = [];
  ui.on("pageerror", (e) => errors.push(e.message));

  // ---------- Extensions ----------
  check("an extension from settings loads on start: the puzzle button shows", await until(async () => ui.locator("#ext-btn").isVisible()));
  await ui.fill("#address", `${web}/home`);
  await ui.press("#address", "Enter");
  const home = await until(() => pageAt(allPages, (u) => u === `${web}/home`));
  check("its content script runs in tabs", await until(async () => (await home.evaluate(() => document.documentElement.dataset.gpExt)) === "on"));
  check("the delight layer is in the window", (await ui.locator(".fx-delight").count()) === 1);
  await ui.click("#ext-btn"); // opens a native menu; just make sure it doesn't throw in the UI
  await ui.keyboard.press("Escape");
  await ui.locator("#new-tab").dispatchEvent("pointerdown", { button: 0 });
  check("pressing a toolbar button ripples", (await ui.locator(".fx-delight .fx-ripple").count()) >= 1);

  await ui.fill("#address", "ghost://extensions");
  await ui.press("#address", "Enter");
  const extPage = await until(() => pageAt(allPages, (u) => u.startsWith("ghost://extensions")));
  check("ghost://extensions opens", !!extPage);
  check("…and lists the extension", await until(async () => (await extPage.locator(".ext").allTextContents()).some((t) => t.includes("GP E2E Extension"))));
  check("…with its popup and controls", await until(async () => (await extPage.locator(".ext .actions a").allTextContents()).join("|").includes("Turn off")));
  await shot(extPage, "extensions-page");
  const saved = JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"));
  check("its real id is saved", /^[a-p]{32}$/.test(saved.extensions?.[0]?.id ?? ""), JSON.stringify(saved.extensions));

  // ---------- Another provider: connect OpenAI from the setup card and run a task on it ----------
  await ui.locator(".gp-tab").first().click();
  await ui.fill("#prompt", "open the target page");
  await ui.press("#prompt", "Enter");
  check("with nothing connected, the setup card shows", await until(async () => ui.locator(".gp-setup").isVisible()));
  const chips = (await ui.locator(".gp-setup .gp-chip").allTextContents()).join("|");
  check("it offers Gemini, OpenAI and OpenRouter", ["Gemini", "OpenAI", "OpenRouter"].every((c) => chips.includes(c)), chips);
  await ui.locator(".gp-setup .gp-chip", { hasText: "More…" }).click();
  check("More… shows Groq, Mistral, Grok, DeepSeek, Azure and custom servers",
    await until(async () => {
      for (const c of ["Groq", "Mistral", "Grok", "DeepSeek", "Azure", "Custom server"]) if (!(await ui.locator(".gp-setup-more .gp-chip", { hasText: c }).isVisible())) return false;
      return true;
    }));
  await ui.locator(".gp-setup .gp-chip", { hasText: "Custom server" }).click();
  check("a custom server asks for its address", (await ui.locator(".gp-setup input[type=url]").isVisible()) && !(await ui.locator("#setup-key").isDisabled()));
  await shot(ui, "setup-providers");
  // Azure's form: its own hints, and an address that isn't Microsoft's only goes through when the user says so.
  await ui.locator(".gp-setup input[type=url]").fill("http://localhost:1/v1");
  await ui.locator(".gp-setup .gp-chip", { hasText: "Azure" }).click();
  check("Azure asks for its address, deployment and key, with nothing left over from Custom", (await ui.locator(".gp-setup input[type=url]").inputValue()) === "" && /gpt-6-luna/.test(await ui.locator('.gp-setup input[aria-label="Model"]').getAttribute("placeholder")));
  await ui.locator(".gp-setup input[type=url]").fill("https://my-res.openai.azure.com.evil.example");
  await ui.locator('.gp-setup input[aria-label="Model"]').fill("astra");
  await ui.fill("#setup-key", AZURE_KEY);
  await ui.press("#setup-key", "Enter");
  check("…an address that isn't Microsoft's is refused before anything is sent, with a box to tick",
    await until(async () => /isn't one of Microsoft's/.test(await ui.locator(".gp-setup-err").textContent()) && (await ui.locator(".gp-setup-trust").isVisible())) && !azure.seen.length);
  await shot(ui, "setup-azure");
  await ui.locator(".gp-setup .gp-chip", { hasText: /^OpenAI$/ }).click();
  await ui.fill("#setup-key", "sk-wrong-key-000");
  await ui.press("#setup-key", "Enter");
  check("a rejected key says so", await until(async () => (await ui.locator(".gp-setup-err").textContent()).includes("rejected")));
  await ui.fill("#setup-key", "sk-test-key-123");
  await ui.press("#setup-key", "Enter");
  check("the right key connects", await until(async () => (await ui.locator("#log").textContent()).includes("OpenAI connected")));
  check("…OpenAI's, not the one left from Azure", !azure.seen.length);
  check("the model chip shows the provider and model", await until(async () => (await ui.locator("#model-label").textContent()) === "OpenAI · gpt-5"));
  check("the waiting task runs on it: the agent opens the page", !!(await until(() => pageAt(allPages, (u) => u === `${web}/target`))));
  check("…and its reply shows in the sidebar", await until(async () => (await ui.locator("#log").textContent()).includes("Target reached")));
  check("the provider got the browser tools", chats[0]?.tools?.some((t) => t.function.name === "snapshot") && chats[0].model === "gpt-5", JSON.stringify(chats[0]?.tools?.map((t) => t.function.name)));
  check("…and Ghost-Prime's system prompt", /You are Ghost-Prime/.test(chats[0]?.messages?.[0]?.content ?? ""));
  await shot(ui, "provider-task-done");

  const prefs = JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"));
  check("settings remember the provider", prefs.agentAuth === "openai" && prefs.providers?.openai?.model === "gpt-5", JSON.stringify({ a: prefs.agentAuth, p: prefs.providers }));
  const keyFile = path.join(userData, "ghost-prime-agent", "provider-openai.bin");
  check("the key is stored, not in settings.json", fs.existsSync(keyFile) && !JSON.stringify(prefs).includes("sk-test-key-123"));

  await ui.fill("#address", "ghost://memory");
  await ui.press("#address", "Enter");
  const mem = await until(() => pageAt(allPages, (u) => u.startsWith("ghost://memory")));
  check("ghost://memory lists the providers", await until(async () => (await mem.locator(".prov").count()) >= 9));
  check("…with OpenAI in use", (await mem.locator(".prov", { hasText: "OpenAI" }).first().textContent()).includes("In use"));
  await shot(mem, "memory-providers");

  // ---------- Fallback: OpenAI stops working, the task continues on Mistral ----------
  const mistral = mem.locator(".prov", { hasText: "Mistral" }).first();
  await mistral.locator("summary").click();
  await mistral.locator("input[name=key]").fill("mistral-test-key-1");
  await mistral.locator("button[type=submit]").click();
  check("a second provider connects from ghost://memory", await until(async () => (await mem.locator(".prov", { hasText: "Mistral" }).first().textContent()).includes("In use")));
  await mem.locator(".prov", { hasText: "OpenAI" }).first().locator("summary").click();
  await mem.locator(".prov", { hasText: "OpenAI" }).first().locator("a", { hasText: "Use OpenAI" }).click();
  check("…and you can switch back to the first", await until(async () => (await mem.locator(".prov", { hasText: "OpenAI" }).first().textContent()).includes("In use")));
  failOpenai = true;
  const before = chats.length;
  await ui.locator(".gp-tab").first().click();
  await ui.fill("#prompt", "open the target page again");
  await ui.press("#prompt", "Enter");
  check("when OpenAI fails, the sidebar says it's continuing on Mistral", await until(async () => (await ui.locator(".gp-note-fallback").last().textContent().catch(() => "")).includes("Continuing on Mistral")));
  check("…and Mistral finishes the task", await until(async () => (await ui.locator("#log").textContent()).split("Target reached").length > 2));
  const handoff = chats.slice(before).find((c) => c.messages.some((m) => typeof m.content === "string" && m.content.includes("Another AI started this request")));
  check("…told that another AI started it", !!handoff);
  check("the footer shows tokens", await until(async () => /tokens/.test(await ui.locator("#foot-l").textContent())));

  // ---------- Azure: connected on ghost://memory, used only when picked, and what its filter blocks stays there ----------
  const openPage = async (url) => { await ui.fill("#address", url); await ui.press("#address", "Enter"); return until(() => pageAt(allPages, (u) => u.startsWith(url))); };
  const ask = async (text) => { await ui.fill("#prompt", text); await ui.press("#prompt", "Enter"); };
  let page = await openPage("ghost://memory");
  const row = (name) => page.locator(".prov", { hasText: name }).first();
  const status = (name) => row(name).locator(".prov-st").textContent();
  await row("Azure").locator("summary").click();
  await row("Azure").locator("input[name=base]").fill("my-res");
  await row("Azure").locator("input[name=key]").fill("a-wrong-key");
  await row("Azure").locator("input[name=model]").fill("astra");
  await row("Azure").locator("button[type=submit]").click();
  check("Azure: a wrong key says so, and the form keeps the rest", await until(async () => /didn't accept the key/.test(await row("Azure").locator(".confirm").textContent()) && (await row("Azure").locator("input[name=base]").inputValue()) === "my-res"));
  await shot(page, "memory-azure");
  await row("Azure").locator("input[name=key]").fill(AZURE_KEY);
  await row("Azure").locator("button[type=submit]").click();
  check("…the right one connects", await until(async () => (await status("Azure")) === "In use · astra"));
  const stored = fs.readFileSync(path.join(userData, "settings.json"), "utf8");
  check("…its address and deployment are saved, its key isn't", JSON.parse(stored).providers.azure.base === "https://my-res.openai.azure.com/openai/v1" && !stored.includes(AZURE_KEY) && fs.existsSync(path.join(userData, "ghost-prime-agent", "provider-azure.bin")), stored);
  check("…and the address bar and the page never show the key", !(await liveUrl(page)).includes(AZURE_KEY) && !(await page.content()).includes(AZURE_KEY));
  await page.goBack();
  check("…and Back from there shows no empty error", await until(async () => (await liveUrl(page)).includes("n=refused") && !(await page.locator(".prov .confirm").count())));
  await ask("open the target page on Azure");
  check("a task runs on Azure, its tools through the Responses API", await until(async () => (await ui.locator("#log").textContent()).includes("Azure says: Target reached.")) && azure.seen.some((s) => s.path === "/responses" && s.body.tools?.some((t) => t.name === "snapshot")));
  // The user's stop for the month. What it used so far is more than five tokens, so from here on Azure isn't asked.
  page = await openPage("ghost://memory");
  const stop = page.locator("form[action='ghost://memory/azure-limit']"), limitNow = () => JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")).azureLimit;
  const setStop = async (tokens) => { await stop.locator("select").selectOption(tokens); await stop.locator("button").click(); return until(async () => limitNow() === Number(tokens)); };
  check("what Azure used this month is on ghost://memory, and there is no stop yet", /[1-9]\d* tokens so far/.test(await page.locator("#azure-stop + p").textContent()) && (await stop.locator("select").inputValue()) === "0");
  await stop.locator("select").evaluate((s) => s.add(new Option("At 5 tokens", "5")));
  check("…one can be set", (await setStop("5")) && (await until(async () => (await stop.locator("select").inputValue()) === "5" && (await page.locator(".meter[role=meter]").getAttribute("aria-valuenow")) === "5")));
  await page.locator("#azure-stop").scrollIntoViewIfNeeded();
  await shot(page, "memory-azure-stop");
  const spent = azure.seen.length;
  await ask("open the target page once more");
  check("…and past it the next AI does the task, with the reason, and Azure isn't asked", await until(async () => /Azure stops at 5 tokens a month/.test((await ui.locator(".gp-note-fallback").allTextContents()).join(" ")) && !(await ui.evaluate(() => document.body.classList.contains("is-running")))) && azure.seen.length === spent, (await ui.locator(".gp-note-fallback").allTextContents()).join(" | "));
  page = await openPage("ghost://memory");
  await setStop("0");
  azureBlocks = true;
  const others = chats.length, fallbacks = await ui.locator(".gp-note-fallback").count();
  await ask("something the filter blocks");
  check("a prompt its content filter blocks says so", await until(async () => /content filter blocked this/.test(await ui.locator(".gp-note-err").last().textContent())));
  check("…and isn't handed to another AI", chats.length === others && (await ui.locator(".gp-note-fallback").count()) === fallbacks);
  azureBlocks = false;
  // Only Azure left to fall back to: it costs money, so it doesn't step in by itself.
  page = await openPage("ghost://memory");
  for (const id of ["Mistral", "OpenAI"]) if (!(await row(id).evaluate((d) => d.open))) await row(id).locator("summary").click();
  await row("Mistral").locator("a", { hasText: "Remove" }).click();
  await until(async () => (await status("Mistral")) === "Not connected");
  if (!(await row("OpenAI").evaluate((d) => d.open))) await row("OpenAI").locator("summary").click();
  await row("OpenAI").locator("a", { hasText: "Use OpenAI" }).click();
  await until(async () => (await status("OpenAI")).includes("In use"));
  const asked = azure.seen.length;
  await ask("and once more");
  check("when OpenAI fails and only Azure is left, the task stops with OpenAI's error", await until(async () => /OpenAI rejected/.test(await ui.locator(".gp-note-err").last().textContent())) && azure.seen.length === asked);
  failOpenai = false;
  // Another AI is picked while a chat runs: the next message starts a new conversation there, as the note says.
  const idle = () => until(async () => (await ui.locator("#foot-r").textContent()) !== "Esc to stop"), from = chats.length;
  let letGo;
  hold = new Promise((r) => { letGo = r; });
  await ask("a question for OpenAI alone");
  await until(async () => chats.length > from);
  await ui.evaluate(() => window.api.send("agent:provider", { id: "azure" })); // (as the sidebar does; the tab itself takes no clicks now)
  await until(async () => (await ui.locator("#model-label").textContent()).startsWith("Azure"));
  hold = null; letGo();
  await until(async () => chats.length > from + 1);
  await idle();
  await ask("and one for Azure");
  const got = await until(async () => azure.seen.map((s) => JSON.stringify(s.body)).find((b) => b.includes("and one for Azure")));
  check("an AI picked while a chat runs isn't given that chat's conversation", !!got && !got.includes("a question for OpenAI alone"), got);
  await idle();

  page = await openPage("ghost://voice");
  await page.locator("#speed").evaluate((el) => { el.value = "1.3"; el.dispatchEvent(new Event("change")); });
  check("ghost://voice saves what is changed there", await until(async () => JSON.stringify(JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"))).includes('"speed":1.3')));

  await page.goto(`${web}/target`); // the tab back where the next part expects it
  const tried = await page.evaluate(() => Promise.all([["ghost://memory"], ["ghost://history", { mode: "no-cors" }], ["ghost://memory/provider", { method: "POST", body: new URLSearchParams({ t: "guess", id: "custom", base: "http://localhost:1/v1" }) }]]
    .map((a) => fetch(...a).then((r) => r.text(), () => "refused"))));
  check("a website can't read Ghost-Prime's own pages or send them anything", tried.every((t) => t === "refused"), tried.join(" | ").slice(0, 300));
  // Reuse a page Playwright already knows: over CDP it sometimes never notices a brand-new tab
  // (the same flakiness the original e2e suite shows), which would fail this check for no reason.
  const known = await until(() => pageAt(allPages, (u) => u.startsWith(web)));
  await known.goto("ghost://memory");
  const mem2 = known;
  check("ghost://memory shows this month's usage per provider", await until(async () => {
    const t = await mem2.locator(".card", { hasText: "Usage ·" }).textContent();
    return t.includes("OpenAI") && t.includes("Mistral") && t.includes("tokens");
  }));
  check("…and the fallback switch", (await mem2.locator(".card", { hasText: "If an AI fails" }).textContent()).includes("Turn off fallback"));
  await mem2.locator(".card", { hasText: "Usage ·" }).scrollIntoViewIfNeeded();
  await shot(mem2, "memory-usage");

  // ---------- Vertical tabs: hovering the collapsed rail opens it over the page ----------
  // Two tabs: the live one under the peek, and another to pick from the open rail.
  await ui.click("#prompt");
  await ui.keyboard.press("Control+t");
  await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === 2);
  await ui.fill("#address", `${web}/peek`);
  await ui.press("#address", "Enter");
  check("a second tab opens", !!(await until(() => pageAt(allPages, (u) => u === `${web}/peek`))));
  await ui.click("#prompt");
  await ui.keyboard.press("Control+Shift+Comma");
  check("vertical tabs turn on", await until(async () => ui.evaluate(() => document.body.classList.contains("tabs-vertical"))));
  await ui.click("#vt-collapse");
  check("…and collapse to a rail", await until(async () => ui.evaluate(() => document.body.classList.contains("vt-collapsed"))));
  const railW = () => ui.evaluate(() => document.querySelector(".gp-vtabs").getBoundingClientRect().width);
  await until(async () => (await railW()) < 70);
  const pageX = await ui.evaluate(() => document.getElementById("page").getBoundingClientRect().x);
  await moveTo(ui, 400, 400);
  const rail = await ui.locator(".gp-vtabs").boundingBox();
  await moveTo(ui, rail.x + rail.width / 2, rail.y + 120);
  check("resting on the rail opens it", await until(async () => ui.evaluate(() => document.body.classList.contains("vt-peek"))));
  await new Promise((r) => setTimeout(r, 1200)); // stays open while the pointer rests
  check("…to full width, with titles", await until(async () => (await railW()) > 200 && (await ui.locator(".gp-tab-title").first().isVisible())));
  check("…over a still of the page", (await ui.locator(".gp-peek-shots img").count()) >= 1);
  check("the page doesn't move or resize", (await ui.evaluate(() => document.getElementById("page").getBoundingClientRect().x)) === pageX);
  await shot(ui, "vertical-tabs-peek");
  await moveTo(ui, rail.x + 700, rail.y + 300);
  check("moving away folds it back", await until(async () => !(await ui.evaluate(() => document.body.classList.contains("vt-peek"))) && (await railW()) < 70));
  check("…and the stills are gone", await until(async () => (await ui.locator(".gp-peek-shots img").count()) === 0));
  await moveTo(ui, rail.x + rail.width / 2, rail.y + 120);
  await until(async () => (await railW()) > 200, 10000); // (a click while it is still opening means the tab as well: e2e-shell-glass.js)
  await ui.locator(".gp-tab:not(.is-active)").first().click();
  check("picking a tab in the open rail switches and folds it", await until(async () => !(await ui.evaluate(() => document.body.classList.contains("vt-peek")))));

  // ---------- Delight: each moment draws its effect ----------
  // They only live for half a second, so they are noted as they appear: on a busy machine, looking for them every now
  // and then misses some. Each check starts with an empty list.
  await ui.evaluate(() => { window.__fx = []; new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) window.__fx.push(...(n.classList ?? [])); }).observe(document.querySelector(".fx-delight"), { childList: true, subtree: true }); });
  const fx = (sel) => until(() => ui.evaluate((name) => { if (!window.__fx.includes(name)) return false; window.__fx = []; return true; }, sel.slice(1)), 20000, 100);
  await moveTo(ui, 700, 500);
  await ui.click("#prompt");
  await ui.keyboard.press("Control+Tab");
  check("switching tabs glides a light between them", !!(await fx(".fx-glider")));
  await ui.keyboard.press("Control+Shift+s");
  check("a screenshot flashes", !!(await fx(".fx-flash")));
  await ui.keyboard.press("Control+t");
  await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)").count()) === 3);
  await new Promise((r) => setTimeout(r, 400));
  await ui.keyboard.press("Control+w");
  check("closing a tab leaves a puff", !!(await fx(".fx-puff")));
  await ui.fill("#prompt", "one more time");
  await ui.press("#prompt", "Enter");
  check("sending draws a streak up to the message", !!(await fx(".fx-streak")));
  check("…and a finished task hops the ghost with a halo", !!(await until(async () => (await ui.locator(".fx-delight .fx-halo, #sb-mark.fx-hop").count()) > 0, 15000, 25)));
  await ui.locator("#model").dispatchEvent("pointerdown", { button: 0, clientX: 10, clientY: 10 });
  check("pressing a chip ripples from the pointer", !!(await fx(".fx-ripple")));

  check("no errors in the UI", errors.length === 0, errors.join("\n"));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.message.split("\n")[0]}`);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  await Promise.race([new Promise((r) => app.once("exit", r)), new Promise((r) => setTimeout(r, 5000))]);
  server.close();
  azure.close();
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch {}
}
console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
process.exit(failures ? 1 : 0);
