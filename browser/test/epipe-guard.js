// A closed stdout must not crash the main process: with electron/epipe-guard.js, writing to a pipe
// nobody reads any more is ignored; without it, "write EPIPE" is an uncaught exception
// ("JavaScript error occurred in the main process"). Run: node test/epipe-guard.js
import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const guard = new URL("../electron/epipe-guard.js", import.meta.url).href;
function run(withGuard) {
  const code = `${withGuard ? `await import(${JSON.stringify(guard)});` : ""}
    const t = setInterval(() => console.info("x".repeat(2000)), 5);
    setTimeout(() => { clearInterval(t); process.exit(0) }, 1500);`;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    child.stdout.once("data", () => child.stdout.destroy()); // the reader goes away
    child.on("exit", (c) => resolve({ code: c, err }));
  });
}
const bare = await run(false);
assert.ok(bare.code !== 0 && /EPIPE/.test(bare.err), `the bug should reproduce without the guard (code ${bare.code})`);
const guarded = await run(true);
assert.equal(guarded.code, 0, `with the guard the process must exit cleanly: ${guarded.err.slice(0, 200)}`);
assert.ok(!/EPIPE/.test(guarded.err));
console.log("epipe-guard: all checks passed");
