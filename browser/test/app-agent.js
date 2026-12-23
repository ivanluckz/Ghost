// A mini app's agent task (electron/app-agent.js guard, electron/jobs.js) stays inside the task: only the tools that work
// in its own tabs, only web pages on the app's sites, and nothing of the user's tabs, notes, files or logins.
// The real tools on a stand-in browser; no Electron, no model.   node test/app-agent.js
import "./electron-stub.js";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBrowserServer } from "../src/tools.js";
const { setupAppAgent } = await import("../electron/app-agent.js");
const { Jobs } = await import("../electron/jobs.js");

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(typeof extra === "string" ? extra : JSON.stringify(extra)).slice(0, 500)}`); }
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "app-agent-"));

const HTML = (sites) => `<meta name="ghost-capabilities" content="agent">${sites ? `<meta name="ghost-sites" content="${sites}">` : ""}`;
const apps = { get: (id) => ({ id, name: "Price Tracker" }), html: (id) => (id === "a3" ? '<meta name="ghost-capabilities" content="library">' : HTML(id === "a1" ? "shop.test" : "")) };
const agent = setupAppAgent({ dir, apps, appUrl: (id) => `ghost://app-${id}/`, tabsOn: () => [], llm: async () => "", permissions: () => ({ rules: () => [], record: () => {}, irreversibleAsk: () => false }) });
agent.decide("a1", true); agent.decide("a2", true);

// The real tools as main.js gives them to an app's task, with every host feature there, so that every tool exists.
let url = "about:blank", onClick = null;
const reached = [], asked = [];
const host = (name) => new Proxy({}, { get: (_t, k) => (k === "then" ? undefined : (...a) => { reached.push(`${name}.${String(k)} ${JSON.stringify(a).slice(0, 80)}`); return []; }) });
const page = { url: () => url, isClosed: () => false, goto: async (u) => { url = u; }, evaluate: async () => null, title: async () => "", waitForTimeout: async () => {},
  keyboard: { press: async () => {}, type: async () => {} }, mouse: { click: async () => onClick?.(), move: async () => {}, wheel: async () => {} }, goBack: async () => { url = "https://shop.test/"; } };
const browser = { page, active: async () => page, snapshot: async () => `URL: ${url}\nTHE PAGE'S CONTENT`, drainEvents: () => [], settle: async () => {}, pageForTab: async () => page, locator: () => ({ fill: async () => {} }) };
function task(id) {
  const g = agent.guard({ id: "j1", prompt: "check the price", meta: { app: id } }, { requestApproval: async (r) => (asked.push(r.action), true), onEvent: () => {} });
  const s = createBrowserServer(browser, { tabs: { list: () => [], create: (u) => { url = u ?? "about:blank"; return "t9"; }, activate: () => {}, close: () => {}, activeId: () => "t9" }, visuals: false,
    askUser: async () => "yes", requestApproval: g.requestApproval, permissions: g.gate,
    memory: host("memory"), siteNotes: null, skills: host("skills"), tasks: host("tasks"), history: host("history"), creations: host("creations"), research: host("research"), connectorTools: host("connectors"), library: host("library"), vault: host("vault"), plan: null });
  return { guard: g, server: s, call: async (name, args = {}) => (await s.tools.find((t) => t.name === name).handler(args, {})).content.map((c) => c.text ?? "").join("\n") };
}
const a = task("a1"), b = task("a2");

