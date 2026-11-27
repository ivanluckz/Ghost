// Captures the browser for the hackathon cut (render with --comp hack): the real app on REAL websites
// (Wikipedia, GitHub, Hacker News, over this computer's internet connection), a throwaway profile,
// vertical tabs. The agent's moves are real (it opens the page, takes a snapshot of it, types into the
// real search box, clicks the real link); its words and Show me's visuals come from a scripted stand-in
// for the AI (hand-written GRS for Ghost Render), as in capture.mjs. Every agent step and every Show me
// line waits until this script has taken its frame.
//   node capture-hack.mjs            → shots-hack/ (layers, like capture.mjs)
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BLACK_HOLE, PHOTOSYNTHESIS } from "./showme-scenes.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BROWSER = path.resolve(HERE, "../../browser");
const SHOTS = path.join(HERE, "shots-hack");
const { chromium } = createRequire(path.join(BROWSER, "package.json"))("playwright");
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000, step = 200) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); } return null; };

// ---------- The scripted AI ----------
// Gates: the agent's steps and Show me's lines wait here until the capture has taken its frame.
const gates = { agent: [], visual: [] };
const wait = (kind) => new Promise((r) => gates[kind].push(r));
const open = (kind) => gates[kind].shift()?.();
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const textOf = (m) => (typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((p) => p.text ?? "").join("\n") : "");
// The last tool the agent ran in this task, and what it returned (a real page's snapshot, for refs).
function lastTool(msgs, at) {
  const after = msgs.slice(at + 1);
  const call = [...after].reverse().find((m) => m.role === "assistant" && m.tool_calls?.length);
  const result = [...after].reverse().find((m) => m.role === "tool");
  return { name: call?.tool_calls.at(-1).function.name ?? null, args: call ? JSON.parse(call.tool_calls.at(-1).function.arguments || "{}") : {}, out: textOf(result), n: after.filter((m) => m.role === "tool").length };
}
const refFor = (snap, re) => snap.split("\n").find((l) => re.test(l) && !/\(offscreen\)/.test(l))?.match(/^\[(e\d+)\]/)?.[1] ?? null;

const WIKI_ANSWER = `Black holes form when a **very massive star**, roughly twenty times the Sun or more, runs out of fuel. Its core collapses in a supernova, and if enough mass is left, gravity crushes it so far that not even light can get out. That boundary is the **event horizon**.

Want me to show you how it happens?`;
const GH_ANSWER = `**three.js** by mrdoob is the most-starred JavaScript 3D library in GitHub's 3D topic. It's MIT-licensed, runs on WebGL and WebGPU, and powers a huge share of the 3D you see on the web.`;

function agentTurn(task, msgs, at) {
  const t = lastTool(msgs, at);
  if (/black holes form/i.test(task)) {
    // Wikipedia's search page (its search box is always on screen, whatever the window's width): type, then click the result.
    const typed = msgs.slice(at + 1).some((m) => m.tool_calls?.some((c) => c.function.name === "type"));
    if (!t.name) return call("navigate", { url: "https://en.wikipedia.org/wiki/Special:Search" });
    if (t.name === "navigate" && /Black_hole/.test(t.args.url ?? "")) return call("read_article", { maxChars: 4000 }); // the fallback: straight to the article
    if (t.name === "navigate") return call("snapshot", {});
    if (t.name === "snapshot" && !typed) {
      // Wikipedia's search fields say role="combobox"/"searchbox" (the snapshot lists the role first).
      const input = t.n <= 3 ? refFor(t.out, /\] (input\[(search|text)\]|combobox|searchbox)\b/i) : null;
      console.log(`    snapshot: ${JSON.stringify(t.out.split("\n").filter((l) => /search/i.test(l)).slice(0, 4))} → ${input ?? "none"}`);
      return input ? call("type", { ref: input, text: "Black hole" }) : call("navigate", { url: "https://en.wikipedia.org/wiki/Black_hole" });
    }
    // Typed: press the page's own Search button (its ref is in the same snapshot), as a person would.
    if (t.name === "type") {
      const snap = textOf(msgs.slice(at + 1).filter((m) => m.role === "tool").at(-2));
      const button = refFor(snap, /\] (button|input\[submit\])\b[^\n]*"Search"/i);
      return button ? call("click", { ref: button }) : call("press_key", { key: "Enter" });
    }
    const clicks = msgs.slice(at + 1).filter((m) => m.tool_calls?.some((c) => c.function.name === "click")).length;
    if (t.name === "click" && clicks === 1 || t.name === "press_key") return call("snapshot", {}); // the results page
    if (t.name === "snapshot") { const link = refFor(t.out, /-> \/wiki\/Black_hole$/); return link ? call("click", { ref: link }) : call("navigate", { url: "https://en.wikipedia.org/wiki/Black_hole" }); }
    if (t.name === "click") return call("read_article", { maxChars: 4000 });
    return { content: WIKI_ANSWER };
  }
  if (/3D library/i.test(task)) {
    if (!t.name) return call("navigate", { url: "https://github.com/topics/3d?l=javascript" });
    if (t.name === "navigate") return call("snapshot", {});
    if (t.name === "snapshot") { const link = refFor(t.out, /-> \/mrdoob\/three\.js$/) ?? refFor(t.out, /"three\.js"/); return link ? call("click", { ref: link }) : call("navigate", { url: "https://github.com/mrdoob/three.js" }); }
    if (t.name === "click") return call("get_text", { selector: "#repository-container-header", maxChars: 1500 });
    return { content: GH_ANSWER };
  }
  if (/star it/i.test(task)) {
    if (!t.name) return call("request_approval", { action: "Star mrdoob/three.js on GitHub", details: "With your GitHub account. You can unstar it any time." });
    return { content: "Starred." };
  }
  if (/Hacker News/i.test(task)) return t.n < 40 ? (t.n % 2 ? call("scroll", { deltaY: 500 }) : call(t.n ? "get_text" : "navigate", t.n ? { maxChars: 3000 } : { url: "https://news.ycombinator.com/" })) : { content: "Done." };
  if (/James Webb/i.test(task)) return t.n < 40 ? (t.n % 2 ? call("scroll", { deltaY: 600 }) : call(t.n ? "read_article" : "navigate", t.n ? { maxChars: 3000 } : { url: "https://en.wikipedia.org/wiki/James_Webb_Space_Telescope" })) : { content: "Done." };
  return { content: "Hello." };
}

