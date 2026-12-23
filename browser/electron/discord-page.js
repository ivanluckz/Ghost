// ghost://discord: control Ghost-Prime from Discord (electron/discord-bot.js): the switch, the token (never shown again
// once saved, only "saved"; kept like the AI key) and the Discord users allowed. Served through main.js's extraPage.
//   discordRoute(url, { action, form }, { bot, allowed, theme }) → Response | null (not ours)
import { internalKit as K } from "./internal.js";

export function discordRoute(url, { action, form }, { bot, allowed, theme }) {
  if (url.host !== "discord") return null;
  if (!bot) return new Response("Not available here (incognito)", { status: 404 });
  const back = (n) => K.back(n ? `ghost://discord?n=${encodeURIComponent(n)}` : "ghost://discord");
  try {
    if (action === "toggle" && form) { bot.setEnabled(!bot.status().enabled); return back(); }
    if (action === "token" && form) { bot.setToken(form.get("token")); return back(); }
    if (action === "allowed" && form) { bot.setAllowed(form.get("ids")); return back(); }
  } catch (e) { return back(`error:${e.message}`); }
  return K.html(discordPage({ theme, discordAllowed: allowed }, bot.status(), url.searchParams.get("n")));
}

function discordPage(store, st, n) {
  const err = n?.startsWith("error:") ? n.slice(6) : null;
  const say = { on: "Connected", connecting: "Connecting…", pc: "The PC app is running the bot", setup: "Needs setting up", error: "Can't connect", off: "Off" }[st.state] ?? st.state;
  return K.page({ title: "Discord", theme: store.theme, refresh: st.state === "connecting" ? 3 : 0, style: `
    .wrap .card { padding: 20px 22px !important; } .card > p { margin: 0 0 14px; font-size: 14px; line-height: 1.55; color: var(--gp-text-2); } .card > p b { color: var(--gp-text-1); }
    .card .bar { margin-bottom: 12px; } .card > :last-child { margin-bottom: 0; } .card > p.id { font-size: 12.5px; }`, body: `
    <h1>Discord<span>.</span></h1>
    <p class="lede">Message your Ghost-Prime bot on Discord and the agent does it in this browser, in a tab of its own. Approvals (risky steps, saved logins) come to you on Discord as Approve / Decline buttons, and its questions as messages you reply to. They show in the browser too: whichever answer comes first counts. Only the Discord users you list can use it. When the Ghost-Prime PC app is open with its bot on, it runs the bot instead (and can use this browser too).</p>
    ${err ? `<div class="confirm" role="alert"><p>${K.esc(err)}</p></div>` : ""}
    <div class="card" style="padding:14px 16px">
      <p><b>Status:</b> ${K.esc(say)}${st.user ? ` as <b>${K.esc(st.user)}</b>` : ""}${st.why ? ` · ${K.esc(st.why)}` : ""}</p>
      <form method="post" action="ghost://discord/toggle" class="bar"><input type="hidden" name="t" value="${K.token}">
        <button class="gp-btn ${st.enabled ? "gp-btn-glass" : "gp-btn-primary"} sm" type="submit">${st.enabled ? "Turn off" : "Turn on"}</button></form>
    </div>
    <div class="card" style="padding:14px 16px">
      <form method="post" action="ghost://discord/token" class="bar"><input type="hidden" name="t" value="${K.token}">
        <label class="search" style="flex:1"><input name="token" type="password" autocomplete="off" placeholder="${st.tokenSet ? "Token saved (paste a new one to replace it)" : "Your bot's token (Discord Developer Portal → Bot → Reset Token)"}" spellcheck="false"></label>
        <button class="gp-btn gp-btn-glass sm" type="submit">Save token</button></form>
      <form method="post" action="ghost://discord/allowed" class="bar"><input type="hidden" name="t" value="${K.token}">
        <label class="search" style="flex:1"><input name="ids" value="${K.esc(store.discordAllowed ?? "")}" placeholder="Your Discord user id (Discord → Settings → Advanced → Developer Mode, then right-click your name → Copy User ID)" spellcheck="false"></label>
        <button class="gp-btn gp-btn-glass sm" type="submit">Save</button></form>
      <p class="id">On the bot's page in the Discord Developer Portal, turn on <b>Message Content Intent</b>. Message the bot directly, or @mention it in a server. Commands: <code>!stop</code>, <code>!new</code>, <code>!status</code>, <code>!help</code>.</p>
    </div>` });
}
