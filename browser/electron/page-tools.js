import path from "node:path";
import { parseJson } from "../src/llm.js";
import { wrapUntrusted } from "../src/untrusted.js";

// The main-process side of electron/page-tools-preload.cjs: highlights (stored by
// electron/highlights.js), the selection toolbar's actions, translation, and the text index of
// visited pages (electron/history-index.js). A tab only ever reads or changes highlights for the
// page it is on: the URL comes from the tab itself, never from what the page sends.
//
// deps: { session, root, ipcMain, tabs, highlights, historyIndex, llm({ system, prompt, maxTokens }),
//         ask(payload) → the sidebar (ui:ask), offerTranslate({ tabId, from, to }), settings, locale }

const TRANSLATE_SYSTEM = `You translate text from web pages. You get a JSON array of strings and a target language. Reply with ONLY a JSON array of the translations: same length, same order. Keep numbers, prices, names, brands, URLs and code unchanged. If a string is already in the target language, return it unchanged. Never add notes.`;

export function languageName(code, locale = "en") {
  try { return new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code; } catch { return code; }
}

export function setupPageTools({ session, root, ipcMain, tabs, highlights, historyIndex, llm, ask, offerTranslate, settings, locale }) {
  session.registerPreloadScript({ type: "frame", id: "gp-page-tools", filePath: path.join(root, "electron/page-tools-preload.cjs") });
  // The toolbar's shadow root is closed; end-to-end tests open it to reach the buttons.
  ipcMain.on("pagetools:mode", (e) => { e.returnValue = process.env.GP_TEST_OPEN_SHADOW === "1" ? "open" : "closed"; });
  const target = languageName(locale.split("-")[0], locale);
  const tabOf = (wc) => { for (const t of tabs.tabs.values()) if (t.wc === wc) return t; return null; };
  const urlOf = (e) => (tabOf(e.sender) ? e.sender.getURL() : null);

  // ---------- Highlights ----------
  ipcMain.handle("pagetools:highlights", (e) => { const u = urlOf(e); return u ? highlights.forUrl(u) : []; });
  ipcMain.handle("pagetools:highlight", (e, h = {}) => {
    const u = urlOf(e);
    if (!u || !h.text || String(h.text).length > 2000) return null;
    return highlights.add({ ...h, url: u });
  });
  ipcMain.handle("pagetools:highlight-update", (e, { id, note, color } = {}) => {
    const u = urlOf(e);
    if (!u || !highlights.forUrl(u).some((h) => h.id === id)) return null;
    return highlights.update(id, { note, color });
  });
  ipcMain.handle("pagetools:highlight-remove", (e, id) => {
    const u = urlOf(e);
    if (u && highlights.forUrl(u).some((h) => h.id === id)) highlights.remove(id);
  });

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

  // ---------- Translation ----------
  ipcMain.handle("pagetools:translate-text", async (e, { text } = {}) => {
    if (!urlOf(e)) return null;
    const reply = await llm({ system: `Translate the user's text into ${target}. If it is already in ${target}, translate it into English instead. Reply with ONLY JSON: {"from": "<source language name>", "text": "<translation>"}.`,
      prompt: String(text).slice(0, 4000), maxTokens: 2000 });
    const j = parseJson(reply);
    return { lang: j.from ? `${j.from} → ${j.from === target ? "English" : target}` : null, text: String(j.text ?? "") };
  });
  ipcMain.handle("pagetools:translate-batch", async (e, { texts, lang } = {}) => {
    if (!urlOf(e) || !Array.isArray(texts) || texts.length > 120) return null;
    const reply = await llm({ system: TRANSLATE_SYSTEM, prompt: `Target language: ${String(lang).slice(0, 40)}\n${JSON.stringify(texts.map((t) => String(t).slice(0, 2000)))}`, maxTokens: 8000 });
    const out = parseJson(reply);
    return { texts: Array.isArray(out) ? out.map(String) : null };
  });

  // ---------- When a page finishes loading: index its text, offer to translate it ----------
  tabs.on("created", (wc) => {
    wc.on("did-finish-load", () => setTimeout(async () => {
      if (wc.isDestroyed() || !/^https?:/.test(wc.getURL())) return;
      const info = await wc.executeJavaScript(`({ title: document.title, lang: document.documentElement.lang || "",
        text: [document.querySelector('meta[name="description"]')?.content || "", document.body ? document.body.innerText.slice(0, 8000) : ""].join("\\n") })`).catch(() => null);
      if (!info) return;
      if (settings.historyText !== false) historyIndex.add({ url: wc.getURL(), title: info.title, text: info.text });
      const from = info.lang.split("-")[0].toLowerCase();
      const mine = locale.split("-")[0].toLowerCase();
      if (from && from !== mine && /^[a-z]{2,3}$/.test(from) && !(settings.translateNever ?? []).includes(from)) {
        const t = tabOf(wc);
        if (t) offerTranslate({ tabId: t.id, from, fromName: languageName(from, locale), to: target });
      }
    }, 1500));
  });

  return {
    target,
    translate(wc, lang = target) { wc?.send("pagetools:translate-page", { lang }); },
    showOriginal(wc) { wc?.send("pagetools:show-original"); },
    highlightsChanged() { for (const t of tabs.tabs.values()) if (!t.wc.isDestroyed()) t.wc.send("pagetools:highlights-changed"); },
  };
}