const ai = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "showcase-model" }] })); }
  if (!u.pathname.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body || "{}");
  const msgs = b.messages ?? [];
  if (!b.tools) {
    // Show me: Ghost Render's request. Stream the hand-written scene one line at a time, each line when the capture says.
    if (/Ghost Render/.test(textOf(msgs[0]))) {
      const q = textOf(msgs.at(-1));
      const lines = /photosynth/i.test(q) ? PHOTOSYNTHESIS : BLACK_HOLE;
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      for (const el of lines) {
        await wait("visual");
        const text = JSON.stringify(el) + "\n";
        for (let i = 0; i < text.length; i += 24) { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + 24) } }] })}\n\n`); await sleep(25); }
      }
      res.write("data: [DONE]\n\n");
      return res.end();
    }
    return reply(res, { content: "Black holes" }); // small jobs: a chat title and the like
  }
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  if (/black holes form|3D library/i.test(task)) await wait("agent"); else await sleep(/star it/i.test(task) ? 1200 : 2600);
  reply(res, agentTurn(task, msgs, at));
});
await new Promise((r) => ai.listen(0, "127.0.0.1", r));
const AI = `http://127.0.0.1:${ai.address().port}/v1`;

// A screenshot that can't hang the run (a real page mid-navigation sometimes never answers): a few tries.
async function grab(page, file, opts = {}) {
  for (let i = 0; i < 4; i++) { try { await page.screenshot({ path: file, timeout: 12000, ...opts }); return true; } catch { await sleep(900); } }
  return false;
}

// ---------- The app ----------
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-hack-"));
const userData = path.join(dir, "profile");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({
  restoreTabs: false, startupAnimation: false, theme: "night", verticalTabs: true, autoHideChrome: false,
  agentAuth: "custom", providers: { custom: { model: "showcase-model" } }, planMode: "never", agentMode: "auto", showMeMuted: true, ghostBuddy: { on: false } }));
