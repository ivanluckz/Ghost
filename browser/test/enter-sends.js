// Sending by Enter: what the permission gate (src/permissions.js) sees when the agent types with submit, types a line
// break, or presses Enter or Space, on real pages with the real tools. No model calls.   node test/enter-sends.js
import { BrowserSession } from "../src/browser.js";
import { createBrowserServer } from "../src/tools.js";
import { permissionGate } from "../src/permissions.js";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(typeof extra === "string" ? extra : JSON.stringify(extra)).slice(0, 500)}`); }
};

// Every field notes what it "sent": the chat fields send on Enter like a chat does (Shift+Enter is a new line).
const PAGE = `<!doctype html><meta charset="utf-8"><title>Fields</title><style>div[contenteditable],textarea,input{display:block;min-height:22px;width:300px;border:1px solid #888}</style>
<div id="chat" contenteditable="true" role="textbox" aria-label="Message #general"></div>
<div id="plain" contenteditable="true"></div>
<textarea id="area" placeholder="Ask anything"></textarea>
<input id="live" placeholder="Send a message">
<input id="todo" placeholder="Add an item">
<div id="slack" contenteditable="true"><p data-placeholder="Reply…"><br></p></div>
<input id="find" type="search" aria-label="Search">
<div id="findbox" contenteditable="true" role="textbox" title="Search or start a new chat"></div>
<textarea id="findarea" role="combobox" name="q"></textarea>
<form id="f1" onsubmit="sent('f1');return false"><input id="site" name="q" aria-label="Search the shop"><button>Go</button></form>
<form id="f2" onsubmit="sent('f2');return false"><input id="card" aria-label="Amount"><button>Pay now</button></form>
<form id="f3" onsubmit="sent('f3');return false"><input id="dm" placeholder="Type a message"><button><svg width="8" height="8"></svg></button></form>
<form id="f4" onsubmit="sent('f4');return false"><input id="away" aria-label="Amount"></form><button form="f4">Buy it</button>
<label id="lab" for="labelled" tabindex="0">Your comment</label><textarea id="labelled"></textarea>
<button id="send" onclick="sent('send')">Send</button><button id="next" onclick="sent('next')">Next</button>
<my-composer id="shadow" tabindex="-1"></my-composer>
<iframe id="widget" style="width:320px;height:200px" srcdoc="<textarea id=w aria-label='Your message' style='height:30px'></textarea><br><button onclick='parent.sent(&quot;frame&quot;)'>Send</button><script>w.onkeydown=(e)=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();parent.sent('widget')}}</script>"></iframe>
<script>
window.hits = []; window.sent = (x) => hits.push(x);
for (const id of ["chat", "plain", "area", "live", "slack", "find", "findbox", "findarea", "labelled"]) document.getElementById(id).addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sent(id); } });
customElements.define("my-composer", class extends HTMLElement { constructor() { super(); const r = this.attachShadow({ mode: "open" }); r.innerHTML = "<textarea placeholder='Write a comment'></textarea>"; r.firstChild.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sent("shadow"); } }; } });
</script>`;
const DOC = `<!doctype html><title>Doc</title><body style="margin:0"><div id="doc" contenteditable="true" aria-label="Page content" style="height:90vh"></div>`;
const server = http.createServer((req, res) => { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(req.url === "/doc" ? DOC : PAGE); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "enter-"));
const browser = new BrowserSession({ headless: true, channel: "chromium", profileDir: path.join(dir, "profile"), downloadsDir: path.join(dir, "dl") });
await browser.start();

const asked = [];
let answer = false;
const store = { rules: () => [], irreversibleAsk: () => true, record: () => {} };
const make = (permissions) => { const m = new Map(createBrowserServer(browser, { askUser: async () => "no", requestApproval: async (req) => (asked.push(req), answer), visuals: false, typingDelay: () => 0, permissions }).tools.map((t) => [t.name, t]));
  return async (name, args = {}) => (await m.get(name).handler(args, {})).content.map((c) => c.text ?? "").join("\n"); };
const call = make(permissionGate(store, { source: "test" }));

try {
  const page = await browser.active();
  const open = async (url = web) => { await page.goto(url); await page.evaluate(() => document.querySelectorAll("[id]").forEach((el) => el.setAttribute("data-agent-ref", el.id))); };
  const refs = () => page.evaluate(() => document.querySelectorAll("[id]").forEach((el) => el.setAttribute("data-agent-ref", el.id)));
  // Runs one step with everything declined; says whether it asked, for what, and what the page got.
  const step = async (name, args, { focus = null, shadow = false } = {}) => {
    asked.length = 0;
    await refs();
    await page.evaluate(({ focus, shadow }) => { window.hits = []; document.activeElement?.blur?.(); const el = focus && document.getElementById(focus); (shadow ? el.shadowRoot.firstChild : el)?.focus(); }, { focus, shadow });
    const out = await call(name, args);
    return { asked: asked.map((a) => a.perm?.category ?? a.action), card: asked[0] ? `${asked[0].action} · ${asked[0].details}` : "", hits: await page.evaluate(() => window.hits ?? []), out };
  };
  const held = (r, category = "send") => r.asked.length === 1 && r.asked[0] === category && !r.hits.length && /declined/.test(r.out);
  const free = (r, hit) => !r.asked.length && (hit ? r.hits.join() === hit : !r.hits.length);
  await open();

  // ---------- type with submit: the field it's for, not what had the focus before ----------
  let r = await step("type", { ref: "chat", text: "hello there", submit: true });
  check("type + submit in a message box outside a form asks to send", held(r), r);
  check("…the card names the box and shows the text", /Type and send in "Message #general"/.test(r.card) && /Text: "hello there"/.test(r.card), r.card);
  for (const id of ["plain", "area", "live", "slack"]) check(`…so does ${id}`, held(r = await step("type", { ref: id, text: "hello", submit: true })), r);
  check("…also through its label", held(r = await step("type", { ref: "lab", text: "hello", submit: true })), r);
  check("…and in a form whose button has no words", held(r = await step("type", { ref: "dm", text: "hello", submit: true })), r);
  check("the field counts, not the one that had the focus", held(r = await step("type", { ref: "chat", text: "x", submit: true }, { focus: "find" })) && free(r = await step("type", { ref: "find", text: "x", submit: true }, { focus: "chat" }), "find"), r);
  for (const id of ["find", "findbox", "findarea", "site"]) check(`a search box goes on without a question (${id})`, free(r = await step("type", { ref: id, text: "shoes", submit: true }), id === "site" ? "f1" : id), r);
  check("a form that pays asks for a purchase", held(r = await step("type", { ref: "card", text: "10", submit: true }), "purchase"), r);
  check("…also when its button stands outside the form", held(r = await step("type", { ref: "away", text: "10", submit: true }), "purchase"), r);

  // ---------- press_key ----------
  for (const key of ["Enter", "NumpadEnter", "Control+Enter", "Meta+Enter", "ControlOrMeta+Enter", "\n"]) check(`press_key ${JSON.stringify(key)} in a message box asks to send`, held(r = await step("press_key", { key }, { focus: "chat" })), r);
  check("…in one inside a web component too", held(r = await step("press_key", { key: "Enter" }, { focus: "shadow", shadow: true })), r);
  check("Shift+Enter there is a new line, and so is Enter in a plain input", free(await step("press_key", { key: "Shift+Enter" }, { focus: "chat" })) && free(r = await step("press_key", { key: "Enter" }, { focus: "todo" })), r);
  check("Enter in a search box goes on", free(r = await step("press_key", { key: "Enter" }, { focus: "find" }), "find"), r);
  check("Enter and Space on a focused button count as pressing it", held(r = await step("press_key", { key: "Enter" }, { focus: "send" })) && held(r = await step("press_key", { key: "Space" }, { focus: "send" })) && free(r = await step("press_key", { key: "Enter" }, { focus: "next" }), "next"), r);
  check("other keys and Space in a field don't ask", free(await step("press_key", { key: "Space" }, { focus: "chat" })) && free(r = await step("press_key", { key: "a" }, { focus: "chat" })), r);

  // ---------- Line breaks in typed text ----------
  r = await step("type", { ref: "chat", text: "one\ntwo\r\nthree" });
  check("a line break in a message is a new line: nothing asked, nothing sent", free(r), r);
  check("…and the text has its lines", (await page.evaluate(() => document.getElementById("chat").innerText)).trim() === "one\ntwo\nthree", await page.evaluate(() => document.getElementById("chat").innerHTML));
  check("…in a text area too", free(await step("type", { ref: "area", text: "one\ntwo" })) && (await page.inputValue("#area")) === "one\ntwo", await page.inputValue("#area"));
  check("a line break in a form's field submits it, so it asks like Enter", held(r = await step("type", { ref: "card", text: "10\n" }), "purchase"), r);
  check("text typed at a button presses it: judged as a click", held(r = await step("type", { ref: "send", text: "x" })) && held(r = await step("type", { text: "a b" }, { focus: "send" })), r);

  // ---------- Inside a frame ----------
  await page.frames()[1].focus("#w");
  asked.length = 0;
  let out = await call("press_key", { key: "Enter" });
  check("Enter in a chat widget's frame asks to send", asked.length === 1 && asked[0].perm.category === "send" && /Your message/.test(asked[0].action) && !(await page.evaluate(() => hits.length)), out);
  const box = await page.locator("#widget").boundingBox();
  const btn = await page.frames()[1].locator("button").boundingBox();
  asked.length = 0;
  out = await call("click", { x: btn.x + btn.width / 2, y: btn.y + btn.height / 2 });
  check("a click on a Send button in a frame asks too", asked.length === 1 && asked[0].perm.category === "send" && btn.y > box.y && !(await page.evaluate(() => hits.length)), JSON.stringify(asked));

  // ---------- An approval lets it through; without rules (the CLI) the tools ask themselves ----------
  answer = true;
  r = await step("type", { ref: "chat", text: "hi", submit: true });
  check("approved: it's typed and sent", r.asked.join() === "send" && r.hits.join() === "chat", r);
  answer = false;
  const bare = make(null);
  const without = async (name, args, focus) => { asked.length = 0; await refs(); await page.evaluate((f) => { window.hits = []; document.activeElement?.blur?.(); if (f) document.getElementById(f).focus(); }, focus); const out = await bare(name, args); return { asked: asked.map((a) => a.action), hits: await page.evaluate(() => window.hits), out }; };
  r = await without("type", { ref: "chat", text: "hello", submit: true });
  check("without permission rules: type + submit in a message box asks", r.asked.length === 1 && /send/i.test(r.asked[0]) && !r.hits.length, r);
  r = await without("press_key", { key: "Enter" }, "chat");
  check("…and so does Enter", r.asked.length === 1 && /send/i.test(r.asked[0]) && !r.hits.length, r);
  r = await without("type", { ref: "find", text: "hello", submit: true });
  check("…a search box doesn't", !r.asked.length && r.hits.join() === "find", r);

  // ---------- Documents ----------
  await open(`${web}/doc`);
  r = await step("press_key", { key: "Enter" }, { focus: "doc" });
  check("Enter in a document (an editor over half the window) is a new line", free(r), r);
  check("…Ctrl+Enter there still asks", held(r = await step("press_key", { key: "Control+Enter" }, { focus: "doc" })), r);
  await step("type", { ref: "doc", text: "one\ntwo" });
  check("…and typed lines are paragraphs", /<div>two<\/div>/.test(await page.evaluate(() => document.getElementById("doc").innerHTML)), await page.evaluate(() => document.getElementById("doc").innerHTML));
} catch (e) {
  failures++;
  console.log("FAIL", e.stack || e);
} finally {
  await browser.close().catch(() => {});
  server.close();
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll Enter checks passed");
process.exit(failures ? 1 : 0);
