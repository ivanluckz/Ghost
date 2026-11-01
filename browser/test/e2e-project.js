// End-to-end test of the Personal Project process journal (electron/project.js, src/project-journal.js)
// in the real app, with two local web servers as "research sources" (one allowed, one not). No AI:
//   off until a project exists · project setup · allow a site · turn logging on · visits logged with
//   active time, a search, citation metadata · the other site isn't logged · a highlight and a Library
//   save appear (Library: title only) · the gentle island nudge · criteria/ATL tags and the student's
//   reflection persist · a quick note · APA/MLA citations on the Sources tab · Markdown and PDF export
//   (evidence + the student's words, nothing AI-written, no suggested questions) · screenshot · Forget everything.
//   node test/e2e-project.js      (GP_SHOTS=<dir> keeps the screenshots there)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-project-e2e-"));
const userData = path.join(dir, "profile");
const dl = path.join(dir, "dl");
const shots = process.env.GP_SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), "gp-project-shots-"));
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false }));

const page = (title, body, meta = "") => `<!doctype html><html><head><title>${title}</title>${meta}</head><body style="font:18px sans-serif;margin:60px">${body}</body></html>`;
const allowedSite = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/bees") return res.end(page("Why bees matter", "<h1>Why bees matter</h1><p>Bees pollinate a third of our food.</p>",
    `<meta name="author" content="Jane Q. Doe"><meta property="article:published_time" content="2024-03-05T10:00:00Z"><meta property="og:site_name" content="Bee Science Weekly">`));
  if (u.pathname === "/hives") return res.end(page("How solitary bees nest", "<p style='margin:80px 40px'>Note this: <span id=t>solitary bees nest in hollow stems</span> and old beetle holes.</p>",
    `<meta name="citation_author" content="Smith, John"><meta name="citation_author" content="Lee Wong"><meta name="citation_publication_date" content="2022/06/01"><meta property="og:site_name" content="Bee Lab">`));
  if (u.pathname === "/search") return res.end(page("Search results", `<p>Results for ${u.searchParams.get("q")}</p>`));
  res.end(page("Home", "<p>home</p>"));
});
const otherSite = http.createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(page("Gaming news SECRETPAGE", "<p>not research</p>")); });
await new Promise((r) => allowedSite.listen(0, "127.0.0.1", r));
await new Promise((r) => otherSite.listen(0, "127.0.0.1", r));
const host = `127.0.0.1:${allowedSite.address().port}`;
const web = `http://${host}`;
const other = `http://127.0.0.1:${otherSite.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: dl, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_OPEN_SHADOW: "1",
    GP_PROJECT_TICK_MS: "250", GP_PROJECT_IDLE_S: "100000000", GP_PROJECT_NUDGE_MS: "1500", GP_PROJECT_NUDGE_MIN_AGE_MS: "0" },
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
const findFile = (name) => { const f = fs.readdirSync(userData, { recursive: true }).find((p) => String(p).endsWith(name)); return f ? path.join(userData, f) : null; };
const journal = () => { try { return JSON.parse(fs.readFileSync(findFile("pp-journal.json"), "utf8")); } catch { return null; } };

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`));
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test) => {
    let p = await until(() => find(test), 8000);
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
    await until(async () => (await work.evaluate(() => location.href)).replace(/\/$/, "").startsWith(url.replace(/\/$/, "").replace(/#.*/, "")));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    return work;
  };
  const text = (p) => p.locator("body").innerText();

  // ---------- Nothing before a project ----------
  await go(`${web}/bees`);
  await sleep(800);
  check("nothing is logged before a project exists", !(journal()?.events?.length));
  let pp = await go("ghost://project");
  check("ghost://project shows setup and the integrity rule", await until(async () => /Your words, your work[\s\S]*never writes your reflections or your report[\s\S]*Set up your Personal Project/.test(await text(pp))), await text(pp).catch(() => ""));

  // ---------- Setup, a site, logging on ----------
  await pp.fill("input[name=title]", "A bee hotel for the school garden");
  await pp.fill("textarea[name=goal]", "Learn how solitary bees nest and what they need");
  await pp.fill("textarea[name=product]", "A bee hotel with 20 nesting tubes");
  await pp.selectOption("select[name=context]", "Globalization and sustainability");
  await pp.fill("textarea[name=criteria]", "At least 5 tubes used by June\nSurvives a winter outdoors");
  const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  const past = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
  await pp.fill("textarea[name=milestones]", `${past} Choose my topic\n${soon} Finish research plan`);
  await pp.click("#pp-save");
  check("project saved, then asks for sites", await until(async () => /Project saved[\s\S]*Sites to log/i.test(await text(pp))), await text(pp).catch(() => ""));
  check("…stored with criteria and milestones", !!(await until(async () => journal()?.project?.criteria?.length === 2 && journal().project.milestones.length === 2 && journal().logging === false, 4000)));
  await pp.fill("input[name=host]", host);
  await pp.click("button:has-text('Add site')");
  check("the site is on the list", await until(async () => (await text(pp)).includes(host)));
  await pp.locator("a", { hasText: "Turn logging on" }).first().click();
  check("logging on", await until(async () => journal()?.logging === true));
  let nudged = false; // the island pops for a few seconds: watch for it from now on
  const watchNudge = setInterval(async () => { if (!nudged) nudged = await ui.evaluate(() => /research sessions? this week\. Add a reflection when you're ready\?/.test(document.body.innerText)).catch(() => false); }, 150);

  // ---------- Visits, a search, a site not on the list ----------
  await go(`${web}/bees`); await sleep(1500);
  await go(`${web}/search?q=solitary+bee+nesting`); await sleep(400);
  await go(`${other}/gaming`); await sleep(1200);
  const hl = await go(`${web}/hives`); await sleep(1200);
  const box = await hl.locator("#t").boundingBox();
  await hl.mouse.move(box.x + 1, box.y + box.height / 2);
  await hl.mouse.down();
  await hl.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 8 });
  await hl.mouse.up();
  const bar = hl.locator("gp-page-tools .bar");
  await until(async () => bar.isVisible());
  await bar.locator("button").first().click();
  await until(async () => (await hl.locator("mark[data-gp-hl]").count()) > 0);
  // A Library save while the research page is in front (the sidebar's "Save to library").
  await ui.evaluate(() => window.api.send("library:save", { title: "Bee notes from chat", text: "AI-WRITTEN SUMMARY XYZZY: bees are great." }));
  await sleep(800);
  await go("ghost://project"); // leaving the page ends the visit
  let j = await until(async () => { const x = journal(); return x?.events?.some((e) => e.kind === "library") && x; }, 6000) || journal();
  const visits = j.events.filter((e) => e.kind === "visit");
  const bees = visits.find((e) => e.url.endsWith("/bees"));
  check("visits on the allowed site are logged with titles", !!bees && bees.title === "Why bees matter" && visits.some((e) => e.url.endsWith("/hives")), JSON.stringify(j.events).slice(0, 900));
  check("…with active time", bees?.dur >= 500, JSON.stringify(bees));
  check("the search is logged", j.events.some((e) => e.kind === "search" && e.q === "solitary bee nesting"));
  check("the site that isn't on the list is not logged", !JSON.stringify(j).includes("SECRETPAGE") && !j.events.some((e) => e.url?.startsWith(other)));
  check("the highlight is logged", j.events.some((e) => e.kind === "highlight" && /solitary bees nest in hollow stems/.test(e.text)));
  check("the Library save is logged, title only", j.events.some((e) => e.kind === "library" && e.title === "Bee notes from chat") && !JSON.stringify(j).includes("XYZZY"));
  check("citation metadata read from the page", j.sources[`${web}/bees`]?.authors?.[0] === "Jane Q. Doe" && /^2024-03-05/.test(j.sources[`${web}/bees`].published) && j.sources[`${web}/bees`].site === "Bee Science Weekly", JSON.stringify(j.sources));

  // ---------- The gentle nudge ----------
  check("the island nudges gently", !!(await until(async () => nudged, 10000, 150)));
  clearInterval(watchNudge);
  check("…once a week at most", journal()?.lastNudgeAt > 0);

  // ---------- The journal: tags, a reflection, a note ----------
  pp = await go("ghost://project");
  check("the journal shows the day with evidence and sessions", await until(async () => /Logged evidence[\s\S]*Research session[\s\S]*Why bees matter[\s\S]*Searched[\s\S]*solitary bee nesting/i.test(await text(pp))), await text(pp).catch(() => ""));
  check("…and a reflection question", /A question to think about\s*\n?.*\?/i.test(await text(pp)));
  check("Ghost Render drew the milestone timeline and the chart", !!(await until(async () => (await pp.locator("#gr-host .gr-tl-item").count()) === 2 && (await pp.locator("#gr-host svg").count()) > 0, 6000)));
  const card = pp.locator(".dcard").first();
  await card.locator("input[name=crit][value=A]").check();
  await card.locator("input[name=atl][value=research]").check();
  await card.locator("input[name=atl][value=thinking]").check();
  await card.locator("textarea[name=reflection]").fill("MY OWN REFLECTION: dry tubes matter, so I'll add a roof to my design.");
  await card.locator("button:has-text('Save')").click();
  await until(async () => /Saved\./.test(await text(pp)));
  await until(async () => Object.keys(journal()?.days ?? {}).length, 4000);
  const today = Object.keys(journal().days)[0];
  check("criteria and ATL tags persist", journal().days[today]?.crit?.join() === "A" && journal().days[today].atl.join() === "research,thinking", JSON.stringify(journal().days));
  check("…and the reflection", /MY OWN REFLECTION/.test(journal().days[today]?.reflection));
  await pp.fill("input[name=text]", "Asked my supervisor about bamboo tubes.");
  await pp.click("button:has-text('Add note')");
  check("a quick note is saved", await until(async () => journal().notes.some((n) => /bamboo/.test(n.text))));
  pp = await go("ghost://project");
  check("tags show as checked after reload", await pp.locator(".dcard").first().locator("input[name=atl][value=research]").isChecked());
  await pp.setViewportSize?.({ width: 1280, height: 1500 }).catch(() => {});
  await sleep(600);
  await pp.screenshot({ path: path.join(shots, "journal.png"), fullPage: true });

  // ---------- Sources ----------
  pp = await go("ghost://project?view=sources");
  let st = await text(pp);
  check("APA 7 citation with retrieval date", /Doe, J\. Q\. \(2024, March 5\)\. Why bees matter\. Bee Science Weekly\. Retrieved \w+ \d+, \d{4}, from http:\/\/127/.test(st), st);
  check("…two authors from citation_author", /Smith, J\., & Wong, L\. \(2022, June 1\)\. How solitary bees nest\./.test(st), st);
  await pp.locator("a.seg", { hasText: "MLA 9" }).click();
  await until(async () => /Accessed/.test(await text(pp)));
  st = await text(pp);
  check("MLA 9 citation with the access date", /Doe, Jane Q\. "Why bees matter\." Bee Science Weekly, 5 Mar\. 2024, 127\.0\.0\.1:\d+\/bees\. Accessed \d+ \w+\.? \d{4}\./.test(st), st);
  await pp.screenshot({ path: path.join(shots, "sources.png"), fullPage: true });

  // ---------- Export ----------
  pp = await go("ghost://project?view=export");
  await pp.locator("a", { hasText: "Save as Markdown" }).click();
  const mdFile = await until(async () => fs.existsSync(dl) && fs.readdirSync(dl).find((f) => f.endsWith(".md")));
  const md = mdFile ? fs.readFileSync(path.join(dl, mdFile), "utf8") : "";
  check("Markdown export saved to Downloads", !!mdFile);
  check("…logged evidence and the student's writing, apart", md.includes("#### Logged evidence (recorded automatically)") && md.includes("#### Student's writing (my own words)")
    && md.indexOf("Logged evidence") < md.indexOf("MY OWN REFLECTION"), md.slice(0, 1500));
  check("…visits, the search, the highlight and the Library title", /Visited “Why bees matter”.*active/.test(md) && md.includes("solitary bee nesting") && md.includes("solitary bees nest in hollow stems") && md.includes("Bee notes from chat"));
  check("…the reflection and the note, word for word", md.includes("MY OWN REFLECTION: dry tubes matter, so I'll add a roof to my design.") && md.includes("Asked my supervisor about bamboo tubes."));
  check("…no AI-written text and no suggested questions", !md.includes("XYZZY") && !/A question to think about|What did you learn about your topic from/.test(md));
  check("…sources in MLA (the chosen style)", /## Sources \(MLA 9\)[\s\S]*Accessed/.test(md));
  await pp.locator("a", { hasText: "Save as PDF" }).first().click();
  const pdfFile = await until(async () => fs.readdirSync(dl).find((f) => f.endsWith(".pdf")), 20000);
  check("PDF export (printToPDF)", !!pdfFile && fs.readFileSync(path.join(dl, pdfFile)).subarray(0, 4).toString() === "%PDF", appLog.join("").slice(-500));
  const pr = await go(`ghost://project/print`).catch(() => null); // without a token: back to the page
  check("the printable view needs the page's token", /Process journal/.test(await text(pr ?? pp)));

  // ---------- Forget everything ----------
  pp = await go("ghost://project?view=privacy&confirm=all");
  await pp.locator(".confirm a", { hasText: "Forget everything" }).click();
  check("Forget everything wipes the journal", await until(async () => { const x = journal(); return x && !x.project && !x.events.length && !x.notes.length && !Object.keys(x.days).length && !x.allow.length && !x.logging; }));
  await go(`${web}/bees`); await sleep(800);
  check("…and nothing is logged afterwards", !journal().events.length);
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  allowedSite.close(); otherSite.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
console.log(`screenshots: ${shots}`);
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll process journal checks passed");
process.exit(failures ? 1 : 0);
