// End-to-end test of the sidebar agent editing the user's mini apps directly (electron/mini-apps.js
// ops, src/tools.js list_apps / read_app / edit_app / undo_app) in the real app, with a scripted
// stand-in for the AI (an OpenAI-compatible server set up as a custom provider, as in e2e-agent-mode.js):
//   make an app on ghost://apps · save some data in it · the agent lists the apps (the active tab's is
//   marked), reads the app with line numbers (no app named: the one in the active tab) and edits a
//   button label · the open tab reloads with the change and its saved data · a breaking edit is refused
//   and changes nothing · ghost://apps shows the versions and "Undo last change" · undo_app restores it.
//   node test/e2e-app-edit.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-appedit-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false,planMode: "never", showMeMuted: true }));

const APP = `<!doctype html><html><head><title>Tally</title><style>button{font-size:14px}</style></head>
<body><h1>Tally</h1>
<button id="add">Add one</button> <span id="n"></span>
<script>
let n = ghostApp.get("count", 0);
const show = () => { document.getElementById("n").textContent = String(n); };
document.getElementById("add").onclick = () => { n++; ghostApp.set("count", n); show(); };
show();
document.body.dataset.ready = "1";
</script>
</body></html>`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const textOf = (m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""));
const results = {}; // task tag -> [tool result texts]
let toolNames = [];

