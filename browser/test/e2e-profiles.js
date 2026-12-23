// End-to-end test of profiles in the real app, without model calls: adding a profile opens it
// in its own window and process, its cookies are its own, its window says which profile it is,
// and Ghost-Prime's account stays shared.
//   node test/e2e-profiles.js [--shots dir]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import zlib from "node:zlib";

const shotsIdx = process.argv.indexOf("--shots");
const shots = shotsIdx > 0 ? path.resolve(process.argv[shotsIdx + 1]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-profiles-"));
const base = path.join(dir, "data");

// A wide picture for "Upload picture" (GP_TEST_PICTURE stands in for the file chooser): red | blue | green
// bands, so the centred square crop has blue in the middle.
function png(w, h, px) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; [raw[o], raw[o + 1], raw[o + 2]] = px(x, y); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const pictureFile = path.join(dir, "me.png");
fs.writeFileSync(pictureFile, png(240, 120, (x) => (x < 80 ? [220, 30, 40] : x < 160 ? [40, 90, 230] : [30, 180, 80])));

// A page that shows the cookie it was sent, and sets one when asked.
const server = http.createServer((req, res) => {
  const headers = { "content-type": "text/html" };
  if (req.url.startsWith("/set")) headers["set-cookie"] = "who=personal; Max-Age=3600; Path=/";
  res.writeHead(200, headers);
  res.end(`<!doctype html><title>Cookie</title><pre id="c">${req.headers.cookie ?? "none"}</pre>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...process.env, GP_USER_DATA: base, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_PICTURE: pictureFile, DISCORD_BOT_TOKEN: "" },
});
const appLog = [];
app.stderr.on("data", (d) => appLog.push(d.toString()));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 800)}`); }
};
const until = async (fn, ms = 25000, step = 200) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return null;
};
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }).catch(() => {}); };
async function attach(userData) {
  const portFile = path.join(userData, "DevToolsActivePort");
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  if (!port) return {};
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const allPages = () => browser.contexts().flatMap((c) => c.pages());
  const ui = await until(async () => allPages().find((p) => p.url().endsWith("ui/index.html")));
  return { browser, allPages, ui };
}
async function go(ui, allPages, url) {
  await ui.fill("#address", url);
  await ui.press("#address", "Enter");
  return until(async () => allPages().find((p) => !p.isClosed() && p.url().startsWith(url)));
}

