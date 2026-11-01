// End-to-end test of the MYP study tutors (electron/tutor.js) in the real app, with a scripted stand-in for
// the AI (an OpenAI-compatible server set up as "Ollama", as in e2e-features.js) and GP_TEST_STT=fake for
// the voice (canned transcripts and a scripted microphone, as in e2e-voice-input.js). No model calls.
//   Exam: a Sciences criterion A + B, 15-minute exam built from a Library note → questions with bold command
//   terms, marks and a fictional stimulus; the timer counts down (an exam minute is GP_TUTOR_MINUTE_MS);
//   answers autosave; the invigilator's warnings fire (ghost-events lines, spoken, glasses on); Submit →
//   an indicative band per criterion with feedback quoting the student, the Ghost Render visual, the
//   Library item "Practice exam: …". Explain it back: two spoken turns → gaps and ONE follow-up each,
//   the final scores, two next steps, the Library item, and knowledge.recordResult when the graph exists.
//   Integrity: the marking prompt carries the no-rewrite rule; the pages show the practice disclaimer.
//   Screenshots of the exam view, the results and the explain-back card go to GP_SHOTS (or a temp dir).
//   node test/e2e-tutor.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { normalize } from "../electron/library.js";
import { NO_REWRITE_RULE } from "../src/tutor.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-tutor-"));
const userData = path.join(dir, "profile");
const shots = process.env.GP_SHOTS || path.join(os.tmpdir(), "gp-tutor-shots");
const portFile = path.join(userData, "DevToolsActivePort");
const agentDir = path.join(userData, "ghost-prime-agent");
fs.mkdirSync(agentDir, { recursive: true });
fs.mkdirSync(shots, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, showMeMuted: true,
  voiceInput: { ptt: false, callSilenceS: 120 } }));
const NOTE = normalize({ kind: "report", title: "Chemistry notes: rates of reaction", tags: ["notes", "chemistry"], source: "user",
  content: "# Rates of reaction\nRaising the temperature makes particles move faster, so they collide more often and more collisions have at least the activation energy.\nA catalyst lowers the activation energy. Concentration and surface area also change the rate." });
fs.writeFileSync(path.join(agentDir, "library.json"), JSON.stringify([NOTE]));

const SAID = ["When it gets hotter the particles move faster so they bump into each other more and the reaction goes faster.",
  "Activation energy is the energy needed to start, and a catalyst gives the particles more energy so more of them react."];

