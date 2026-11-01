// The Negotiator's hands on a chat page (electron/negotiator.js): types a message into the page's
// own message box and sends it, and reads the conversation so the other side's reply can be told
// apart from what was there before. Works in the page or in a chat widget's frame (support chats
// usually live in an iframe). Discord, Gmail and Instagram use the message box and send key from
// electron/messages.js (ADAPTERS); any other site gets the generic box finder.
import { appOf } from "../src/message-filter.js";
import { ADAPTERS } from "./messages.js";

const GENERIC_BOX = ['textarea[placeholder*="message" i]', 'textarea[placeholder*="type" i]', 'textarea[placeholder*="reply" i]', 'textarea[placeholder*="write" i]',
  '[contenteditable="true"][role="textbox"]', 'textarea', '[contenteditable="true"]', 'input[type="text"][placeholder*="message" i]', 'input[type="text"]', 'input:not([type])'];
const LOG = '[role="log"], [aria-live="polite"], [aria-live="assertive"], .messages, #messages, .chat-messages, .conversation, [data-testid*="message"]';

const findBox = (selectors) => `(() => { for (const s of ${JSON.stringify(selectors)}) { const all = [...document.querySelectorAll(s)].filter((e) => !e.disabled && !e.readOnly && (e.offsetParent !== null || e.getClientRects().length));
  if (all.length) return all[all.length - 1]; } return null; })()`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function frames(wc) {
  try { return [wc.mainFrame, ...wc.mainFrame.framesInSubtree.filter((f) => f !== wc.mainFrame)]; } catch { return []; }
}
const run = (frame, js) => frame.executeJavaScript(js, true);

/** The adapter for a page: { box, before?, send: "enter" | "ctrl-enter" | "button" }. */
function adapterFor(wc, testHosts) {
  const app = appOf(wc.getURL(), testHosts);
  return app && ADAPTERS[app] ? { ...ADAPTERS[app], app } : { box: GENERIC_BOX, send: "button" };
}

/** The frame that has a message box (the page first, then its frames), or null. */
async function chatFrame(wc, ad) {
  for (const f of frames(wc)) {
    const ok = await run(f, `!!${findBox(ad.box)}`).catch(() => false);
    if (ok) return f;
  }
  return null;
}

/** The conversation's text as the page shows it (its message list if it has one). */
export async function readChat(wc, { testHosts = {} } = {}) {
  if (!wc || wc.isDestroyed()) return "";
  const ad = adapterFor(wc, testHosts);
  const f = (await chatFrame(wc, ad)) ?? wc.mainFrame;
  return run(f, `(() => { const logs = [...document.querySelectorAll(${JSON.stringify(LOG)})].filter((n) => n.innerText && n.innerText.trim());
    const n = logs.sort((a, b) => b.innerText.length - a.innerText.length)[0] || document.body; return n.innerText || ""; })()`).catch(() => "");
}

/** Types text into the page's message box and sends it. → { ok, error? } */
export async function sendChat(wc, text, { testHosts = {} } = {}) {
  if (!wc || wc.isDestroyed()) return { ok: false, error: "The chat's tab isn't open any more." };
  const ad = adapterFor(wc, testHosts);
  try {
    let f = await chatFrame(wc, ad);
    if (!f && ad.before) {
      for (const fr of frames(wc)) await run(fr, `(() => { const b = ${findBox(ad.before)}; if (b) b.click(); })()`).catch(() => {});
      await wait(900);
      f = await chatFrame(wc, ad);
    }
    if (!f) return { ok: false, error: "Couldn't find a message box on that page. Open the chat first." };
    const typed = await run(f, `(() => { const box = ${findBox(ad.box)}; if (!box) return false; box.focus();
      const t = ${JSON.stringify(text)};
      if ("value" in box && box.tagName !== "DIV") {
        const proto = box.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value").set.call(box, t); // React and friends see a real input
        box.dispatchEvent(new Event("input", { bubbles: true })); box.dispatchEvent(new Event("change", { bubbles: true }));
      } else document.execCommand("insertText", false, t);
      return (box.value ?? box.innerText ?? "").includes(t.slice(0, 20)); })()`);
    if (!typed) return { ok: false, error: "Couldn't type into the page's message box." };
    await wait(120);
    const boxText = `(() => { const box = ${findBox(ad.box)}; return box ? (box.value ?? box.innerText ?? "").trim() : ""; })()`;
    // A Send button next to the box, else Enter (Ctrl+Enter for Gmail).
    const clicked = ad.send === "button" ? await run(f, `(() => { const box = ${findBox(ad.box)}; if (!box) return false;
      const ok = (b) => b && !b.disabled && (b.offsetParent !== null || b.getClientRects().length);
      const label = (b) => [b.textContent, b.getAttribute("aria-label"), b.getAttribute("title"), b.value].join(" ");
      let scope = box.form || box.parentElement;
      for (let i = 0; scope && i < 5; i++, scope = scope.parentElement) {
        const btns = [...scope.querySelectorAll('button, [role="button"], input[type="submit"]')].filter(ok);
        const b = btns.find((x) => /\\b(send|submit|reply|post)\\b/i.test(label(x))) || btns.find((x) => x.type === "submit");
        if (b) { b.click(); return true; }
      }
      return false; })()`) : false;
    if (!clicked) {
      const ctrl = ad.send === "ctrl-enter" ? ["control"] : [];
      if (f === wc.mainFrame) {
        wc.sendInputEvent({ type: "keyDown", keyCode: "Enter", modifiers: ctrl });
        wc.sendInputEvent({ type: "char", keyCode: "\r", modifiers: ctrl });
        wc.sendInputEvent({ type: "keyUp", keyCode: "Enter", modifiers: ctrl });
        await wait(600);
      }
      if ((await run(f, boxText)).includes(text.slice(0, 20))) {
        await run(f, `(() => { const box = ${findBox(ad.box)}; if (!box) return; for (const type of ["keydown", "keypress", "keyup"])
          box.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, ctrlKey: ${ad.send === "ctrl-enter"} }));
          if (box.form && (box.value ?? "").trim()) box.form.requestSubmit?.(); })()`);
      }
    }
    await wait(600);
    if ((await run(f, boxText).catch(() => "")).includes(text.slice(0, 20))) return { ok: false, error: "The message was typed but didn't send. Send it from the page yourself, then paste their reply." };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message ?? err).split("\n")[0] };
  }
}
