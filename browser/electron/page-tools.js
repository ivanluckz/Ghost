import path from "node:path";
import { wrapUntrusted } from "../src/untrusted.js";
import { S } from "./state.js";

// The main-process side of electron/page-tools-preload.cjs: the selection toolbar's actions, and
// the text index of visited pages (electron/history-index.js). An action only ever names the page
// the tab is on: the URL comes from the tab itself, never from what the page sends.
//
// deps: { session, root, ipcMain, tabs, historyIndex, ask(payload) → the sidebar (ui:ask), settings }

export function setupPageTools({ session, root, ipcMain, tabs, historyIndex, ask, settings }) {
  session.registerPreloadScript({ type: "frame", id: "gp-page-tools", matches: ["http://*/*", "https://*/*", "file:///*"], filePath: path.join(root, "electron/page-tools-preload.cjs") });
  // The toolbar's shadow root is closed; end-to-end tests open it to reach the buttons.
  ipcMain.on("pagetools:mode", (e) => { e.returnValue = process.env.GP_TEST_OPEN_SHADOW === "1" ? "open" : "closed"; });
  // How the pieces inside a website are drawn right now, asked each time one opens (electron/boosts-preload.cjs too): by day, and without blur when liquid glass is off.
  ipcMain.on("pagetools:look", (e) => { e.returnValue = { day: S.store?.theme === "day", solid: S.store?.glass === "solid" }; });
  const tabOf = (wc) => { for (const t of tabs.tabs.values()) if (t.wc === wc) return t; return null; };
  const urlOf = (e) => (tabOf(e.sender) ? e.sender.getURL() : null);

  // ---------- The selection toolbar's agent actions ----------
  ipcMain.on("pagetools:act", (e, { action, text = "", title = "" } = {}) => {
    const u = urlOf(e);
    if (!u || !text) return;
    // The page chose the selection's text and its title (hidden spans, a swapped selection): both go in as
    // untrusted data (src/untrusted.js), never as the user's own words.
    let host = u; try { host = new URL(u).host || u; } catch {}
    const quote = wrapUntrusted(host, `${title ? `Page title: ${String(title).slice(0, 120)}\n` : ""}${String(text).slice(0, 4000)}`);
    const where = `this page (${u})`;
    const prompts = {
      summarize: `Summarize this passage from ${where} in a few bullet points:\n${quote}`,
      explain: `Explain this in plain words, as if to a smart friend new to the topic (it's from ${where}):\n${quote}`,
      cheaper: `Find this cheaper. On ${where} I saw:\n${quote}\nIdentify the exact product, check a few other well-known stores, and tell me the best price you find with links. Don't buy anything.`,
    };
    if (prompts[action]) ask({ text: prompts[action], run: true });
    else if (action === "ask") ask({ text: String(text).slice(0, 2000), url: u });
  });

  // ---------- When a page finishes loading: index its text ----------
  tabs.on("created", (wc) => {
    wc.on("did-finish-load", () => setTimeout(async () => {
      if (wc.isDestroyed() || !/^https?:/.test(wc.getURL()) || settings.historyText === false) return;
      const info = await wc.executeJavaScript(`({ title: document.title,
        text: [document.querySelector('meta[name="description"]')?.content || "", document.body ? document.body.innerText.slice(0, 8000) : ""].join("\\n") })`).catch(() => null);
      if (info) historyIndex.add({ url: wc.getURL(), title: info.title, text: info.text });
    }, 1500));
  });
}
