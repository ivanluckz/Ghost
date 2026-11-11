// End-to-end test of "talk to the ghost" (electron/ghost-chat.js, ui/ghost-chat.*) and the "/" commands
// (electron/slash.js, ui/gp-slash.js) in the real app, with a scripted stand-in for the AI (an OpenAI-compatible
// server set up as "Ollama", as in e2e-ghost-buddy.js):
//   a click on the ghost opens the chat beside it (not over it) · a message gets a reply bubble, spoken with gpVoice,
//   the ghost thinks then nods · the same conversation is in the sidebar · an approval shows in the chat and Allow
//   works (the sidebar's card resolves too) · "/" lists /flash, /research and a companion, /research starts research,
//   the sidebar's composer lists them too · Esc collapses it · "show me …" → the ghost flies next to the target and
//   Show me's card sits beside the ghost, not over the target.
//   node test/e2e-ghost-chat.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-gchat-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(path.join(userData, "ghost-prime-agent"), { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open", showMeMuted: true, planMode: "never" }));
// A companion, for the "/" list (/@Sam).
fs.writeFileSync(path.join(userData, "ghost-prime-agent", "companions.json"), JSON.stringify([{ id: "c-sam", name: "Study Sam", emoji: "📚", role: "Flashcards and quizzes", color: "#8e4ec6",
  enabled: true, instructions: "Help me study.", sites: [], skills: [], notes: [], created: Date.now() }]));

