// End-to-end test of Watch-along in the real app, with a scripted stand-in for the AI (an
// OpenAI-compatible server set up as a custom provider, as in e2e-showme.js), so there are no real model calls.
// A local lecture page plays a short audio file in a <video> with a WebVTT <track> (the captions), and a
// YouTube-like page has a player response whose caption track is served as json3. Checks: the palette
// starts it, notes come in with timestamps from the captions, clicking a timestamp seeks the video,
// "Wait, what?" pauses and answers through Show me (with the last minute's transcript and a frame),
// Continue plays on, Finish writes flashcards and a summary, the Library gets "Notes: <title>", and the
// Markdown / Anki CSV exports; then the YouTube captions path.
//   node test/e2e-watchalong.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-watch-"));
const userData = path.join(dir, "profile");
const exportDir = path.join(dir, "exports");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(exportDir, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false, showMeMuted: true }));

// 60 s of a quiet tone, 8 kHz mono.
const RATE = 8000, SECS = 60;
const pcm = Buffer.alloc(RATE * SECS * 2);
for (let i = 0; i < RATE * SECS; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 8) * 600), i * 2);
const head = Buffer.alloc(44);
head.write("RIFF", 0); head.writeUInt32LE(36 + pcm.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(pcm.length, 40);
const WAV = Buffer.concat([head, pcm]);

const vtt = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}.000`;
const LINES = ["Today we look at derivatives.", "A derivative measures how fast a function changes.", "The slope of the tangent line is the derivative.",
  "For f of x equals x squared, the derivative is two x.", "This is the power rule.", "Next, the chain rule for composed functions.",
  "The chain rule multiplies the outer and inner derivatives.", "Let's try an example with sine of x squared.", "Its derivative is cosine of x squared times two x.",
  "Practice makes this automatic.", "That's all for today.", "See you next time."];
const VTT = `WEBVTT\n\n${LINES.map((l, i) => `${vtt(i * 5)} --> ${vtt(i * 5 + 5)}\n${l}`).join("\n\n")}\n`;
const YT_LINES = ["Welcome to photosynthesis.", "Plants turn light into chemical energy.", "Chlorophyll absorbs red and blue light.", "Oxygen is released as a by-product.",
  "The Calvin cycle fixes carbon dioxide.", "Glucose is the end product."];
const JSON3 = { events: YT_LINES.map((l, i) => ({ tStartMs: i * 6000, dDurationMs: 6000, segs: [{ utf8: l }] })) };

const asks = { notes: [], ask: [], wrap: [] };
const reply = (res, content) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] })); };
const textOf = (m) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === "text").map((p) => p.text).join("\n") : m.content ?? "");
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname.startsWith("/v1/")) {
    if (u.pathname === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    const system = textOf(b.messages[0] ?? {});
    const last = b.messages.at(-1);
    const user = textOf(last);
    const image = Array.isArray(last.content) && last.content.some((p) => p.type === "image_url");
    if (/Watch-along notes/.test(system)) {
      asks.notes.push({ user, image });
      const [, a, z] = user.match(/seconds (\d+)–(\d+)/) ?? [0, 0, 0];
      const t = Number(a) + 1;
      const phot = /photosynthesis|Chlorophyll|Plants/.test(user);
      return reply(res, JSON.stringify({ notes: [{ t, text: phot ? "Plants turn light into chemical energy." : `Derivatives measure change (part ${a}–${z}).` }],
        terms: [{ term: phot ? "Chlorophyll" : `Derivative ${asks.notes.length}`, def: "a key idea" }], topic: phot ? "photosynthesis" : "derivatives", dense: false }));
    }
    if (/Watch-along question/.test(system)) {
      asks.ask.push({ user, image });
      return reply(res, JSON.stringify({ speech: "The derivative of x squared is two x: the slope doubles as x grows.",
        visuals: [{ kind: "card", title: "Power rule", html: "<p>Bring the power down, subtract one.</p><svg viewBox='0 0 200 80'><text x='10' y='40' font-size='16'>d/dx x² = 2x</text></svg>" }] }));
    }
    if (/Watch-along wrap-up/.test(system)) {
      asks.wrap.push({ user });
      return reply(res, JSON.stringify({ summary: "The lecture introduces derivatives, the power rule and the chain rule.",
        flashcards: [{ q: "What does a derivative measure?", a: "How fast a function changes." }, { q: "Derivative of x squared?", a: "2x" }, { q: "What does the chain rule do?", a: "Multiplies outer and inner derivatives." }],
        terms: [{ term: "Chain rule", def: "derivative of a composition" }] }));
    }
    return reply(res, "ok");
  }
  if (u.pathname === "/tone.wav") { res.writeHead(200, { "content-type": "audio/wav", "content-length": WAV.length, "accept-ranges": "bytes" }); return res.end(WAV); }
  if (u.pathname === "/caps.vtt") { res.writeHead(200, { "content-type": "text/vtt" }); return res.end(VTT); }
  if (u.pathname === "/api/timedtext") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(u.searchParams.get("fmt") === "json3" ? JSON.stringify(JSON3) : "");
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  const style = "<style>body{margin:0;padding:20px;font:15px system-ui;background:#111;color:#eee}video{width:560px;height:315px;background:#000;display:block}</style>";
  if (u.pathname === "/yt") {
    return res.end(`<!doctype html><title>Photosynthesis explained - YouTube</title>${style}
      <script>window.ytInitialPlayerResponse = { videoDetails: { title: "Photosynthesis explained" }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [
        { baseUrl: "/api/timedtext?v=abc&lang=en", languageCode: "en", kind: "asr" }, { baseUrl: "/api/timedtext?v=abc&lang=en&manual=1", languageCode: "en" } ] } } };</script>
      <h1>Photosynthesis explained</h1><video id="v" src="/tone.wav" muted playsinline></video>`);
  }
  res.end(`<!doctype html><title>Lecture: Derivatives</title>${style}<h1>Lecture: Derivatives</h1>
    <video id="v" src="/tone.wav" muted playsinline><track kind="captions" srclang="en" label="English" src="/caps.vtt"></video>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1",
    GP_CUSTOM_BASE: `${web}/v1`, GP_WATCH_NOTE_S: "6", GP_WATCH_EXPORT_DIR: exportDir },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000, step = 200) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test, ms = 8000) => {
    let p = await until(() => find(test), ms);
    for (let i = 0; !p && i < 3; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"), 20000);
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1, 20000);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  const go = async (url) => {
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => (await work.evaluate(() => location.href)) === url, 15000);
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    await until(() => work.evaluate(() => document.getElementById("v")?.readyState >= 1), 10000);
  };
  const play = () => work.evaluate(() => document.getElementById("v").play().then(() => true, (e) => String(e)));
  const video = () => work.evaluate(() => { const v = document.getElementById("v"); return { t: v.currentTime, paused: v.paused }; });
  const runCommand = async (q) => {
    await ui.click("#address");
    await ui.keyboard.press("Escape");
    await ui.keyboard.press("Control+k");
    const pal = await pageWhere((u) => u.endsWith("ui/palette.html"));
    await until(async () => pal.locator("#q").isVisible());
    await until(async () => { if ((await pal.inputValue("#q")) !== q) await pal.fill("#q", q); const t = await pal.locator("#list [role=option] .pal-title").first().textContent().catch(() => ""); return t === q; }, 8000);
    await pal.press("#q", "Enter");
  };

  // ---------- The lecture page (WebVTT captions) ----------
  await ui.mouse.move(4, 400);
  await go(`${web}/lecture`);
  check("the lecture page loads", (await work.title()) === "Lecture: Derivatives");
  check("the video plays", (await play()) === true);
  await runCommand("Watch along");
  const card = await pageWhere((u) => u.endsWith("ui/watchalong.html"), 10000);
  check("the palette starts watch-along and the side card opens", !!card);
  const src = await until(async () => { const s = await card.textContent("#src"); return /captions/.test(s) ? s : null; }, 15000);
  check("it reads the video's WebVTT captions", /the video's captions/.test(src ?? ""), src);
  const notes = await until(async () => { const n = await card.locator("#notes li").count(); return n >= 2 ? n : null; }, 30000);
  check("notes build up as the video plays", !!notes, `${asks.notes.length} requests\n${appLog.join("").slice(-600)}`);
  const stamps = await card.locator("#notes .wa-ts").allTextContents();
  check("every note has a timestamp", stamps.length >= 2 && stamps.every((s) => /^\d+:\d\d$/.test(s)), JSON.stringify(stamps));
  check("the notes request carries the caption text (as untrusted data)", /derivative/i.test(asks.notes[0]?.user ?? "") && /untrusted_content/.test(asks.notes[0]?.user ?? ""), asks.notes[0]?.user?.slice(0, 600));
  check("key terms are collected", (await card.locator("#terms span").count()) >= 2);

  // Clicking a timestamp seeks.
  const first = card.locator("#notes .wa-ts").first();
  const target = Number(await first.getAttribute("data-t"));
  await sleep(1500);
  await first.click();
  const sought = await until(async () => { const v = await video(); return Math.abs(v.t - target) < 1.5 ? v : null; }, 5000);
  check("clicking a timestamp seeks the video there", !!sought, JSON.stringify({ target, now: await video() }));

  // ---------- Wait, what? ----------
  await sleep(2500);
  await until(async () => !(await card.locator("#wait").isDisabled()) && await card.locator("#wait").isVisible(), 8000);
  await card.click("#wait");
  const paused = await until(async () => (await video()).paused, 5000);
  check("\"Wait, what?\" pauses the video", !!paused);
  await until(async () => asks.ask.length >= 1, 15000);
  check("the AI gets the last minute's transcript and a frame of the video", /Transcript of the last minute/.test(asks.ask[0]?.user ?? "") && /derivative|Today/i.test(asks.ask[0]?.user ?? "") && asks.ask[0]?.image, asks.ask[0]?.user?.slice(0, 800));
  const stage = await pageWhere((u) => u.endsWith("ui/showme.html"), 10000);
  const shown = stage && await until(() => stage.evaluate(() => !document.getElementById("group").hidden && document.querySelectorAll(".sm-card").length >= 1), 10000);
  check("the answer comes through Show me, with a diagram card", !!shown);
  check("…and its spoken words are captioned", /two x/i.test(stage ? await stage.textContent("#speech").catch(() => "") : ""));
  check("the card offers Continue while paused", await card.locator("#continue").isVisible());
  check("the question is kept in the notes", (await card.locator("#notes li.k-ask").count()) === 1);
  await card.click("#continue");
  const resumed = await until(async () => !(await video()).paused, 5000);
  check("Continue puts Show me away and plays on", !!resumed && await until(() => stage.evaluate(() => document.getElementById("group").hidden), 5000));

  // ---------- Finish: summary, flashcards, the Library, exports ----------
  await sleep(1000);
  await card.click("#finish");
  const done = await until(async () => (await card.locator("#cards .wa-fc").count()) >= 3, 20000);
  check("Finish writes flashcards and a summary", !!done && /derivatives/.test(await card.textContent("#summary")));
  const libFile = path.join(userData, "ghost-prime-agent", "library.json");
  const item = await until(async () => JSON.parse(fs.readFileSync(libFile, "utf8")).find((x) => x.title === "Notes: Lecture: Derivatives"), 5000);
  check("the Library has \"Notes: <video title>\"", !!item, fs.existsSync(libFile) ? fs.readFileSync(libFile, "utf8").slice(0, 400) : "no library.json");
  check("…with transcript, notes and flashcards", /## Transcript/.test(item?.content ?? "") && /## Notes/.test(item?.content ?? "") && /## Flashcards/.test(item?.content ?? "") && /What does a derivative measure\?/.test(item?.content ?? "") && /Today we look at derivatives/.test(item?.content ?? ""), item?.content?.slice(0, 600));
  check("…tagged and linked to the video", item?.source?.kind === "watchalong" && item?.tags?.includes("flashcards"));
  await card.click("#anki");
  const anki = await until(async () => fs.readdirSync(exportDir).find((f) => /Anki\)\.csv$/.test(f)), 5000);
  const ankiText = anki ? fs.readFileSync(path.join(exportDir, anki), "utf8") : "";
  check("Export Anki CSV writes the flashcards", /#columns:Front,Back,Tags/.test(ankiText) && /What does the chain rule do\?,Multiplies outer and inner derivatives\./.test(ankiText), ankiText.slice(0, 300));
  await card.click("#md");
  const md = await until(async () => fs.readdirSync(exportDir).find((f) => /\.md$/.test(f)), 5000);
  check("Export Markdown writes the notes", !!md && /^# Notes: Lecture: Derivatives/.test(fs.readFileSync(path.join(exportDir, md), "utf8")));
  await card.click("#close");
  await until(async () => card.locator("#card").isHidden(), 5000);

  // ---------- A YouTube-like page: the player's caption tracks (json3) ----------
  await go(`${web}/yt?v=abc`);
  check("the YouTube-like page plays", (await play()) === true);
  const before = asks.notes.length;
  await runCommand("Watch along");
  const ysrc = await until(async () => { const s = await card.textContent("#src"); return /YouTube/.test(s) ? s : null; }, 15000);
  check("it reads YouTube's caption track (json3, no API key)", /YouTube captions/.test(ysrc ?? ""), await card.textContent("#src").catch(() => ""));
  check("…and the title from the player response", /Photosynthesis explained/.test(await card.textContent("#title")));
  const ynote = await until(async () => asks.notes.slice(before).find((a) => /Chlorophyll|Plants turn light/.test(a.user)), 30000);
  check("notes are taken from the YouTube captions", !!ynote && (await until(async () => /chemical energy/.test(await card.textContent("#notes")), 5000)));
  await card.click("#close");
} catch (err) {
  check("no errors", false, err.stack);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  const exited = new Promise((r) => (app.exitCode != null ? r() : app.once("exit", r)));
  app.kill();
  server.close();
  await Promise.race([exited, sleep(8000)]);
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (err) { console.log(`(left ${dir}: ${err.code})`); }
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll watch-along checks passed");
process.exit(failures ? 1 : 0);
