// End-to-end test of voice input (electron/voice-input.js) in the real app, with a scripted stand-in
// for the AI (an OpenAI-compatible server set up as a custom provider, as in e2e-features.js) and
// GP_TEST_STT=fake: canned transcripts and a scripted microphone, so no model or real mic is needed.
//   push-to-talk: hold → the pill listens → release → the text goes to the sidebar agent (with a
//   voice hint only the AI sees) → the answer is spoken with gpVoice; a short press and a key combo
//   do nothing · conversation mode loops two turns, barge-in cancels the speech, End call ends it,
//   and a quiet call ends by itself · nothing listens while Ghost-Prime is locked · the hub rows.
//   node test/e2e-voice-input.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { hashSecret } from "../electron/lock-core.js";

const PASSWORD = "voice-test-pw-1";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-voicein-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false,
  ghostBuddy: { on: false }, voice: { engine: "windows", volume: 0 }, voiceInput: { callSilenceS: 10 } }));
fs.writeFileSync(path.join(userData, "lock.json"), JSON.stringify({ v: 1, startup: false, password: await hashSecret(PASSWORD) }));

const TEXTS = ["PTT ONE what is six times seven", "CONVO ONE hello there", "CONVO TWO tell me a long story", "CONVO THREE okay stop", "CONVO FOUR are you there"];
const LONG = Array.from({ length: 14 }, (_, i) => `This is sentence number ${i + 1} of a long story about a ghost who learned to browse the web.`).join(" ");
const asked = []; // the sidebar agent's tasks the fake AI saw
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (!req.url.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body);
  const msgs = b.messages;
  if (!b.tools) return reply(res, { content: /short plans/.test(msgs[0]?.content ?? "") ? JSON.stringify({ steps: [] }) : "{}" });
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  asked.push(task);
  if (/PTT ONE/.test(task)) return reply(res, { content: "Six times seven is **forty-two**." });
  if (/CONVO ONE/.test(task)) return reply(res, { content: "Hi! I can hear you. Reply one." });
  if (/CONVO TWO/.test(task)) return reply(res, { content: LONG });
  if (/CONVO THREE/.test(task)) return reply(res, { content: "Okay, I stopped. Reply three." });
  if (/CONVO FOUR/.test(task)) return reply(res, { content: "Still here. Reply four." });
  return reply(res, { content: "ok" });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), [".", "--autoplay-policy=no-user-gesture-required"], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1",
    GP_CUSTOM_BASE: `${web}/v1`, GP_TEST_STT: "fake", GP_TEST_STT_TEXT: JSON.stringify(TEXTS), GP_NO_GLOBAL_HOTKEYS: "1" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000, step = 150) => {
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
  const pageWhere = async (test, ms = 6000) => {
    let p = await until(() => find(test), ms);
    for (let i = 0; !p && i < 2; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  const go = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => (await work.evaluate(() => location.href)).startsWith(url));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
  };
  await go("ghost://voice-input");
  check("ghost://voice-input opens", /Voice input/.test(await work.locator("h1").first().innerText().catch(() => "")));
  const token = await work.evaluate(() => document.documentElement.innerHTML.match(/const T = "([^"]+)"/)?.[1]);
  const T = (op, q = "") => work.evaluate(([op, q, t]) => fetch(`ghost://voice-input/test?t=${t}&op=${op}${q}`).then((r) => r.json()), [op, q, token]);
  const events = async () => (await T("state")).events;
  const names = (evs) => evs.map((e) => e.name);
  const status = await work.evaluate((t) => fetch(`ghost://voice-input/status?t=${t}`).then((r) => r.json()), token);
  check("the speech-to-text engine is the test fake", status.stt.available === "fake", JSON.stringify(status.stt));

  // ---------- Push-to-talk ----------
  await T("reset-log");
  await T("down");
  const listening = await until(async () => { const s = await T("state"); return s.ptt && s.listening && s; }, 4000);
  check("holding the key opens the mic", !!listening);
  const vi = await pageWhere((href) => href.endsWith("ui/voice-input.html"), 8000);
  // A computer without a voice installed ends every sentence at once, and there would be nothing to talk over: a stand-in
  // that takes its time (60 ms a character, about as long as a real one).
  await vi?.evaluate(() => {
    let said = null, timer = null;
    const end = (how) => { const u = said; said = null; clearTimeout(timer); u?.[how]?.(new Event(how.slice(2))); };
    speechSynthesis.speak = (u) => { said = u; u.onstart?.(new Event("start")); timer = setTimeout(() => end("onend"), u.text.length * 60); };
    speechSynthesis.cancel = () => end("onerror");
    Object.defineProperty(speechSynthesis, "speaking", { get: () => !!said });
  });
  check("the listening pill shows", !!vi && !!(await until(() => vi.evaluate(() => !document.getElementById("pill").hidden && /Listening/.test(document.getElementById("pill-text").textContent)), 4000)));
  check("…with the mic light on", !!vi && (await vi.evaluate(() => !document.querySelector("#pill .vi-mic").hidden && document.body.dataset.mic === "1")));
  check("listening-start went out (voice-events)", names(await events()).includes("listening-start"));
  await sleep(700);
  await T("up");
  const answered = await until(async () => { const s = await T("state"); return s.spoken.some((x) => /forty-two/.test(x)) && s; }, 20000);
  check("releasing sends what was said to the agent", asked.some((t) => /PTT ONE/.test(t)), asked.join(" | "));
  check("…with a voice hint only the AI sees", asked.some((t) => /PTT ONE/.test(t) && /push-to-talk/i.test(t)));
  const bubble = await until(() => ui.evaluate(() => [...document.querySelectorAll(".gp-msg-user")].map((e) => e.textContent).find((t) => /PTT ONE/.test(t))), 6000);
  check("the sidebar shows the spoken request as you said it", bubble === TEXTS[0], String(bubble));
  check("the answer is spoken (markdown removed)", !!answered && answered.spoken.some((x) => x === "Six times seven is forty-two."), JSON.stringify(answered?.spoken));
  check("…through gpVoice in the voice window", !!vi && !!(await until(() => vi.evaluate(() => window.__vi.spoken.some((x) => /forty-two/.test(x))), 4000)));
  const order = names((answered ?? (await T("state"))).events).filter((n) => n !== "level");
  const idx = (n) => order.indexOf(n);
  check("events in order: listening-start, listening-stop, utterance, thinking", idx("listening-start") >= 0 && idx("listening-start") < idx("listening-stop") && idx("listening-stop") < idx("utterance") && idx("utterance") < idx("thinking"), order.join(","));
  check("the utterance event carries the text", (answered?.events ?? []).some((e) => e.name === "utterance" && e.text === TEXTS[0] && e.engine === "fake"));
  await until(async () => !(await T("state")).speaking, 15000);

  // A quick tap (<250 ms) and a key combo do nothing.
  await T("reset-log");
  const before = asked.length;
  await T("down"); await sleep(80); await T("up");
  await sleep(500);
  let s = await T("state");
  check("a press under 250 ms is ignored", !s.ptt && !s.events.some((e) => e.name === "utterance") && s.events.some((e) => e.name === "listening-stop" && e.reason === "cancelled"));
  await T("down"); await sleep(400); await T("combo"); await sleep(100); await T("up");
  await sleep(600);
  s = await T("state");
  check("the key used in a shortcut (Right Ctrl+C) is ignored", !s.events.some((e) => e.name === "utterance") && asked.length === before);

  // ---------- Conversation mode ----------
  await T("reset-log");
  await T("talk", "&mode=chat");
  s = await until(async () => { const x = await T("state"); return x.conversation && x; }, 4000);
  check("Talk with Ghost-Prime starts a call", s?.conversation?.mode === "chat" && s.listening);
  check("the call card shows, with the mic light", !!(await until(() => vi.evaluate(() => !document.getElementById("card").hidden && !document.getElementById("card-mic").hidden), 4000)));
  await sleep(900); // the VAD's noise calibration
  await T("speech", "&ms=1100");
  const turn1 = await until(async () => { const x = await T("state"); return x.spoken.some((t) => /Reply one/.test(t)) && x; }, 20000);
  check("turn 1: speech → transcript → agent → spoken reply", !!turn1 && asked.some((t) => /CONVO ONE/.test(t)));
  check("…the first turn carries the chat preset's hint", asked.some((t) => /CONVO ONE/.test(t) && /Voice conversation/.test(t)));
  check("…and the card shows both sides", !!(await until(() => vi.evaluate(() => { const l = [...document.querySelectorAll("#lines li")].map((e) => e.className + ":" + e.textContent); return l.some((x) => /^you:CONVO ONE/.test(x)) && l.some((x) => /^ghost:.*Reply one/.test(x)); }), 4000)));
  await until(async () => (await T("state")).conversation?.phase === "listening", 15000);
  await sleep(400);
  await T("speech", "&ms=1100");
  const speakingLong = await until(async () => { const x = await T("state"); return x.conversation?.phase === "speaking" && x.spoken.some((t) => /long story/.test(t)) && x; }, 20000);
  check("turn 2: the conversation loops (a later turn)", !!speakingLong && asked.some((t) => /CONVO TWO/.test(t) && /reply briefly/i.test(t)), JSON.stringify(speakingLong?.conversation));
  await sleep(1200); // it's talking…
  await T("reset-log");
  await T("speech", "&ms=1100"); // …and you talk over it
  const barged = await until(async () => { const x = await T("state"); return x.events.some((e) => e.name === "barge-in") && x; }, 8000);
  check("barge-in: talking over it stops the speech", !!barged && barged.events.some((e) => e.name === "speaking-stop" && e.cancelled) || !!barged && !barged.speaking, JSON.stringify(barged?.events?.filter((e) => e.name !== "level").map((e) => e.name)));
  check("…in the voice window too (gpVoice cancelled)", !!(await until(() => vi.evaluate(() => window.__vi.cancelled >= 1), 4000)));
  const turn3 = await until(async () => { const x = await T("state"); return x.spoken.some((t) => /Reply three/.test(t)) && x; }, 20000);
  check("…and what you said is answered next", !!turn3 && asked.some((t) => /CONVO THREE/.test(t)));
  check("the call counted its turns", (turn3?.conversation?.turns ?? 0) >= 3, JSON.stringify(turn3?.conversation));
  await until(async () => (await T("state")).conversation?.phase === "listening", 15000);
  await vi.evaluate(() => document.getElementById("end").click());
  s = await until(async () => { const x = await T("state"); return !x.conversation && x; }, 4000);
  check("End call ends it and closes the mic", !!s && !s.listening && s.events.some((e) => e.name === "conversation" && e.on === false));

  // A quiet call ends by itself (callSilenceS: 10 in this profile).
  await T("reset-log");
  await T("talk", "&mode=quiz");
  await until(async () => (await T("state")).conversation, 4000);
  s = await until(async () => { const x = await T("state"); return !x.conversation && x; }, 16000, 500);
  check("a call ends after the silence timeout", !!s && s.events.some((e) => e.name === "conversation" && e.on === false && e.reason === "silence"), JSON.stringify(s?.events?.filter((e) => e.name !== "level")));

  // ---------- Locked: nothing listens ----------
  const locked = await work.evaluate((t) => fetch(`ghost://lock/lock-now?t=${t}`).then((r) => r.json()).catch((e) => ({ error: String(e) })), token);
  check("Ghost-Prime locks", locked?.ok === true, JSON.stringify(locked));
  // The tab's page is behind the lock, but its fetches still reach the protocol handler.
  await T("reset-log");
  await T("down"); await sleep(500);
  s = await T("state");
  check("push-to-talk does nothing while locked", s.locked && !s.ptt && !s.listening && !s.events.some((e) => e.name === "listening-start"), JSON.stringify({ locked: s.locked, ptt: s.ptt, listening: s.listening }));
  await T("up");
  await T("talk");
  s = await T("state");
  check("…and neither does a call", !s.conversation && !s.listening);
  const lk = await pageWhere((href) => href.endsWith("ui/lock.html"), 6000);
  const un = lk ? await lk.evaluate((pw) => window.gpLock.invoke("lock:password", pw), PASSWORD) : null;
  await until(async () => !(await T("state")).locked, 8000);
  await T("down"); await sleep(400);
  s = await T("state");
  check("after unlocking, push-to-talk works again", !!un?.ok && s.ptt && s.listening, JSON.stringify(un));
  await T("combo"); await T("up");

  // ---------- Settings hub rows ----------
  await go("ghost://settings");
  const rows = await until(() => work.evaluate(() => { const t = document.body.innerText; return /Speech-to-text/.test(t) && /Push-to-talk anywhere/.test(t) && /Push-to-talk key/.test(t) && t; }), 6000);
  check("the hub has the speech-to-text and push-to-talk rows", !!rows);
} catch (err) {
  check("no unexpected error", false, err.stack);
} finally {
  for (const b of connections) await b.close().catch(() => {});
  try { app.kill(); } catch {} // only our own child
  if (failures) console.log(appLog.join("").split("\n").filter((l) => /voice-input|stt|error/i.test(l)).slice(-30).join("\n"));
}