// ---------- The scripted AI ----------
const asks = { exam: [], mark: [], turn: [], final: [], other: [] };
const reply = (res, content) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] })); };
const textOf = (m) => (Array.isArray(m?.content) ? m.content.filter((p) => p.type === "text").map((p) => p.text).join("\n") : m?.content ?? "");
const EXAM = { title: "Rates of reaction: practice exam", instructions: "Answer all three questions in your own words.", questions: [
  { criterion: "A", command: "State", marks: 2, prompt: "State two factors that change the rate of a reaction.", points: ["temperature", "concentration / surface area / catalyst"] },
  { criterion: "A", command: "Explain", marks: 5, prompt: "Using the data in Table 1, explain why the reaction is faster at 40 °C.",
    stimulus: { kind: "table", title: "Table 1: time for a cross to disappear", columns: ["Temperature (°C)", "Time (s)"], rows: [["20", "64"], ["30", "33"], ["40", "17"]] }, points: ["trend with numbers", "faster particles, more frequent collisions", "more collisions over activation energy"] },
  { criterion: "B", command: "Formulate", marks: 4, prompt: "Formulate a testable hypothesis for an investigation into how temperature affects the rate, with scientific reasoning.", points: ["if/then with direction", "collision theory reason"] },
] };
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (!req.url.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  const b = JSON.parse(body), system = textOf(b.messages[0]), user = textOf(b.messages.at(-1));
  if (/You write ORIGINAL timed MYP-style practice exams/.test(system)) { asks.exam.push({ system, user }); return reply(res, JSON.stringify(EXAM)); }
  if (/experienced MYP teacher giving formative feedback/.test(system)) {
    asks.mark.push({ system, user });
    return reply(res, "```json\n" + JSON.stringify({ criteria: [
      { letter: "A", band: "5-6", strengths: ["Links temperature to particle speed"], gaps: ["Doesn't use the numbers in Table 1"], evidence: ["particles move faster", "this quote was never written"], higher: "describes the trend using the values from the table and explains it with the activation energy" },
      { letter: "B", band: 3, strengths: ["Gives a direction for the change"], gaps: ["The reasoning isn't linked to collision theory"], evidence: ["the rate will increase"], higher: "a hypothesis that states the variables and justifies the prediction scientifically" } ],
      questions: [{ n: 1, marks: 2, feedback: "Both factors are right." }, { n: 2, marks: 3, feedback: "Good link to particle speed.", quote: "particles move faster" }, { n: 3, marks: 2, feedback: "Add the reason." }],
      next: ["Use the data values in every 'explain' answer", "Learn the definition of activation energy", "Write hypotheses as if…then…because"], summary: "A solid start on rates." }) + "\n```");
  }
  if (/You are "Explain it back"/.test(system)) {
    asks.turn.push({ system, user });
    const n = asks.turn.length;
    return reply(res, JSON.stringify(n === 1
      ? { summary: "You said heat makes particles faster so they collide more.", correct: ["Particles move faster when hotter"], gaps: ["Activation energy isn't mentioned"], misconceptions: [], followup: "Why does a faster collision matter, not just a more frequent one? Also what about catalysts?", speech: "Nice: faster particles collide more often. You haven't said why their energy matters. Why does a faster collision matter, not just a more frequent one?" }
      : { summary: "You defined activation energy but think a catalyst adds energy.", correct: ["Activation energy is the minimum energy to react"], gaps: ["What a catalyst actually changes"], misconceptions: ["A catalyst gives particles more energy"], followup: "If a catalyst doesn't add energy, what does it change?", speech: "Good definition. But a catalyst doesn't give particles energy. If a catalyst doesn't add energy, what does it change?" }));
  }
  if (/You wrap up an "Explain it back" session/.test(system)) {
    asks.final.push({ system, user });
    return reply(res, JSON.stringify({ subideas: [{ name: "Collision frequency", score: 4, note: "Clear." }, { name: "Activation energy", score: 3, note: "Defined." }, { name: "Catalysts", score: 1, note: "Misconception: adds energy." }],
      next: ["Draw an energy profile with and without a catalyst", "Explain catalysts to a friend in 3 sentences"], summary: "You explained collisions well; catalysts need work.", speech: "Great session. Collisions were clear; catalysts need another look." }));
  }
  asks.other.push(system.slice(0, 80));
  if (/study concepts/.test(system)) return reply(res, JSON.stringify({ concepts: [] }));
  return reply(res, "ok");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_OLLAMA_BASE: `${web}/v1`,
    GP_TUTOR_MINUTE_MS: "2400", GP_TEST_STT: "fake", GP_TEST_STT_TEXT: JSON.stringify(SAID), GP_TEST_GHOST_EVENTS: "1" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000, step = 200) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); } return null; };
