// The `ghost` command (cli/) and this browser's side of it (electron/cli-server.js), the real two over their socket: an
// address that's a host and a port opens, and an ask the browser refuses says why and ends. No Electron, no AI.
//   node test/cli-link.js
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CliServer } from "../electron/cli-server.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(typeof extra === "string" ? extra : JSON.stringify(extra)).slice(0, 500)}`); }
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-cl-"));
process.env.GP_CLI_SOCK_DIR = dir;
const opened = [];
let busy = false;
const server = new CliServer({ userData: path.join(dir, "data"), appData: dir, host: { version: "1", run: () => false, running: () => busy, stop: () => {}, answer: () => {}, tabs: () => 1, browse: (u) => { opened.push(u); return "t1"; } } });
await server.start();
const ghost = (...args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.resolve("../cli/bin/ghost"), ...args, "--browser"], { env: { ...process.env, XDG_CONFIG_HOME: dir, APPDATA: dir, XDG_RUNTIME_DIR: dir, HOME: dir, GHOST_SOCK: "", GHOST_TOKEN_FILE: "" }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  const t = setTimeout(() => p.kill(), 15000);
  p.on("close", (code) => { clearTimeout(t); resolve({ code, out }); }); // code null: it was still waiting
});

for (const [typed, want] of [["localhost:5173", "http://localhost:5173"], ["127.0.0.1:8080/a?b=1", "http://127.0.0.1:8080/a?b=1"], ["example.com:8443", "https://example.com:8443"], ["example.com", "https://example.com"], ["ghost://history", "ghost://history"]]) {
  opened.length = 0;
  const { code, out } = await ghost("browse", typed);
  check(`ghost browse ${typed} opens ${want}`, code === 0 && opened.join() === want, `${opened.join()} ${out}`);
}
let r = await ghost("ask", "hello");
check("ghost ask says why the browser can't start it, and ends", r.code === 1 && /set up an AI in the browser first/.test(r.out), r);
busy = true;
r = await ghost("ask", "hello");
check("…also when it's busy with something else", r.code === 1 && /already working on something/.test(r.out), r);

await server.stop();
fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed` : "\nAll CLI link checks passed");
process.exit(failures ? 1 : 0);
