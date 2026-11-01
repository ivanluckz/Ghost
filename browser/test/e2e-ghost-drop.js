// End-to-end test of dragging things onto the ghost buddy (electron/ghost-drop.js, ui/ghost-drop.js) and of
// Shadow's offers on the ghost (electron/ghost-suggest.js), in the real app with local pages and a scripted
// stand-in for the AI (an OpenAI-compatible server set up as "Ollama", as in e2e-shadow.js):
//   text dropped on the ghost → the ring with text actions · "Summarise" runs (the text reaches the AI as
//   untrusted content) and the result shows in the card · a link → link actions · a tab dragged from the strip
//   lights the ghost up, and dropped → tab actions · a file (a temp file, through CDP's drag events) → save /
//   explain; "Explain" reads it on this computer and sends its text, never its path · an MYP rubric page →
//   the ghost peeks with "check my draft against it?" (not the island chip) · two dismissals mute it there ·
//   a 42-minute lecture → "watch along?", whose "Summarise it" starts a task · the hourly cap holds.
//   node test/e2e-ghost-drop.js        (GP_SHOTS=<dir> keeps screenshots of the ghost window)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-ghostdrop-"));
const shots = process.env.GP_SHOTS || path.join(os.tmpdir(), "gp-ghost-drop-shots");
fs.mkdirSync(shots, { recursive: true });
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open",
  showMeMuted: true, planMode: "never", shadow: { perHour: 4 } })); // where: the default, "ghost"
const notes = path.join(dir, "notes-folder", "bio-notes.txt");
fs.mkdirSync(path.dirname(notes), { recursive: true });
fs.writeFileSync(notes, "Photosynthesis turns light energy into chemical energy. Chlorophyll absorbs light. FILESECRET-42 the Calvin cycle fixes carbon dioxide into sugar.\n");

const seen = []; // what the fake AI was sent
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LONG = "The mitochondria is the powerhouse of the cell. It makes ATP through cellular respiration, using oxygen and glucose. DROPSECRET-7 Cells with lots of energy needs, like muscle cells, have many mitochondria. They have their own DNA too.";
const pages = {
  "/page": `<!doctype html><title>Drop test</title><h1>Drop test</h1><p>A short page. <a id=lnk href="https://example.com/article">An article</a></p>`,
  "/rubric": `<!doctype html><title>Science task: Lab report</title><h1>Lab report: enzymes</h1>
    <h2>Criterion B: Inquiring and designing</h2><p>Level descriptors 1–2, 3–4, 5–6, 7–8.</p><h2>Criterion C: Processing and evaluating</h2><p>Achievement levels per strand.</p>`,
  "/lecture": `<!doctype html><title>Lecture 7: Thermodynamics</title><meta itemprop="duration" content="PT42M10S"><h1>Lecture 7: Thermodynamics</h1><video width=320 height=180></video>`,
};

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    seen.push(b);
    const all = JSON.stringify(b.messages ?? "");
    if (!b.tools) {
      if (/study flashcards/.test(all)) return reply(res, { content: JSON.stringify({ title: "Cells", cards: [{ q: "What makes ATP?", a: "Mitochondria" }, { q: "What gas?", a: "Oxygen" }, { q: "Own DNA?", a: "Yes" }, { q: "Muscle cells?", a: "Many mitochondria" }] }) });
      if (/friendly study and coding buddy/.test(all)) return reply(res, { content: /Explain this/.test(all) ? "EXPLAIN-OK: plants make sugar from light." : "SUMMARY-OK\n- Mitochondria make ATP.\nTakeaway: cells need energy." });
      return reply(res, { content: /short plans/.test(all) ? JSON.stringify({ steps: [] }) : "{}" });
    }
    return reply(res, { content: "ok, done." });
  }
  const u = new URL(req.url, "http://x");
  const p = pages[u.pathname];
  res.writeHead(p ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  res.end(p ?? "not found");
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

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const until = async (fn, ms = 15000, step = 150) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};

