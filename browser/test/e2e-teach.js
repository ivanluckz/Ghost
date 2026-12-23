// End-to-end test of teach by showing in the real app (no model calls): record a task done by
// hand across two pages, save it as a skill, and check the steps on ghost://skills, that the
// password typed during the recording was never stored, and that Discard throws a recording away.
// --agent then makes two real model calls on this computer's Claude Code login (the Agent SDK's
// own credentials): a question across two tabs, and replaying the recorded skill with a change.
//   node test/e2e-teach.js [--agent]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-teach-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
const PASSWORD = "hunter2-Secret";
const withAgent = process.argv.includes("--agent");
const AGENT_PASSWORD = "pw-Agent-123"; // what the test answers when Ghost-Prime asks for the password
if (withAgent) {
  // Ghost-Prime on the Claude Code login, on Sonnet (cheaper than the default Opus).
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "login", lastClaudeAuth: "login", model: "claude-sonnet-5-5" }));
} else {
  // The teach button is in the sidebar, which starts closed by default.
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({}));
}

const orders = []; // what reached /done: the shop's form as the Buy button sent it
const server = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  if (req.url.startsWith("/done")) {
    orders.push(Object.fromEntries(new URL(req.url, "http://x").searchParams));
    return res.end("<title>Order placed</title><h1>Thanks</h1>");
  }
  if (req.url === "/hub-a") return res.end("<title>Hub A</title><h1>Anker 7-in-1 USB-C hub</h1><p>Price: $29.99. 4.6 stars.</p>");
  if (req.url === "/hub-b") return res.end("<title>Hub B</title><h1>UGREEN 5-in-1 USB-C hub</h1><p>Price: $19.99. 4.4 stars.</p>");
  res.end(`<!doctype html><title>Hub Shop</title>
    <label for=q>Search products</label> <input id=q>
    <label>Size <select id=size><option>Small</option><option>Large</option></select></label>
    <label><input type=checkbox id=gift> Gift wrap</label>
    <input id=pw type=password placeholder="Password">
    <button id=buy onclick="location.href='/done?' + new URLSearchParams({ q: q.value, size: size.value, gift: gift.checked, pw: pw.value ? 'filled' : '' })">Buy</button>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  // Without the markers of a Claude Code session this test may be running in, like an app opened from the desktop.
  env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k))), ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "downloads"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1" },
});
app.stderr.on("data", (d) => appLog.push(d.toString()));
app.stdout.on("data", (d) => appLog.push(d.toString()));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 1200).replace(/\n/g, "\n   ")}`); }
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
// Every file under a folder, for checking nothing stored the password.
const filesUnder = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(d, e.name);
  return e.isDirectory() ? filesUnder(p) : [p];
});

