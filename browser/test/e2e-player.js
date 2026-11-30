// End-to-end test of the desktop player (electron/desktop-player.js, ui/desktop-player.html/.js) and its Chrome
// copy's server (electron/player-server.js), in real Electron windows, with a fake music source, a fake LRCLIB and
// a fake album-art server. No app, no network, no real music.
//   node test/e2e-player.js
// Run with node, it starts Electron on this same file; under Electron it runs the checks.
import electron from "electron"; // under plain Node this is just the path to the Electron binary
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const HERE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(HERE), "..");

if (!process.versions.electron) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
  const r = spawnSync(process.env.GP_ELECTRON || path.join(ROOT, "node_modules/electron/dist/electron"), [HERE], {
    stdio: "inherit", timeout: 180_000, env: { ...env, GP_OFFLINE: "1", GP_TEST_ART: "1", DISCORD_BOT_TOKEN: "" },
  });
  process.exit(r.status ?? 1);
}

const { app, BrowserWindow, ipcMain } = electron;
// Electron's main process mustn't await anything before it's ready (it would never get ready): all of it runs below.
app.whenReady().then(main);

async function main() {
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gp-player-"));
app.setPath("userData", tmp);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(80); } return null; };

// A red 8×8 PNG for the album art.
function png(r, g, b) {
  const ch = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(8, 0); ihdr.writeUInt32BE(8, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([0, ...Array(8).fill([r, g, b]).flat()])));
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), ch("IHDR", ihdr), ch("IDAT", zlib.deflateSync(raw)), ch("IEND", Buffer.alloc(0))]);
}

