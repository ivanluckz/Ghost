// End-to-end test of the study knowledge graph (electron/knowledge.js, src/knowledge.js, ui/concepts-page.js,
// ui/palace-page.js) in the real app, with a scripted stand-in for the AI (an OpenAI-compatible server set up
// as "Ollama", as in test/e2e-features.js):
//   ghost://concepts starts with the opt-in explainer and nothing recorded · turning it on and allowing the
//   test site · studying 3 local pages (kept open past the dwell time) and one Library save makes concepts,
//   merged across pages, each with its sources · the mind map draws every concept with mastery colours, the
//   side panel opens with its sources · a quiz in the panel (recordResult) turns its node from red to green ·
//   ghost://palace draws a WebGL canvas with an orb per concept (or the list fallback), clicking an orb (test
//   hook: the real pick path) opens its glass card · the list view · forget removes a concept everywhere ·
//   the palette commands and the settings hub rows.
//   node test/e2e-knowledge.js        (GP_SHOTS=<dir> keeps the screenshots there)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-know-e2e-"));
const shots = process.env.GP_SHOTS || path.join(os.tmpdir(), "gp-knowledge-shots");
fs.mkdirSync(shots, { recursive: true });
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "closed", showMeMuted: true,
  ghostWardrobe: { outfit: { hat: "grad-cap", held: "book", orbit: [] } } }));

// ---------- The scripted AI ----------
const EXTRACT = {
  "Ohm's law": { subject: "Sciences", unit: "Electricity", concepts: [
    { name: "Ohm's law", summary: "The current through a resistor is proportional to the voltage across it: V = IR.", related: ["Resistance", "Voltage"], flashcards: [{ q: "State Ohm's law", a: "V = I × R" }, { q: "Unit of resistance?", a: "The ohm (Ω)" }] },
    { name: "Resistance", summary: "How much a component opposes the flow of current, measured in ohms.", related: ["Ohm's law"] },
    { name: "Voltage", summary: "The energy transferred per unit charge between two points (potential difference)." }] },
  "Circuits": { subject: "Science", unit: "electricity", concepts: [
    { name: "Series circuit", summary: "Components in one loop: the same current flows through each, and voltages add up.", related: ["Resistance"] },
    { name: "Parallel circuit", summary: "Components on separate branches: each gets the full voltage and currents add up.", related: ["Series circuit"] },
    { name: "resistances", summary: "Opposition to current; in series resistances add, in parallel the total is smaller than the smallest." }] },
  "Steam power": { subject: "Individuals & societies", unit: "Industrial Revolution", concepts: [
    { name: "Steam engine", summary: "Watt's improved steam engine powered factories, mines and railways from the late 1700s.", related: ["Factory system"] },
    { name: "Factory system", summary: "Production moved from homes into factories with machines, wage labour and long shifts." }] },
  "Revision notes: urbanisation": { subject: "I&S", unit: "industrial revolution", concepts: [
    { name: "Urbanisation", summary: "People moved from the countryside to fast-growing industrial towns for factory work.", related: ["Factory system"] },
    { name: "Factory System", summary: "Work organised in factories around machines and shifts, replacing the domestic system." }] },
};
const QUIZ = { questions: [
  { q: "What is V = IR called?", options: ["Ohm's law", "Newton's law", "Hooke's law", "Boyle's law"], answer: 0, why: "It relates voltage, current and resistance." },
  { q: "If R doubles at the same V, the current…", options: ["halves", "doubles", "stays", "is zero"], answer: 0, why: "I = V / R." },
  { q: "The unit of resistance is the…", options: ["ohm", "volt", "amp", "watt"], answer: 0, why: "Named after Georg Ohm." }] };