const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tasks = [];

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    const msgs = b.messages;
    if (!b.tools) {
      const system = typeof msgs[0]?.content === "string" ? msgs[0].content : "";
      if (/"Show me"/.test(system)) // Show me's answer: a box on the button and a card
        return reply(res, { content: JSON.stringify({ speech: "That's the subscribe button.", visuals: [
          { kind: "annotate", items: [{ selector: "#target", label: "Subscribe here", style: "box" }] },
          { kind: "card", title: "Subscribing", html: "<p>Click it to <b>subscribe</b>. You can stop any time.</p>" }] }) });
      return reply(res, { content: /short plans/.test(system) ? JSON.stringify({ steps: [] }) : "{}" });
    }
    const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
    const task = msgs[at]?.content ?? "";
    tasks.push(task);
    const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
    if (/HELLO/.test(task)) { await sleep(1200); return reply(res, { content: "Hi there! I'm right here." }); }
    if (/APPROVE/.test(task)) return results.length ? reply(res, { content: "Ordered." }) : reply(res, call("request_approval", { action: "Place order for a USB hub", details: "$19.99" }));
    return reply(res, { content: "ok" });
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>Ghost chat test</title><style>body{font:16px/1.5 system-ui;margin:0;padding:40px 60px;background:#f4f1ec;color:#222;min-height:100vh;box-sizing:border-box}
    #target{margin:30px 0 0 260px;padding:12px 18px;font-size:16px;border-radius:10px;border:0;background:#2463eb;color:#fff}</style>
    <h1>Ghost chat test page</h1><p>Talk to the ghost in the corner.</p><button id="target">Subscribe</button>`);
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
const until = async (fn, ms = 15000, step = 120) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};
const rectDist = (p, r) => Math.hypot(Math.max(r.x - p.x, 0, p.x - (r.x + r.w)), Math.max(r.y - p.y, 0, p.y - (r.y + r.h)));
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test, ms = 8000) => {
    let p = await until(() => find(test), ms);
    for (let i = 0; !p && i < 3; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  await ui.mouse.move(4, 400);
  await ui.locator(".gp-tab").first().click();
  await ui.fill("#address", web);
  await ui.press("#address", "Enter");
  await until(async () => (await work.evaluate(() => location.href)).startsWith(web));
  await sleep(500);

  const ghost = await pageWhere((href) => /ui\/ghost-buddy\.html(\?|$)/.test(href), 12000);
  check("the ghost buddy is there", !!ghost);
  await until(async () => (await ghost.evaluate(() => document.visibilityState)) === "visible", 8000);
  await until(() => ghost.evaluate(() => !window.__ghost.react && window.__ghost.mood === "idle"), 8000);
  const ghostAt = () => ghost.evaluate(() => ({ x: window.__ghost.at?.x ?? screenX + innerWidth / 2, y: window.__ghost.at?.y ?? screenY + innerHeight / 2 }));

  // ---------- A click opens the chat beside the ghost ----------
  await ghost.click("#ghost .hit");
  const acted = await until(() => ghost.evaluate(() => window.__ghost.acts.includes("chat")), 3000, 50);
  check("a click on the ghost asks for the chat (not the menu)", !!acted && !(await ghost.evaluate(() => window.__ghost.menu)), JSON.stringify(await ghost.evaluate(() => window.__ghost.acts)));
  const panel = await pageWhere((href) => href.includes("ui/ghost-chat.html"), 10000);
  check("the ghost chat panel opens", !!panel);
  const shown = await until(async () => await panel.evaluate(() => window.__ghostChat.open === true), 6000);
  await sleep(400);
  const g0 = await ghostAt();
  const pb = await panel.evaluate(() => { const r = document.getElementById("panel").getBoundingClientRect(); const at = window.__ghostChat.at ?? { x: screenX, y: screenY }; return { x: at.x + r.left, y: at.y + r.top, w: r.width, h: r.height, side: window.__ghostChat.side }; });
  check("…next to the ghost, never over it", !!shown && rectDist(g0, pb) > 20 && rectDist(g0, pb) < 90 && pb.y < g0.y + 40 && pb.y + pb.h > g0.y - 40, JSON.stringify({ ghost: g0, panel: pb }));
  check("…its input has the focus", !!(await until(() => panel.evaluate(() => document.activeElement?.id === "input"), 3000)));

  // ---------- A message: a reply bubble, spoken, the ghost thinks then nods ----------
  const animsBefore = (await ghost.evaluate(() => window.__ghost.anims.length));
  await panel.fill("#input", "HELLO ghost, are you there?");
  await panel.press("#input", "Enter");
  const thinking = await until(() => ghost.evaluate((n) => window.__ghost.anims.slice(n).includes("think"), animsBefore), 4000, 50);
  check("sending → the ghost thinks", !!thinking, JSON.stringify(await ghost.evaluate(() => window.__ghost.anims)));
  check("…the panel shows it's working", !!(await until(() => panel.evaluate(() => !!document.querySelector(".dots")), 3000, 50)));
  const bubble = await until(() => panel.evaluate(() => [...document.querySelectorAll(".b.ghost")].map((b) => b.textContent).find((t) => /Hi there! I'm right here\./.test(t))), 15000);
  check("…a reply bubble streams in", !!bubble, JSON.stringify(await panel.evaluate(() => window.__ghostChat.msgs)));
  const spoke = await until(() => panel.evaluate(() => window.__ghostChat.spoken.find((t) => /Hi there/.test(t))), 5000);
  check("…spoken with gpVoice", !!spoke && (await panel.evaluate(() => typeof window.gpVoice?.speak === "function")));
  const anims = await ghost.evaluate((n) => window.__ghost.anims.slice(n), animsBefore);
  check("…and the ghost goes think → nod", anims.indexOf("think") >= 0 && anims.lastIndexOf("nod") > anims.indexOf("think"), JSON.stringify(anims));
  const inSidebar = await until(() => ui.evaluate(() => [...document.querySelectorAll(".gp-msg-user")].some((m) => /HELLO ghost/.test(m.textContent))
    && [...document.querySelectorAll(".gp-msg-agent")].some((m) => /Hi there! I'm right here/.test(m.textContent))), 5000);
  check("the same conversation is in the sidebar", !!inSidebar);

  // ---------- An approval in the chat; Allow works ----------
  await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 10000);
  const wavesBefore = await ghost.evaluate(() => window.__ghost.anims.filter((a) => a === "wave").length);
  await panel.fill("#input", "APPROVE buy the USB hub");
  await panel.press("#input", "Enter");
  const card = await until(() => panel.evaluate(() => { const c = [...document.querySelectorAll(".card")].find((x) => !x.classList.contains("done")); return c ? c.textContent : null; }), 15000);
  check("an approval request shows in the chat", !!card && /USB hub/.test(card), card);
  check("…the ghost waves for it", (await ghost.evaluate(() => window.__ghost.anims.filter((a) => a === "wave").length)) > wavesBefore);
  check("…and the sidebar has the same card", !!(await until(() => ui.evaluate(() => !!document.querySelector(".gp-approve:not([data-resolved])")), 3000)));
  await panel.click(".card:not(.done) .yes");
  const ordered = await until(() => panel.evaluate(() => [...document.querySelectorAll(".b.ghost")].some((b) => /Ordered\./.test(b.textContent))), 15000);
  check("Allow in the chat lets the run finish", !!ordered, JSON.stringify(await panel.evaluate(() => window.__ghostChat.msgs)));
  check("…and the sidebar's card is resolved too", !!(await until(() => ui.evaluate(() => !document.querySelector(".gp-approve:not([data-resolved])")), 4000)));
  await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 10000);

  // ---------- "/" commands ----------
  await panel.fill("#input", "/");
  const list = await until(() => panel.evaluate(() => (window.__slash.open && window.__slash.shown.length > 5 ? window.__slash.shown : null)), 5000);
  check("typing / lists commands: /flash, /research and a companion (/@Sam)", !!list && ["flash", "research", "@Sam"].every((n) => list.includes(n)), JSON.stringify(list));
  const groups = await panel.evaluate(() => [...document.querySelectorAll(".gp-slash .g")].map((g) => g.textContent));
  check("…grouped, with descriptions", groups.includes("Study") && groups.includes("Companions") && (await panel.evaluate(() => !!document.querySelector(".gp-slash button .d")?.textContent)), JSON.stringify(groups));
  await panel.fill("#input", "/rsrch");
  const fuzzy = await until(() => panel.evaluate(() => window.__slash.shown[0] === "research"), 3000);
  check("…fuzzy (/rsrch → /research first)", !!fuzzy, JSON.stringify(await panel.evaluate(() => window.__slash.shown)));
  await panel.press("#input", "Enter");
  const completed = await panel.evaluate(() => document.getElementById("input").value);
  check("…Enter on a command that needs words completes it, with an argument hint", completed === "/research " && (await panel.evaluate(() => window.__slash.hint)) === "<question>", JSON.stringify({ completed, hint: await panel.evaluate(() => window.__slash.hint) }));
  await panel.locator("#input").pressSequentially("how black holes form");
  await panel.press("#input", "Enter");
  const researching = await until(() => panel.evaluate(() => [...document.querySelectorAll(".b.ghost")].some((b) => /Researching/.test(b.textContent) && /black holes/.test(b.textContent))), 10000);
  check("/research <question> starts deep research", !!researching, JSON.stringify(await panel.evaluate(() => window.__ghostChat.msgs)));
  check("…shown in the sidebar too", !!(await until(() => ui.evaluate(() => [...document.querySelectorAll(".gp-msg-agent")].some((m) => /Researching/.test(m.textContent))), 4000)));
  // The sidebar's composer has the same list.
  await ui.fill("#prompt", "/fl");
  const sideList = await until(() => ui.evaluate(() => (window.__slash?.open ? window.__slash.shown : null)), 4000);
  check("the sidebar's composer lists them too (/fl → /flash)", !!sideList && sideList[0] === "flash", JSON.stringify(sideList));
  await ui.press("#prompt", "Escape");
  await ui.fill("#prompt", "");

  // ---------- Esc collapses it ----------
  await panel.focus("#input");
  await panel.press("#input", "Escape");
  const collapsed = await until(async () => await panel.evaluate(() => window.__ghostChat.open === false), 4000);
  check("Esc collapses the chat", !!collapsed);

  // ---------- "show me …": the ghost flies to it, the card sits beside the ghost ----------
  await until(() => ghost.evaluate(() => !window.__ghost.react), 5000);
  await sleep(400);
  await ghost.click("#ghost .hit");
  await until(async () => await panel.evaluate(() => window.__ghostChat.open === true), 5000);
  const flightsBefore = await ghost.evaluate(() => window.__ghost.flights);
  await panel.fill("#input", "show me the subscribe button");
  await panel.press("#input", "Enter");
  const flew = await until(() => ghost.evaluate((n) => window.__ghost.flights > n && window.__ghost.point ? window.__ghost.point : null, flightsBefore), 20000, 50);
  check("a \"show me\" question → the ghost flies off to point", !!flew, JSON.stringify(await ghost.evaluate(() => ({ flights: window.__ghost.flights, point: window.__ghost.point }))));
  await sleep(500);
  const stage = await pageWhere((href) => /ui\/showme\.html/.test(href), 8000);
  const w = await ui.evaluate(() => { const r = document.querySelector("#page").getBoundingClientRect(); return { sx: screenX, sy: screenY, x: r.left, y: r.top }; });
  const t = await work.evaluate(() => { const r = document.getElementById("target").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const g1 = await ghostAt();
  const gTab = { x: g1.x - (w.sx + w.x), y: g1.y - (w.sy + w.y) }; // the ghost in the tab's px (Show me's cards are laid out in those)
  check("…next to the target", rectDist(gTab, t) < 62 * 1.2, JSON.stringify({ ghost: gTab, target: t }));
  const grp = await until(() => stage?.evaluate(() => { const g = document.getElementById("group"); return g && !g.hidden && document.querySelectorAll(".sm-card").length ? { x: g.offsetLeft, y: g.offsetTop, w: g.offsetWidth, h: g.offsetHeight } : null; }), 8000);
  check("…Show me's card is anchored beside the ghost", !!grp && rectDist(gTab, grp) < 110 && !overlap(grp, { x: gTab.x - 20, y: gTab.y - 20, w: 40, h: 40 }), JSON.stringify({ ghost: gTab, card: grp }));
  check("…and not over what it points at", !!grp && !overlap(grp, t), JSON.stringify({ card: grp, target: t }));
  check("…the annotation is drawn on the page", !!(await work.evaluate(() => !!document.querySelector("gp-showme-layer"))));
  const said = await until(() => ui.evaluate(() => [...document.querySelectorAll(".gp-msg-agent")].some((m) => /subscribe button/.test(m.textContent))), 4000);
  check("…and the ghost's answer is in the conversation", !!said);
  check("the chat stepped aside while the ghost presents", (await panel.evaluate(() => window.__ghostChat.open)) === false);
} catch (err) {
  check("no exceptions", false, err.stack);
} finally {
  if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
  for (const b of connections) await b.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll ghost chat checks passed");
process.exit(failures ? 1 : 0);
