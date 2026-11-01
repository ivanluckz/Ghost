// End-to-end test of the newer features in the real app, with a scripted stand-in for the AI
// (an OpenAI-compatible server set up as "Ollama"), so there are no real model calls:
//   the media island in the middle and its panel · history by page text · highlights and notes ·
//   translating a page · background tasks · page watchers · schedules · tab cleanup with undo ·
//   sharing and importing skills, and running one that takes inputs.
//   node test/e2e-features.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { skillToCode } from "../src/skills.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-feat-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open" }));

// A one-second tone, for the media island.
function toneWav(seconds = 3, hz = 440) {
  const sr = 8000, n = sr * seconds, buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVEfmt ", 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / sr) * 3000), 44 + i * 2);
  return buf;
}
const TONE = toneWav();

let price = 80;
const seen = []; // what the fake AI was sent
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    seen.push(b);
    const msgs = b.messages;
    // One-shot completions (no tools): translation.
    if (!b.tools) {
      const user = msgs.at(-1).content;
      if (/friendly reply/.test(msgs[0]?.content ?? "")) return reply(res, { content: "Count me in, see you at 8!" }); // Suggest (messages)
      // Other one-shot features (plans, tab names…) aren't under test here: an empty answer.
      if (/short plans/.test(msgs[0]?.content ?? "")) return reply(res, { content: JSON.stringify({ steps: [] }) });
      let arr;
      try { arr = JSON.parse(user.slice(user.indexOf("["))); } catch { return reply(res, { content: "{}" }); }
      return reply(res, { content: JSON.stringify(arr.map((t) => `[EN] ${t.trim()}`)) });
    }
    // The sidebar keeps one conversation: the task is the latest request, and only its tool results count.
    const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
    const task = msgs[at]?.content ?? "";
    const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
    const lastResult = results.at(-1)?.content ?? "";
    if (/BACKGROUND JOB/.test(task)) { await new Promise((r) => setTimeout(r, 2500)); return reply(res, { content: "Background result: 42" }); }
    if (/^HISTORY/.test(task)) return results.length ? reply(res, { content: `From your history: ${lastResult}` }) : reply(res, call("search_history", { query: "rooftop pool" }));
    if (/^WATCH/.test(task)) return results.length ? reply(res, { content: `Watching. ${lastResult}` })
      : reply(res, call("watch_page", { label: "Widget price", selector: "#price", kind: "number", condition: "below", value: 50, everyMinutes: 5 }));
    if (/^SCHEDULE/.test(task)) return results.length ? reply(res, { content: lastResult })
      : reply(res, call("schedule_task", { title: "Morning news", task: "Read me the news", every: "week", at: "09:00", days: [1] }));
    if (/^CLEANUP/.test(task)) {
      if (!results.length) return reply(res, call("tabs", { action: "list" }));
      if (results.length === 1) {
        const idx = (re) => Number(lastResult.split("\n").find((l) => re.test(l))?.match(/\[(\d+)\]/)?.[1]);
        return reply(res, call("archive_tabs", { group: "Trip research", tabs: [{ index: idx(/Casa Azul/), summary: "Hotel with a rooftop pool" }, { index: idx(/Flights to Lisbon/), summary: "Flight options" }] }));
      }
      return reply(res, { content: lastResult });
    }
    return reply(res, { content: "ok" });
  }
  const pages = {
    "/media": `<!doctype html><title>Tone page</title><button id=go onclick="a.play(); navigator.mediaSession.metadata = new MediaMetadata({ title: 'Test Tone', artist: 'GP Band' })">Play</button><audio id=a src="/tone.wav" loop></audio>`,
    "/hotel": "<!doctype html><title>Casa Azul Hotel</title><h1>Casa Azul</h1><p>A boutique hotel with a rooftop pool and sea views in Lisbon.</p>",
    "/flight": "<!doctype html><title>Flights to Lisbon</title><p>Cheap flights from London to Lisbon on Friday.</p>",
    "/hl": "<!doctype html><title>Highlight test</title><p style='font-size:22px;margin:80px 40px'>Mark this: <span id=t>the quick brown fox</span> jumps over the lazy dog.</p>",
    "/es": "<!doctype html><html lang=es><title>Café</title><p id=p>Bienvenidos a nuestra tienda de café.</p></html>",
    "/widget": () => `<!doctype html><title>Widget</title><h1>Widget</h1><p>Price: <span id=price>$${price}.00</span></p>`,
  };
  if (req.url === "/tone.wav") { res.writeHead(200, { "content-type": "audio/wav" }); return res.end(TONE); }
  const p = pages[req.url];
  res.writeHead(p ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  res.end(typeof p === "function" ? p() : p ?? "not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

// A stand-in for Discord's web app, on its own address (the app treats it as discord.com):
// a Slate-like message box where Enter sends, and notifications whose click opens a channel.
const discordSent = [];
const discord = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/sent") { discordSent.push(u.searchParams.get("text")); res.end("ok"); return; }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>Discord</title><p id=where>home</p>
    <div id=box role="textbox" contenteditable="true" data-slate-editor="true" style="min-height:30px;border:1px solid #888"></div>
    <script>
      box.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.shiftKey) return;
        e.preventDefault();
        const text = box.innerText.trim();
        if (text) { fetch("/sent?text=" + encodeURIComponent(text)); box.innerText = ""; }
      });
      window.ping = (title, body) => { const n = new Notification(title, { body }); n.onclick = () => { where.textContent = "opened " + title; }; };
    </script>`);
});
await new Promise((r) => discord.listen(0, "127.0.0.1", r));
const discordHost = `127.0.0.1:${discord.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), [".", "--autoplay-policy=no-user-gesture-required"], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1",
    GP_OLLAMA_BASE: `${web}/v1`, GP_TEST_OPEN_SHADOW: "1", GP_TEST_APP_HOSTS: JSON.stringify({ [discordHost]: "discord" }) },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const until = async (fn, ms = 15000, step = 200) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, step)); }
  return null;
};

