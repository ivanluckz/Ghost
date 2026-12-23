// End-to-end test of the agent's screenshot tool in the real app with a scripted AI, on a scaled screen: a zoomed page has to be in the
// picture as a whole, each place where the mouse finds it, and a page that is far too long must not take the browser down with it.
//   node test/e2e-agent-picture.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-picture-"));
const userData = path.join(dir, "profile");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false, planMode: "never", agentMode: "full", showMeMuted: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };

// A button in the corner of the window, and the end of the page in green.
const PAGE = (high) => `<!doctype html><title>Shop ${high}</title><body style="margin:0;background:#fff">
<button id="pay" style="position:fixed;right:30px;bottom:20px;width:120px;height:40px;background:#f00;border:0"></button>
<div style="height:${high - 60}px"></div><div style="height:60px;background:#0f0">The end</div></body>`;
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const textOf = (m) => (typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? ""));
let got = null; // { text, url } of the last picture
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/page") { res.writeHead(200, { "content-type": "text/html" }); return res.end(PAGE(Number(u.searchParams.get("high")))); }
  if (u.pathname === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  const b = JSON.parse(body || "{}");
  if (!b.tools) return reply(res, { content: "ok" });
  const at = b.messages.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const after = b.messages.slice(at + 1), tools = after.filter((m) => m.role === "tool");
  if (!tools.length) return reply(res, { content: "", tool_calls: [{ id: `c_${Date.now()}`, type: "function", function: { name: "screenshot", arguments: JSON.stringify({ fullPage: /all of it/.test(textOf(b.messages[at])) }) } }] });
  got = { text: textOf(tools.at(-1)), url: after.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).findLast((p) => p.type === "image_url")?.image_url.url };
  return reply(res, { content: "DONE" });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["--force-device-scale-factor=1.25", "."], {
  env: { ...env, GP_USER_DATA: userData, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_LOCK_HELLO: "0", GP_CUSTOM_BASE: `${web}/v1`, DISCORD_BOT_TOKEN: "" },
});
const log = [];
app.stderr.on("data", (d) => log.push(String(d)));
let browser = null;
try {
  const portFile = path.join(userData, "DevToolsActivePort");
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const ui = await until(async () => pages().find((p) => p.url().endsWith("ui/index.html")));
  check("app starts", !!ui, log.join("").slice(-500));
  await until(async () => (await ui.locator("#prompt").count()) > 0);
  await sleep(1200);
  const open = async (high) => {
    const url = `${web}/page?high=${high}`;
    await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), url);
    const page = await until(async () => pages().find((p) => p.url() === url));
    await page.waitForLoadState();
    return page;
  };
  const picture = async (words) => {
    got = null;
    await ui.fill("#prompt", words);
    await ui.press("#prompt", "Enter");
    await until(async () => got, 60000);
    return got ?? { text: "nothing came", url: "" };
  };
  // [width, height, and the colours at these places] of a picture, read by the page itself.
  const read = (page, url, places) => page.evaluate(async ([url, places]) => {
    const i = new Image(); i.src = url; await i.decode();
    const c = new OffscreenCanvas(i.width, i.height).getContext("2d"); c.drawImage(i, 0, 0);
    return { w: i.width, h: i.height, at: places.map(([x, y]) => [...c.getImageData(x < 0 ? i.width + x : x, y < 0 ? i.height + y : y, 1, 1).data.slice(0, 3)].join()) };
  }, [url, places]).catch((e) => ({ w: 0, h: 0, at: [], error: e.message }));
  const near = (a, b) => Math.abs(a - b) <= 1;

  let page = await open(3000);
  for (const [name, presses] of [["as it is", 0], ["zoomed in", 3], ["zoomed out", -5]]) {
    for (let i = 0; i < Math.abs(presses); i++) await ui.keyboard.press(presses > 0 ? "Control+=" : "Control+-");
    await sleep(500);
    const seen = await page.evaluate(() => { const r = document.getElementById("pay").getBoundingClientRect(); return { w: innerWidth, h: innerHeight, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), long: document.documentElement.scrollHeight, zoom: devicePixelRatio / 1.25 }; });
    const p = await read(page, (await picture("Look at the page")).url, [[seen.x, seen.y]]);
    check(`a page ${name} (${Math.round(seen.zoom * 100)} %): the picture has the size of the page's window`, near(p.w, seen.w) && near(p.h, seen.h), JSON.stringify({ seen, p }));
    check("...and the button in the corner is in it, where the mouse finds it", p.at[0] === "255,0,0", JSON.stringify({ seen, p }));
    const all = await picture("Look at all of it");
    const w = await read(page, all.url, [[5, -5]]);
    check("...a picture of the whole page reaches to its end", Math.abs(w.h - seen.long) <= 3 && w.at[0] === "0,255,0" && !/too much for one picture/.test(all.text), JSON.stringify({ seen, w, text: all.text.slice(0, 300) }));
  }
  page = await open(20000);
  const long = await picture("Look at all of it");
  const p = await read(page, long.url, [[5, 5]]);
  check("a page that is far too long: the picture ends at 8,000 pixels", near(p.h, 8000) && p.w > 300, JSON.stringify(p));
  check("...and the AI is told", /The page is (19999|2000[01]) pixels long, too much for one picture: this is the first 8000\./.test(long.text), long.text.slice(0, 400));
  check("the browser is still there", app.exitCode === null && (await page.title()) === "Shop 20000");
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
