#!/usr/bin/env node
// Runs the browser's unit tests that need no display, no network and no model (the e2e:* ones launch
// the real app and are run by hand). Used by CI and by `npm run check` at the repo root.
//   node scripts/test-unit.mjs            run them all (a failing suite does not stop the rest)
//   node scripts/test-unit.mjs triggers   only the ones whose name contains "triggers"
// Not in the list because they need something this machine may lack: test:ghost-render,
// test:screen-overlay, test:tts and test:stt (models, GPU or a display).
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SUITES = ["epipe-guard", "mcp-server", "mcp-proxy", "appchat", "providers", "local-models", "extensions", "injection", "permissions", "agent-mode", "mini-apps-edit", "ghost-manual", "profile-chats", "chromebook-keys", "visual-claude", "typing-speed", "gradient", "now-playing", "showme-history", "jobs-chat", "library", "triggers", "project", "render-eval", "three-vendor", "knowledge", "tutor", "connectors", "market", "lock", "tricks", "together", "typing-interrupt", "connectors-oauth", "userscripts", "own-pages"];
const only = process.argv[2] || "";
if (!SUITES.some((n) => n.includes(only))) { console.log(`no suite matches "${only}"`); process.exit(1); }
const failures = [];
for (const name of SUITES.filter((n) => n.includes(only))) {
  const r = spawnSync("npm", ["run", "-s", `test:${name}`], { cwd: root, encoding: "utf8", timeout: 120000, shell: process.platform === "win32" }); // npm is npm.cmd on Windows
  if (r.error) console.log(`   (could not start: ${r.error.message})`);
  const ok = r.status === 0;
  console.log(`${ok ? "ok  " : "FAIL"} test:${name}`);
  if (!ok) { failures.push(name); console.log((r.stdout || "").split("\n").slice(-12).join("\n"), r.stderr || ""); } // keep going: one run shows every failing suite
}
console.log(failures.length ? `failed: ${failures.join(", ")}` : "all browser unit tests passed");
process.exit(failures.length ? 1 : 0);