const seen = { extract: [], quiz: 0 };
const reply = (res, content) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] })); };
const filler = (topic) => `<p>${`This lesson explains ${topic} step by step for MYP students, with worked examples, diagrams and practice questions. `.repeat(6)}</p>`;
const PAGES = {
  "/ohm": `<!doctype html><title>Ohm's law</title><h1>Ohm's law</h1><p>The current through a conductor is proportional to the voltage: V = IR. Resistance is measured in ohms.</p>${filler("Ohm's law")}`,
  "/circuits": `<!doctype html><title>Circuits</title><h1>Series and parallel circuits</h1><p>In a series circuit the current is the same everywhere; in a parallel circuit the voltage is.</p>${filler("circuits")}`,
  "/steam": `<!doctype html><title>Steam power</title><h1>Steam power and the Industrial Revolution</h1><p>James Watt's steam engine changed how factories worked.</p>${filler("the steam engine")}`,
  "/games": `<!doctype html><title>Game news</title><h1>Patch notes</h1>${filler("the new season's patch notes")}`,
};
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body), sys = b.messages[0]?.content ?? "", user = b.messages.at(-1)?.content ?? "";
    if (/find the study concepts/.test(sys)) {
      const title = /Material \([a-z]+: ([^)\n]+)\)/.exec(user)?.[1]?.trim() ?? "";
      seen.extract.push(title);
      const hit = Object.entries(EXTRACT).find(([k]) => title.startsWith(k));
      return reply(res, hit ? "```json\n" + JSON.stringify(hit[1]) + "\n```" : JSON.stringify({ concepts: [] }));
    }
    if (/write a quick quiz/.test(sys)) { seen.quiz++; return reply(res, JSON.stringify(QUIZ)); }
    if (/short plans/.test(sys)) return reply(res, JSON.stringify({ steps: [] }));
    return reply(res, b.tools ? "ok" : "{}");
  }
  const p = PAGES[req.url];
  res.writeHead(p ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  res.end(p ?? "not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const appLog = [];
let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const until = async (fn, ms = 15000, step = 200) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};

const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1",
    GP_OLLAMA_BASE: `${web}/v1`, GP_KNOW_DWELL_S: "2", GP_KNOW_TICK_MS: "400" } });
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