// ---------- The tools ----------
const own = ["navigate", "history", "tabs", "snapshot", "screenshot", "get_text", "read_article", "click", "type", "press_key", "hover", "select_option", "select_text", "scroll", "drag", "wait", "evaluate", "request_approval", "ask_user", "pause_for"];
const others = a.server.tools.map((t) => t.name).filter((n) => !own.includes(n));
check(`the task has the tools for its own tab (${own.length}), and there are others (${others.length})`, own.every((n) => a.server.tools.some((t) => t.name === n)) && ["remember", "use_saved_login", "read_tabs", "search_history", "upload_file", "list_apps", "get_skill", "start_research", "list_connectors", "save_to_library"].every((n) => others.includes(n)), others.join());
a.server.newTask({ taint: { tainted: true, sources: ["shop.test"], injections: [{ source: "shop.test", kinds: ["override"] }] } }); // the run guard asks first for some of them
const let_ = [];
url = "https://shop.test/";
for (const n of others) { const out = await a.call(n, { url: "https://shop.test/", task: "x", title: "x", fact: "x", note: "x", text: "xxx", name: "x", steps: ["x"], paths: ["/etc/passwd"], ref: "e1", action: "read", site: "shop.test", css: "a{}", js: "1", query: "x", question: "x" }).catch((e) => String(e)); if (!/isn't available in a task started by an app|declined/.test(out)) let_.push(`${n}: ${out.slice(0, 120)}`); }
check("none of the others runs, whatever it is (memory, files, logins, other tabs, apps, connectors, …)", !let_.length && !reached.length, [...let_, ...reached].join("\n"));
check("…and the user isn't asked about them either", !asked.length, asked.join("\n"));
a.server.newTask();

// ---------- The pages ----------
for (const [t, sites] of [[a, "its sites"], [b, "any site"]]) {
  url = "about:blank";
  const bad = [];
  for (const u of ["file:///etc/passwd", "ghost://memory", "ghost://vault", "data:text/html,x", "about:version", "chrome://version", ...(t === a ? ["https://mail.test/", "https://shop.test.evil.test/"] : [])]) {
    const outs = [await t.call("navigate", { url: u }), await t.call("tabs", { action: "new", url: u })];
    if (url !== "about:blank" || !outs.every((o) => /Blocked: this task comes from the Price Tracker app/.test(o))) bad.push(`${u}: ${url} ${outs.join(" | ").slice(0, 160)}`);
    url = "about:blank";
  }
  check(`an app that may use ${sites} opens no file, ghost:// or other page`, !bad.length, bad.join("\n"));
  check("…web pages it may open work", /THE PAGE'S CONTENT/.test(await t.call("navigate", { url: "shop.test/item" })) && url === "https://shop.test/item");
  url = "ghost://memory";
  check("…and a page like that already in its tab isn't read or clicked", /Blocked/.test(await t.call("get_text")) && /Blocked/.test(await t.call("snapshot")) && /NOT done/.test(await t.call("click", { x: 1, y: 1 })));
}
url = "https://shop.test/";
onClick = () => { url = "https://mail.test/inbox"; };
let out = await a.call("click", { x: 5, y: 5 });
check("a click that leads to another site doesn't bring back what's there", url === "https://mail.test/inbox" && /This led to mail\.test/.test(out) && !/THE PAGE'S CONTENT/.test(out), out);
out = await a.call("history", { action: "back" });
check("…and the task can go back to its own", url === "https://shop.test/" && /THE PAGE'S CONTENT/.test(out), out);
onClick = null;

// ---------- The tabs: a real job on a stand-in tab strip ----------
class Tabs extends EventEmitter {
  tabs = new Map([["u1", { url: "https://mail.test/", title: "Inbox of the user" }]]); n = 0;
  list() { return [...this.tabs].map(([id, t]) => ({ id, ...t })); }
  create(u, o) { const id = `t${++this.n}`; this.tabs.set(id, { url: u ?? "file:///newtab.html", title: "New", o }); return id; }
  close(id) { this.tabs.delete(id); }
}
const strip = new Tabs();
let seen = null, done;
const ran = new Promise((r) => { done = r; });
const jobs = new Jobs({ dir, tabs: strip, run: async (job, h) => {
  const t = job.meta?.app ? agent.guard(job, { requestApproval: h.requestApproval, onEvent: h.onEvent }).tabs(h.tabs) : h.tabs;
  const first = t.activeId(), start = strip.tabs.get(first).url;
  t.activate("u1"); const after = t.activeId();
  t.close("u1");
  strip.tabs.set("p1", { url: "https://mail.test/inbox", title: "3 new messages" }); strip.emit("popup", "p1", first); // a page in its tab opened one
  strip.tabs.set("p2", { url: "https://x.test/", title: "The user's" }); strip.emit("popup", "p2", "u1");
  seen = { start, first, after, list: t.list(), users: strip.tabs.has("u1") };
  done();
} });
jobs.start({ prompt: "x", source: "app:a1", meta: { app: "a1" } });
await ran;
check("an app's task starts on a blank page, not on the new-tab page", seen.start === "about:blank", seen);
check("…can't switch to or close the user's tabs", seen.after === seen.first && seen.users, seen);
check("…and lists only its own and what they opened", seen.list.map((t) => t.id).join() === `${seen.first},p1`, seen.list);
check("…without the title and address of one that's on another site", seen.list[1].title === "(another site)" && seen.list[1].url === "mail.test", seen.list[1]);
let plain;
const second = new Promise((r) => { jobs.run = async (_j, h) => { h.tabs.activeId(); plain = h.tabs.list().map((t) => t.id); r(); }; });
const job = jobs.start({ prompt: "x", source: "agent", taint: { tainted: true, sources: ["shop.test"], injections: [] } });
await second;
check("the user's own background tasks still see all tabs", plain.includes("u1") && plain.includes("p2"), plain);
check("…and keep what the run that started them had read", job.taint?.sources.join() === "shop.test");

// ---------- The Library: an app saves notes there, not files (ghost://library opens a file item's path on this computer) ----------
{
  const saved = [];
  agent.attach({ library: { add: (i) => (saved.push(i), { id: "l1", title: i.title ?? "" }) } });
  agent.decide("a3", true);
  const outs = [];
  for (const item of [{ kind: "file", path: "/etc/passwd" }, { kind: " File ", url: "javascript:alert(1)" }, { kind: "download", content: "x" }, { kind: "note", content: "x", file: { path: "/bin/sh" } }, { content: "x", path: "/bin/sh" }]) outs.push(await agent.call("a3", "save", [item]));
  check("an app can't save a file item to the Library, however it's written", outs.every((o) => !o.ok && /not files/.test(o.error)) && !saved.length, { outs, saved });
  check("…a note it can", (await agent.call("a3", "save", [{ kind: "note", title: "Prices", content: "x" }])).ok && saved.length === 1);
}

console.log(failures ? `\n${failures} failed` : "\nAll app task checks passed");
fs.rmSync(dir, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