let browser;
try {
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  check("app starts", !!port, appLog.join("").slice(-800));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const allPages = () => browser.contexts().flatMap((c) => c.pages());
  // Asks each page where it is: Playwright's cached URL can lag behind a tab's navigations.
  const pageAt = (prefix) => until(async () => {
    for (const p of allPages()) {
      const href = await p.evaluate(() => location.href).catch(() => "");
      if (href.startsWith(prefix)) return p;
    }
    return null;
  });
  const ui = await until(async () => allPages().find((p) => p.url().endsWith("ui/index.html")));
  check("UI window found", !!ui);
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);

  await ui.fill("#address", `${web}/shop`);
  await ui.press("#address", "Enter");
  const shop = await pageAt(`${web}/shop`);
  check("shop page opens", !!shop);
  await shop.waitForLoadState("domcontentloaded");

  // Start recording from the sidebar button.
  await ui.click("#teach");
  check("recording bar shows", await until(async () => ui.locator(".gp-rec").isVisible()));
  check("the teach button shows it's recording", (await ui.getAttribute("#teach", "aria-pressed")) === "true");
  await new Promise((r) => setTimeout(r, 300)); // the tab hears that a recording started

  // Do the task by hand: real (trusted) input, like a person.
  await shop.click("#q");
  await shop.keyboard.type("usb hub");
  await shop.keyboard.press("Enter");
  await shop.focus("#size");
  await shop.keyboard.press("ArrowDown"); // Small → Large, as a keyboard user would
  await shop.click("#gift");
  await shop.click("#pw");
  await shop.keyboard.type(PASSWORD);
  await shop.click("#buy");
  const done = await pageAt(`${web}/done`);
  check("the task finishes on the next page", !!done);

  const status = await until(async () => {
    const t = await ui.locator(".gp-rec-status").textContent();
    return /^[6-9] steps/.test(t) && /opens|Go to/.test(t) ? t : null;
  });
  check("the bar counts the steps live", !!status, await ui.locator(".gp-rec-status").textContent());

  await ui.fill(".gp-rec-name", "Buy a gift hub");
  await ui.click(".gp-rec .gp-btn-primary");
  check("saving shows a confirmation", await until(async () => /Saved the skill Buy a gift hub/.test(await ui.locator("#bars").innerText())));
  check("the recording bar is gone", await until(async () => (await ui.locator(".gp-rec").count()) === 0)); // after its exit animation
  check("the teach button is off again", (await ui.getAttribute("#teach", "aria-pressed")) === "false");

  // The skill on ghost://skills.
  await ui.fill("#address", "ghost://skills");
  await ui.press("#address", "Enter");
  const skillsPage = await pageAt("ghost://skills");
  check("ghost://skills opens", !!skillsPage);
  await skillsPage.locator("details.skill summary").first().click();
  const text = await until(async () => {
    const t = await skillsPage.locator("body").innerText();
    return t.includes("Buy a gift hub") && t.includes("that opens") ? t : null; // (the steps unfold)
  });
  const expected = [
    `Start on "Hub Shop" — ${web}/shop`,
    'Type "usb hub" into "Search products"',
    'Press Enter in "Search products"',
    'Choose "Large" in "Size"',
    'Tick "Gift wrap"',
    `Fill in "Password" with the user's secret`,
    'Click the button "Buy"',
    `→ that opens ${web}/done`,
  ];
  const missing = expected.filter((l) => !text?.includes(l));
  check("the skill lists every step in order", text && !missing.length && expected.every((l, i) => i === 0 || text.indexOf(l) > text.indexOf(expected[i - 1])),
    `missing: ${JSON.stringify(missing)}\n${text}`);
  check("the page also has the site notes editor", /Site notes · SITES\.md/.test(text ?? ""));
  const leaked = filesUnder(userData).filter((f) => !/[\\/](Cache|Code Cache|GPUCache|blob_storage|Service Worker|IndexedDB|Local Storage|Session Storage|Partitions)[\\/]/.test(f))
    .filter((f) => { try { return fs.readFileSync(f).includes(PASSWORD); } catch { return false; } });
  check("the password typed while recording was stored nowhere", !leaked.length, leaked.join("\n"));
  check("skills.json has the skill, marked as taught by showing", filesUnder(userData).some((f) => f.endsWith("skills.json")
    && JSON.parse(fs.readFileSync(f, "utf8")).some((s) => s.name === "Buy a gift hub" && s.source === "shown")));

  // Discard: recording again and throwing it away saves nothing.
  await ui.click("#teach");
  check("a second recording starts", await until(async () => ui.locator(".gp-rec").isVisible()));
  await ui.click(".gp-rec .gp-btn-ghost");
  check("Discard ends it", await until(async () => (await ui.locator(".gp-rec").count()) === 0));

  // Saving with nothing done says so instead of making an empty skill.
  await ui.click("#teach");
  await until(async () => ui.locator(".gp-rec").isVisible());
  await ui.click(".gp-rec .gp-btn-primary");
  check("saving an empty recording explains why nothing was saved", await until(async () => /Nothing was recorded/.test(await ui.locator("#bars").innerText())));

  if (withAgent) {
    // Sends a request in the sidebar and plays the user until it's done: answers questions with
    // AGENT_PASSWORD and approves approvals. Returns the reply and what was asked.
    const runInSidebar = async (prompt, ms = 300000) => {
      const before = await ui.locator(".gp-msg-agent").count();
      await ui.fill("#prompt", prompt);
      await ui.press("#prompt", "Enter");
      const started = await until(async () => ui.evaluate(() => document.body.classList.contains("is-running")), 30000);
      const asked = [], approved = [];
      const end = Date.now() + ms;
      while (started && Date.now() < end) {
        const ask = ui.locator(".gp-ask:not([data-resolved]) form.gp-ask-row").first();
        if (await ask.count()) {
          asked.push(await ui.locator(".gp-ask:not([data-resolved]) .gp-ask-q").first().textContent());
          await ask.locator("input").fill(AGENT_PASSWORD);
          await ask.locator("button").click();
        }
        const approve = ui.locator(".gp-approve:not([data-resolved]) .gp-btn-primary").first();
        if (await approve.count()) {
          approved.push(await ui.locator(".gp-approve:not([data-resolved])").first().innerText());
          await approve.click();
        }
        if (!(await ui.evaluate(() => document.body.classList.contains("is-running")))) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      const reply = (await ui.locator(".gp-msg-agent").allTextContents()).slice(before).join("\n");
      const errors = (await ui.locator(".gp-note-err").allTextContents()).join("\n");
      return { started, reply, errors, asked, approved };
    };
    // The tools a task used, from the saved chat (the sidebar shows friendly step names).
    const toolsUsed = () => filesUnder(userData).filter((f) => /[\\/]chats[\\/][^\\/]+\.json$/.test(f))
      .flatMap((f) => [...fs.readFileSync(f, "utf8").matchAll(/"name":\s*"(\w+)"/g)].map((m) => m[1]));

    // 1. Ask across tabs: two shops open, one question.
    for (const p of ["/hub-a", "/hub-b"]) {
      await ui.click("#prompt");
      await ui.keyboard.press("Control+t");
      await ui.fill("#address", `${web}${p}`);
      await ui.press("#address", "Enter");
      await pageAt(`${web}${p}`);
    }
    const t0 = Date.now();
    const q1 = await runInSidebar("Using all my open tabs, which USB-C hub is cheapest, and what does it cost? One sentence.");
    console.log(`   (${Math.round((Date.now() - t0) / 1000)}s) Ghost-Prime: ${q1.reply.trim().replace(/\n+/g, " ")}`);
    check("agent: the question across tabs gets an answer", q1.started && q1.reply.length > 0, q1.errors || "no reply");
    check("agent: …the right one (UGREEN, $19.99)", /UGREEN/i.test(q1.reply) && /19\.99/.test(q1.reply), q1.reply);
    check("agent: …read with read_tabs", toolsUsed().includes("read_tabs"), toolsUsed().join(", "));

    // 2. Replay the recorded skill, asking for something different from what was recorded.
    const t1 = Date.now();
    const q2 = await runInSidebar('Run my skill "Buy a gift hub", but search for "hdmi cable" this time.');
    console.log(`   (${Math.round((Date.now() - t1) / 1000)}s) Ghost-Prime: ${q2.reply.trim().replace(/\n+/g, " ")}`);
    if (q2.asked.length) console.log(`   asked: ${q2.asked.join(" | ")}`);
    if (q2.approved.length) console.log(`   approved: ${q2.approved.map((a) => a.replace(/\s+/g, " ")).join(" | ")}`);
    check("agent: the skill run finishes", q2.started && q2.reply.length > 0, q2.errors || "no reply");
    check("agent: …looked the skill up with get_skill", toolsUsed().includes("get_skill"), toolsUsed().join(", "));
    const order = orders.at(-1) ?? {};
    check("agent: …did every step, with the new search", order.q === "hdmi cable" && order.size === "Large" && order.gift === "true" && order.pw === "filled", JSON.stringify(orders));
    check("agent: …asked for the password rather than inventing one", q2.asked.some((a) => /password/i.test(a)), q2.asked.join(" | ") || "asked nothing");
    check("agent: …and for approval before buying", q2.approved.some((a) => /buy/i.test(a)), q2.approved.join(" | ") || "no approval");
  }
} catch (err) {
  failures++;
  console.log(`FAIL ${err.message}`);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL uncaught errors in app log:\n   ${uncaught.join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll teach-by-showing checks passed");
process.exit(failures ? 1 : 0);
