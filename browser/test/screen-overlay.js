// Whole-screen "Show me" (electron/screen-overlay.js) and the 3D model library (electron/model-library.js),
// in a minimal Electron harness (test/fixtures/screen-overlay-main.mjs) with a fake model server.
// It draws on the real screen for a few seconds and saves screenshots to a temp folder.
//   node test/screen-overlay.js
import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const out = fs.mkdtempSync(path.join(os.tmpdir(), "gp-screen-overlay-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_|^ELECTRON_RUN_AS_NODE$/.test(k)));
const bin = process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron.exe");
const child = spawn(bin, [path.resolve("test/fixtures/screen-overlay-main.mjs")], { env: { ...env, GP_TEST_OUT: out } });
let done = null;
const log = [];
const onLine = (line) => {
  if (/^(PASS|FAIL|SHOT|OUT|DONE)\b/.test(line)) console.log(line);
  else log.push(line);
  const m = /^DONE (\d+)/.exec(line);
  if (m) done = Number(m[1]);
};
let buf = "";
child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { onLine(buf.slice(0, i).trimEnd()); buf = buf.slice(i + 1); } });
child.stderr.on("data", (d) => log.push(String(d)));
const timer = setTimeout(() => { console.log("FAIL timed out"); child.kill(); }, 150_000);
child.on("exit", (code) => {
  clearTimeout(timer);
  if (done == null) console.log(`FAIL the harness exited (${code}) before finishing\n${log.join("\n").slice(-2000)}`);
  process.exit(done === 0 && code === 0 ? 0 : 1);
});
