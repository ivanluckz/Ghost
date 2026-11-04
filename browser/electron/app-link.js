// The link to the Ghost-Prime desktop app: status, switching it on, app chat.
// Split out of main.js. Shared state is S (state.js); helpers that stayed in main.js are imported from it.
import { S } from "./state.js";
import { linkWanted, saveSettings, send, settings } from "./main.js";
import { agentEvent } from "./agent-run.js";

export function linkState() {
  if (!linkWanted() || !S.link) return "";
  if (S.link.connected) return " (connected)";
  return S.link.error === "token" ? " (token doesn't match the app)" : " (waiting for the app)";
}

export function sendLinkStatus() {
  send("link:status", { connected: !!S.link?.connected, tab: S.linkActive });
}

export function setAppLink(on) {
  settings.appLink = on;
  settings.appLinkChosen = true;
  if (!on) S.linkFromApp = false; // switching it off also ends a link the app asked for
  saveSettings();
  on ? S.link.start() : S.link.stop();
}

export function setChatSource(source) {
  settings.chatSource = source === "app" ? "app" : "browser";
  saveSettings();
  startAppChat();
}

export function startAppChat() {
  S.appChat?.abort.abort();
  S.appChat = null;
  send("appchat:mode", { on: settings.chatSource === "app" });
  if (settings.chatSource !== "app") return;
  const me = (S.appChat = { abort: new AbortController(), seq: -1 });
  (async () => {
    while (S.appChat === me) {
      try {
        const state = await S.link.chat(me.seq, AbortSignal.any([me.abort.signal, AbortSignal.timeout(35000)]));
        if (S.appChat !== me) return;
        if (typeof state.seq === "number") me.seq = state.seq;
        send("appchat:state", { connected: true, mirroring: state.mirroring !== false, messages: (state.messages ?? []).slice(-200) });
      } catch (err) {
        if (S.appChat !== me) return;
        send("appchat:state", { connected: false, error: err.status === 403 ? "token" : "offline" });
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  })();
}

export async function sendToApp(prompt) {
  try { await S.link.sendTask(prompt); }
  catch (err) { agentEvent({ type: "error", message: `Couldn't reach the Ghost-Prime app: ${err.message}` }); }
}
