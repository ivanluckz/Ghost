// End-to-end test of the game sidekick (electron/sidekick.js) in the real app, with a scripted
// stand-in for the AI (an OpenAI-compatible server set up as a custom provider) and a local search page:
//   gaming mode on a canvas "game" · Ctrl+Alt+H in the game opens the ask box · the AI gets the
//   frame (an image) and asks for a search · the answer cites the result · the card appears without
//   taking focus from the game · Ctrl+Alt+C saves a non-empty webm to the downloads folder · the
//   replay buffer stays under its memory cap.
//   node test/e2e-sidekick.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-sidekick-"));
const userData = path.join(dir, "profile");
const dl = path.join(dir, "dl");
const portFile = path.join(userData, "DevToolsActivePort");
const CAP_MB = 0.25; // the smallest there is: a slow computer records little, and the cap has to be reached
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false,
  sidekick: { clips: true, clipMaxMB: CAP_MB, clipSeconds: 30 } }));

const seen = []; // what the fake AI was sent
const reply = (res, content) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] })); };
let port = 0;
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    seen.push(b);
    const user = b.messages.at(-1)?.content;
    const text = Array.isArray(user) ? user.map((p) => p.text ?? "").join(" ") : String(user ?? "");
    const sys = String(b.messages[0]?.content ?? "");
    if (/game sidekick/.test(sys) && /<web_results>/.test(text)) return reply(res, JSON.stringify({ answer: "Dodge the slam, then hit the glowing weak spot on its back [1].", sources: [1] }));
    if (/game sidekick/.test(sys)) return reply(res, JSON.stringify({ answer: "Aim for the glow.", search: "Glowstone Quest boss weak spot" }));
    return reply(res, "{}");
  }
  if (req.url.startsWith("/search")) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(`<!doctype html><title>Results</title><div class="result"><a href="http://localhost:${port}/wiki/boss">Glowstone Quest boss guide: the Golem</a><p class="snippet">The Golem's weak spot is the glowing crystal on its back; dodge its slam first.</p></div>
      <div class="result"><a href="http://localhost:${port}/wiki/items">Glowstone Quest items list</a><p class="snippet">All items.</p></div>`);
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  // The "game": a noisy canvas (hard to compress, so the replay buffer fills up quickly).
  res.end(`<!doctype html><title>Glowstone Quest - Play free</title><style>html,body{margin:0;height:100%;background:#000}canvas{width:100%;height:100%;display:block}</style>
    <canvas width=320 height=180 tabindex=0></canvas><script>const cv = document.querySelector("canvas"), c = cv.getContext("2d"); const img = c.createImageData(320, 180);
    (function f() { const d = img.data; for (let i = 0; i < d.length; i += 4) { d[i] = Math.random() * 255; d[i + 1] = Math.random() * 255; d[i + 2] = Math.random() * 255; d[i + 3] = 255; }
      c.putImageData(img, 0, 0); requestAnimationFrame(f); })(); window.keys = []; addEventListener("keydown", (e) => keys.push(e.key));</script>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
port = server.address().port;
const web = `http://127.0.0.1:${port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: dl, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1",
    GP_CUSTOM_BASE: `${web}/v1`, GP_SEARCH_URL: `${web}/search?q=%s`, GP_TEST_SIDEKICK: "1" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 700)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

