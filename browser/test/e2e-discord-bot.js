// End-to-end test of Discord control in the browser (electron/discord-bot.js, electron/discord-owner.js), in
// Electron (for safeStorage), with a stand-in for discord.js: no real Discord, no token, no network.
//   node test/e2e-discord-bot.js
import electron from "electron"; // under plain Node this is just the path to the Electron binary
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(HERE), "..");
if (!process.versions.electron) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gp-dbot-run-"));
  const r = spawnSync(process.env.GP_ELECTRON || path.join(ROOT, "node_modules/electron/dist/electron"), [HERE], { stdio: "inherit", timeout: 120_000, env: { ...process.env, GP_DISCORD_LOCK_DIR: tmp } });
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(r.status ?? 1);
}
const { app } = electron;
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 500)}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 6000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); } return null; };

// A stand-in for discord.js: a client that "logs in", and messages/channels that record what the bot says.
const sent = []; let lastClient = null;
class Client extends EventEmitter {
  constructor() { super(); this.user = { id: "999", tag: "GhostBot#0001" }; lastClient = this; }
  async login(t) { this.token = t; setTimeout(() => this.emit("clientReady"), 10); }
  async destroy() { this.destroyed = true; }
}
const channel = { id: "c1", send: async (x) => { sent.push(typeof x === "string" ? { content: x } : x); return {}; } };
function message(author, content) {
  return { author: { id: author, bot: false }, guild: null, content, channelId: "c1", channel, mentions: { users: new Map() },
    reply: async (t) => { const m = { content: t, edits: [], edit: async (x) => { m.content = x; m.edits.push(x); } }; sent.push({ reply: m }); return m; },
    react: async () => {} };
}
class B { constructor() { this.d = {}; } setCustomId(v) { this.d.id = v; return this; } setLabel(v) { this.d.label = v; return this; } setStyle() { return this; } }
class Row { constructor() { this.c = []; } addComponents(...b) { this.c.push(...b); return this; } }
const fake = { Client, GatewayIntentBits: {}, Partials: {}, Events: { MessageCreate: "messageCreate", InteractionCreate: "interactionCreate", ClientReady: "clientReady" },
  ActionRowBuilder: Row, ButtonBuilder: B, ButtonStyle: {} };

