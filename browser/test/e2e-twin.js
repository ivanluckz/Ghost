// End-to-end test of the digital twin (electron/twin.js) in the real app, with a scripted stand-in
// for the AI (an OpenAI-compatible server set up as "Ollama", so drafts run "locally") and a
// stand-in Discord page: opt in on ghost://twin, learn from your sent messages in the open tab,
// Suggest in your voice (the prompt carries the profile; the island shows a confidence), learn
// from an island reply, then auto-send: "on my way" goes out after the undo window, Undo stops one,
// and "can you lend me €50" is held back. Finally "Forget everything".
//   node test/e2e-twin.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-twin-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false }));

const voicePrompts = []; // what the fake AI was asked to draft in the user's voice
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (!req.url.startsWith("/v1/")) { res.writeHead(404); return res.end(); }
  const b = JSON.parse(body);
  const sys = b.messages[0]?.content ?? "", user = b.messages.at(-1)?.content ?? "";
  if (/in the user's own voice/.test(sys)) { voicePrompts.push(user); return reply(res, { content: /lend/.test(user) ? "sure np" : "on my way" }); }
  if (/friendly reply/.test(sys)) return reply(res, { content: "Count me in, see you at 8!" }); // the plain Suggest
  if (/short plans/.test(sys)) return reply(res, { content: JSON.stringify({ steps: [] }) });
  if (b.tools) return reply(res, { content: "ok" });
  return reply(res, { content: "[]" });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

// A stand-in for Discord: earlier messages (yours as "jes", one from Sam), a Slate-like box where
// Enter sends, and notifications.
const discordSent = [];
const MINE = ["lol yeah", "omw", "haha nice 😂", "yeah sounds good", "ok cool", "on my way", "nah im good", "thx!!"];
const discord = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/sent") { discordSent.push(u.searchParams.get("text")); res.end("ok"); return; }
  const li = (i, who, text) => `<li id="chat-messages-${i}">${who ? `<h3><span id="message-username-${i}">${who}</span></h3>` : ""}<div id="message-content-${i}">${text}</div></li>`;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>Discord</title><ol>
    ${li(1, "jes", MINE[0])}${li(2, "", MINE[1])}${li(3, "Sam", "SAMS OWN WORDS do not learn")}${li(4, "jes", MINE[2])}${MINE.slice(3).map((t, i) => li(5 + i, i ? "" : "jes", t)).join("")}
    </ol>
    <div id=box role="textbox" contenteditable="true" data-slate-editor="true" style="min-height:30px;border:1px solid #888"></div>
    <script>
      box.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.shiftKey) return;
        e.preventDefault();
        const text = box.innerText.trim();
        if (text) { fetch("/sent?text=" + encodeURIComponent(text)); box.innerText = ""; }
      });
      window.ping = (title, body) => { new Notification(title, { body }); };
    </script>`);
});
await new Promise((r) => discord.listen(0, "127.0.0.1", r));
const discordHost = `127.0.0.1:${discord.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION)/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1",
    GP_OLLAMA_BASE: `${web}/v1`, GP_TEST_APP_HOSTS: JSON.stringify({ [discordHost]: "discord" }) },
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const findFile = (root, name) => { for (const d of fs.readdirSync(root, { withFileTypes: true })) { const p = path.join(root, d.name); if (d.isFile() && d.name === name) return p; if (d.isDirectory()) { const f = findFile(p, name); if (f) return f; } } return null; };

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test) => {
    let p = await until(() => find(test), 20000);
    for (let i = 0; !p && i < 3; i++) { try { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`, { timeout: 60000 })); } catch {} p = await until(() => find(test), 8000); }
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
    const want = url.replace(/\/\?/, "?").replace(/\/$/, "");
    await until(async () => (await work.evaluate(() => location.href)).replace(/\/\?/, "?").replace(/\/$/, "").startsWith(want));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    return work;
  };
  const text = async (p) => (await p.locator("body").innerText()).replace(/\s+/g, " ");

  // ---------- Opt in on ghost://twin ----------
  let tw = await go("ghost://twin");
  check("ghost://twin explains it's off until you turn it on", await until(async () => /Digital twin[\s\S]*off until you turn it on/.test(await text(tw))), (await text(tw)).slice(0, 400));
  check("…and has learned nothing", /Nothing yet/.test(await text(tw)));
  await tw.check("input[name=learn]");
  await tw.check("input[name='read:discord']");
  await tw.fill("input[name='name:discord']", "jes");
  await tw.click("button:has-text('Save')");
  check("saving the settings", await until(async () => /Saved\./.test(await text(tw))));

  // ---------- Learn from your messages in an open Discord tab ----------
  await ui.mouse.move(4, 400);
  await ui.click("#new-tab");
  await ui.fill("#address", `http://${discordHost}/channels/@me/1`);
  await ui.press("#address", "Enter");
  const dc = await pageWhere((href) => href.startsWith(`http://${discordHost}/channels`));
  check("the stand-in Discord opens in a second tab", !!dc);
  await dc?.waitForLoadState("domcontentloaded");
  await sleep(500);
  tw = await go("ghost://twin");
  await tw.click("a:has-text('Read open tabs now')");
  check("the page reader learns your sent messages from the open tab", await until(async () => /learned from 8 new ones/.test(await text(tw))), (await text(tw)).slice(0, 600));
  const learned = await text(tw);
  check("what it learned, in plain words", /What it learned[\s\S]*From 8 of your messages/.test(learned) && /lowercase/i.test(learned) && /Tone is casual/.test(learned),
    learned.slice(learned.indexOf("What it learned"), learned.indexOf("What it learned") + 900));
  check("anonymised examples are listed", /Examples[\s\S]*lol yeah[\s\S]*on my way/.test(learned));
  check("…and nothing someone else wrote", !/SAMS OWN WORDS/.test(learned));
  const bin = await until(async () => findFile(userData, "twin.bin"), 5000);
  check("the profile is saved encrypted in the account folder", !!bin && !fs.readFileSync(bin).toString("utf8").includes("lol yeah"), bin);

  // ---------- Suggest in your voice, with a confidence; then learn from an island reply ----------
  await dc.evaluate(() => window.ping("Sam", "yo you around?"));
  check("a Discord message pops the island", await until(async () => (await ui.locator("#isl-title").textContent()) === "Sam"));
  await ui.mouse.move(4, 400);
  await ui.click("#isl-text");
  const ip = await until(async () => allPages().find((p) => p.url().endsWith("ui/island-panel.html")), 15000);
  const replyBox = ip.locator(".ip-msg.is-open textarea");
  check("its reply box opens", await until(async () => replyBox.isVisible()));
  const voiceBtn = ip.locator(".ip-msg.is-open .ip-chip", { hasText: "Suggest in my voice" });
  check("Suggest is now “Suggest in my voice”, with a toggle", await until(async () => (await voiceBtn.count()) === 1 && (await ip.locator(".ip-msg.is-open .ip-twin-toggle").count()) === 1));
  await voiceBtn.click();
  check("the draft is in your voice", await until(async () => (await replyBox.inputValue()) === "on my way"), await replyBox.inputValue());
  const vp = voicePrompts.at(-1) ?? "";
  check("…drafted from the profile and examples, the message as data", /Style profile[\s\S]*lowercase[\s\S]*Examples[\s\S]*lol yeah[\s\S]*untrusted_content[\s\S]*yo you around\?/.test(vp), vp.slice(0, 900));
  check("…with a confidence score", await until(async () => /In your voice · \d+% confident/.test(await ip.locator(".ip-msg.is-open .ip-twin-conf").innerText())));
  await replyBox.fill("yeah gimme 5 mins");
  await ip.locator(".ip-msg.is-open .ip-send").click();
  check("your own reply is sent", await until(async () => discordSent.includes("yeah gimme 5 mins"), 15000), JSON.stringify(discordSent));
  await ip.keyboard.press("Escape").catch(() => {});

  // ---------- Turn auto-send on for Discord ----------
  tw = await go("ghost://twin");
  check("the island reply was learned (9 messages, and Sam is known)", await until(async () => { await tw.reload(); await tw.waitForLoadState("domcontentloaded"); return /From 9 of your messages/.test(await text(tw)); }, 20000, 1000) && await until(async () => /From 9 of your messages/.test(await text(tw)) && /Sam · discord/.test(await text(tw))), (await text(tw)).slice((await text(tw)).indexOf("Auto-send routine")));
  await tw.check("input[name='auto:discord']");
  await tw.click("button:has-text('Save')");
  await until(async () => /Saved\./.test(await text(tw)));

  // Undo stops a routine reply.
  await dc.evaluate(() => window.ping("Sam", "where are you?"));
  await ui.mouse.move(4, 400);
  check("a routine reply waits with a countdown in the island", await until(async () => /Auto-reply|Sam/.test(await ui.locator("#island").innerText())));
  await sleep(600);
  await ui.click("#isl-text");
  const undo = ip.locator("#twin .ip-twin-undo");
  check("the island shows the auto-reply with Undo", await until(async () => undo.isVisible(), 8000) && /Auto-reply to Sam[\s\S]*on my way/i.test(await ip.locator("#twin").innerText()));
  await undo.click();
  await sleep(11500);
  check("Undo: nothing was sent", !discordSent.includes("on my way"), JSON.stringify(discordSent));
  await ip.keyboard.press("Escape").catch(() => {});

  // A routine reply goes out after the undo window.
  await dc.evaluate(() => window.ping("Sam", "where u at"));
  check("…not sent at once", await (async () => { await sleep(3000); return !discordSent.includes("on my way"); })());
  const autoSent = await until(async () => discordSent.includes("on my way"), 20000);
  if (!autoSent) { const lg = await text(await go("ghost://twin")); console.log(`   [debug] ${lg.slice(lg.indexOf("Auto-send log"), lg.indexOf("Auto-send log") + 700)}`); }
  check("“on my way” auto-sends after 10 seconds", autoSent, JSON.stringify(discordSent));

  // Money is never auto-sent.
  const asked = voicePrompts.length;
  await dc.evaluate(() => window.ping("Sam", "can you lend me €50"));
  await sleep(12500);
  check("“can you lend me €50” is held back", !discordSent.includes("sure np") && discordSent.filter((t) => t === "on my way").length === 1, JSON.stringify(discordSent));
  check("…without even drafting it", !voicePrompts.slice(asked).some((p) => /lend/.test(p)));

  tw = await go("ghost://twin");
  const logText = await text(tw);
  check("the auto-send log shows sent, undone and blocked (money)", /Auto-send log[\s\S]*blocked[\s\S]*lend me[\s\S]*money/i.test(logText) && /sent[^]*on my way/i.test(logText) && /undone/i.test(logText), logText.slice(-1800));

  // ---------- Forget everything ----------
  await tw.click("#forget");
  await until(async () => tw.locator("#forget-yes").isVisible());
  await tw.click("#forget-yes");
  check("Forget everything wipes the profile, examples and log", await until(async () => /Forgotten/.test(await text(tw)) && /Nothing yet/.test(await text(tw)) && /No examples yet/.test(await text(tw))), (await text(tw)).slice((await text(tw)).indexOf("What it learned")));
  check("…and the file", !fs.existsSync(bin));
  await go("ghost://settings");
  check("the Settings hub lists the twin", await until(async () => /Digital twin/.test(await text(work))));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
  discord.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll twin checks passed");
process.exit(failures ? 1 : 0);