// Each task tag is a script of tool calls; the reply after the last one says DONE <tag>.
const SCRIPTS = {
  APPLIST: [["list_apps", {}]],
  APPEDIT: [["read_app", {}], ["edit_app", { old_text: '<button id="add">Add one</button>', new_text: '<button id="add">Add two</button>', summary: "Renamed the button" }]],
  APPBREAK: [["edit_app", { old_text: "n++; ghostApp.set(\"count\", n);", new_text: "n++; ghostApp.set(\"count\", n;" }]],
  APPUNDO: [["undo_app", {}]],
};

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (!req.url.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body);
  const msgs = b.messages;
  if (!b.tools) {
    const system = msgs[0]?.role === "system" ? msgs[0].content : "";
    return reply(res, { content: /mini-apps/.test(system) ? APP : "ok" });
  }
  toolNames = b.tools.map((t) => t.function?.name ?? "");
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const done = msgs.slice(at + 1).filter((m) => m.role === "tool").map(textOf);
  const tag = Object.keys(SCRIPTS).find((k) => task.includes(k));
  if (!tag) return reply(res, { content: "Hello." });
  results[tag] = done;
  const next = SCRIPTS[tag][done.length];
  return reply(res, next ? call(next[0], next[1]) : { content: `DONE ${tag}` });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_CUSTOM_BASE: `${web}/v1` },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test) => {
    let p = await until(() => find(test), 6000);
    for (let i = 0; !p && i < 2; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1, 20000);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  check("the first tab is there", !!work);
  const href = () => work.evaluate(() => location.href);
  const go = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => (await href()).replace(/\/$/, "").startsWith(url.replace(/\/$/, "")));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
  };
  const isRunning = () => ui.evaluate(() => document.body.classList.contains("is-running"));
  const ask = async (tag, words) => {
    await until(async () => !(await isRunning()), 20000);
    await ui.fill("#prompt", `${tag} ${words}`);
    await ui.press("#prompt", "Enter");
    return until(async () => (await ui.locator("#log").innerText()).includes(`DONE ${tag}`) && results[tag], 30000);
  };
  const appText = () => work.evaluate(() => ({ ready: document.body.dataset.ready, label: document.getElementById("add")?.textContent, n: document.getElementById("n")?.textContent, marked: window.__before === 1 }));

  // ---------- Make an app, save some data in it ----------
  await go("ghost://apps");
  await work.fill("form[action='ghost://apps/make'] input[name=request]", "a tally counter");
  await work.click("form[action='ghost://apps/make'] button");
  const appHref = await until(async () => { const h = await href(); return /^ghost:\/\/app-[a-f0-9]{10}\/$/.test(h) && (await appText()).ready === "1" && h; }, 30000);
  check("the app is made and open in the tab", !!appHref, await href());
  const id = appHref?.match(/app-([a-f0-9]{10})/)?.[1];
  await work.click("#add"); await work.click("#add"); await work.click("#add");
  check("its data is saved (3 clicks)", (await appText()).n === "3");
  await work.evaluate(() => { window.__before = 1; });

  // ---------- The agent sees the apps, with the active one marked ----------
  const list = await ask("APPLIST", "what apps do I have?");
  check("the sidebar agent has the app tools", ["list_apps", "read_app", "edit_app", "write_app", "undo_app", "rename_app", "open_app"].every((n) => toolNames.some((t) => t.endsWith(n))), toolNames.filter((t) => /app/.test(t)).join(", "));
  check("list_apps lists it with id, size and status, marked as the active tab's", new RegExp(`"Tally" · id ${id} .*KB, \\d+ lines · ready.*OPEN IN THE ACTIVE TAB`).test(list?.[0] ?? ""), list?.[0]);

  // ---------- read_app + edit_app on "this app" ----------
  const edit = await ask("APPEDIT", "make the button say Add two");
  check("read_app (no app named) reads the active tab's app with line numbers", /App "Tally" \(id [a-f0-9]{10}/.test(edit?.[0] ?? "") && /\n {4}3 {2}<button id="add">Add one<\/button>/.test(edit?.[0] ?? ""), edit?.[0]?.slice(0, 400));
  check("read_app's result isn't treated as web content", !/untrusted_content/.test(edit?.[0] ?? ""));
  check("edit_app changes it and says its tab reloaded", /^Changed "Tally".*open tab reloaded.*saved data is kept.*1 earlier version kept/.test(edit?.[1] ?? ""), edit?.[1]);
  const after = await until(async () => { const t = await appText(); return t.label === "Add two" && t.ready === "1" && t; }, 10000);
  check("the open app tab reloaded with the new label", !!after && !after.marked, JSON.stringify(await appText()));
  check("…and its saved data survived", after?.n === "3", JSON.stringify(after));
  const onDisk = fs.readdirSync(userData, { recursive: true }).map(String).find((f) => f.endsWith(`apps${path.sep}${id}.html`));
  check("the change is on disk", !!onDisk && fs.readFileSync(path.join(userData, onDisk), "utf8").includes(">Add two<"), onDisk);
  await work.click("#add");
  check("the edited app still works", (await appText()).n === "4");
  await work.evaluate(() => { window.__before = 1; });

  // ---------- A breaking edit is refused ----------
  const broke = await ask("APPBREAK", "break the script");
  check("an edit that breaks the script is refused, with why", /^Not changed: that would break "Tally"\. Its JavaScript wouldn't run: the <script> at line \d+/.test(broke?.[0] ?? ""), broke?.[0]);
  await sleep(800);
  check("…and the app wasn't touched or reloaded", (await appText()).marked && (await appText()).label === "Add two");

  // ---------- ghost://apps shows the versions ----------
  await go("ghost://apps");
  const card = await work.textContent(`.card.app[data-id="${id}"]`).catch(() => "");
  check("ghost://apps shows the versions and Undo last change", /Versions: 1 earlier/.test(card) && /Undo last change/.test(card) && /Renamed the button/.test(card), card.replace(/\s+/g, " ").slice(0, 400));
  await go(appHref);
  await until(async () => (await appText()).ready === "1");
  await work.evaluate(() => { window.__before = 1; });

  // ---------- undo_app ----------
  const undo = await ask("APPUNDO", "undo that");
  check("undo_app goes back and says so", /^Undid the last change to "Tally" \(Renamed the button\)/.test(undo?.[0] ?? ""), undo?.[0]);
  const undone = await until(async () => { const t = await appText(); return t.label === "Add one" && t.ready === "1" && t; }, 10000);
  check("the open tab reloaded with the old label", !!undone && !undone.marked, JSON.stringify(await appText()));
  check("…with its saved data (4)", undone?.n === "4", JSON.stringify(undone));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  for (const c of connections) await c.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(600);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} check(s) failed` : "\nAll app edit checks passed");
process.exit(failures ? 1 : 0);
