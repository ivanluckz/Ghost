// End-to-end test of meeting notes in the real app (electron/meetings.js), against a fake OpenAI.
//   node test/e2e-meetings.js
// A local page plays a tone on a host treated as a meeting (GP_MEETING_HOSTS). Checks: the island
// offers "Take notes", nothing records or uploads before the click and the consent note, the red
// "Notes on" light shows on the pill and the tab, the call keeps playing, chunks get transcribed,
// and Stop gives a ghost://meetings/<id> page with the summary, decisions and action items; Delete
// removes it all from disk.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-meetings-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
const meetingsDir = path.join(userData, "ghost-prime-agent", "meetings");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false }));

const SAID = "We agreed to ship the beta on Friday. Ana will send the deck to the team.";
const NOTES = { title: "Beta launch sync", summary: "The team planned the beta launch and agreed on a Friday ship date.",
  decisions: ["Ship the beta on Friday"], actions: [{ text: "Send the deck to the team", owner: "Ana", due: "Thursday" }] };
const calls = { transcribe: [], chat: 0 };

// The "meeting": a page playing a looping tone. And the fake OpenAI: transcription and chat.
const server = http.createServer((req, res) => {
  const body = [];
  req.on("data", (d) => body.push(d));
  req.on("end", () => {
    const buf = Buffer.concat(body);
    if (req.url.startsWith("/v1/audio/transcriptions")) {
      calls.transcribe.push({ auth: req.headers.authorization, type: req.headers["content-type"], wav: buf.includes(Buffer.from("RIFF")) && buf.includes(Buffer.from("WAVE")), size: buf.length });
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ text: calls.transcribe.length === 1 ? SAID : "Sounds good." }));
    }
    if (req.url.startsWith("/v1/chat/completions")) {
      calls.chat++;
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify(NOTES) } }] }));
    }
    if (req.url.startsWith("/v1/models")) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "gpt-4o-mini" }] })); }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>Standup call</title><audio id="a" loop></audio><script>
      const rate = 8000, n = rate * 4, b = new DataView(new ArrayBuffer(44 + n * 2));
      const w = (o, s) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
      w(0, "RIFF"); b.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
      b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); w(36, "data"); b.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) b.setInt16(44 + i * 2, Math.sin(i / rate * 2 * Math.PI * 440) * 4000, true);
      a.src = URL.createObjectURL(new Blob([b], { type: "audio/wav" })); a.play();
    </script>`);
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_|^GP_OPENAI_|^GP_GEMINI_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1",
    GP_MEETING_HOSTS: "127.0.0.1", GP_MEETING_CHUNK_S: "3", GP_TEST_GHOST_EVENTS: "1", GP_OPENAI_BASE: `${web}/v1`, GP_OPENAI_KEY: "sk-test-meetings" },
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
const meetingDirs = () => (fs.existsSync(meetingsDir) ? fs.readdirSync(meetingsDir) : []);

let browser, ui;
const pages = () => browser.contexts().flatMap((c) => c.pages());
const pageWhere = (test) => until(async () => pages().find((p) => test(p.url())));
// Playwright's cached url can lag a tab's navigation: ask the page itself.
const tabAt = (test, ms) => until(async () => { for (const p of pages()) { const href = await p.evaluate(() => location.href).catch(() => ""); if (test(href)) return p; } return null; }, ms);

try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);

  // Join the "call": the island says so, and offers notes.
  await ui.fill("#address", `${web}/call`);
  await ui.press("#address", "Enter");
  const popped = await until(async () => /In a call/.test(await ui.textContent("#isl-title")), 20000);
  check("the island notices the call", !!popped, await ui.textContent("#isl-title").catch(() => ""));

  // Nothing records on its own.
  await sleep(4500);
  check("nothing records before the click", meetingDirs().length === 0, meetingDirs().join(","));
  check("…and nothing is uploaded", calls.transcribe.length === 0, calls.transcribe.length);
  check("no Notes on light yet", await ui.locator("#isl-notes").isHidden());

  await ui.click("#prompt").catch(() => {});
  await ui.keyboard.press("Alt+i");
  const panel = await pageWhere((u) => u.endsWith("ui/island-panel.html"));
  check("the island panel opens", !!panel);
  check("the panel offers Take notes", !!(await until(() => panel.locator("#meet-take").isVisible())));
  await panel.click("#meet-take");
  check("the first time, the consent note comes first", !!(await until(() => panel.locator("#meet-explain").isVisible())));
  const explainer = await panel.textContent("#meet-explain");
  check("…saying consent may be needed", /may require their consent/.test(explainer) && /Tell participants/.test(explainer), explainer);
  await sleep(1500);
  check("still nothing recorded while it's showing", meetingDirs().length === 0);

  // Start: the red light on the pill and on the tab.
  await panel.click("#meet-confirm");
  check("Notes on shows on the pill", !!(await until(() => ui.locator("#isl-notes").isVisible(), 10000)), appLog.join("").slice(-800));
  check("…and on the tab", !!(await until(async () => (await ui.locator(".gp-tab.is-notes").count()) === 1, 5000)));
  check("the panel shows Stop", !!(await until(() => panel.locator("#meet-stop").isVisible(), 5000)));
  check("a meeting folder is made", meetingDirs().length === 1, meetingDirs().join(","));

  // Chunks every 3 s get transcribed; the call still plays for the user.
  const sent = await until(async () => calls.transcribe.length >= 2, 25000);
  check("audio chunks are transcribed while it listens", !!sent, `${calls.transcribe.length} requests; ${appLog.join("").slice(-800)}`);
  check("…as WAV, with the OpenAI key", calls.transcribe.length && calls.transcribe.every((c) => c.wav && c.auth === "Bearer sk-test-meetings" && /multipart\/form-data/.test(c.type)), JSON.stringify(calls.transcribe[0]));
  check("…of real audio (not silence)", calls.transcribe.length && calls.transcribe[0].size > 30000, calls.transcribe[0]?.size);
  check("the call keeps playing (local echo)", await ui.locator(".gp-tab.is-notes .gp-tab-audio").isVisible());
  const id = meetingDirs()[0];
  const live = id && JSON.parse(fs.readFileSync(path.join(meetingsDir, id, "meeting.json"), "utf8"));
  check("the live transcript has the words, with timestamps", live?.transcript?.[0]?.text === SAID && Number.isFinite(live.transcript[0].t), JSON.stringify(live?.transcript));
  check("transcribed audio is deleted", !fs.readdirSync(path.join(meetingsDir, id)).some((f) => f.endsWith(".wav") && live.chunks.find((c) => c.file === f)?.state === "done"));

  // Stop: the notes page. The bars are hidden by now, so nobody sees the title bar when the notes are ready: the ghost says it.
  await ui.evaluate(() => ipc.send("autohide:set", true));
  if (!(await panel.locator("#meet-stop").isVisible().catch(() => false))) { await ui.click("#prompt").catch(() => {}); await ui.keyboard.press("Alt+i"); }
  await panel.click("#meet-stop");
  check("the light goes off", !!(await until(() => ui.locator("#isl-notes").isHidden(), 8000)));
  check("…on the tab too", !!(await until(async () => (await ui.locator(".gp-tab.is-notes").count()) === 0, 5000)));
  const notes = await tabAt((u) => u.startsWith(`ghost://meetings/${id}`), 20000);
  check("Stop opens ghost://meetings/<id>", !!notes);
  if (notes) {
    const done = await until(async () => { const t = await notes.evaluate(() => document.body.innerText); return /Summary/.test(t) && t; }, 25000);
    check("the page has the summary", !!done && done.includes(NOTES.summary), (done || (await notes.evaluate(() => document.body.innerText).catch(() => ""))).slice(0, 600));
    check("…the decisions", !!done && done.includes(NOTES.decisions[0]));
    check("…the action items with their buttons", !!done && done.includes("Send the deck to the team") && done.includes("Add to tasks") && done.includes("Schedule follow-up"));
    check("…the timestamped transcript", !!done && /0:0\d\s*\n?\s*We agreed to ship the beta/.test(done), done);
    check("…and the AI's title", !!done && done.includes("Beta launch sync"));
    check("with the bars hidden the ghost says that the notes are ready", !!(await until(async () => /\[ghost-events\] line .*Meeting notes ready: Beta launch sync/.test(appLog.join("")), 8000)),
      appLog.join("").match(/\[ghost-events\].*/g));
    check("the summary came from the configured provider", calls.chat >= 1, calls.chat);
    check("no audio is left on disk", !fs.readdirSync(path.join(meetingsDir, id)).some((f) => f.endsWith(".wav")), fs.readdirSync(path.join(meetingsDir, id)).join(","));
    // The list, opened like a person does: no page may fetch the browser's own pages, not even one of them.
    const text = () => notes.evaluate(() => document.body.innerText).catch(() => "");
    const at = await notes.evaluate(() => location.href);
    await notes.goto("ghost://meetings").catch(() => {});
    check("ghost://meetings lists it", !!(await until(async () => (await text()).includes("Beta launch sync"), 8000)), (await text()).slice(0, 300));
    await notes.goto(at).catch(() => {});
    await until(async () => (await text()).includes(NOTES.summary), 8000);

    // Delete: two clicks, then the folder is gone.
    await notes.click('a[href$="?confirm=1"]');
    const sure = await until(() => notes.locator(".confirm[role=alert] a.gp-btn-primary").isVisible(), 8000);
    check("Delete asks first", !!sure);
    if (sure) await notes.click(".confirm[role=alert] a.gp-btn-primary");
    check("Delete removes the audio, transcript and notes", !!(await until(async () => meetingDirs().length === 0, 8000)),
      `${meetingDirs().join(",")} · ${(await notes.evaluate(() => location.href + " " + document.body.innerText.slice(0, 300)).catch(() => ""))}`);
  }
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  if (failures) console.log(appLog.join("").split("\n").filter((l) => /meetings|error/i.test(l)).slice(-20).join("\n"));
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll meeting checks passed");
  process.exit(failures ? 1 : 0);
}