// ---------- The real path: microphone → VAD → local Whisper (when the model is on this PC) ----------
// Chromium's fake capture device plays a WAV as the microphone (the fixture, with silence around it).
const MODEL_DIR = process.env.GP_STT_DIR || path.join(process.env.APPDATA ?? path.join(os.homedir(), ".config"), "Ghost-Prime Browser", "models", "stt");
if (fs.existsSync(path.join(MODEL_DIR, "onnx-community", "whisper-base", ".complete"))) {
  const { decodeWav, toMono16k, toWav16 } = await import("../electron/stt-engine.js");
  const { pcm, sampleRate } = decodeWav(fs.readFileSync(path.resolve("test/fixtures/stt-fox.wav")));
  const quiet = (s) => new Float32Array(16000 * s).map(() => (Math.random() - 0.5) * 0.002);
  const voice = toMono16k(pcm, sampleRate), padded = new Float32Array(16000 * 6 + voice.length);
  padded.set(quiet(2.5), 0); padded.set(voice, 16000 * 2.5); padded.set(quiet(3.5), 16000 * 2.5 + voice.length);
  const micWav = path.join(dir, "mic.wav");
  fs.writeFileSync(micWav, toWav16(padded, 16000));
  const user2 = path.join(dir, "profile2");
  fs.mkdirSync(user2, { recursive: true });
  fs.writeFileSync(path.join(user2, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false,
    ghostBuddy: { on: false }, voice: { engine: "windows", volume: 0 }, voiceInput: { ptt: false } }));
  const log2 = [];
  const app2 = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"),
    [".", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${micWav}`], {
      env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: user2, GP_DOWNLOADS: path.join(dir, "dl2"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1",
        GP_CUSTOM_BASE: `${web}/v1`, GP_STT_DIR: MODEL_DIR, GP_NO_PTT: "1", GP_NO_GLOBAL_HOTKEYS: "1" } });
  app2.stderr.on("data", (d) => log2.push(String(d)));
  app2.stdout.on("data", (d) => log2.push(String(d)));
  const conns = [];
  try {
    const port2 = path.join(user2, "DevToolsActivePort");
    const cdp = await until(async () => fs.existsSync(port2) && fs.readFileSync(port2, "utf8").split("\n")[0].trim(), 40000);
    conns.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`));
    const pages = () => conns.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
    const findP = async (test) => { for (const p of pages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
    const where = async (test) => {
      let p = await until(() => findP(test), 8000);
      for (let i = 0; !p && i < 3; i++) { conns.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => findP(test), 5000); }
      return p;
    };
    const ui = await where((h) => h.endsWith("ui/index.html"));
    await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
    const work = await where((h) => h.includes("newtab.html"));
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", "ghost://voice-input");
    await ui.press("#address", "Enter");
    await until(async () => (await work.evaluate(() => location.href)).startsWith("ghost://voice-input"));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    const token = await until(() => work.evaluate(() => document.documentElement.innerHTML.match(/const T = "([^"]+)"/)?.[1]));
    const st = () => work.evaluate((t) => fetch(`ghost://voice-input/status?t=${t}`).then((r) => r.json()), token);
    check("real path: the offline model is what transcribes", (await st()).stt.available === "local");
    const n0 = asked.length;
    await work.evaluate((t) => fetch(`ghost://voice-input/talk?t=${t}&mode=chat`), token);
    const heard = await until(async () => { const s = await st(); return s.conversation?.lines?.find((l) => l.who === "you") ?? null; }, 45000, 400);
    check("real path: the microphone's speech is cut out by the VAD and transcribed by Whisper", /quick brown fox/i.test(heard?.text ?? ""), JSON.stringify(heard));
    check("real path: …and sent to the agent", !!(await until(async () => asked.slice(n0).some((t) => /brown fox/i.test(t)), 15000)));
    await work.evaluate((t) => fetch(`ghost://voice-input/end?t=${t}`), token);
  } catch (err) {
    check("real path: no unexpected error", false, err.stack);
  } finally {
    for (const b of conns) await b.close().catch(() => {});
    try { app2.kill(); } catch {} // only our own child
    if (failures) console.log(log2.join("").split("\n").filter((l) => /voice-input|stt|error/i.test(l)).slice(-20).join("\n"));
  }
} else console.log("(skipped the real microphone → Whisper part: the Whisper base model isn't downloaded; npm run test:stt fetches it)");

server.close();
setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch {} }, 1500);
console.log(failures ? `\n${failures} failed` : "\nAll passed");
setTimeout(() => process.exit(failures ? 1 : 0), 1800);
