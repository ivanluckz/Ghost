// The sidebar chat is the browser's own by default, and the Ghost-Prime PC app is only an
// option: checks the defaults (link off, own chat, an old "on" that was never chosen goes
// back to off) and the "Ghost-Prime PC app" chat mode against a fake PC-app bridge.
// Run under X (e.g. xvfb-run -a node test/appchat.js); no model calls.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright";

const B = path.resolve(".");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, ok, x = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${n}${x && !ok ? ` — ${String(x).slice(0, 220)}` : ""}`); };

// A fake PC-app bridge (token "t"): /chat is its mirrored conversation, /task takes a request.
const tasks = [];
let messages = [{ role: "user", content: "Open my school portal" }, { role: "assistant", content: "Done, it is open in Chrome." }];
let seq = 1;
let polls = 0;
const bridge = http.createServer((q, r) => {
  const u = new URL(q.url, "http://x");
  r.setHeader("Content-Type", "application/json");
  if (u.searchParams.get("token") !== "t") { r.statusCode = 403; return r.end("{}"); }
  if (u.pathname === "/chat") return r.end(JSON.stringify({ seq, messages, mirroring: true }));
  if (u.pathname === "/poll") { polls++; return setTimeout(() => r.end("{}"), 300); }
  if (u.pathname === "/task") {
    let b = "";
    q.on("data", (d) => (b += d));
    q.on("end", () => {
      const p = JSON.parse(b).prompt;
      tasks.push(p);
      messages = [...messages, { role: "user", content: p }, { role: "assistant", content: `On it: ${p}` }];
      seq++;
      r.end('{"ok":true}');
    });
    return;
  }
  r.statusCode = 404;
  r.end("{}");
}).listen(0, "127.0.0.1");
await new Promise((r) => bridge.once("listening", r));
const env = { GP_LINK_HOST: "127.0.0.1", GP_LINK_PORT: String(bridge.address().port), GP_LINK_TOKEN: "t" };

async function run(settings, extraEnv, fn) {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), "gp-appchat-"));
  fs.writeFileSync(path.join(ud, "settings.json"), JSON.stringify({ startupAnimation: false, restoreTabs: false, sidebarAtStart: "open", ...settings }));
  const app = await _electron.launch({ executablePath: process.env.GP_ELECTRON || path.join(B, "node_modules/electron/dist/electron"),
    args: ["--ozone-platform=x11", B], cwd: B, timeout: 60000,
    env: { ...process.env, GP_USER_DATA: ud, GP_DOWNLOADS: ud, WAYLAND_DISPLAY: "", XDG_SESSION_TYPE: "x11", GP_NO_INTRO: "1", ...extraEnv } });
  try {
    await app.firstWindow({ timeout: 120000 });
    let ui;
    for (let i = 0; i < 300 && !ui; i++) { ui = app.context().pages().find((p) => p.url().includes("ui/index.html")); if (!ui) await sleep(200); }
    // The first tab appears once the window has loaded (fonts can be slow).
    for (let i = 0; i < 300; i++) { if (app.context().pages().some((p) => p.url().includes("newtab.html"))) break; await sleep(200); }
    await sleep(1500);
    await fn(ui);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(ud, { recursive: true, force: true });
  }
}

try {
  polls = 0;
  await run({}, env, async (ui) => {
    check("fresh profile: the sidebar is the browser's own chat", !(await ui.evaluate(() => document.body.classList.contains("is-appchat"))) && await ui.isVisible("#log"));
    await sleep(1500);
    check("fresh profile: the PC app can't drive the browser (link off)", polls === 0, `polls=${polls}`);
  });
  polls = 0;
  await run({ appLink: true }, env, async () => {
    await sleep(2500);
    check("an old default \"on\" the user never chose goes back to off", polls === 0, `polls=${polls}`);
  });
  polls = 0;
  await run({ appLink: true, appLinkChosen: true }, env, async () => {
    await sleep(3000);
    check("a link the user turned on stays on", polls > 0, `polls=${polls}`);
  });
  await run({ chatSource: "app" }, env, async (ui) => {
    await ui.waitForSelector("#appchat .gp-msg-agent", { timeout: 15000 }).catch(() => {});
    check("PC app mode: shows the PC app's conversation", (await ui.textContent("#appchat")).includes("Done, it is open in Chrome.") && await ui.isHidden("#log"));
    check("PC app mode: status says connected", /PC app · connected/.test(await ui.textContent("#sb-status")), await ui.textContent("#sb-status"));
    await ui.fill("#prompt", "Play lo-fi music");
    await ui.press("#prompt", "Enter");
    await sleep(2500);
    check("PC app mode: what you send goes to the PC app", tasks.includes("Play lo-fi music"), JSON.stringify(tasks));
    check("PC app mode: the app's reply shows up", (await ui.textContent("#appchat")).includes("On it: Play lo-fi music"));
    check("PC app mode: the browser's own agent isn't used (no sign-in card)", (await ui.locator("#log .gp-setup, #log [class*=setup]").count()) === 0);
  });
  await run({ chatSource: "app" }, { ...env, GP_LINK_PORT: "1" }, async (ui) => {
    await sleep(2500);
    check("PC app mode with the app closed: says it's waiting", /not connected/.test(await ui.textContent("#sb-status")) && /Waiting for the Ghost-Prime PC app/.test(await ui.textContent("#appchat")));
  });
} catch (e) {
  check("no exception", false, e.stack);
} finally {
  bridge.close();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