const conns = [];
let cdp = null;
const all = () => conns.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
const find = async (test) => { for (const p of all()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
const pageWhere = async (test, ms = 10000) => {
  let p = await until(() => find(test), ms);
  for (let i = 0; !p && i < 3; i++) { conns.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
  return p;
};
const go = async (ui, url) => { await ui.fill("#address", url); await ui.press("#address", "Enter"); };
const kstate = (p) => p.evaluate(async () => { const t = JSON.parse(document.querySelector("#km-boot, #pl-boot").textContent).token; const host = location.host; return (await (await fetch(`ghost://${host}/state?t=${t}`)).json()).state; });

try {
  cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  conns.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`));
  const ui = await pageWhere((h) => h.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1, 60000);

  // ---------- Off by default ----------
  await go(ui, `${web}/ohm`);
  await sleep(3200);
  await go(ui, "ghost://concepts");
  let km = await pageWhere((h) => h.startsWith("ghost://concepts"), 12000);
  await until(() => km.evaluate(() => window.__concepts?.ready), 10000);
  check("ghost://concepts opens", !!km);
  check("…with the opt-in explainer while it's off (off by default)", await km.locator("#km-optin").isVisible() && /Turn on the study graph/.test(await km.locator("#km-optin").innerText()));
  let st = await kstate(km);
  check("…and studying a page while it was off recorded nothing (no AI call)", st.enabled === false && st.concepts.length === 0 && seen.extract.length === 0, JSON.stringify({ n: st.concepts.length, seen: seen.extract }));

  // ---------- Turn it on, allow the test site ----------
  await km.click("#km-on");
  check("Turn on enables it", !!(await until(async () => (await kstate(km)).enabled, 5000)));
  await km.locator("#km-settings summary").click();
  const allow = await km.inputValue("#km-allow");
  await km.fill("#km-allow", `${allow}\n127.0.0.1`);
  await km.click("#km-save");
  check("…and the study sites list saves (127.0.0.1 added)", !!(await until(async () => (await kstate(km)).opts.allow.includes("127.0.0.1"), 5000)));

  // ---------- Study: 3 pages and a Library save ----------
  for (const p of ["/ohm", "/circuits", "/steam"]) { await go(ui, `${web}${p}`); await sleep(3600); }
  await go(ui, `${web}/games`); // not study material: the AI says so
  await sleep(3000);
  await ui.evaluate(() => window.api.send("library:save", { title: "Revision notes: urbanisation", text: "Urbanisation in the Industrial Revolution: people moved to towns like Manchester for factory work, living in crowded back-to-back houses. The factory system replaced the domestic system." }));
  await go(ui, "ghost://concepts");
  km = await pageWhere((h) => h.startsWith("ghost://concepts"), 12000);
  st = await until(async () => { const s = await kstate(km); return s.concepts.length >= 8 && s.concepts.some((c) => c.name === "Urbanisation") ? s : null; }, 30000, 500) ?? await kstate(km);
  const by = (n) => st.concepts.find((c) => c.name.toLowerCase() === n.toLowerCase());
  check(`the AI was asked about each studied page and the save (${seen.extract.join(" | ")})`, ["Ohm's law", "Circuits", "Steam power", "Revision notes: urbanisation"].every((t) => seen.extract.some((x) => x.startsWith(t))), JSON.stringify(st.stats));
  check(`studying made concepts (${st.concepts.length}: ${st.concepts.map((c) => c.name).join(", ")})`, st.concepts.length === 8, JSON.stringify(st.concepts.map((c) => c.name)));
  check("…\"resistances\" on the second page merged into Resistance, with both pages as sources", by("Resistance")?.sources.filter((s) => s.kind === "page").length === 2, JSON.stringify(by("Resistance")?.sources));
  check("…\"Factory System\" from the Library save merged into Factory system (a page and a library source)", by("Factory system")?.sources.some((s) => s.kind === "library") && by("Factory system")?.sources.some((s) => s.kind === "page" && s.url.endsWith("/steam")), JSON.stringify(by("Factory system")?.sources));
  check("…each concept has its page as a source", by("Ohm's law")?.sources[0]?.url === `${web}/ohm` && by("Steam engine")?.sources[0]?.url === `${web}/steam`);
  check("…grouped into units: Sciences – Electricity and I&S – Industrial Revolution", st.units.map((u) => u.label).sort().join("|") === "I&S – Industrial Revolution|Sciences – Electricity", st.units.map((u) => u.label).join("|"));
  check("…and links between related concepts", st.links.length >= 4);
  check("…flashcards came along", by("Ohm's law")?.flashcards.length === 2);

  // ---------- The concept map ----------
  await km.reload();
  await until(() => km.evaluate(() => window.__concepts?.ready && window.__concepts.nodes?.length >= 8), 10000);
  let nodes = await km.evaluate(() => window.__concepts.nodes);
  check(`the mind map draws every concept (${nodes.length} nodes, layout ${await km.evaluate(() => window.__concepts.layout)})`, nodes.length === 8 && (await km.locator(".km-node.c").count()) === 8);
  check("…coloured by mastery: all new, so all weak and red-ish", nodes.every((n) => n.level === "weak" && /^#ff/.test(n.fill)), JSON.stringify(nodes.map((n) => n.fill)));
  check("…sized by sources (Resistance with 2 sources is bigger than Voltage with 1)", nodes.find((n) => n.name === "Resistance").r > nodes.find((n) => n.name === "Voltage").r);
  check("…with dashed threads for related concepts and hub nodes for subjects and units", (await km.locator(".km-link").count()) >= 4 && (await km.locator(".km-node.hub").count()) >= 5);
  const ohm = by("Ohm's law");
  await km.locator(`.km-node[data-id="${ohm.id}"]`).click({ force: true });
  await until(() => km.evaluate((id) => window.__concepts.panelOpen === id, ohm.id), 4000);
  const panelText = await km.locator("#km-panel").innerText();
  check("clicking a node opens the side panel with its summary and sources", /Ohm's law/.test(panelText) && /V = IR/.test(panelText) && (await km.locator("#km-sources .km-src").count()) >= 1 && /Sources \(1\)/i.test(panelText), panelText.slice(0, 400));
  check("…its flashcards, and Quiz me / Explain with Show me", (await km.locator(".km-flip").count()) === 2 && (await km.locator("#km-quiz").isVisible()) && (await km.locator("#km-explain").isVisible()));
  await km.locator(".km-flip").first().click();
  check("…a flashcard flips", await km.locator(".km-flip.on").count() === 1);
  await sleep(1200);
  await km.locator(".km-stage").screenshot({ path: path.join(shots, "01-concept-map.png") });
  await km.screenshot({ path: path.join(shots, "02-concept-map-page.png") });
  // The Electricity unit's own map.
  const elec = st.units.find((u) => u.label === "Sciences – Electricity");
  await km.locator(`.km-tab[data-unit="${elec.id}"]`).click();
  await sleep(900);
  check("a unit's own map shows only its concepts", (await km.evaluate(() => window.__concepts.nodes.length)) === 5);
  await km.locator(".km-stage").screenshot({ path: path.join(shots, "03-concept-map-unit.png") });

  // ---------- recordResult through a quiz: the node's colour changes ----------
  const before = (await km.evaluate(() => window.__concepts.nodes)).find((n) => n.id === ohm.id);
  await km.locator(`.km-node[data-id="${ohm.id}"]`).click({ force: true });
  await km.click("#km-quiz");
  if (await until(async () => (await km.locator("#km-here").count()) > 0, 2500)) await km.click("#km-here"); // the tutor (electron/tutor.js) took over: quiz here instead
  const quizShown = await until(async () => (await km.locator(".km-opt").count()) === 12, 8000);
  check("Quiz me writes a quick quiz in the panel (in the panel, or handed to the tutor with \"quiz me here\")", !!quizShown, await km.locator("#km-quizbox").innerText().catch(() => ""));
  for (let i = 0; i < 3; i++) { await km.locator(`.km-opt[data-q="${i}"][data-o="0"]`).click(); await sleep(150); }
  const after = await until(async () => { const n = (await km.evaluate(() => window.__concepts.nodes)).find((x) => x.id === ohm.id); return n && n.fill !== before.fill ? n : null; }, 6000);
  check(`a perfect quiz (recordResult) changes the node's colour (${before.fill} → ${after?.fill}, mastery ${before.mastery} → ${after?.mastery})`, !!after && after.mastery > before.mastery && seen.quiz === 1);
  await km.locator(`.km-node[data-id="${ohm.id}"]`).click({ force: true });
  await km.click("#km-quiz"); if (await until(async () => (await km.locator("#km-here").count()) > 0, 2500)) await km.click("#km-here"); await until(async () => (await km.locator(".km-opt").count()) === 12, 8000);
  for (let i = 0; i < 3; i++) { await km.locator(`.km-opt[data-q="${i}"][data-o="0"]`).click(); await sleep(150); }
  await km.click("#km-knew").catch(() => {});
  const strong = await until(async () => (await km.evaluate(() => window.__concepts.nodes)).find((x) => x.id === ohm.id && x.level !== "weak"), 6000);
  check(`…and more right answers take it out of the red (${strong?.level}, ${strong?.fill})`, !!strong);
  await sleep(900);
  await km.locator(".km-stage").screenshot({ path: path.join(shots, "04-concept-map-after-quiz.png") });
  const md = await km.evaluate(async () => { const t = JSON.parse(document.querySelector("#km-boot").textContent).token; return (await (await fetch("ghost://concepts/api", { method: "POST", body: new URLSearchParams({ t, data: JSON.stringify({ op: "markdown" }) }) })).json()).markdown; });
  check("Export Markdown lists units, concepts, mastery and sources", /## Sciences – Electricity/.test(md) && /### Ohm's law — \d+%/.test(md) && md.includes(`${web}/ohm`), md.slice(0, 300));

  // ---------- The memory palace ----------
  await go(ui, "ghost://palace");
  const pl = await pageWhere((h) => h.startsWith("ghost://palace"), 12000);
  await until(() => pl.evaluate(() => window.__palace?.ready), 15000);
  const info = await pl.evaluate(() => ({ gl: window.__palace.gl, orbs: window.__palace.orbs.length, wings: window.__palace.wings, err: window.__palace.error, list: window.__palace.list, canvas: !!document.querySelector("#pl-canvas:not([hidden])") }));
  if (info.gl) {
    check(`ghost://palace renders a WebGL canvas with an orb per concept (${info.orbs} orbs, wings: ${info.wings?.join(", ")})`, info.canvas && info.orbs === 8 && info.wings.length === 2, JSON.stringify(info));
    const frames = await until(async () => (await pl.evaluate(() => window.__palace.frames)) > 5, 6000);
    check("…and it's drawing frames", !!frames);
    const orbColor = await pl.evaluate((id) => window.__palace.colorOf(id), ohm.id);
    const weakColor = await pl.evaluate((id) => window.__palace.colorOf(id), by("Voltage").id);
    check(`…orbs coloured by mastery (Ohm's law ${orbColor} vs weak Voltage ${weakColor})`, orbColor !== weakColor && /^#ff/.test(weakColor));
    const ghostOn = await until(() => pl.evaluate(() => window.__palace.ghost), 8000);
    check(`…the ghost buddy (2D) floats alongside, in the current outfit (${await pl.evaluate(() => JSON.stringify(window.__palace.outfit ?? window.__palace.ghostError))})`, !!ghostOn && (await pl.evaluate(() => (window.__palace.outfit ?? []).includes("grad-cap"))));
    check(`…and offers to review the red ones ("${await pl.evaluate(() => window.__palace.bubble)}")`, /review the red ones/i.test(await pl.evaluate(() => window.__palace.bubble ?? "")));
    // Screenshots: overview (orbit), then walking up to the Electricity pedestal.
    await pl.evaluate(() => window.__palace.view({ mode: "orbit", orbit: { yaw: 0.35, pitch: 0.42, dist: 21 } }));
    await sleep(1500);
    await pl.screenshot({ path: path.join(shots, "05-palace-overview.png") });
    await pl.evaluate((id) => window.__palace.lookAt(id), by("Resistance").id);
    await sleep(1500);
    await pl.screenshot({ path: path.join(shots, "06-palace-walk.png") });
    const clicked = await pl.evaluate((id) => window.__palace.clickOrb(id), by("Resistance").id);
    check("clicking an orb (test hook through the real pick path) opens its glass card", clicked === true && await until(async () => (await pl.locator("#pl-card").isVisible()) && /Resistance/.test(await pl.locator("#pl-card").innerText()), 4000), JSON.stringify(clicked));
    check("…with notes, sources and Quiz me", /notes/i.test(await pl.locator("#pl-card").innerText()) && (await pl.locator("#pl-card .pl-src").count()) === 2 && await pl.locator("#pl-quiz").isVisible());
    await sleep(900);
    await pl.screenshot({ path: path.join(shots, "07-palace-card.png") });
    await pl.evaluate((id) => window.__palace.openCard(id), ohm.id);
    await pl.locator(".pl-flip").first().click();
    await sleep(900);
    check("…flashcards flip on the card", await pl.locator(".pl-flip.on").count() === 1);
    await pl.screenshot({ path: path.join(shots, "08-palace-flashcard.png") });
    await pl.keyboard.press("Escape");
    const idle = await pl.evaluate(() => window.__palace.fps);
    check(`…frame rate stays capped (${idle} fps measured)`, idle <= 66);
    await pl.locator("#pl-listbtn").click();
  } else {
    check(`no WebGL here: the list fallback shows instead (${info.err})`, info.list === true);
  }
  await until(() => pl.evaluate(() => window.__palace.listItems === 8), 4000);
  check("the list view lists every concept", (await pl.locator("#pl-list [data-id]").count()) === 8);
  await pl.locator(`#pl-list [data-id="${by("Voltage").id}"]`).click();
  check("…and opens the card from the list", /Voltage/.test(await pl.locator("#pl-card").innerText()));
  await pl.screenshot({ path: path.join(shots, "09-palace-list.png") });
  await pl.locator("#pl-listbtn").click();

  // ---------- Forget ----------
  await go(ui, "ghost://concepts");
  km = await pageWhere((h) => h.startsWith("ghost://concepts"), 12000);
  await until(() => km.evaluate(() => window.__concepts?.ready && window.__concepts.nodes?.length > 0), 8000);
  const volt = by("Voltage");
  await km.locator('.km-tab[data-unit="all"]').click().catch(() => {});
  await km.locator(`.km-node[data-id="${volt.id}"]`).click({ force: true });
  await km.click("#km-forget"); await km.click("#km-forget");
  const gone = await until(async () => !(await kstate(km)).concepts.some((c) => c.id === volt.id), 5000);
  check("Forget this concept removes it", !!gone);
  check("…from the map", !!(await until(async () => (await km.locator(`.km-node[data-id="${volt.id}"]`).count()) === 0, 4000)));
  check("…and its links", !(await kstate(km)).links.some((l) => l.a === volt.id || l.b === volt.id));
  await go(ui, "ghost://palace");
  const pl2 = await pageWhere((h) => h.startsWith("ghost://palace"), 12000);
  await until(() => pl2.evaluate(() => window.__palace?.ready), 10000);
  check("…and from the palace", !(await pl2.evaluate(() => window.__palace.orbs.map((o) => o.id))).includes(volt.id) && (await pl2.evaluate(() => window.__palace.orbs.length || window.__palace.listItems)) === 7);

  // ---------- Hub, palette ----------
  await go(ui, "ghost://settings?g=ai");
  const hub = await pageWhere((h) => h.startsWith("ghost://settings"), 10000);
  await sleep(600);
  const hubText = await hub.evaluate(() => document.body.innerText);
  check("the settings hub lists Concept map and Memory palace", /Concept map/.test(hubText) && /Memory palace/.test(hubText));
  await ui.click("#address"); await ui.keyboard.press("Escape"); await ui.keyboard.press("Control+k");
  const pal = await pageWhere((h) => h.endsWith("ui/palette.html"), 8000);
  if (pal) {
    const found = await until(async () => {
      if ((await pal.inputValue("#q")) !== "memory palace") await pal.fill("#q", "memory palace");
      const t = await pal.evaluate(() => [...document.querySelectorAll("#list [role=option] .pal-title")].map((e) => e.textContent).join("|"));
      return /Walk through your study palace/.test(t) ? t : null;
    }, 6000);
    check("the palette finds \"Walk through your study palace\" for \"memory palace\"", !!found);
    const tag = await pal.evaluate(() => [...document.querySelectorAll("#list [role=option]")].find((e) => /memory palace/.test(e.textContent))?.querySelector(".pal-tag")?.textContent);
    check(`…in its group (${tag})`, tag === "Create");
    await pal.keyboard.press("Escape");
  } else check("the palette opens", false);

  // ---------- Forget everything ----------
  await go(ui, "ghost://concepts");
  km = await pageWhere((h) => h.startsWith("ghost://concepts"), 12000);
  await until(() => km.evaluate(() => window.__concepts?.ready), 8000);
  await km.locator("#km-settings summary").click();
  await km.click("#km-forget-all"); await km.click("#km-forget-all");
  const empty = await until(async () => { const s = await kstate(km); return s.concepts.length === 0 && s.units.length === 0 ? s : null; }, 5000);
  check("Forget everything empties it (the switch stays on)", !!empty && empty.enabled === true);
  await go(ui, "ghost://palace");
  const pl3 = await pageWhere((h) => h.startsWith("ghost://palace"), 12000);
  await until(() => pl3.evaluate(() => window.__palace?.ready), 10000);
  await sleep(1500);
  check("an empty palace shows the hall with an onboarding hint", await pl3.locator("#pl-onboard").isVisible() && /Your palace is empty/.test(await pl3.locator("#pl-onboard").innerText()));
  await pl3.screenshot({ path: path.join(shots, "10-palace-empty.png") });
} catch (err) {
  failures++;
  console.log("FAIL (error)", err?.stack ?? err);
  console.log(appLog.join("").slice(-1500));
} finally {
  for (const b of conns) await b.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
console.log(`\nScreenshots: ${shots}`);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll knowledge e2e checks passed");
process.exit(failures ? 1 : 0);
