// The sidebar's mic button: click to listen, click again, and what was said lands in the prompt
// (transcribed by the shared speech-to-text through "stt:dictate", here the GP_TEST_STT fake, with
// Chromium's fake microphone playing a WAV). And the one in Show me's question box: it hides while it
// listens, so Alt+S stops and sends.  node test/e2e-mic-button.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-mic-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, agentAuth: "custom", providers: { custom: { model: "fake-model" } }, showMeMuted: true }));
// A stand-in for the AI that Show me asks, and what it was asked.
const asked = [];
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (!req.url.startsWith("/v1/")) { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><title>Page</title><h1>A page</h1>"); }
  res.writeHead(200, { "content-type": "application/json" });
  if (!body) return res.end(JSON.stringify({ data: [{ id: "fake-model" }] }));
  const last = JSON.parse(body).messages.at(-1).content;
  asked.push(Array.isArray(last) ? last.map((p) => p.text ?? "").join("\n") : last);
  res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify({ speech: "Here you go.", mode: "replace", visuals: [] }) } }] }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const micWav = path.resolve("test/fixtures/stt-fox.wav");

const log = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"),
  [".", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${micWav}`], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_TEST_STT: "fake", GP_TEST_STT_TEXT: "make flashcards from this page", GP_NO_PTT: "1", GP_CUSTOM_BASE: `http://127.0.0.1:${server.address().port}/v1` },
});
app.stdout.on("data", (d) => log.push(String(d)));
app.stderr.on("data", (d) => log.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 400)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

let browser, spare = [];
try {
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 60000);
  check("app starts", !!port, log.join("").slice(-400));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 60000 });
  const ui = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/index.html")));
  await until(() => ui.locator("#voice").isVisible());
  await ui.click("#voice");
  check("the mic starts listening", !!(await until(async () => (await ui.getAttribute("#voice", "aria-pressed")) === "true", 8000)));
  await sleep(2500); // some of the WAV plays into the fake microphone
  await ui.click("#voice");
  const text = await until(async () => { const v = await ui.inputValue("#prompt"); return v.includes("flashcards") ? v : null; }, 20000);
  check("what was said lands in the prompt", !!text, await ui.inputValue("#prompt").catch(() => ""));
  check("the 'not available' message is gone", !(await ui.locator(".fx-voice-hint").textContent().catch(() => "")).includes("isn't available in this build"));

  // ---------- Show me's mic button ----------
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const work = pages().find((p) => p.url().includes("newtab.html"));
  await work.goto(`http://127.0.0.1:${server.address().port}/`);
  await work.click("h1");
  await work.keyboard.press("Alt+s");
  let stage = null;
  for (let i = 0; !stage && i < 3; i++) { // a view made after we connected can take a new connection to show up
    stage = await until(async () => pages().find((p) => p.url().endsWith("ui/showme.html")), 5000);
    if (!stage) { spare.push(browser); browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 60000 }); }
  }
  await until(() => stage.locator("#mic").isVisible(), 10000);
  await stage.locator("#mic").click();
  check("Show me's mic button starts listening", !!(await until(() => stage.evaluate(() => /Listening/.test(document.querySelector("#pill-text")?.textContent ?? "") && !document.querySelector("#mic").checkVisibility()), 8000)));
  await sleep(1500);
  await work.keyboard.press("Alt+s");
  check("…and Alt+S sends what was said", !!(await until(async () => asked.some((t) => /The user asks: make flashcards/.test(t)), 15000)), `asked: ${asked.length}; pill: ${await stage.evaluate(() => document.querySelector("#pill-text")?.textContent).catch(() => "")}`);
} catch (err) {
  check("no errors", false, err.stack);
} finally {
  for (const b of [...spare, browser]) await b?.close().catch(() => {});
  app.kill();
  server.close();
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll mic button checks passed");
  process.exit(failures ? 1 : 0);
}
