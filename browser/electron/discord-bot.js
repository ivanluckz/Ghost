// Control Ghost-Prime from Discord (off until you turn it on: ghost://discord, linked from Settings → AI & agent).
// Message the bot and the browser's agent does the task in a tab of its own; you watch the reply fill in, and
// approvals (risky steps, saved logins…) arrive as messages with Approve / Decline buttons, the agent's questions
// as messages you answer by replying. The browser window shows them too: whichever answer comes first counts.
// Only the Discord users you list can use it. Your bot token is kept like the AI key: in an owner-only file, encrypted
// with the system keychain where there is one (ghost-prime-agent/discord-token.bin).
// When the Ghost-Prime PC app is open with its bot on, it runs the bot instead (it can drive this browser through
// Ghost Link), and this one steps aside until it closes (electron/discord-owner.js).
//   setupDiscordBot({ settings, saveSettings, runTask, stopTask, resolvePending, authReady, currentAuth, tabs, tabChats: () → S.tabChats, newTabUrl })
//     → { agentEvent(e, slot), status(), setEnabled(on), setToken(token), setAllowed(text), stop() }
import { app, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import { claim, holder, release } from "./discord-owner.js";

const LIMIT = 1900, EDIT_MS = 1200, TICK_MS = 5000;
const HELP = [
  "**Ghost-Prime Browser: Discord control**",
  "Message me a task and I do it in the browser (in a tab of my own). Approvals and questions come here too.",
  "`!stop` cancel what I'm doing · `!new` start a fresh conversation · `!status` what I'm up to · `!help` this",
].join("\n");
const STEP = { navigate: "🌐 opening a page", click: "🖱️ clicking", type: "⌨️ typing", press_key: "⌨️ pressing a key", snapshot: "👀 looking at the page",
  screenshot: "📸 taking a screenshot", get_text: "📖 reading", read_article: "📖 reading", scroll: "↕️ scrolling", select_option: "🖱️ choosing",
  upload_file: "📎 uploading", drop_file: "📎 dropping a file", tabs: "🗂️ tabs", wait: "⏳ waiting", evaluate: "🧩 running a script" };

export function setupDiscordBot({ settings, saveSettings, runTask, stopTask, resolvePending, authReady, currentAuth, tabs, tabChats, newTabUrl, onStatus = () => {}, load = () => import("discord.js"), tickMs = TICK_MS }) { // load: discord.js (tests pass a stand-in)
  let client = null, starting = false, state = "off", why = "";
  let tabId = null; // the tab Discord's tasks run in
  let run = null; // { channel, msg, text, step, lastEdit, timer } while a Discord task runs
  const asks = new Map(); // channel id → pending question id (the next message there answers it)

  // ---------- Settings ----------
  const allowed = () => String(settings.discordAllowed ?? "").split(/[\s,]+/).filter((s) => /^\d{5,25}$/.test(s));
  const tokenFile = path.join(app.getPath("userData"), "ghost-prime-agent", "discord-token.bin");
  function token() {
    try { const raw = fs.readFileSync(tokenFile); return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString("utf8"); } catch { return ""; }
  }
  const hasToken = () => { try { return fs.statSync(tokenFile).size > 0; } catch { return false; } };
  const setState = (s, w = "") => { if (s !== state || w !== why) { state = s; why = w; onStatus(status()); } };
  function status() {
    return { enabled: settings.discordBot === true, tokenSet: hasToken(), allowed: allowed().length, state, why, user: client?.user?.tag ?? null, storage: safeStorage.isEncryptionAvailable() ? "keychain" : "basic" };
  }

  // ---------- Login / logout, every few seconds: on, set up, and not taken by the PC app ----------
  async function tick() {
    const want = settings.discordBot === true && !!token() && allowed().length > 0;
    const pc = holder() === "pc";
    if (!want || pc) {
      if (client) await logout();
      release();
      if (settings.discordBot !== true) setState("off");
      else if (pc) setState("pc", "The Ghost-Prime PC app is running the bot (it can use this browser too).");
      else setState("setup", !token() ? "Add your bot token." : "Add your Discord user id, so only you can use it.");
      return;
    }
    if (client || starting) { claim("browser"); return; }
    starting = true;
    setState("connecting");
    try {
      const { Client, GatewayIntentBits, Partials, Events } = await load();
      const c = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.DirectMessages],
        partials: [Partials.Channel],
      });
      c.on(Events.MessageCreate, (m) => onMessage(m).catch((e) => console.warn("[discord]", e.message)));
      c.on(Events.InteractionCreate, (i) => onButton(i).catch((e) => console.warn("[discord]", e.message)));
      c.once(Events.ClientReady, () => setState("on"));
      claim("browser");
      await c.login(token());
      client = c;
    } catch (e) {
      release();
      setState("error", /token/i.test(e.message) ? "Discord refused the token: check it on ghost://discord." : /intent/i.test(e.message) ? "Turn on Message Content Intent for the bot (Discord Developer Portal → Bot)." : e.message);
    } finally { starting = false; }
  }
  async function logout() { const c = client; client = null; try { await c?.destroy(); } catch {} }
  const loop = setInterval(() => tick().catch(() => {}), tickMs);
  setTimeout(() => tick().catch(() => {}), Math.min(1500, tickMs));

  // ---------- Messages ----------
  const reply = (to, content) => to.reply(content).catch(() => {}); // a reply that can't be sent isn't worth an error
  async function onMessage(m) {
    if (m.author.bot || !client) return;
    const dm = !m.guild;
    if (!dm && !m.mentions.users.has(client.user.id)) return; // in servers: only when @mentioned
    if (!allowed().includes(m.author.id)) return; // only the people listed
    const text = m.content.replace(new RegExp(`<@!?${client.user.id}>`, "g"), "").trim();
    if (!text) return;
    // A pending question in this channel: this message answers it.
    const ask = asks.get(m.channelId);
    if (ask) { asks.delete(m.channelId); resolvePending(ask, text); m.react("✅").catch(() => {}); return; }
    const cmd = text.toLowerCase();
    if (cmd === "!help") return reply(m, HELP);
    if (cmd === "!stop") { const slot = tabChats()?.of(tabId); if (slot?.abortController) stopTask(slot); return reply(m, "⏹️ Stopped."); }
    if (cmd === "!new") { const slot = tabChats()?.of(tabId); if (slot && !slot.abortController) slot.sessionId = undefined; return reply(m, "🆕 Fresh conversation."); }
    if (cmd === "!status") return reply(m, run ? `Working: ${run.step || "thinking…"}` : "Idle. Send me a task.");
    if (!authReady(currentAuth())) return reply(m, "The browser's AI isn't set up yet: open Ghost-Prime and sign in first.");
    if (!tabId || !tabs.tabs.has(tabId)) tabId = tabs.create(newTabUrl, { activate: false });
    const slot = tabChats()?.of(tabId, true);
    if (slot?.abortController || run) return reply(m, "Still on the last task: wait, or `!stop` it.");
    const msg = await m.reply("🤔 On it…");
    run = { channel: m.channel, msg, text: "", step: "", lastEdit: 0, timer: null };
    runTask(`[Sent from Discord by the user]\n${text}`, { tabId, via: "discord" });
  }

  // ---------- The run's events (agentEvent forwards those of slot.via === "discord") ----------
  function render(final = false) {
    if (!run) return;
    const body = run.text.trim() || (final ? "Done." : "🤔 Working…");
    const status = final ? "" : run.step ? `\n\n-# ${run.step}…` : "";
    const out = body.length + status.length > LIMIT ? `${body.slice(0, LIMIT - status.length - 20)}\n…(cut)` : body;
    run.msg.edit(out + status).catch(() => {});
    run.lastEdit = Date.now();
  }
  function soon() {
    if (!run || run.timer) return;
    const wait = Math.max(0, EDIT_MS - (Date.now() - run.lastEdit));
    run.timer = setTimeout(() => { if (run) { run.timer = null; render(); } }, wait);
  }
  async function agentEvent(e) {
    if (!run) return;
    if (e.type === "text" && e.text) { run.text += (run.text && !run.text.endsWith("\n") ? "\n" : "") + e.text; soon(); }
    else if (e.type === "tool_start" && !["ask_user", "request_approval"].includes(e.name)) { run.step = STEP[e.name] ?? `🔧 ${String(e.name).replace(/_/g, " ")}`; soon(); }
    else if (e.type === "approval") {
      const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = await load();
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gp:ok:${e.id}`).setLabel("Approve").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`gp:no:${e.id}`).setLabel("Decline").setStyle(ButtonStyle.Danger));
      run.channel.send({ content: `🔐 **Needs your OK:** ${String(e.action ?? "Approve this?").slice(0, 300)}${e.details ? `\n> ${String(e.details).slice(0, 600)}` : ""}`, components: [row] }).catch(() => {});
    } else if (e.type === "ask") {
      asks.set(run.channel.id, e.id);
      run.channel.send(`❓ ${String(e.question ?? "").slice(0, 1500)}\n-# Reply here to answer.`).catch(() => {});
    } else if (e.type === "auto-approved") { run.text += `\n✓ Approved by FULL mode: ${e.action}`; soon(); }
    else if (e.type === "result" || e.type === "error") {
      clearTimeout(run.timer);
      if (e.type === "error") run.text += `\n⚠️ ${String(e.message ?? "Something went wrong").split("\n")[0]}`;
      if (e.type === "result" && e.subtype === "stopped") run.text += "\n⏹️ Stopped.";
      render(true);
      asks.delete(run.channel.id);
      run = null;
    }
  }

  async function onButton(i) {
    if (!i.isButton() || !i.customId.startsWith("gp:")) return;
    if (!allowed().includes(i.user.id)) return reply(i, { content: "Only the owner can answer.", ephemeral: true });
    const [, verdict, id] = i.customId.split(":");
    resolvePending(id, verdict === "ok");
    await i.update({ content: `${i.message.content}\n${verdict === "ok" ? "✅ Approved" : "❌ Declined"} by ${i.user.username}`, components: [] }).catch(() => {});
  }

  return {
    agentEvent,
    status,
    setEnabled(on) { settings.discordBot = !!on; saveSettings(); tick().catch(() => {}); return status(); },
    setToken(t) {
      t = String(t ?? "").trim();
      if (!t) fs.rmSync(tokenFile, { force: true });
      else {
        fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
        fs.writeFileSync(tokenFile, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t) : Buffer.from(t, "utf8"), { mode: 0o600 });
      }
      logout().then(() => tick()).catch(() => {});
      return status();
    },
    setAllowed(text) { settings.discordAllowed = String(text ?? "").slice(0, 400); saveSettings(); tick().catch(() => {}); return status(); },
    stop() { clearInterval(loop); logout(); release(); },
  };
}