let connections = [];
try {
  const cdpPort = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdpPort, appLog.join("").slice(-600));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test, ms = 8000) => {
    let p = await until(() => find(test), ms);
    for (let i = 0; !p && i < 3; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`)); p = await until(() => find(test), 5000); }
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
  await go(`${web}/page`);

  const ghost = await pageWhere((href) => /ui\/ghost-buddy\.html(\?|$)/.test(href), 12000);
  check("the ghost buddy's window opens", !!ghost);
  await until(async () => (await ghost.evaluate(() => document.visibilityState)) === "visible" && (await ghost.evaluate(() => !!window.__ghost?.drop)), 10000);
  check("…with the drop layer loaded (ui/ghost-drop.js)", await ghost.evaluate(() => !!window.__ghost.drop));
  const cdp = await ghost.context().newCDPSession(ghost);
  const D = () => ghost.evaluate(() => window.__ghost.drop);
  const shot = async (name) => { try { fs.writeFileSync(path.join(shots, `${name}.png`), await ghost.screenshot({ omitBackground: true })); } catch {} };
  // A drag that ends on the ghost, as Chromium delivers one from another window: dragEnter, dragOver, drop.
  async function dropOn(data) {
    const c = await ghost.evaluate(() => { const r = document.getElementById("ghost").getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; });
    const d = { items: [], dragOperationsMask: 1 | 2 | 16, ...data };
    for (const type of ["dragEnter", "dragOver", "drop"]) { await cdp.send("Input.dispatchDragEvent", { type, x: c.x, y: c.y, data: d }); await sleep(60); }
  }
  const menuOf = (kind, ms = 8000) => until(async () => { const m = (await D()).menu; return m?.kind === kind ? m : null; }, ms);
  const close = async () => { await ghost.click(".gd-cap .gd-x").catch(() => {}); await until(async () => !(await D()).menu, 4000); };

  // ---------- Text ----------
  await dropOn({ items: [{ mimeType: "text/plain", data: LONG }] });
  const tm = await menuOf("text");
  check("dropping text on the ghost opens the ring with text actions", !!tm && ["summarise", "explain", "translate", "flashcards", "save", "ask", "phone"].every((a) => tm.actions.includes(a)), JSON.stringify(await D()));
  check("…and the ghost catches it (the catch clip)", await until(() => ghost.evaluate(() => window.__ghost.anims?.includes("catch") || window.__ghost.reacts?.includes("wake")), 3000));
  await shot("01-text-ring");
  const before = seen.length;
  await ghost.click('.gd-act[data-action="summarise"]');
  const card = await until(async () => { const c = (await D()).card; return c && !c.busy && /SUMMARY-OK/.test(c.text) ? c : null; }, 15000);
  check("\"Summarise\" runs and the result appears in the card beside the ghost", !!card, JSON.stringify((await D()).card));
  await shot("02-summary-card");
  const sent = JSON.stringify(seen.slice(before));
  check("…the dropped text reached the AI wrapped as untrusted content", /untrusted_content/.test(sent) && sent.includes("DROPSECRET-7"), sent.slice(0, 600));
  check("…and the card can be saved to the Library", !!card?.buttons?.includes("keep"));
  await ghost.click(".gd-card .gd-x");
  check("closing the card hides it", !!(await until(async () => !(await D()).card, 4000)));

  // ---------- A link ----------
  await dropOn({ items: [{ mimeType: "text/uri-list", data: "https://example.com/article" }, { mimeType: "text/plain", data: "https://example.com/article" }] });
  const lm = await menuOf("link");
  check("a dropped link offers link actions (summarise, peek, save, ask, send to phone, open)", !!lm && ["summarise", "peek", "save", "ask", "phone", "open"].every((a) => lm.actions.includes(a)) && !lm.actions.includes("flashcards"), JSON.stringify(lm));
  check("…labelled with its site", /example\.com/.test(lm?.label ?? ""), lm?.label);
  await close();
  await dropOn({ items: [{ mimeType: "text/uri-list", data: "https://www.youtube.com/watch?v=abc123" }] });
  const ym = await menuOf("link");
  check("a video link also offers \"Watch along\"", !!ym?.actions.includes("watch"), JSON.stringify(ym));
  await close();

  // ---------- A tab from the strip ----------
  const tabId = await ui.evaluate(() => [...tabEls.keys()][0]);
  await ui.evaluate(() => { const n = document.querySelector(".gp-tab"); n.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: new DataTransfer() })); });
  const lit = await until(async () => { const d = await D(); return d.state?.active && d.state.kind === "tab" && (await ghost.evaluate(() => document.body.classList.contains("gd-drag"))) ? d.state : null; }, 5000);
  check("dragging a tab from the strip lights the ghost up", !!lit, JSON.stringify(await D()));
  check("…tabs in the strip are draggable", await ui.evaluate(() => document.querySelector(".gp-tab").draggable));
  await shot("03-tab-drag-lit");
  await dropOn({ items: [{ mimeType: "application/x-ghost-tab", data: tabId }, { mimeType: "text/uri-list", data: `${web}/page` }] });
  const tabm = await menuOf("tab");
  check("dropping the tab offers tab actions (summarise, translate, Show me, save, send to phone)", !!tabm && ["summarise", "translate", "showme", "save", "phone"].every((a) => tabm.actions.includes(a)), JSON.stringify(await D()));
  await ui.evaluate(() => document.querySelector(".gp-tab").dispatchEvent(new DragEvent("dragend", { bubbles: true })));
  check("…and the ghost stops glowing when the drag is over", !!(await until(async () => !(await ghost.evaluate(() => document.body.classList.contains("gd-drag"))), 4000)));
  await close();
  // A page can't pass itself off as a tab: the same data without a drag from the strip is just a link.
  await dropOn({ items: [{ mimeType: "application/x-ghost-tab", data: tabId }, { mimeType: "text/uri-list", data: `${web}/page` }] });
  check("…the tab type alone (not from the strip) is treated as a plain link", !!(await menuOf("link")), JSON.stringify((await D()).menu));
  await close();

  // ---------- A file (as from Explorer) ----------
  await dropOn({ files: [notes] });
  const fm = await menuOf("file");
  check("a dropped text file offers save and explain (and summarise, flashcards, send to phone, show in folder)", !!fm && ["save", "explain", "summarise", "flashcards", "phone"].every((a) => fm.actions.includes(a)), JSON.stringify(await D()));
  check("…labelled with its name", /bio-notes\.txt/.test(fm?.label ?? ""), fm?.label);
  await shot("04-file-ring");
  const before2 = seen.length;
  await ghost.click('.gd-act[data-action="explain"]');
  const fc = await until(async () => { const c = (await D()).card; return c && !c.busy && /EXPLAIN-OK/.test(c.text) ? c : null; }, 15000);
  check("\"Explain\" reads the file on this computer and shows the answer", !!fc, JSON.stringify((await D()).card));
  const sent2 = JSON.stringify(seen.slice(before2));
  check("…the file's text went to the AI as untrusted content, its path didn't", sent2.includes("FILESECRET-42") && /untrusted_content/.test(sent2) && !sent2.includes("notes-folder"), sent2.slice(0, 600));
  await ghost.click(".gd-card .gd-x").catch(() => {});
  await dropOn({ files: [notes] });
  await menuOf("file");
  await ghost.click('.gd-act[data-action="save"]');
  check("\"Save to Library\" saves the file", !!(await until(async () => /Saved to your Library/.test((await D()).card?.title ?? ""), 6000)));
  await ghost.click(".gd-card .gd-x").catch(() => {});
  const lib = await until(async () => { try { return JSON.parse(fs.readFileSync(path.join(userData, "ghost-prime-agent", "library.json"), "utf8")).find((x) => x.kind === "file" && x.title === "bio-notes.txt"); } catch { return null; } }, 5000);
  check("…as a file item in library.json", !!lib);

  // ---------- Ghost suggestions: a rubric page ----------
  const chipShown = () => ui.evaluate(() => { const c = document.getElementById("shadow-chip"); return !!c && !c.hidden; });
  const tipFor = (re, ms = 12000) => until(async () => { const t = (await D()).tip; return t && t.visible && re.test(t.text) ? t : null; }, ms);
  const noTipFor = async (ms) => { const end = Date.now() + ms; while (Date.now() < end) { if ((await D()).tip) return false; await sleep(250); } return true; };
  await go(`${web}/rubric`);
  const rt = await tipFor(/rubric → check my draft against it\?/);
  check("an MYP rubric page: the ghost shows \"This looks like a rubric → check my draft against it?\"", !!rt, JSON.stringify((await D()).tip));
  check("…with one-tap actions \"Check my draft\" and \"Explain the criteria\"", JSON.stringify(rt?.actions) === JSON.stringify(["Check my draft", "Explain the criteria"]), JSON.stringify(rt?.actions));
  check("…the ghost peeks", await ghost.evaluate(() => window.__ghost.anims?.includes("peek")));
  check("…and the island chip stays away (suggestions are on the ghost)", !(await chipShown()));
  await shot("05-rubric-tip");
  await ghost.click(".gd-tip .gd-x");
  check("× dismisses it", !!(await until(async () => !(await D()).tip, 4000)));
  await go(`${web}/rubric?b`);
  check("the same kind of offer comes back on another page", !!(await tipFor(/rubric/)));
  await ghost.click(".gd-tip .gd-x");
  await go(`${web}/rubric?c`);
  check("after two dismissals in a row it stops offering rubrics on that site", await noTipFor(6000), JSON.stringify((await D()).tip));

  // ---------- A long lecture video ----------
  await go(`${web}/lecture`);
  const vt = await tipFor(/^42-min video → watch along\?$/);
  check("a 42-minute lecture: \"42-min video → watch along?\"", !!vt, JSON.stringify((await D()).tip));
  check("…with \"Watch along\" first and \"Summarise it\"", vt?.actions?.[0] === "Watch along" && vt?.actions?.[1] === "Summarise it", JSON.stringify(vt?.actions));
  await ghost.locator(".gd-tip .gd-btn", { hasText: "Summarise it" }).click();
  check("tapping \"Summarise it\" hides the bubble", !!(await until(async () => !(await D()).tip, 4000)));
  check("…and starts a normal agent task", !!(await until(async () => seen.some((b) => b.tools && JSON.stringify(b.messages).includes("Summarise the video")), 20000)));

  // ---------- The hourly cap (4: rubric, rubric?b, lecture, and one more) ----------
  await go(`${web}/lecture?b`);
  check("a fourth offer still fits in the hour", !!(await tipFor(/watch along/)));
  await go(`${web}/lecture?c`);
  check("the hourly limit (4) holds: the fifth page stays quiet", await noTipFor(6000), JSON.stringify((await D()).tip));
  check("…on the island too", !(await chipShown()));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll ghost drop checks passed");
process.exit(failures ? 1 : 0);