app.whenReady().then(async () => {
  app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "gp-dbot-")));
  const { setupDiscordBot } = await import(path.join(ROOT, "electron/discord-bot.js"));
  const owner = await import(path.join(ROOT, "electron/discord-owner.js"));
  const settings = {};
  const runs = [], answers = [];
  let botRef = null;
  const slot = { via: null, abortController: null };
  const tabsMap = new Map();
  const bot = (botRef = setupDiscordBot({
    settings, saveSettings() {}, load: async () => fake, tickMs: 200,
    runTask: (text, o) => { runs.push({ text, ...o }); slot.via = "discord"; },
    stopTask: () => {}, resolvePending: (id, v) => answers.push([id, v]),
    authReady: () => true, currentAuth: () => "login",
    tabs: { tabs: tabsMap, create: () => { tabsMap.set("t9", {}); return "t9"; } },
    tabChats: () => ({ of: () => slot }), newTabUrl: "about:blank",
  }));
  try {
    await sleep(400);
    check("off by default: no connection", !lastClient && bot.status().state === "off");
    bot.setEnabled(true);
    await sleep(400);
    check("turned on without a token or user: asks to be set up, still no connection", !lastClient && bot.status().state === "setup", JSON.stringify(bot.status()));
    bot.setToken("fake.token.value");
    const tf = path.join(app.getPath("userData"), "ghost-prime-agent", "discord-token.bin");
    check("the token is saved in an owner-only file, never in settings", fs.existsSync(tf) && (fs.statSync(tf).mode & 0o077) === 0 && !JSON.stringify(settings).includes("fake.token") && bot.status().tokenSet);
    bot.setAllowed("123456789012345678");
    const on = await until(async () => bot.status().state === "on" && lastClient);
    check("with a token and an allowed user it connects", !!on && lastClient.token === "fake.token.value", JSON.stringify(bot.status()));
    check("…and holds the lock as the browser", owner.holder() === null && fs.readFileSync(owner.lockFile(), "utf8").includes('"browser"'));

    // Someone not on the list: ignored.
    lastClient.emit("messageCreate", message("555", "delete everything"));
    await sleep(100);
    check("messages from people not on the list are ignored", runs.length === 0 && sent.length === 0);

    // The owner sends a task: it runs in a tab of its own, and the reply fills in.
    lastClient.emit("messageCreate", message("123456789012345678", "find me cheap flights"));
    const r = await until(async () => runs[0]);
    check("the owner's message runs as a browser task, in its own tab", r && r.via === "discord" && r.tabId === "t9" && /find me cheap flights/.test(r.text), JSON.stringify(runs));
    await bot.agentEvent({ type: "tool_start", name: "navigate", input: {} });
    await bot.agentEvent({ type: "text", text: "Found three flights under $200." });
    // An approval: Approve / Decline buttons; pressing one answers it.
    await bot.agentEvent({ type: "approval", id: "q7", action: "Use your saved login for airline.com", details: "airline.com" });
    const appr = sent.find((x) => x.components);
    check("an approval comes as a message with Approve / Decline buttons", appr && /Needs your OK/.test(appr.content) && appr.components[0].c.map((b) => b.d.id).join() === "gp:ok:q7,gp:no:q7", JSON.stringify(appr));
    let updated = null;
    lastClient.emit("interactionCreate", { isButton: () => true, customId: "gp:no:q99", user: { id: "555", username: "x" }, reply: async () => {}, message: { content: "" }, update: async () => {} });
    await sleep(50);
    check("someone else pressing a button does nothing", answers.length === 0);
    lastClient.emit("interactionCreate", { isButton: () => true, customId: "gp:ok:q7", user: { id: "123456789012345678", username: "me" }, message: { content: appr.content }, update: async (u) => { updated = u; } });
    await until(async () => answers.length);
    check("Approve answers the browser's approval card", answers[0]?.[0] === "q7" && answers[0]?.[1] === true && /Approved/.test(updated?.content ?? ""), JSON.stringify(answers));
    // A question: the next message in that channel answers it (not a new task).
    await bot.agentEvent({ type: "ask", id: "q8", question: "What's the 6-digit code?" });
    check("the agent's question comes as a message", sent.some((x) => /6-digit code/.test(x.content ?? "")));
    lastClient.emit("messageCreate", message("123456789012345678", "481516"));
    await until(async () => answers.length > 1);
    check("…and the next reply answers it", answers[1]?.[0] === "q8" && answers[1]?.[1] === "481516" && runs.length === 1, JSON.stringify(answers));
    await bot.agentEvent({ type: "result", subtype: "success" });
    const reply = sent.find((x) => x.reply)?.reply;
    check("the reply message ends with the answer", reply && /three flights under \$200/.test(reply.content) && !/…\s*$/.test(reply.content), reply?.content);

    // The PC app starts its bot: this one steps aside.
    fs.writeFileSync(owner.lockFile(), JSON.stringify({ app: "pc", pid: process.ppid, at: Date.now() }));
    const aside = await until(async () => bot.status().state === "pc" && lastClient.destroyed);
    check("when the PC app takes the bot, the browser logs out and says so", !!aside, JSON.stringify(bot.status()));
    bot.setEnabled(false);
    await sleep(300);
    check("turning it off: off", bot.status().state === "off");
  } catch (e) { failures++; console.log("FAIL (crashed)", e?.stack ?? e); }
  finally {
    botRef?.stop();
    console.log(failures ? `\n${failures} failed` : "\nall passed");
    app.exit(failures ? 1 : 0);
  }
});
