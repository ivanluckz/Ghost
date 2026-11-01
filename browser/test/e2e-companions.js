// End-to-end test of companions (electron/companions.js) in the real app, with a scripted
// stand-in for the AI (an OpenAI-compatible server set up as "Ollama"), so no real model calls:
//   add a starter companion and customise it · the @ picker · "@Sam …" runs with its brief
//   (the instructions reach the model) · history and REMEMBER notes · a background run ·
//   pausing · a share code roundtrip and import · the agent's create_companion tool.
//   node test/e2e-companions.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { Companions, companionToCode, companionFromCode, companionPrompt, takeNotes } from "../src/companions.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};

// ---------- The store on its own ----------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gp-comp-unit-"));
  const store = new Companions(tmp);
  const sam = store.addTemplate("study-sam");
  store.update(sam.id, { instructions: "Use cloze cards.", sites: "https://www.khanacademy.org/x, quizlet.com" });
  check("sites are tidied to hosts", JSON.stringify(store.get(sam.id).sites) === '["khanacademy.org","quizlet.com"]', JSON.stringify(store.get(sam.id).sites));
  const back = companionFromCode(companionToCode(store.get(sam.id)));
  check("a share code round-trips the companion", back.name === "Study Sam" && back.instructions === "Use cloze cards." && back.sites.length === 2 && back.emoji === sam.emoji);
  let bad = "";
  try { companionFromCode("ghostprime-skill:v1:abc"); } catch (e) { bad = e.message; }
  check("…and a code that isn't one is refused", /isn't a Ghost-Prime companion code/.test(bad));
  check("@Sam, @studysam and \"Ask Study Sam to …\" all reach it", store.mention("@Sam do x")?.companion.id === sam.id && store.mention("@studysam: do x")?.task === "do x"
    && store.mention("ask Study Sam to make notes")?.task === "make notes" && !store.mention("ask Sammy something") && !store.mention("@nobody hi"));
  const brief = companionPrompt(store.get(sam.id), "make notes");
  check("the brief carries its instructions, sites and the task", /Use cloze cards\./.test(brief) && /khanacademy\.org, quizlet\.com/.test(brief) && /Task: make notes$/.test(brief));
  check("REMEMBER lines become notes", JSON.stringify(takeNotes("Done.\nREMEMBER: likes cloze\n- REMEMBER: exam in June")) === JSON.stringify({ notes: ["likes cloze", "exam in June"], text: "Done." }));
  const run = store.startRun(sam.id, { task: "t", via: "sidebar" });
  store.updateRun(run.id, { status: "done", text: "Ok\nREMEMBER: my password is hunter2" });
  check("…but never a password", store.get(sam.id).notes.length === 0);
  check("a second copy gets its own name", store.addTemplate("study-sam").name === "Study Sam 2");
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---------- The app ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-comp-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open" }));

const seen = []; // the tasks the fake AI was given
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (!req.url.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body);
  const msgs = b.messages;
  if (!b.tools) return reply(res, { content: "{}" });
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
  seen.push(task);
  if (/\[Companion run\]/.test(task) && /BGTASK/.test(task)) { await new Promise((r) => setTimeout(r, 1500)); return reply(res, { content: "Background result from Sam.\nREMEMBER: background works" }); }
  if (/\[Companion run\]/.test(task) && /CODEWORD-TEAL/.test(task)) return reply(res, { content: "Flashcards ready: Q: What makes leaves green? A: Chlorophyll.\nREMEMBER: prefers cloze cards" });
  if (/\[Companion run\]/.test(task)) return reply(res, { content: "Companion without its instructions" });
  if (/^MAKE COMPANION/.test(task)) return results.length ? reply(res, { content: results.at(-1).content })
    : reply(res, call("create_companion", { name: "Quiz Quinn", emoji: "❓", role: "Quizzes me before exams", instructions: "Ask me ten questions, one at a time.", sites: ["quizlet.com"] }));
  return reply(res, { content: "ok" });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_OLLAMA_BASE: `${web}/v1` },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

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
  const pageWhere = async (test) => {
    let p = await until(() => find(test), 8000);
    for (let i = 0; !p && i < 2; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 6000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1, 20000);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  const norm = (u) => u.replace(/\/\?/, "?").replace(/\/$/, "");
  const go = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => norm(await work.evaluate(() => location.href)).startsWith(norm(url)));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    return work;
  };
  const text = () => work.locator("body").innerText();
  const ask = async (t) => {
    const before = await ui.locator(".gp-msg-agent").count();
    await ui.fill("#prompt", t);
    await ui.press("#prompt", "Enter");
    await until(async () => ui.evaluate(() => document.body.classList.contains("is-running")), 10000);
    await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 40000);
    return (await ui.locator(".gp-msg-agent").allTextContents()).slice(before).join("\n");
  };

  // ---------- The gallery: add a starter, customise it ----------
  await go("ghost://companions");
  check("ghost://companions shows the starter gallery", await until(async () => /Starter companions[\s\S]*Inbox Iris[\s\S]*Study Sam[\s\S]*Discord Dex/.test(await text())), await text());
  await work.click("a[data-key=study-sam]");
  check("Add opens it in the form to customise", await until(async () => /Edit Study Sam/.test(await text())));
  const instr = work.locator("textarea[name=instructions]");
  await instr.fill(`${await instr.inputValue()} Always mention CODEWORD-TEAL.`);
  await work.fill("input[name=role]", "Turns my biology pages into flashcards");
  await work.selectOption("select[name=every]", "week");
  await work.click("button:has-text('Save companion')");
  check("…saved, with its role and schedule", await until(async () => /Companion saved\.[\s\S]*Study Sam[\s\S]*biology pages into flashcards[\s\S]*every Monday at 09:00/.test(await text())), await text());
  check("…and the starter shows as added", /Study Sam[\s\S]{0,80}Added/.test(await text()));
  const files = path.join(userData, "ghost-prime-agent");
  const schedules = () => { try { return JSON.parse(fs.readFileSync(path.join(files, "schedules.json"), "utf8")); } catch { return []; } };
  check("its schedule is a scheduled task", await until(async () => schedules().some((s) => /Study Sam/.test(s.title) && s.when.every === "week")), JSON.stringify(schedules()));
  const samId = await work.locator(".cp-card").first().getAttribute("data-id");

  // ---------- The @ picker, and asking in the sidebar ----------
  await ui.click("#prompt");
  await ui.keyboard.type("@st");
  check("typing @ lists companions", await until(async () => (await ui.locator(".gp-cpick").isVisible()) && /Study Sam/.test(await ui.locator(".gp-cpick").innerText())));
  await ui.keyboard.press("Tab");
  check("…and Tab picks one", (await ui.inputValue("#prompt")) === "@Sam ", await ui.inputValue("#prompt"));
  await ui.fill("#prompt", "");
  const answer = await ask("@Sam make flashcards about photosynthesis");
  check("@Sam runs as the companion", /Flashcards ready/.test(answer), answer);
  const brief = seen.find((t) => /\[Companion run\]/.test(t)) ?? "";
  check("…with its instructions reaching the model", /CODEWORD-TEAL/.test(brief) && /"Study Sam"/.test(brief) && /Task: make flashcards about photosynthesis/.test(brief), brief);

  await go(`ghost://companions?open=${samId}`);
  check("the run is in its history", await until(async () => /make flashcards about photosynthesis[\s\S]*in the sidebar · done/.test(await text())), await text());
  check("…and what it said to remember is a note", /📝 1 note/.test(await text()));
  await go(`ghost://companions?edit=${samId}`);
  check("…which shows in the form", /prefers cloze cards/.test(await work.locator("textarea[name=notes]").inputValue()));

  // ---------- In the background ----------
  await go("ghost://companions");
  const card = work.locator(".cp-card", { hasText: "Study Sam" });
  await card.locator("input[name=task]").fill("BGTASK summarise chapter 3");
  await card.locator("button:has-text('In background')").click();
  check("In background starts a job", await until(async () => /Started in the background/.test(await text())));
  const bgDone = await until(async () => { await work.reload(); return /BGTASK summarise chapter 3[\s\S]*in the background · done[\s\S]*Background result from Sam/.test(await work.locator("body").textContent()); }, 40000, 1000); // a run's reply is inside its (closed) details
  check("…whose result lands in its history", !!bgDone, await text());
  check("…and the job ran with the brief too", seen.some((t) => /BGTASK/.test(t) && /CODEWORD-TEAL/.test(t)));

  // ---------- Pause ----------
  await work.locator(".cp-card", { hasText: "Study Sam" }).locator("a:has-text('Pause')").click();
  check("Pause pauses it, and its schedule", await until(async () => /Companion paused/.test(await text())) && await until(async () => !schedules().some((s) => /Study Sam/.test(s.title))), JSON.stringify(schedules()));
  await work.locator(".cp-card", { hasText: "Study Sam" }).locator("a:has-text('Turn on')").click();
  await until(async () => /Companion on/.test(await text()));

  // ---------- Share and import ----------
  await work.locator(".cp-card", { hasText: "Study Sam" }).locator("a:has-text('Share')").click();
  const codeBox = work.locator(".cp-code input");
  check("Share shows the code", await until(async () => /^ghostprime-companion:v1:/.test(await codeBox.inputValue())));
  const code = await codeBox.inputValue();
  check("…which holds the customised companion (not its notes)", (() => { const c = companionFromCode(code); return /CODEWORD-TEAL/.test(c.instructions) && c.role === "Turns my biology pages into flashcards" && !("notes" in c); })());
  await work.fill("input[name=code]", code);
  await work.click("button:has-text('Preview')");
  check("importing shows it first", await until(async () => /Add this shared companion\?[\s\S]*CODEWORD-TEAL/.test(await text())));
  await work.click("button:has-text('Add companion')");
  check("…then adds it under its own name", await until(async () => /Companion added\.[\s\S]*Study Sam 2/.test(await text())), await text());

  // ---------- The agent's create_companion tool (a preview card first: electron/ghost-builds.js) ----------
  const making = ask("MAKE COMPANION for quizzes");
  const preview = await until(async () => ((await ui.locator(".gp-build[data-kind=companion]").count()) ? ui.locator(".gp-build[data-kind=companion]").last() : null), 20000);
  check("the agent's companion shows as a preview card first", !!preview && /Quiz Quinn/.test(await preview.innerText()));
  await preview?.locator("button[data-choice=create]").click();
  const made = await making;
  check("the agent can make a companion", /Made the companion ❓ Quiz Quinn/.test(made), made);
  await go("ghost://companions");
  check("…which is on the page", await until(async () => /Quiz Quinn[\s\S]*Quizzes me before exams/.test(await text())));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll companion checks passed");
process.exit(failures ? 1 : 0);
