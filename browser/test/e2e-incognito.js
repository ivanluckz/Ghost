// End-to-end test of incognito windows (electron/incognito.js) in the real app:
//   --incognito runs on a throwaway folder in the temp dir (not the profile) · the look is copied, the
//   connections are not (no CLI socket file even when the normal settings turn it on) · the badge and the
//   strip · a visited page leaves no history in the real profile · closing it deletes the whole folder ·
//   a folder left by a crash is cleaned up by the next normal start.
//   node test/e2e-incognito.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-incog-"));
const base = path.join(dir, "profile"), appData = path.join(dir, "appData"), tmp = path.join(dir, "tmp");
for (const d of [base, appData, tmp]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(base, "settings.json"), JSON.stringify({ theme: "day", accent: "crimson", tabLayout: "vertical", cliServer: true, restoreTabs: true }));
// The AI's sign-in and the agent's memory in the real profile: the key files may go in (incognitoAgent), the memory never.
const agentDir = path.join(base, "ghost-prime-agent");
fs.mkdirSync(path.join(agentDir, "claude"), { recursive: true });
fs.writeFileSync(path.join(agentDir, "api-key.bin"), "KEY"); fs.writeFileSync(path.join(agentDir, "claude", ".credentials.json"), "{}");
fs.writeFileSync(path.join(agentDir, "GHOST.md"), "- MEMORY_FACT"); fs.mkdirSync(path.join(agentDir, "claude", "projects")); fs.writeFileSync(path.join(agentDir, "claude", "projects", "chat.jsonl"), "OLD_CHAT");
const baseBefore = fs.readdirSync(base).sort().join(",");

const server = http.createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<title>SECRET_PAGE</title><h1>private</h1>"); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}/secret`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 700)}`); } };
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
// TMPDIR: the incognito folder goes in this test's own temp dir, so the test can find it and check it's gone.
const launch = (args) => spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), [".", ...args], {
  env: { ...env, GP_USER_DATA: base, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_MCP_APPDATA: appData, TMPDIR: tmp, GP_CLI_SOCK_DIR: path.join(dir, "run") }, stdio: "ignore" });
const incogDirs = () => fs.readdirSync(tmp).filter((n) => n.startsWith("ghost-incognito-")).map((n) => path.join(tmp, n));

let app, browser;
try {
  app = launch(["--incognito", `--incognito-url=${web}`]);
  const idir = await until(async () => incogDirs().find((d) => fs.existsSync(path.join(d, "DevToolsActivePort"))), 30000);
  check("an incognito window runs on a throwaway folder in the temp dir", !!idir, fs.readdirSync(tmp).join(","));
  const settings = idir && JSON.parse(fs.readFileSync(path.join(idir, "settings.json"), "utf8"));
  check("…its own look (night, violet), the layout copied over", settings?.theme === "night" && settings?.accent === "violet" && settings?.tabLayout === "vertical", JSON.stringify(settings));
  const ia = path.join(idir, "ghost-prime-agent");
  check("with the agent allowed: the AI's key files go in", fs.existsSync(path.join(ia, "api-key.bin")) && fs.existsSync(path.join(ia, "claude", ".credentials.json")));
  // (The agent in there writes an empty memory of its own when it starts: what counts is that nothing comes from the real one.)
  const told = fs.readdirSync(ia, { recursive: true }).map(String).filter((n) => { try { return /MEMORY_FACT|OLD_CHAT/.test(fs.readFileSync(path.join(ia, n), "utf8")); } catch { return false; } });
  check("…but never the agent's memory or past chats", !told.length && !fs.existsSync(path.join(ia, "claude", "projects")), told.join(", "));
  check("…owner-only", (fs.statSync(path.join(ia, "api-key.bin")).mode & 0o777) === 0o600 && (fs.statSync(idir).mode & 0o777) === 0o700);
  check("…and no connections or restore (CLI off, MCP off, no session restore)", settings?.cliServer === false && settings?.mcpServer === false && settings?.restoreTabs === false, JSON.stringify(settings));
  await sleep(1500);
  check("no CLI connection file is written for it", !fs.existsSync(path.join(appData, "Ghost-Prime Link", "browser-cli.json")));

  const port = fs.readFileSync(path.join(idir, "DevToolsActivePort"), "utf8").split("\n")[0].trim();
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const ui = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/index.html")));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  check("the badge says Incognito", await until(async () => (await ui.textContent("#profile-initial")) === "Incognito" && (await ui.evaluate(() => document.documentElement.classList.contains("is-incognito")))));
  check("…and the window is titled so", (await ui.title()).includes("Incognito"));
  check("it opens on the link it was given (Open link in incognito window)", !!(await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url() === web))));
  await ui.evaluate(() => window.api.send("shortcut", { key: "t", control: true, meta: false, shift: false, alt: false })); // Ctrl+T, as the browser gets it
  const nt = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => /\/ui\/incognito\.html(\?|#|$)/.test(p.url())));
  check("a new tab is the incognito page, saying what's kept", !!nt && /You're incognito/.test(await nt.textContent("h1")) && /Gone when you close it/.test(await nt.textContent("body")));
  await sleep(1500);
  const grepReal = (d) => { for (const n of fs.readdirSync(d, { recursive: true })) { const f = path.join(d, String(n)); try { if (fs.statSync(f).isFile() && fs.readFileSync(f).includes("SECRET_PAGE")) return f; } catch {} } return null; };
  check("the real profile never sees the page", !grepReal(base) && fs.readdirSync(base).sort().join(",") === baseBefore, grepReal(base) ?? fs.readdirSync(base).join(","));

  await browser.close().catch(() => {}); browser = null;
  app.kill("SIGTERM");
  await until(async () => app.exitCode !== null || app.signalCode !== null, 15000);
  check("closing it deletes the whole folder", !!(await until(async () => !fs.existsSync(idir), 10000)), idir);

  // A crash leaves a folder behind (its process is gone): the next normal start removes it.
  const stale = path.join(tmp, "ghost-incognito-stale1");
  fs.mkdirSync(stale); fs.writeFileSync(path.join(stale, "pid"), "999999"); fs.writeFileSync(path.join(stale, "History"), "x");
  app = launch([]);
  check("a crashed incognito window's folder is cleaned up by the next start", !!(await until(async () => !fs.existsSync(stale), 30000)));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  app?.kill();
  server.close();
  await sleep(1000);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll incognito checks passed");
process.exit(failures ? 1 : 0);
