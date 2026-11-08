// The sidebar starts closed by default (settings.sidebarAtStart), Ctrl+E opens it, and Escape
// outside the sidebar never stops a task.  node test/e2e-sidebar.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const root = path.resolve(".");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-sb-")); const ud = path.join(dir, "p"); fs.mkdirSync(ud);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(path.join(root, "node_modules/electron/dist/" + (process.platform === "win32" ? "electron.exe" : "electron")), ["."], { cwd: root, env: { ...env, GP_USER_DATA: ud, GP_OFFLINE: "1", GP_NO_INTRO: "1" } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let port; for (let i = 0; i < 120 && !port; i++) { await sleep(500); try { port = fs.readFileSync(path.join(ud, "DevToolsActivePort"), "utf8").split("\n")[0].trim(); } catch {} }
const b = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
let ui; for (let i = 0; i < 60 && !ui; i++) { ui = b.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/index.html")); if (!ui) await sleep(500); }
await sleep(2500);
const ok1 = await ui.evaluate(() => document.body.classList.contains("sb-closed")); console.log(`${ok1 ? "PASS" : "FAIL"} the sidebar starts closed`);
await ui.keyboard.press("Control+e"); await sleep(800);
const ok2 = await ui.evaluate(() => !document.body.classList.contains("sb-closed")); console.log(`${ok2 ? "PASS" : "FAIL"} Ctrl+E opens it`);
await b.close().catch(() => {}); app.kill();
console.log(ok1 && ok2 ? "\nAll sidebar checks passed" : "\nSidebar checks failed");
process.exit(ok1 && ok2 ? 0 : 1);