const lib = () => { try { return JSON.parse(fs.readFileSync(path.join(agentDir, "library.json"), "utf8")); } catch { return []; } };

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""), p)) return p; return null; };
  const pageWhere = async (test, ms = 8000) => {
    let p = await until(() => find(test), ms);
    for (let i = 0; !p && i < 3; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"), 20000);
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1, 20000);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  work.on("dialog", (d) => d.accept().catch(() => {}));
  const go = async (page, url) => {
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => (await page.evaluate(() => location.href)).startsWith(url), 15000);
    await page.waitForLoadState("domcontentloaded").catch(() => {});
  };
  await ui.mouse.move(4, 400);

  // ---------- Exam simulator: build ----------
  await go(work, "ghost://exam");
  await until(() => work.locator("#tu-create").isVisible(), 8000);
  const boot = await work.evaluate(() => JSON.parse(document.getElementById("tu-boot").textContent));
  const token = boot.token;
  check("ghost://exam opens the builder", !!token && (await work.locator("#tu-subject").count()) === 1);
  check("the builder shows the practice disclaimer", /never writes or completes your graded coursework/.test(await work.locator("[data-testid=disclaimer]").innerText()) && /indicative practice band/.test(await work.locator("[data-testid=disclaimer]").innerText()));
  check("criteria show the subject's names (Sciences)", /Knowing and understanding/.test(await work.locator("#tu-criteria").innerText()) && /Inquiring and designing/.test(await work.locator("#tu-criteria").innerText()));
  await work.selectOption("#tu-subject", "Mathematics");
  check("…and change with the subject (Maths B: Investigating patterns)", await until(async () => /Investigating patterns/.test(await work.locator("#tu-criteria").innerText()), 3000));
  check("question styles suit the subject (Maths: investigation-style patterns)", /Investigation-style patterns/.test(await work.locator("#tu-styles").innerText()));
  await work.selectOption("#tu-subject", "Sciences");
  await until(async () => /Inquiring and designing/.test(await work.locator("#tu-criteria").innerText()), 3000);
  await work.locator("#tu-criteria label", { hasText: "Inquiring and designing" }).click();
  check("Sciences styles include data analysis", /Data analysis/.test(await work.locator("#tu-styles").innerText()));
  check("the Library note is offered as a source", (await work.locator(`#tu-lib input[data-id="${NOTE.id}"]`).count()) === 1);
  await work.locator(`#tu-lib input[data-id="${NOTE.id}"]`).check();
  await work.fill("#tu-topic", "Rates of reaction");
  await work.locator(".tu-seg label", { hasText: "15 min" }).click();
  await work.click("#tu-create");
  await until(async () => /view=take/.test(await work.evaluate(() => location.href)), 10000);
  const startBtn = await until(async () => (await work.locator("#tu-start").isVisible()) && work.locator("#tu-start"), 20000);
  check("the exam is written and ready", !!startBtn, appLog.join("").slice(-500));
  check("the exam request names criteria A and B with their names", /A Knowing and understanding/.test(asks.exam[0]?.user ?? "") && /B Inquiring and designing/.test(asks.exam[0]?.user ?? "") && !/C Processing/.test(asks.exam[0]?.user ?? ""));
  check("…carries the Library note as untrusted data", /activation energy/.test(asks.exam[0]?.user ?? "") && /untrusted_content/.test(asks.exam[0]?.user ?? ""));
  check("…and says 15 minutes, original questions, fictional sources, no past papers", /15 minutes/.test(asks.exam[0]?.user ?? "") && /ORIGINAL/.test(asks.exam[0]?.system ?? "") && /past papers/.test(asks.exam[0]?.system ?? "") && /FICTIONAL/.test(asks.exam[0]?.system ?? ""));

  // ---------- Take ----------
  const ghostLines = () => appLog.join("").split("\n").filter((l) => /\[ghost-events\] line .*"kind":"exam"/.test(l));
  await work.click("#tu-start");
  const qs = await until(async () => ((await work.locator(".tu-q").count()) === 3 ? true : null), 8000);
  check("the exam view shows the questions", !!qs);
  const prompts = await work.locator(".tu-prompt").evaluateAll((els) => els.map((e) => ({ text: e.textContent, bold: [...e.querySelectorAll("b.tu-term")].map((b) => b.textContent) })));
  check("every question has its command term in bold", prompts.length === 3 && prompts.every((p) => p.bold.length >= 1) && prompts.map((p) => p.bold[0].toLowerCase()).join() === "state,explain,formulate", JSON.stringify(prompts));
  const marks = await work.locator(".tu-q .tu-marks").allTextContents();
  check("…and its marks", marks.join() === "[2],[5],[4]", marks.join());
  check("the data stimulus is shown and labelled fictional", /fictional, written for this practice exam/.test(await work.locator(".tu-stim").first().innerText()) && (await work.locator(".tu-stim td").count()) === 6);
  check("the exam view is full window (settings sidebar hidden)", await work.evaluate(() => getComputedStyle(document.querySelector(".gp-side")).display === "none"));
  const c1 = await work.textContent("#tu-clock");
  await sleep(2600);
  const c2 = await work.textContent("#tu-clock");
  const secs = (s) => { const [m, x] = String(s).split(":").map(Number); return m * 60 + x; };
  check("the countdown runs", secs(c2) < secs(c1) && secs(c1) <= 15 * 60, `${c1} → ${c2}`);
  const A = { 1: "Temperature and concentration.", 2: "At 40 degrees the particles move faster so they collide more often, so it takes 17 s instead of 64 s.", 3: "If the temperature goes up then the rate will increase." };
  for (const [n, t] of Object.entries(A)) await work.fill(`.tu-answer[data-n="${n}"]`, t);
  const saved = await until(async () => (await work.getAttribute("#tu-saved", "data-saved")) && JSON.parse(fs.readFileSync(path.join(agentDir, "tutor.json"), "utf8")).exams[0]?.answers?.["3"] === A[3], 8000);
  check("answers autosave (to tutor.json)", !!saved);
  const W = (op) => work.evaluate(([t]) => fetch(`ghost://wardrobe/state?t=${t}`).then((r) => r.json()), [token, op]);
  const ward = await W().catch(() => null);
  check("the invigilator ghost wears its glasses during the exam", ward?.state?.effective?.applied?.includes("exam") && ward.state.effective.outfit.face === "round-glasses", JSON.stringify(ward?.state?.effective));
  await work.screenshot({ path: path.join(shots, "exam-view.png") });
  const examId = await work.evaluate(() => new URL(location.href).searchParams.get("id"));
  const st = () => work.evaluate(([t, id]) => fetch(`ghost://exam/state?t=${t}&id=${id}`).then((r) => r.json()), [token, examId]);
  const warned = await until(async () => { const s = await st(); const ids = s.record.invigilator.map((w) => w.id); return ids.includes("start") && ids.includes("ten") && ids.includes("half") ? s : null; }, 25000, 400);
  check("the invigilator's warnings fire: start, 10 min left, half time", !!warned, JSON.stringify((await st()).record.invigilator));
  check("…as ghost-events lines (the buddy's bubble)", ghostLines().some((l) => /Half time/.test(l)) && ghostLines().some((l) => /Ten minutes left/.test(l)), ghostLines().join("\n"));
  const T = (op, q = "") => work.evaluate(([t, op, q]) => fetch(`ghost://voice-input/test?t=${t}&op=${op}${q}`).then((r) => r.json()).catch((e) => ({ error: String(e) })), [token, op, q]);
  const toast = await until(() => work.evaluate(() => [...document.querySelectorAll(".tu-toast")].map((t) => t.textContent).join("|")), 4000);
  check("the exam page shows the invigilator's warning", /Half time|Ten minutes/.test(toast ?? ""), toast);

  // ---------- Submit → marking ----------
  await work.click("#tu-submit");
  await until(async () => /view=result/.test(await work.evaluate(() => location.href)), 20000);
  const bands = await until(async () => ((await work.locator("#tu-bands .tu-band").count()) === 2 ? work.locator("#tu-bands .tu-band").allInnerTexts() : null), 10000);
  check("results: an indicative band per criterion", !!bands && /5\/8/.test(bands[0]) && /Knowing and understanding/.test(bands[0]) && /3\/8/.test(bands[1]) && /Inquiring and designing/.test(bands[1]), JSON.stringify(bands));
  const page = await work.innerText("#tu-app");
  check("…labelled as indicative practice bands", /Indicative practice bands/.test(page) && /teacher decides/.test(page));
  check("…feedback quotes the student's words (and drops invented quotes)", /“particles move faster”/.test(page) && !/never written/.test(page) && /“the rate will increase”/.test(page));
  check("…says what a higher band would include", /What a higher band would include/.test(page) && /values from the table/.test(page));
  check("…with next steps and the disclaimer", /Use the data values/.test(page) && (await work.locator("[data-testid=disclaimer]").count()) === 1);
  check("…and a Ghost Render feedback visual (criteria bars, strengths/gaps)", (await work.locator("#tu-visual .gr-root").count()) === 1 && (await work.locator("#tu-visual .gr-el").count()) >= 2 && /Knowing and understanding/.test(await work.innerText("#tu-visual")) && /Strengths/.test(await work.innerText("#tu-visual")));
  check("Retake and Focus on the weakest criterion (B)", (await work.locator("#tu-focus").innerText()).includes("criterion B"));
  check("the marking prompt has the no-rewrite rule and the student's answers as data", (asks.mark[0]?.system ?? "").includes(NO_REWRITE_RULE) && (asks.mark[0]?.user ?? "").includes(NO_REWRITE_RULE) && /untrusted_content/.test(asks.mark[0]?.user ?? "") && /17 s instead of 64 s/.test(asks.mark[0]?.user ?? ""));
  const item = await until(async () => lib().find((x) => /^Practice exam: Sciences — Rates of reaction/.test(x.title)), 5000);
  check("the result is saved to the Library (\"Practice exam: …\")", !!item && /indicative practice band/.test(item.content) && /What a higher band would include/.test(item.content) && item.tags.includes("practice-exam"), item?.title);
  const ward2 = await W().catch(() => null);
  check("after the exam the glasses come off", !ward2?.state?.effective?.applied?.includes("exam"));
  const spoken = await T("state");
  check("the warnings were spoken (voice)", (spoken.spoken ?? []).some((x) => /Half time/.test(x)), JSON.stringify(spoken.spoken ?? spoken));
  await work.screenshot({ path: path.join(shots, "exam-results.png"), fullPage: true });
  await go(work, "ghost://exam?view=history");
  check("the history page lists it with its bands", await until(async () => /A 5\/8\s+B 3\/8/.test(await work.innerText("#tu-app")), 5000));
  await go(work, `ghost://exam?focus=${examId}`);
  check("Focus on weakest criterion prefills criterion B only", await until(async () => { const on = await work.locator("#tu-criteria .tu-chip.on").allInnerTexts(); return on.length === 1 && /Inquiring/.test(on[0]); }, 5000));

  // ---------- Explain it back ----------
  const k = await work.evaluate(([t]) => fetch("ghost://concepts/api", { method: "POST", body: new URLSearchParams({ t, data: JSON.stringify({ op: "enable", on: true }) }) }).then((r) => r.ok).catch(() => false), [token]);
  console.log(`(knowledge graph ${k ? "present: turned on for this run" : "not present"})`);
  await go(work, "ghost://explain");
  await until(() => work.locator("#ex-start").isVisible(), 8000);
  check("ghost://explain shows the practice disclaimer", /never writes or completes your graded coursework/.test(await work.locator("[data-testid=disclaimer]").innerText()));
  await work.fill("#ex-topic", "Rates of reaction");
  await work.selectOption("#ex-subject", "Sciences");
  await work.fill("#ex-rounds", "2");
  await work.selectOption("#ex-lib", NOTE.id);
  await work.click("#ex-start");
  await until(() => work.locator("#ex-status").isVisible(), 8000);
  const conv = await until(async () => { const s = await T("state"); return s.conversation?.mode === "explain" && s.listening && s; }, 8000);
  check("it starts a voice conversation (mode: Explain it back)", !!conv, JSON.stringify(await T("state")));
  check("the card shows Listening… (the mic animation)", await until(async () => (await work.getAttribute("#ex-status", "data-phase")) === "listening", 5000));
  await sleep(900); // the VAD's noise calibration
  await T("speech", "&ms=1100");
  const r1 = await until(async () => ((await work.locator(".tu-round").count()) >= 1 ? true : null), 20000);
  check("turn 1: what was said is transcribed (local STT) and answered", !!r1 && /particles move faster/.test(asks.turn[0]?.user ?? ""));
  check("…against the student's own notes", /catalyst lowers the activation energy/.test(asks.turn[0]?.user ?? ""));
  const round1 = await work.locator(".tu-round").first().innerText();
  check("…a one-line summary, correct points and gaps", /In one line: You said heat/.test(round1) && /Correct/.test(round1) && /Activation energy isn't mentioned/.test(round1));
  const f1 = await work.locator(".tu-round .tu-follow").first().innerText();
  check("…and exactly ONE follow-up question", (f1.match(/\?/g) ?? []).length === 1 && /faster collision matter/.test(f1), f1);
  const sp1 = await until(async () => { const s = await T("state"); return (s.spoken ?? []).some((x) => /faster collision matter/.test(x)) && s; }, 10000);
  check("…spoken back in the conversation", !!sp1);
  await until(async () => (await T("state")).conversation?.phase === "listening", 15000);
  await sleep(400);
  await T("speech", "&ms=1100");
  const fin = await until(async () => ((await work.locator(".tu-final").count()) === 1 ? true : null), 25000);
  check("turn 2 → gaps + misconception + one follow-up", (await work.locator(".tu-round").count()) === 2 && /A catalyst gives particles more energy/.test(await work.locator(".tu-round").nth(1).innerText()) && ((await work.locator(".tu-round .tu-follow").nth(1).innerText()).match(/\?/g) ?? []).length === 1);
  check("the session ends with a score per sub-idea and 2 next steps", !!fin && (await work.locator(".tu-final .tu-band").count()) === 3 && (await work.locator("#ex-next li").count()) === 2);
  check("…and a Ghost Render diagram with the gaps highlighted", (await work.locator("#ex-visual .gr-root").count()) === 1 && /Gaps to work on: Catalysts/.test(await work.innerText("#ex-visual")));
  const eitem = await until(async () => lib().find((x) => x.title === "Explain it back: Rates of reaction"), 5000);
  check("the transcript + feedback is saved to the Library", !!eitem && SAID.every((s) => eitem.content.includes(s)) && /Catalysts:\*\* 1\/4/.test(eitem.content));
  const sess = await work.evaluate(([t]) => fetch(`ghost://explain/state?t=${t}`).then((r) => r.json()), [token]);
  if (k) check("knowledge.recordResult was called (mastery for the concept, kind explain)", sess.session.mastery.some((m) => m.recorded && m.kind === "explain"), JSON.stringify(sess.session.mastery));
  else check("without a knowledge graph it says so (no crash)", sess.session.mastery.every((m) => !m.recorded));
  check("the call ended after the summary", await until(async () => !(await T("state")).conversation, 30000, 500));
  check("both explain prompts had the no-rewrite rule", asks.turn.every((a) => a.system.includes(NO_REWRITE_RULE)) && asks.turn.length === 2 && asks.final.length === 1);
  await work.screenshot({ path: path.join(shots, "explain-back.png"), fullPage: true });

  // ---------- Palette ----------
  await ui.click("#address"); await ui.keyboard.press("Escape"); await ui.keyboard.press("Control+k");
  const pal = await pageWhere((u) => u.endsWith("ui/palette.html"));
  await until(async () => pal.locator("#q").isVisible());
  await pal.fill("#q", "Explain it back");
  const row = await until(async () => { const t = await pal.locator("#list [role=option] .pal-title").allTextContents().catch(() => []); return t.includes("Explain it back…") ? t : null; }, 5000);
  check("the palette has Explain it back… (group Create)", !!row);
  await pal.keyboard.press("Escape");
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
console.log(`screenshots: ${shots}`);
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-5000)}`);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll tutor checks passed");
process.exit(failures ? 1 : 0);