let browser, cdp;
const conns = [];
// Playwright on Windows sometimes misses pages made after it connected: a fresh connection lists them.
const findPage = (test, ms = 20000) => until(async () => {
  // Asks each page where it is: Playwright's cached url() can lag behind a tab's navigations on Windows.
  // (with a timeout: gaming mode freezes background tabs, and a frozen page never answers)
  for (const b of conns) for (const x of b.contexts().flatMap((c) => c.pages())) {
    if (test(x.url())) return x;
    const href = await Promise.race([x.evaluate(() => location.href).catch(() => ""), sleep(500).then(() => "")]);
    if (test(href)) return x;
  }
  if (conns.length < 6) conns.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`));
  return null;
}, ms);

try {
  cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  conns.push(browser);
  const ui = await findPage((u) => u.endsWith("ui/index.html"), 60000);
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  await ui.locator(".gp-tab").first().click();
  await ui.fill("#address", `${web}/game`);
  await ui.press("#address", "Enter");
  await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)", { hasText: "Glowstone" }).count()) > 0);
  await ui.click("#prompt");
  await ui.keyboard.press("Control+Alt+g");
  check("gaming mode is on", await until(async () => ui.evaluate(() => document.body.classList.contains("gaming"))));

  const game = await findPage((u) => u.startsWith(`${web}/game`));
  check("the game tab is there", !!game);
  await sleep(800); // the page-side hotkeys go in as gaming mode turns on
  await game.bringToFront().catch(() => {});
  await game.click("canvas");
  await game.keyboard.press("Control+Alt+h");
  const ask = await findPage((u) => u.includes("sidekick.html") && u.includes("mode=ask"));
  check("Ctrl+Alt+H in the game opens the ask box", !!ask && !!(await until(async () => ask.evaluate(() => document.activeElement?.id === "q" && !document.getElementById("ask").hidden))));
  check("…naming the game", /Glowstone Quest/.test(await ask.locator("#ask-game").textContent()), await ask.locator("#ask-game").textContent());
  await ask.locator("#q").fill("How do I beat this boss?");
  await ask.locator("#q").press("Enter");

  const card = await findPage((u) => u.includes("sidekick.html") && u.includes("mode=card"));
  check("the answer card appears", !!card && !!(await until(async () => (await card.locator("#card").getAttribute("data-kind")) === "answer", 30000)),
    card ? await card.locator("#card").innerText().catch(() => "") : "no card");
  const cardText = card ? await card.locator("#card").innerText() : "";
  check("…with the researched answer and its source", /weak spot/.test(cardText) && /\[1\] localhost/.test(cardText), cardText);
  const withImage = seen.find((b) => Array.isArray(b.messages.at(-1)?.content) && b.messages.at(-1).content.some((p) => p.type === "image_url"));
  check("the AI was shown the game's frame", !!withImage && /Glowstone Quest/.test(JSON.stringify(withImage.messages)), `${seen.length} AI calls`);
  check("…and then given the web results to cite", seen.some((b) => /<web_results>[\s\S]*weak spot is the glowing crystal/.test(JSON.stringify(b.messages))));
  // (Playwright emulates focus in the pages it drives, so the app reports what really has it.)
  const focus = await until(async () => { const m = appLog.join("").match(/\[sk-test\] answer shown: \{[^\n]*\}/g); return m ? JSON.parse(m.at(-1).replace(/^.*?shown: /, "")) : null; });
  check("the card never takes focus (an unfocusable window)", focus && !focus.cardFocused && !focus.focusable, JSON.stringify(focus));
  check("the keyboard is back in the game", focus?.gameFocused, JSON.stringify(focus));
  await game.keyboard.press("x");
  check("…keys typed now reach the game", await until(async () => game.evaluate(() => window.keys.includes("x"))));

  // The replay buffer: running for the game tab, under its cap.
  const buf = await findPage((u) => u.includes("sidekick-clip.html"));
  check("the replay buffer runs while gaming", !!buf && !!(await until(async () => (await buf.evaluate(() => window.bufferStats()))?.bytes > 0, 20000)));
  const stats = () => buf.evaluate(() => window.bufferStats());
  const st = (await until(async () => { const b = await stats(); return b.drops > 0 && b.bytes > 0 ? b : null; }, 60000)) ?? await stats();
  check(`the buffer stays under its ${CAP_MB} MB cap`, st.peak <= CAP_MB * 1048576 && st.bytes <= CAP_MB * 1048576 && st.drops > 0, JSON.stringify(st));

  await game.click("canvas");
  await game.keyboard.press("Control+Alt+c");
  const clipsDir = path.join(dl, "Ghost-Prime clips");
  const file = await until(async () => { const f = fs.readdirSync(clipsDir).find((x) => x.endsWith(".webm")); return f && fs.statSync(path.join(clipsDir, f)).size > 0 ? path.join(clipsDir, f) : null; }, 20000);
  if (file && process.env.GP_KEEP_CLIP) fs.copyFileSync(file, process.env.GP_KEEP_CLIP);
  const head = file ? fs.readFileSync(file).subarray(0, 4).toString("hex") : "";
  check("Ctrl+Alt+C saves a non-empty webm to Downloads/Ghost-Prime clips", !!file && fs.statSync(file).size > 2000 && head === "1a45dfa3", `${file} ${head}`);
  check("…and says so on the card", await until(async () => /Clip saved/.test(await card.locator("#card").innerText())));
  // The clip plays (decodes) in the app.
  const clips = await (async () => { await ui.click("#new-tab"); await ui.fill("#address", "ghost://clips"); await ui.press("#address", "Enter"); return findPage((u) => u.startsWith("ghost://clips")); })();
  const dur = clips && await until(async () => clips.evaluate(() => new Promise((r) => { const v = document.querySelector("video"); if (!v) return r(0); if (v.readyState >= 1) return r(v.duration); v.onloadedmetadata = () => r(v.duration); setTimeout(() => r(0), 3000); })));
  check("ghost://clips lists the clip and it plays", dur > 0, `duration ${dur} ${clips ? await clips.evaluate(() => { const v = document.querySelector("video"); return v ? `err=${v.error?.code} ${v.error?.message} rs=${v.readyState} src=${v.src}` : document.body.innerText.slice(0, 300); }).catch((e) => e.message) : "no page"}`);
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of conns) await b.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch {}
}
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*|\[sidekick\][^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll sidekick checks passed");
process.exit(failures ? 1 : 0);