let browser, connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  check("app starts", !!cdp, appLog.join("").slice(-600));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  // Playwright on Windows sometimes never attaches to a tab created after it connected; a fresh
  // connection lists every page that exists when it connects, so lookups fall back to one.
  connections = [browser];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => {
    for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p;
    return null;
  };
  const pageWhere = async (test) => {
    let p = await until(() => find(test), 6000);
    for (let i = 0; !p && i < 2; i++) {
      connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`));
      p = await until(() => find(test), 5000);
    }
    return p;
  };
  const pageAt = (prefix) => pageWhere((href) => href.startsWith(prefix));
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  // A new tab. (Playwright sometimes never attaches to a fresh tab on Windows, so pages the test
  // needs to drive are mostly reached by navigating one long-lived tab instead: go().)
  const open = async (url, title) => {
    await ui.mouse.move(4, 400); // off the island, which widens while hovered
    await ui.click("#new-tab");
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    if (title) return until(async () => (await ui.locator(".gp-tab", { hasText: title }).count()) > 0);
    const p = await pageAt(url.split("?")[0]);
    if (!p) console.log("   (no page for", url, "— pages:", JSON.stringify(await Promise.all(allPages().map((x) => x.evaluate(() => location.href).catch((e) => `err ${e.message.slice(0, 40)}`)))), "address:", await ui.inputValue("#address"), ")");
    await p?.waitForLoadState("domcontentloaded");
    return p;
  };
  // The first tab, navigated in place: its page object stays the same.
  const work = await pageWhere((href) => href.includes("newtab.html"));
  if (!work) {
    const hrefs = await Promise.all(allPages().map((x) => x.evaluate(() => location.href).catch((e) => `err ${e.message.slice(0, 80)}`)));
    console.log("   [debug] no new-tab page. Tab pages:", JSON.stringify(hrefs.filter((h) => !/ui\/(index|palette|suggest|preview|panel-add|fx-minimap|island-panel)\.html/.test(h))),
      "tabs:", JSON.stringify(await ui.locator(".gp-tab").allTextContents()));
    for (const p of allPages().filter((x) => x.url().endsWith("ui/index.html"))) {
      console.log("   [debug] a UI page:", p === ui ? "(the one in use)" : "", await p.evaluate(() => [document.querySelectorAll(".gp-tab").length, document.readyState, performance.now() | 0]).catch((e) => e.message.slice(0, 80)));
    }
  }
  const go = async (url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    // ghost://history?q=… comes back as ghost://history/?q=…
    const want = url.replace(/\/\?/, "?").replace(/\/$/, "");
    await until(async () => (await work.evaluate(() => location.href)).replace(/\/\?/, "?").replace(/\/$/, "").startsWith(want));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    return work;
  };

  // Sends a request in the sidebar and waits for the reply.
  const ask = async (text) => {
    const before = await ui.locator(".gp-msg-agent").count();
    await ui.fill("#prompt", text);
    await ui.press("#prompt", "Enter");
    await until(async () => ui.evaluate(() => document.body.classList.contains("is-running")), 10000);
    await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 30000);
    return (await ui.locator(".gp-msg-agent").allTextContents()).slice(before).join("\n");
  };

  // ---------- History by what pages said ----------
  await open(`${web}/hotel`, "Casa Azul");
  await open(`${web}/flight`, "Flights to Lisbon");
  await new Promise((r) => setTimeout(r, 2500)); // pages are indexed a moment after they load
  const hist = await go("ghost://history?q=rooftop%20pool");
  check("history search finds a page by its text", await until(async () => /Found in page text[\s\S]*Casa Azul/i.test(await hist.locator("body").innerText())), // headings are styled uppercase
    `${await hist.evaluate(() => location.href)}\n${(await hist.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 900)}`);
  const histReply = await ask("HISTORY: the place with the rooftop pool");
  check("the agent's search_history finds it too", /Casa Azul/.test(histReply), histReply);

  // ---------- Highlights and notes ----------
  const hl = await go(`${web}/hl`);
  await new Promise((r) => setTimeout(r, 800));
  const box = await hl.locator("#t").boundingBox();
  await hl.mouse.move(box.x + 1, box.y + box.height / 2);
  await hl.mouse.down();
  await hl.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 8 });
  await hl.mouse.up();
  const bar = hl.locator("gp-page-tools .bar");
  check("selecting text shows the toolbar", await until(async () => bar.isVisible()));
  check("…with Summarize, Explain, Translate and Ask", /Summarize[\s\S]*Explain[\s\S]*Translate[\s\S]*Ask/.test(await bar.innerText()), await bar.innerText());
  await bar.locator("button").first().click();
  check("a colour highlights the text", await until(async () => (await hl.locator("mark[data-gp-hl]").allTextContents()).join("") === "the quick brown fox"));
  await hl.reload();
  check("the highlight comes back on the next visit", await until(async () => (await hl.locator("mark[data-gp-hl]").allTextContents()).join("") === "the quick brown fox"));
  const notes = await go("ghost://notes");
  check("ghost://notes lists it", await until(async () => (await notes.locator("body").innerText()).includes("the quick brown fox")));

  // ---------- Translating a page ----------
  const es = await go(`${web}/es`);
  check("a page in another language offers to translate", await until(async () => /This page is in\s*Spanish/.test(await ui.locator("#bars").innerText()), 8000),
    await ui.locator("#bars").innerText());
  await ui.locator("#bars .gp-btn-primary", { hasText: "Translate" }).click();
  check("Translate replaces the text in place", await until(async () => (await es.locator("#p").textContent()) === "[EN] Bienvenidos a nuestra tienda de café."),
    JSON.stringify(await es.locator("#p").textContent()));
  const pill = es.locator("gp-page-tools .pill");
  check("…with a pill to go back", await until(async () => /Translated to English/.test(await pill.innerText())));
  await pill.locator("button", { hasText: "Show original" }).click();
  check("Show original puts it back", await until(async () => (await es.locator("#p").textContent()) === "Bienvenidos a nuestra tienda de café."));

  // ---------- Background tasks, and the island's activity mode ----------
  await ui.fill("#prompt", "BACKGROUND JOB: work something out");
  await ui.press("#prompt", "Alt+Enter");
  check("Alt+Enter starts a background task", await until(async () => (await ui.locator("#log").innerText()).includes("Started in the background")));
  check("the Tasks button counts it", await until(async () => (await ui.locator("#tasks-badge").isVisible()) && (await ui.locator("#tasks-badge").textContent()) === "1"));
  check("the island shows the task when nothing plays", await until(async () => /task in the background/.test(await ui.locator("#isl-title").textContent())));
  await ui.click("#tasks-btn");
  check("the Tasks drawer shows its result when it's done", await until(async () => /Background result: 42/.test(await ui.locator("#tasks-list").innerText()), 20000),
    await ui.locator("#tasks-list").innerText());
  await ui.click("#tasks-btn");

  // ---------- A page watcher ----------
  await go(`${web}/widget`);
  const watchReply = await ask("WATCH this price");
  check("watch_page reads the spot right away", /right now: 80/.test(watchReply), watchReply);
  await ui.click("#tasks-btn");
  check("the watcher is in the drawer, with its value", await until(async () => /Widget price[\s\S]*drops below 50[\s\S]*80/.test(await ui.locator("#tasks-list").innerText())));
  price = 40;
  await ui.locator(".gp-task", { hasText: "Widget price" }).locator("button", { hasText: "Check now" }).click();
  check("when the price drops, the watcher fires", await until(async () => ui.locator(".gp-task.is-hit", { hasText: "Widget price" }).count(), 30000));
  await ui.click("#tasks-btn");

  // ---------- A schedule ----------
  const schedReply = await ask("SCHEDULE the news");
  check("schedule_task answers with the next run", /Scheduled "Morning news": every Monday at 09:00\. Next run: Mon/.test(schedReply), schedReply);
  await ui.click("#tasks-btn");
  // Buttons end-aligned, the main one (Run now) on the right.
  check("it's in the drawer, with Pause and Run now", await until(async () => /Morning news[\s\S]*every Monday at 09:00[\s\S]*Pause[\s\S]*Run now/.test(await ui.locator("#tasks-list").innerText())));
  await ui.click("#tasks-btn");

  // ---------- Tab cleanup ----------
  const cleanup = await ask("CLEANUP my tabs");
  check("archive_tabs closes the finished tabs", /Archived 2 tab/.test(cleanup)
    && await until(async () => (await ui.locator(".gp-tab:not(.is-leaving)", { hasText: "Casa Azul" }).count()) === 0), cleanup); // after the closing animation
  check("a bar offers Undo", await until(async () => /Archived 2 tabs[\s\S]*Trip research/.test(await ui.locator("#bars").innerText())));
  const arch = await go("ghost://archive");
  check("ghost://archive lists them with their summaries", await until(async () => /Trip research[\s\S]*Hotel with a rooftop pool/i.test(await arch.locator("body").innerText())));
  await ui.locator("#bars .gp-btn-primary", { hasText: "Undo" }).click();
  check("Undo brings the tabs back", await until(async () => (await ui.locator(".gp-tab", { hasText: "Casa Azul" }).count()) === 1));

  // ---------- Sharing and importing a skill; running one with inputs ----------
  const code = skillToCode({ name: "Shared demo", description: "Looks something up", params: [{ name: "city", question: "Which city?", example: "Lisbon" }],
    steps: ["Go to https://example.test", "Type {{city}} into Search"] });
  const sk = await go("ghost://skills");
  await sk.fill("input[name=code]", code);
  await sk.click("button:has-text('Preview')");
  check("importing shows the steps first", await until(async () => /Add this shared skill\?[\s\S]*Type \{\{city\}\} into Search/.test(await sk.locator("body").innerText())));
  await sk.click("button:has-text('Add skill')");
  check("…then adds it, marked as shared", await until(async () => /Shared demo[\s\S]*shared with you/.test(await sk.locator("body").innerText())));
  await sk.locator("details.skill", { hasText: "Shared demo" }).locator("a", { hasText: "Run" }).click();
  check("running it asks for its inputs first", await until(async () => /Which city\?/.test(await ui.locator(".gp-skill-form").innerText())));
  check("…prefilled with last time's value", (await ui.locator(".gp-skill-form input").inputValue()) === "Lisbon");
  // ---------- Messages in the island: Discord ----------
  const dc = await go(`http://${discordHost}/channels`);
  await new Promise((r) => setTimeout(r, 500));
  await dc.evaluate(() => window.ping("Sam (#general, Gamers Hub)", "are you coming tonight?"));
  check("a new Discord message pops the island", await until(async () => (await ui.locator("#isl-title").textContent()) === "Sam"
    && (await ui.locator("#island").evaluate((n) => n.classList.contains("is-message")))));
  check("…with where it's from and the first words", /#general · Gamers Hub · are you coming tonight\?/.test(await ui.locator("#isl-artist").textContent()), await ui.locator("#isl-artist").textContent());
  await ui.mouse.move(4, 400);
  await ui.click("#isl-text");
  const ip = await until(async () => allPages().find((p) => p.url().endsWith("ui/island-panel.html")));
  const replyBox = ip.locator(".ip-msg.is-open textarea");
  check("clicking it opens the island on a reply box", await until(async () => replyBox.isVisible()));
  await ip.locator(".ip-msg.is-open .ip-chip", { hasText: "Suggest" }).click();
  check("Suggest drafts a reply to edit", await until(async () => (await replyBox.inputValue()) === "Count me in, see you at 8!"));
  await replyBox.fill("Yes! See you at 8.");
  await ip.locator(".ip-msg.is-open .ip-send").click();
  check("Send types it into Discord's own box and sends it", await until(async () => discordSent.includes("Yes! See you at 8."), 15000), JSON.stringify(discordSent));
  check("…after opening that conversation (the notification's click)", /opened Sam/.test(await dc.locator("#where").textContent()));
  check("…and the island shows it was answered", await until(async () => /You: Yes! See you at 8\./.test(await ip.locator("#msg-list").innerText())));
  await ip.keyboard.press("Escape");
  await ip.keyboard.press("Escape");

  const ms = await go("ghost://messages");
  check("ghost://messages lists the Discord server it has seen", await until(async () => /Gamers Hub/.test(await ms.locator("body").innerText())));
  await ms.selectOption("select[name='server:Gamers Hub']", "muted");
  await ms.click("button:has-text('Save')");
  await until(async () => /Saved/.test(await ms.locator("body").innerText()));
  const dc2 = await go(`http://${discordHost}/channels`);
  await new Promise((r) => setTimeout(r, 500));
  await dc2.evaluate(() => window.ping("Sam (#general, Gamers Hub)", "muted server message"));
  await dc2.evaluate(() => window.ping("Lee", "lunch tomorrow?"));
  check("a muted server stays out of the island, a DM still comes in", await until(async () => (await ui.locator("#isl-title").textContent()) === "Lee")
    && !/muted server message/.test(await ui.locator("#isl-artist").textContent()));
  await ui.mouse.move(4, 400);
  await ui.click("#isl-text");
  await until(async () => ip.locator(".ip-msg.is-open textarea").isVisible());
  check("the muted one isn't in the list either", !/muted server message/.test(await ip.locator("#msg-list").innerText()));
  await ip.locator(".ip-msg.is-open textarea").fill("say yes, 1pm works");
  await ip.locator(".ip-msg.is-open .ip-ghost").click();
  check("Ask Ghost-Prime hands the reply to the agent, with what to say", await until(async () => /Reply to a Discord message[\s\S]*from Lee[\s\S]*say yes, 1pm works/.test(await ui.locator("#log").innerText()), 15000));
  await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 20000);

  // ---------- The media island, in the middle, and its panel ----------
  const media = await go(`${web}/media`);
  await media.evaluate(() => document.getElementById("go").click()); // autoplay is allowed in this test
  check("the island shows what's playing", await until(async () => (await ui.locator("#isl-title").textContent()) === "Test Tone"));
  const geo = await ui.evaluate(() => { const r = document.getElementById("island").getBoundingClientRect(); return { mid: r.left + r.width / 2, win: innerWidth / 2 }; });
  check("…in the middle of the title bar", Math.abs(geo.mid - geo.win) < 4, JSON.stringify(geo));
  await ui.click("#isl-text");
  const panel = await until(async () => allPages().find((p) => p.url().endsWith("ui/island-panel.html")));
  check("clicking it opens the expanded panel", !!panel && await until(async () => (await panel.locator("#title").textContent()) === "Test Tone"));
  check("…with the artist, a scrubber and volume", (await panel.locator("#artist").textContent()).includes("GP Band") && await panel.locator("#scrub").isVisible() && await panel.locator("#vol").isVisible());
  await panel.click("#play");
  check("…whose play button pauses the tab", await until(async () => media.evaluate(() => document.getElementById("a").paused)));
  await panel.keyboard.press("Escape");
  check("Escape closes it", await until(async () => !(await ui.locator("#island").evaluate((n) => n.classList.contains("is-open")))));

} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections ?? [browser]) await b?.close().catch(() => {});
  app.kill();
  server.close();
  discord.close();
  await new Promise((r) => setTimeout(r, 600));
  fs.rmSync(dir, { recursive: true, force: true });
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll feature checks passed");
process.exit(failures ? 1 : 0);