const proc = spawn(path.join(BROWSER, "node_modules/electron/dist/electron"), ["."], {
  cwd: BROWSER,
  env: { ...env, GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_LOCK_HELLO: "0", GP_CUSTOM_BASE: AI, DISCORD_BOT_TOKEN: "" },
});
const log = [];
proc.stderr.on("data", (d) => log.push(String(d)));
let browser = null;
try {
  const portFile = path.join(userData, "DevToolsActivePort");
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  if (!cdp) throw new Error(`the app didn't start\n${log.join("").slice(-800)}`);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const ui = await until(async () => pages().find((p) => p.url().endsWith("ui/index.html")));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  await sleep(1500);
  const loaded = (p) => p.evaluate(() => document.readyState === "complete").catch(() => false);
  const go = async (u, host = new URL(u).host) => {
    await ui.evaluate((v) => window.api.send("nav", { action: "go", value: v }), u);
    const p = await until(async () => pages().find((x) => x.url().includes(host)), 60000);
    if (p) await until(() => loaded(p), 60000);
    await sleep(1500);
    return p;
  };
  const newTab = async (u) => { await ui.evaluate(() => window.api.send("tab:new")); await sleep(900); return u ? go(u) : null; };
  const showTab = async (i) => { await ui.locator(".gp-tab:not(.is-leaving)").nth(i).locator(".gp-tab-hit").click(); await sleep(1200); };
  const SKIP = /palette|island|overlay|peek|suggest|ghost-buddy|screen-layer|showme/;
  const activePage = async () => {
    const lines = (await ui.evaluate(() => document.querySelector(".gp-tab.is-active")?.innerText ?? "")).split("\n").map((x) => x.trim()).filter((x) => x.length > 2);
    const shared = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };
    let best = null, score = 0;
    for (const p of pages().filter((p) => p !== ui && !p.isClosed() && !SKIP.test(p.url()))) {
      const t = (await p.title().catch(() => "")) ?? "";
      const k = Math.max(0, ...lines.map((l) => (l === t ? 999 : shared(l, t))));
      if (k > score) { score = k; best = p; }
    }
    return score >= 6 ? best : null;
  };
  const shot = async (name, { overlay = null } = {}) => {
    await sleep(500);
    const meta = await ui.evaluate(() => { const el = document.querySelector("#page"); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      return { W: innerWidth, H: innerHeight, dpr: devicePixelRatio, page: { x: r.x, y: r.y, w: r.width, h: r.height, r: parseFloat(cs.borderTopLeftRadius) || 0 } }; });
    await grab(ui, path.join(SHOTS, `${name}.ui.png`));
    for (const ext of ["page", "overlay"]) fs.rmSync(path.join(SHOTS, `${name}.${ext}.png`), { force: true });
    const pg = await activePage();
    if (!pg || !(await grab(pg, path.join(SHOTS, `${name}.page.png`)))) meta.page = null;
    if (overlay) {
      const ov = pages().find((p) => overlay.test(p.url()));
      // Show me's view sits on the tab at the box its page reports, which the page undoes with a translate on #root.
      if (ov && await grab(ov, path.join(SHOTS, `${name}.overlay.png`), { omitBackground: true })) meta.overlay = await ov.evaluate(() => {
        const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(document.getElementById("root")?.style.transform ?? "");
        return { w: innerWidth, h: innerHeight, dx: m ? -Number(m[1]) : null, dy: m ? -Number(m[2]) : null };
      });
    }
    fs.writeFileSync(path.join(SHOTS, `${name}.json`), JSON.stringify(meta));
    console.log(`  shot ${name}${meta.page ? "" : " (no page)"}${meta.overlay ? " +overlay" : ""}`);
  };
  const logText = () => ui.locator("#log").innerText();
  const askAgent = async (text) => { await ui.fill("#prompt", text); await sleep(300); await ui.press("#prompt", "Enter"); };
  // An agent task, one frame per step: each model call waits at the gate until its frame is taken.
  async function agentRun(prefix, steps, doneText) {
    for (let i = 1; i <= steps; i++) {
      if (!(await until(async () => gates.agent.length > 0 || (await logText()).includes(doneText), 90000)) || !gates.agent.length) break;
      await sleep(i === 1 ? 900 : 2600); // the last step's page and card settle (real pages: images, fonts)
      await shot(`${prefix}-${i}`);
      open("agent");
    }
    await until(async () => (await logText()).includes(doneText), 60000);
    await sleep(1500);
    await shot(`${prefix}-done`);
  }
  // Show me over the active page: Alt+S, the question, then the hand-written scene line by line.
  async function showMe(prefix, question, lines) {
    const pg = await activePage();
    await pg.bringToFront().catch(() => {});
    await pg.mouse.move(400, 300);
    // Alt+S opens the question box; if an older card is still up, close it and try again.
    let stage = null;
    for (let k = 0; k < 3 && !stage; k++) {
      await pg.keyboard.press("Alt+s");
      const s = await until(async () => pages().find((p) => p.url().endsWith("ui/showme.html")), 10000);
      if (s && await until(() => s.locator("#q").isVisible(), 6000)) stage = s;
      else if (s) { await s.evaluate(() => document.getElementById("close")?.click()).catch(() => {}); await sleep(1500); }
    }
    // Alt+S needs the page focused; the palette's "Show me…" (Ctrl+K) works from anywhere.
    for (let k = 0; k < 2 && !stage; k++) {
      await ui.keyboard.press("Control+K");
      const pal = await until(async () => pages().find((p) => /palette/.test(p.url())), 8000);
      if (pal) { await sleep(600); await pal.keyboard.type("Show me", { delay: 50 }); await sleep(700); await pal.keyboard.press("Enter"); }
      const s = await until(async () => pages().find((p) => p.url().endsWith("ui/showme.html")), 10000);
      if (s && await until(() => s.locator("#q").isVisible(), 8000)) stage = s;
    }
    if (!stage) { console.log("  (Show me didn't open)"); return; }
    await stage.fill("#q", question);
    await sleep(500);
    await shot(`${prefix}-0`, { overlay: /showme\.html/ });
    await stage.press("#q", "Enter");
    for (let i = 1; i <= lines; i++) {
      if (!(await until(async () => gates.visual.length > 0, 30000))) break;
      open("visual");
      await sleep(i === 1 ? 1800 : 2400); // the element animates in
      await shot(`${prefix}-${i}`, { overlay: /showme\.html/ });
    }
    await until(() => stage.evaluate(() => document.querySelector(".is-grs")?.dataset.status === "done"), 20000);
    await sleep(4000); // charts and the 3D scene settle
    await shot(`${prefix}-done`, { overlay: /showme\.html/ });
    console.log(`  3D: ${await stage.evaluate(() => document.querySelector(".is-grs .is-scene")?.dataset.status ?? "none").catch(() => "?")}`);
    await stage.evaluate(() => document.getElementById("close")?.click()).catch(() => {}); // done: close the card
    await sleep(1500);
  }

  // Sections: all of them, or the ones named (node capture-hack.mjs ps parallel); only their old frames are removed.
  const ONLY = process.argv.slice(2);
  const want = (k) => !ONLY.length || ONLY.includes(k);
  const PREFIX = { hero: /^hero\./, wiki: /^(wiki|bh)-/, gh: /^gh-/, ps: /^ps-/, parallel: /^parallel\./ };
  for (const f of fs.readdirSync(SHOTS)) if (Object.entries(PREFIX).some(([k, re]) => want(k) && re.test(f))) fs.rmSync(path.join(SHOTS, f));
  console.log("— hero");
  await go("https://en.wikipedia.org/wiki/Main_Page");
  await newTab("https://github.com/explore");
  await newTab("https://news.ycombinator.com/");
  await showTab(0);
  if (want("hero")) await shot("hero");

  if (want("wiki")) {
  console.log("— the agent on Wikipedia");
  await ui.fill("#prompt", "Find out how black holes form and explain it simply");
  await shot("wiki-0");
  await ui.press("#prompt", "Enter");
  await agentRun("wiki", 9, "Want me to show you");

  console.log("— Show me on the article");
  await showMe("bh", "Show me how a black hole forms", BLACK_HOLE.length);
  }

  if (want("gh")) {
  console.log("— the agent on GitHub");
  await newTab();
  await askAgent("Find the most popular 3D library for JavaScript on GitHub");
  await shot("gh-0");
  await agentRun("gh", 5, "most-starred");
  await askAgent("Nice, star it for me");
  await until(async () => (await ui.locator("#log .gp-approve").count()) > 0, 30000);
  await sleep(1500);
  await shot("gh-approve");
  const card = ui.locator("#log .gp-approve:not([data-resolved])").last();
  await card.locator("text=Deny").first().click().catch(() => {});
  await sleep(1000);
  }

  if (want("ps")) {
  console.log("— Show me on Photosynthesis");
  await newTab("https://en.wikipedia.org/wiki/Photosynthesis");
  await sleep(2500);
  await showMe("ps", "Show me photosynthesis in one picture", PHOTOSYNTHESIS.length);
  }

  if (want("parallel")) {
  console.log("— agents in parallel");
  await newTab();
  await askAgent("Summarize today's top stories on Hacker News");
  await newTab();
  await askAgent("Find what the James Webb telescope discovered, on Wikipedia");
  await until(async () => pages().some((p) => /James_Webb/.test(p.url())), 60000); // its page is up in this tab
  await sleep(9000);
  await shot("parallel");
  }
} finally {
  await browser?.close().catch(() => {});
  proc.kill("SIGTERM");
  await until(async () => proc.exitCode !== null || proc.signalCode !== null, 10000);
  if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
  fs.rmSync(dir, { recursive: true, force: true });
  ai.close();
}
console.log(`shots in ${SHOTS}`);
