// End-to-end test of the island's timer, Alt+I and scroll-for-volume in the real app (no model calls).
//   node test/e2e-island.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-island-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
// (The island is in the title bar only with "Now playing: Title-bar island"; by default the player floats over the page.)
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, nowPlaying: "island" }));

// A page that plays a quiet looping tone (a WAV made in the page), so the island has media.
const server = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>Tone</title><audio id="a" loop></audio><script>
    const rate = 8000, n = rate * 4, b = new DataView(new ArrayBuffer(44 + n * 2));
    const w = (o, s) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
    w(0, "RIFF"); b.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
    b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); w(36, "data"); b.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) b.setInt16(44 + i * 2, Math.sin(i / rate * 2 * Math.PI * 440) * 600, true);
    a.src = URL.createObjectURL(new Blob([b], { type: "audio/wav" })); a.play();
  </script>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

let browser, ui;
const pageWhere = (test) => until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => test(p.url())));
const cls = () => ui.evaluate(() => document.getElementById("island").className);

try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);

  // Alt+I opens the expanded island, which offers timers.
  await ui.click("#prompt");
  await ui.keyboard.press("Alt+i");
  const panel = await pageWhere((u) => u.endsWith("ui/island-panel.html"));
  check("Alt+I opens the island panel", !!panel);
  check("the panel offers quick timers", await until(() => panel.locator("#timer-new").isVisible()));

  // Focus 25: the pill counts down with nothing playing.
  await panel.click("#timer-new [data-kind=focus]");
  check("a focus session puts the countdown on the pill", await until(async () => (await cls()).includes("is-timer")));
  const t1 = await ui.textContent("#isl-title");
  check("the pill shows the time left", /^2[45]:\d\d$/.test(t1), t1);
  check("the panel shows the dial", await until(() => panel.locator("#timer-run").isVisible()));
  check("the panel names the session", (await panel.textContent("#t-label")).includes("Focus"));

  // Clicking the dot on the pill pauses it; it then holds still.
  await ui.keyboard.press("Escape").catch(() => {});
  await ui.click("#isl-open");
  check("clicking the pill pauses the timer", await until(async () => (await cls()).includes("timer-paused")));
  const p1 = await ui.textContent("#isl-title");
  await sleep(2200);
  check("a paused timer holds still", (await ui.textContent("#isl-title")) === p1, `${p1} -> ${await ui.textContent("#isl-title")}`);

  // +5 min from the panel, then stop.
  await panel.evaluate(() => window.overlay.send("island:act", { action: "timer-add", arg: 5 }));
  check("+5 min adds time", await until(async () => /^(29|30):\d\d$/.test(await ui.textContent("#isl-title"))), await ui.textContent("#isl-title"));
  await panel.evaluate(() => window.overlay.send("island:act", { action: "timer-stop" }));
  check("stopping clears the pill", await until(async () => !(await cls()).includes("is-timer")));

  // A short timer runs out: the pill pops "is up".
  await panel.evaluate(() => window.overlay.send("island:act", { action: "timer-start", arg: { minutes: 0.05 } }));
  check("a running-out timer pops on the pill", await until(async () => (await cls()).includes("is-done"), 8000));
  check("…saying it's up", (await ui.textContent("#isl-title")).includes("is up"), await ui.textContent("#isl-title"));

  // Media: a timer becomes a chip beside the title; scrolling over the pill changes the volume.
  await ui.fill("#address", `${web}/tone`);
  await ui.press("#address", "Enter");
  const playing = await until(async () => (await cls()).includes("is-playing"), 12000);
  check("a playing tab shows on the island", !!playing, await cls());
  if (playing) {
    await panel.evaluate(() => window.overlay.send("island:act", { action: "timer-start", arg: { minutes: 3 } }));
    check("with media, the timer is a chip", await until(() => ui.locator("#isl-timer").isVisible()));
    check("…and the media keeps the pill", !(await cls()).includes("is-timer"));
    const box = await ui.locator("#island").boundingBox();
    await ui.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 4; i++) { await ui.mouse.wheel(0, 100); await sleep(60); }
    check("scrolling shows the volume", await until(() => ui.locator("#isl-vol").isVisible(), 3000));
    check("…turned down to 80%", (await ui.textContent("#isl-vol-n")) === "80%", await ui.textContent("#isl-vol-n"));
  }
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll island checks passed");
  process.exit(failures ? 1 : 0);
}