const opened = [];
try {
  const a = await attach(base);
  check("the first profile starts in the base folder", !!a.ui, appLog.join("").slice(-500));
  opened.push(a);
  check("its chip shows the default profile, Personal", await until(async () => (await a.ui.locator("#profile-initial").textContent()) === "P"));
  await until(async () => (await a.ui.locator(".gp-tab").count()) >= 1);
  const set = await go(a.ui, a.allPages, `${web}/set`);
  check("Personal gets a cookie", await until(async () => (await (await go(a.ui, a.allPages, `${web}/read`)).locator("#c").textContent()).includes("who=personal")));

  // Add "School" from ghost://profiles: it opens in its own window.
  const pp = await go(a.ui, a.allPages, "ghost://profiles");
  check("ghost://profiles lists the profiles", await until(async () => (await pp.locator(".pf").count()) === 1));

  // A profile picture instead of the coloured letter: cropped to the middle square, 128 px, everywhere.
  await pp.locator(".pf .pic a", { hasText: "Upload picture" }).click();
  check("Upload picture saves it", await until(async () => (await pp.locator(".pf .av img").count()) === 1 && (await pp.textContent("body")).includes("Picture saved.")));
  const saved = () => JSON.parse(fs.readFileSync(path.join(base, "profiles.json"), "utf8")).profiles.find((p) => p.id === "default");
  const picPath = path.join(base, "profile-pictures", saved()?.image ?? "-");
  const head = fs.existsSync(picPath) ? fs.readFileSync(picPath) : Buffer.alloc(32);
  check("…as a 128 px square PNG in profile-pictures", head.readUInt32BE(16) === 128 && head.readUInt32BE(20) === 128, `${saved()?.image} ${head.readUInt32BE(16)}x${head.readUInt32BE(20)}`);
  const mid = await pp.evaluate(() => { const i = document.querySelector(".pf .av img"); const c = document.createElement("canvas"); c.width = c.height = 128; const g = c.getContext("2d"); g.drawImage(i, 0, 0, 128, 128); return [...g.getImageData(64, 64, 1, 1).data].slice(0, 3); });
  check("…cropped to the middle (blue in the centre)", mid[2] > 180 && mid[0] < 90, JSON.stringify(mid));
  check("the chip shows the picture", await until(async () => a.ui.evaluate(() => { const b = document.querySelector("#profile-btn"); return b.classList.contains("has-image") && b.style.getPropertyValue("--pf-img").startsWith('url("data:image/png;base64,'); })));
  await shot(a.ui, "profile-picture-chip");
  await pp.locator(".pf .pic a", { hasText: "Remove picture" }).click();
  check("Remove picture brings the letter back", await until(async () => (await pp.locator(".pf .av img").count()) === 0 && !(await a.ui.evaluate(() => document.querySelector("#profile-btn").classList.contains("has-image")))));
  check("…and deletes the file", !fs.existsSync(picPath) && !saved()?.image);
  await pp.locator(".add input[name=name]").fill("School");
  await pp.locator(".add label[title=cyan]").click();
  await pp.locator(".add button[type=submit]").click();
  check("adding one lists it", await until(async () => (await pp.locator(".pf").count()) === 2));
  const list = JSON.parse(fs.readFileSync(path.join(base, "profiles.json"), "utf8"));
  const school = list.profiles.find((p) => p.name === "School");
  check("…in profiles.json, in cyan", school?.color === "cyan", JSON.stringify(list));
  const b = await attach(path.join(base, "Profiles", school.id));
  check("…and opens it in its own window, with its own data folder", !!b.ui);
  opened.push(b);
  check("the new window's chip shows School", await until(async () => (await b.ui.locator("#profile-initial").textContent()) === "S" && (await b.ui.locator("#profile-btn").getAttribute("data-color")) === "cyan"));
  await until(async () => (await b.ui.locator(".gp-tab").count()) >= 1);
  const read = await go(b.ui, b.allPages, `${web}/read`);
  check("School doesn't see Personal's cookies", await until(async () => (await read.locator("#c").textContent()) === "none"), await read.locator("#c").textContent().catch(() => ""));
  check("each profile has its own chats (School's are in its own folder, Personal's in the base)", fs.existsSync(path.join(base, "Profiles", school.id, "chats")) && fs.existsSync(path.join(base, "chats")) && !fs.existsSync(path.join(base, "ghost-prime-agent", "chats")));
  check("Ghost-Prime's account is shared (one folder, in the base)", fs.existsSync(path.join(base, "ghost-prime-agent")) && !fs.existsSync(path.join(base, "Profiles", school.id, "ghost-prime-agent")));
  await shot(b.ui, "profile-school");
  // Opening School again from Personal brings up its window rather than a second copy.
  await pp.reload();
  await pp.locator(".pf", { hasText: "School" }).locator("a", { hasText: "Open" }).click();
  await new Promise((r) => setTimeout(r, 4000));
  const { execSync } = await import("node:child_process");
  // Main processes only (Chromium's helpers carry --type=…).
  const copies = execSync("ps -eo args").toString().split("\n").filter((l) => l.includes(`--profile=${school.id}`) && /electron/.test(l.split(" ")[0]) && !l.includes("--type=")).length;
  check("opening an open profile again doesn't start a second copy", copies === 1, copies);
  void set;
} catch (err) {
  failures++;
  console.log(`FAIL ${err.message.split("\n")[0]}`);
} finally {
  // Each window closes its own app.
  for (const o of opened.reverse()) {
    await o.ui?.evaluate(() => window.api.send("win:close")).catch(() => {});
    await o.browser?.close().catch(() => {});
  }
  app.kill();
  await Promise.race([new Promise((r) => app.once("exit", r)), new Promise((r) => setTimeout(r, 5000))]);
  server.close();
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch {}
}
console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
process.exit(failures ? 1 : 0);