// Fake LRCLIB: "Song" has timed lyrics (with word timings on its 2nd line); "Flaky" fails until told otherwise.
let flakyUp = false, lrclibHits = 0;
const LRC = "[00:00.00]First line here\n[00:02.00]<00:02.00>Now <00:02.40>the <00:02.80>second <00:03.20>line\n[00:04.00]Third one\n[00:06.00]Fourth\n[00:30.00]After the break\n[00:34.00]Last";
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/art.png") { res.writeHead(200, { "content-type": "image/png" }); return res.end(png(220, 30, 40)); }
  lrclibHits++;
  const title = u.searchParams.get("track_name") ?? u.searchParams.get("q") ?? "";
  res.setHeader("content-type", "application/json");
  if (/Flaky/.test(title) && !flakyUp) { res.statusCode = 503; return res.end("{}"); }
  const lrc = /Intro song/.test(title) ? "[00:10.00]First words\n[00:14.00]More words" : LRC;
  if (u.pathname === "/api/get") return res.end(JSON.stringify({ id: 1, trackName: title, artistName: "Band", duration: 200, instrumental: false, plainLyrics: "First line here", syncedLyrics: lrc }));
  return res.end(JSON.stringify([{ id: 1, trackName: title, artistName: "Band", duration: 200, instrumental: false, plainLyrics: "x", syncedLyrics: LRC }]));
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}`;
process.env.GP_LYRICS_BASE = base;

app.on("window-all-closed", () => {}); // the test decides when to quit
try {
  const { setupDesktopPlayer, HEIGHTS } = await import(path.join(ROOT, "electron/desktop-player.js"));
  const media = new EventEmitter();
  const acts = [];
  media.act = (a, v) => acts.push([a, v]);
  const settings = {};
  let opened = [];
  const dp = setupDesktopPlayer({ root: ROOT, media, settings, saveSettings() {}, openTab: (id) => opened.push(id), focusBrowser() {}, look: () => ({ theme: "night" }) });
  const t0 = Date.now();
  const song = { title: "Song", artist: "Band", album: "LP", artwork: `${base}/art.png`, playing: true, position: 1.0, at: t0 - 1500, duration: 200, app: true, host: "open.spotify.com", tabId: null, volume: 0.5, shuffle: false, loop: "None", canSeek: true, canPrev: true, canNext: true };
  dp.update(song, true);
  const w = await until(async () => dp.window?.isVisible() && dp.window);
  check("the player window appears, on top, without taking focus", !!w && w.isAlwaysOnTop() && !w.isFocused(), w ? JSON.stringify({ top: w.isAlwaysOnTop(), focused: w.isFocused() }) : "no window");
  const js = (code) => w.webContents.executeJavaScript(code);
  check("compact size with the lyrics line", w.getBounds().height === HEIGHTS.compact && w.getBounds().width === 340, JSON.stringify(w.getBounds()));
  const lyricsOk = await until(() => js(`document.querySelectorAll("#lyrics p[data-i]").length === 6`));
  check("timed lyrics arrive from LRCLIB", !!lyricsOk);
  const head = await js(`({ src: document.getElementById("src").textContent, title: document.getElementById("tt").textContent, artist: document.getElementById("a").textContent })`);
  check("header says where it plays; title and artist shown", head.src === "Spotify app" && head.title === "Song" && head.artist === "Band", JSON.stringify(head));
  // The song was at 1.0 s when read 1.5 s before the update: now ≈ 2.5 s + 0.25 s lead → "Now the second line", partly sung.
  const line = await until(async () => { const v = await js(`({ text: document.getElementById("now").textContent, p: parseFloat(getComputedStyle(document.getElementById("now")).getPropertyValue("--p")), sing: document.getElementById("now").classList.contains("sing") })`); return v.text === "Now the second line" && v; });
  check("the line being sung follows the song's real position (read time counted)", !!line && line.sing && line.p > 0.05 && line.p < 1, JSON.stringify(line));
  const tinted = await until(() => js(`document.body.classList.contains("tinted") && getComputedStyle(document.documentElement).getPropertyValue("--tint-bg").trim()`), 6000);
  check("the player takes the album's colour (a dark red)", !!tinted && /^#/.test(tinted) && parseInt(tinted.slice(1, 3), 16) > parseInt(tinted.slice(5, 7), 16), String(tinted));

  // Seek: a real click in the middle of the progress bar.
  const r = await js(`(() => { const b = document.getElementById("seek").getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  w.webContents.sendInputEvent({ type: "mouseMove", x: r.x, y: r.y });
  w.webContents.sendInputEvent({ type: "mouseDown", x: r.x, y: r.y, button: "left", clickCount: 1 });
  w.webContents.sendInputEvent({ type: "mouseUp", x: r.x, y: r.y, button: "left", clickCount: 1 });
  const seek = await until(async () => acts.find((a) => a[0] === "seekto"));
  check("clicking the progress bar seeks there (about halfway: 100 s)", !!seek && Math.abs(seek[1] - 100) < 6, JSON.stringify(acts));
  const after = await until(async () => { const v = await js(`({ text: document.getElementById("now").textContent, dim: document.getElementById("line").classList.contains("dim") })`); return v.text === "♪" && v.dim && v; }, 3000);
  check("…and the lyrics jump with it at once (100 s is past the last line: the outro shows ♪)", !!after, JSON.stringify(after));

  // Open the lyrics; click a line to play from there.
  await js(`document.getElementById("lyr").click()`);
  const big = await until(async () => w.getBounds().height === HEIGHTS.open && (await js(`document.body.classList.contains("open")`)));
  check("the lyrics open (the window grows)", !!big, JSON.stringify(w.getBounds()));
  acts.length = 0;
  await js(`document.querySelector('#lyrics p[data-i="2"]').click()`);
  const lineSeek = await until(async () => acts.find((a) => a[0] === "seekto"));
  check("clicking a line plays from it (4 s, minus the quarter-second lead)", !!lineSeek && Math.abs(lineSeek[1] - 3.77) < 0.05, JSON.stringify(acts));
  const curLine = await until(() => js(`document.querySelector("#lyrics p.cur")?.textContent`));
  check("…and that line becomes the current one", curLine === "Third one", String(curLine));

  // Earlier / Later go the way they say, and are kept for the song.
  await js(`document.getElementById("earlier").click()`);
  await sleep(150);
  check("'−' (earlier) stores −0.25 s for this song", settings.lyricsOffsets?.["Song|Band"] === -0.25, JSON.stringify(settings.lyricsOffsets));
  const offLabel = await until(() => js(`document.getElementById("off").textContent.includes("early") && document.getElementById("off").textContent`));
  check("…and says so", !!offLabel, String(offLabel));

  // Scroll over the controls: volume (the Spotify app's).
  acts.length = 0;
  await js(`document.getElementById("main").dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true }))`);
  const vol = await until(async () => acts.find((a) => a[0] === "volume"));
  check("scrolling up over the player turns the volume up 5%", !!vol && Math.abs(vol[1] - 0.55) < 0.001, JSON.stringify(acts));
  const readout = await js(`document.getElementById("time").textContent`);
  check("…with a short readout", /Volume 55%/.test(readout), readout);

  // Space plays/pauses, and the button flips at once.
  acts.length = 0;
  await js(`window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }))`);
  await sleep(100);
  const icon = await js(`document.getElementById("toggle").getAttribute("aria-label")`);
  check("Space toggles play/pause, and the button flips before the player answers", acts.some((a) => a[0] === "toggle") && icon === "Play", JSON.stringify({ acts, icon }));

  // A lyrics lookup that can't reach LRCLIB says so, with Retry (not "No lyrics").
  dp.update({ ...song, title: "Flaky", playing: true, at: Date.now(), position: 0 }, true);
  const err = await until(() => js(`!document.getElementById("retry").hidden && document.getElementById("now").textContent`), 12000);
  check("a failed lookup shows 'Couldn't reach the lyrics' with Retry", /Couldn't reach/.test(err || ""), String(err));
  flakyUp = true;
  await js(`document.getElementById("retry").click()`);
  const fixed = await until(() => js(`document.querySelectorAll("#lyrics p[data-i]").length === 6`), 8000);
  check("…and Retry finds them once LRCLIB answers", !!fixed);

  // × hides it until the next song.
  await js(`document.getElementById("x").click()`);
  await until(async () => !w.isVisible());
  dp.update({ ...song, title: "Flaky", at: Date.now() }, true);
  await sleep(400);
  check("× hides it, and the same song doesn't bring it back", !w.isVisible());
  dp.update({ ...song, title: "Next one", at: Date.now(), position: 0 }, true);
  const back = await until(async () => dp.window?.isVisible());
  check("…the next song does", !!back);
  await js(`document.getElementById("go").click()`);
  check("the cover takes you to the music (the Spotify app)", opened.includes(null), JSON.stringify(opened));

  // A late update (read before the player acted) doesn't flip play/pause back.
  dp.update({ ...song, title: "Next one", at: Date.now(), position: 5 }, true);
  await sleep(300);
  await js(`window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }))`); // pause
  dp.update({ ...song, title: "Next one", at: Date.now(), position: 5.3, playing: true }, true); // stale: still playing
  await sleep(250);
  check("a late 'still playing' update doesn't flip the button back after pause", (await js(`document.getElementById("toggle").getAttribute("aria-label")`)) === "Play");
  dp.update({ ...song, title: "Next one", at: Date.now(), position: 5.4, playing: false }, true); // it agrees now
  await js(`window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }))`); // play again
  dp.update({ ...song, title: "Next one", at: Date.now(), position: 5.4, playing: true }, true);
  await sleep(200);

  // Held keys: Shift+→ once per press, not per auto-repeat.
  acts.length = 0;
  await js(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true })); window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, repeat: true, bubbles: true })); window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, repeat: true, bubbles: true }))`);
  await sleep(100);
  check("holding Shift+→ skips one song, not one per key repeat", acts.filter((a) => a[0] === "nexttrack").length === 1, JSON.stringify(acts));

  // A long title slides to show the rest.
  dp.update({ ...song, title: "Amour Plastique - There is nothing we can do (Extended Night Version)", at: Date.now(), position: 1 }, true);
  check("a long title scrolls (marquee)", !!(await until(() => js(`document.getElementById("t").classList.contains("marquee")`), 3000)));

  // An intro: dots until the first line.
  dp.update({ ...song, title: "Intro song", at: Date.now(), position: 2 }, true);
  const dots = await until(() => js(`document.querySelectorAll("#now .dots i").length === 3 && document.querySelectorAll("#lyrics p[data-i]").length === 2`), 6000);
  check("an intro shows the three dots until the first line", !!dots);

  // Paused and lingering, a new song: its own lyrics (never the last song's).
  dp.update({ ...song, title: "Intro song", at: Date.now(), position: 2, playing: false }, false); // paused: lingers
  dp.update({ ...song, title: "Song", at: Date.now(), position: 2.5, playing: false }, false); // the song changes while paused
  const swapped = await until(() => js(`document.getElementById("tt").textContent === "Song" && document.querySelectorAll("#lyrics p[data-i]").length === 6`), 6000);
  check("a new song while paused gets its own lyrics", !!swapped);

  // Opening the lyrics centres the current line once the window has grown.
  dp.update({ ...song, title: "Song", at: Date.now(), position: 4.5, playing: true }, true);
  await sleep(300);
  if (!(await js(`document.body.classList.contains("open")`))) await js(`document.getElementById("lyr").click()`);
  const centred = await until(() => js(`(() => { const box = document.getElementById("lyrics"), p = box.querySelector("p.cur"); if (!p || box.clientHeight < 200) return false; const y = p.offsetTop - box.scrollTop; return y > box.clientHeight * 0.2 && y < box.clientHeight * 0.75; })()`), 4000);
  check("opening the lyrics puts the current line in view (not under the top fade)", !!centred);

  // Clear browsing data → History: the lyrics cache goes.
  const cacheFile = path.join(tmp, "lyrics-cache.json");
  check("the lyrics found are cached on disk (lyrics-cache.json)", !!(await until(async () => fs.existsSync(cacheFile), 3000)));
  dp.clearHistory();
  check("clearing history deletes the lyrics cache", !fs.existsSync(cacheFile));

  // "Over every app" turned off: suspended (hidden, nothing running), and an update brings it back.
  dp.suspend();
  check("suspend() hides the player", !dp.window?.isVisible());
  dp.update({ ...song, title: "Song", at: Date.now(), position: 6 }, true);
  check("…and the next update brings it back", !!(await until(async () => dp.window?.isVisible())));

  // Lyrics turned off while open: the view closes and the window shrinks to the pill without the line.
  settings.nowPlayingLyrics = false;
  dp.update({ ...song, title: "Next one", at: Date.now() }, true);
  const shrunk = await until(async () => dp.window.getBounds().height === HEIGHTS.bare && !(await dp.window.webContents.executeJavaScript(`document.body.classList.contains("open")`)));
  check("turning lyrics off closes them and shrinks the player", !!shrunk, JSON.stringify(dp.window.getBounds()));
  settings.nowPlayingLyrics = true;

  // A page that isn't music (a video) never gets its title sent to LRCLIB.
  const before = lrclibHits;
  dp.update({ title: "My holiday video", artist: "", playing: true, position: 0, at: Date.now(), duration: 60, host: "youtube.com", tabId: "t9" }, true);
  await sleep(1800);
  check("a video's title isn't looked up", lrclibHits === before, `${lrclibHits - before} lookups`);

  // The Chrome copy: the server answers at once (never waits for a lookup), checks its key and the actions.
  const { startPlayerServer, validAction } = await import(path.join(ROOT, "electron/player-server.js"));
  let slowLyrics = { key: "x", status: "loading" };
  const webActs = [];
  const srv2 = await startPlayerServer({ root: ROOT, settings, saveSettings() {}, snapshot: () => ({ state: { key: "a|b", title: "A", artist: "B", playing: true, position: 3, duration: 100, at: Date.now(), lyricsOn: true, canSeek: true }, lyrics: slowLyrics }), act: (a, v) => webActs.push([a, v]) });
  const key = settings.playerKey, origin = srv2.url.split("/player")[0];
  const tq = Date.now();
  const st = await (await fetch(`${origin}/np/state`, { headers: { "x-gp-key": key } })).json();
  check("Chrome player: the state comes back at once, lyrics still loading", Date.now() - tq < 500 && st.state.web === true && st.lyrics.status === "loading", JSON.stringify(st).slice(0, 200));
  check("Chrome player: no key, no answer", (await fetch(`${origin}/np/state`)).status === 403);
  const post = (body) => fetch(`${origin}/np/act`, { method: "POST", headers: { "x-gp-key": key, "content-type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.status);
  check("Chrome player: seek and volume go through; bad values are refused", (await post({ action: "seekto", arg: 12 })) === 200 && (await post({ action: "volume", arg: 3 })) === 400 && (await post({ action: "rm", arg: 1 })) === 400 && webActs.length === 1 && webActs[0][0] === "seekto", JSON.stringify(webActs));
  check("validAction: plain actions take no value", validAction("toggle") && !validAction("toggle", "x") && validAction("repeat", "Track") && !validAction("constructor"));
  const frameHtml = await (await fetch(`${origin}/player/frame`)).text();
  check("Chrome player: the page is marked as the floating copy", /^<body class="web">$/m.test(frameHtml) && frameHtml.includes("/player/shim.js"));
  // The page itself, in a window like Chrome's PiP: it shows the song, then says when Ghost-Prime is gone.
  const pip = new BrowserWindow({ width: 340, height: 124, show: false, webPreferences: { backgroundThrottling: false } }); // like Chrome's floating window: never in the background
  await pip.loadURL(`${origin}/player/frame#${key}`);
  const shown = await until(() => pip.webContents.executeJavaScript(`document.getElementById("tt").textContent === "A" && document.body.classList.contains("web")`));
  check("Chrome player page shows the song", !!shown);
  slowLyrics = { key: "a|b", status: "ok", synced: [{ t: 0, text: "Hello there" }, { t: 4, text: "Later" }], plain: null };
  const webLine = await until(async () => { const t = await pip.webContents.executeJavaScript(`document.getElementById("now").textContent`); return t === "Hello there" && t; }, 5000);
  if (webLine !== "Hello there") {
    const st2 = await (await fetch(`${origin}/np/state`, { headers: { "x-gp-key": key } })).json();
    console.log("   DEBUG server lyrics:", JSON.stringify(st2.lyrics).slice(0, 120), "| page:", await pip.webContents.executeJavaScript(`JSON.stringify({ err: window.__playerError, polls: performance.getEntriesByType("resource").filter((e) => e.name.includes("/np/state")).length })`));
  }
  check("…and its lyrics once they're found", webLine === "Hello there", String(webLine) + " " + (await pip.webContents.executeJavaScript(`JSON.stringify({ cls: document.body.className, n: document.querySelectorAll("#lyrics p").length, line: document.getElementById("line").className, now: document.getElementById("now").outerHTML.slice(0, 160), err: window.__playerError })`)));
  srv2.close();
  const gone = await until(() => pip.webContents.executeJavaScript(`document.getElementById("tt").textContent.includes("isn't running")`), 15000);
  check("…and says so when Ghost-Prime is gone (instead of 'playing' forever)", !!gone);
  pip.destroy();

  // Closing the browser window: the player goes too, and lets go of its IPC.
  dp.destroy();
  check("destroy() closes the player and removes its IPC handlers", (!dp.window || dp.window.isDestroyed()) && ipcMain.listenerCount("dp:act") === 0);
} catch (e) {
  failures++;
  console.log("FAIL (crashed)", e?.stack ?? e);
} finally {
  srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failures ? `\n${failures} failed` : "\nall passed");
  app.exit(failures ? 1 : 0);
}
}
